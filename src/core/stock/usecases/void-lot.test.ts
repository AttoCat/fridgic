import { getFixedClock, parseInstant } from '@lib/clock';
import { operations, stockEvents, stockLots } from '@schema';
import { afterEach, describe, expect, it } from 'vitest';
import { eq } from 'void/db';
import type { TestDb } from '../../../infrastructure/db.test-helpers';
import { IdempotencyConflictError } from '../../operations/runner';
import * as Lot from '../domain';
import { StockEventSchema } from '../events';
import { findStockEventsByOperationId, getLotById } from '../queries';
import { fromSnapshot, StockLotIdSchema, StockLotSnapshot, toSnapshot } from '../snapshot';
import { InvalidTransitionError } from '../transition';
import { consumeStock } from './consume-stock';
import { createStock } from './create-stock';
import { createStockTestDb } from './test-helpers';
import { undoStockOperation } from './undo-stock-operation';
import { voidLot } from './void-lot';

const createdAt = parseInstant('2026-12-09T08:00:00Z');
const voidedAt = parseInstant('2026-12-10T10:00:00Z');
const voidedAtIso = voidedAt.toString();

const testDbs: TestDb[] = [];

afterEach(() => {
  for (const testDb of testDbs.splice(0)) testDb.close();
});

const setupDb = () => {
  const testDb = createStockTestDb();
  testDbs.push(testDb);
  return testDb;
};

const seedLot = async (db: TestDb['db']): Promise<Lot.ActiveStockLot> => {
  const outcome = await createStock(
    {
      db,
      clock: getFixedClock(createdAt),
      source: 'web',
      idempotencyKey: 'seed-void-lot',
    },
    {
      items: [
        {
          foodName: '納豆',
          category: 'tofu_natto',
          location: 'fridge',
          status: 'full',
          quantityText: '3パック',
          expiresOn: null,
          expiryType: null,
          expirySource: 'estimated',
          purchaseItemId: null,
          memo: null,
        },
      ],
    },
  );
  if (outcome.status !== 'executed') throw new Error('Failed to seed lot');
  const [row] = await db.select().from(stockLots);
  const lot = fromSnapshot(StockLotSnapshot.parse(row));
  if (lot.status === 'closed' || lot.status === 'voided') {
    throw new Error('Expected active lot');
  }
  return lot;
};

describe('voidLot', () => {
  it('現在庫ロットをvoidedにし、voidイベントとOperationを保存する', async () => {
    const { db } = setupDb();
    const lot = await seedLot(db);

    const outcome = await voidLot(
      {
        db,
        clock: getFixedClock(voidedAt),
        source: 'web',
        idempotencyKey: 'idem-void-single',
      },
      { lotId: lot.id, note: '二重登録だったため無効化' },
    );

    expect(outcome.status).toBe('executed');

    const savedLot = await getLotById(db, lot.id);
    expect(savedLot.status).toBe('voided');
    expect(savedLot.quantityText).toBe('3パック');
    expect(savedLot.endedAt?.equals(voidedAt)).toBe(true);
    expect(savedLot.version).toBe(2);

    const events = await findStockEventsByOperationId(db, outcome.operationId);
    expect(events).toHaveLength(1);
    expect(StockEventSchema.parse(events[0])).toEqual({
      id: events[0]!.id,
      lotId: lot.id,
      lotVersion: 2,
      operationId: outcome.operationId,
      eventType: 'void',
      beforeState: toSnapshot(lot),
      afterState: toSnapshot(savedLot),
      reason: null,
      note: '二重登録だったため無効化',
      revertOfEventId: null,
      revertedAt: null,
      createdAt: voidedAtIso,
    });

    const [op] = await db.select().from(operations).where(eq(operations.id, outcome.operationId));
    expect(op).toEqual({
      id: outcome.operationId,
      kind: 'void_lot',
      source: 'web',
      idempotencyKey: 'idem-void-single',
      summary: '納豆を無効化',
      requestHash: expect.stringMatching(/^[0-9a-f]{64}$/),
      createdAt: voidedAtIso,
      revertedAt: null,
      revertOfOperationId: null,
    });
  });

  it('closed済みロットも無効化でき、Undoで元のclosed状態に戻せる', async () => {
    const { db } = setupDb();
    const lot = await seedLot(db);
    const closedAt = parseInstant('2026-12-10T09:00:00Z');

    await consumeStock(
      {
        db,
        clock: getFixedClock(closedAt),
        source: 'web',
        idempotencyKey: 'idem-close-before-void',
      },
      { items: [{ lotId: lot.id, status: 'closed' }] },
    );

    const voided = await voidLot(
      {
        db,
        clock: getFixedClock(voidedAt),
        source: 'mcp',
        idempotencyKey: 'idem-void-closed',
      },
      { lotId: lot.id },
    );

    expect(await getLotById(db, lot.id)).toMatchObject({ status: 'voided', version: 3 });

    await undoStockOperation(
      {
        db,
        clock: getFixedClock(parseInstant('2026-12-10T11:00:00Z')),
        source: 'mcp',
        idempotencyKey: 'idem-undo-void',
      },
      { targetOperationId: voided.operationId },
    );

    const restored = await getLotById(db, lot.id);
    expect(restored.status).toBe('closed');
    expect(restored.endedAt?.equals(closedAt)).toBe(true);
    expect(restored.version).toBe(4);
  });

  it('同じidempotencyKeyと同一コマンドの再実行はreplayedを返し、内容が異なればIdempotencyConflictErrorを投げる', async () => {
    const { db } = setupDb();
    const lot = await seedLot(db);
    const ctx = {
      db,
      clock: getFixedClock(voidedAt),
      source: 'web' as const,
      idempotencyKey: 'idem-void-replay',
    };

    const first = await voidLot(ctx, { lotId: lot.id });
    const second = await voidLot(ctx, { lotId: lot.id, note: null });
    expect(second).toEqual({ status: 'replayed', operationId: first.operationId });
    expect((await getLotById(db, lot.id)).version).toBe(2);

    await expect(voidLot(ctx, { lotId: lot.id, note: '別メモ' })).rejects.toThrow(
      IdempotencyConflictError,
    );
  });

  it('既にvoidedのロットや存在しないロットIDは拒否する', async () => {
    const { db } = setupDb();
    const lot = await seedLot(db);

    await voidLot(
      {
        db,
        clock: getFixedClock(voidedAt),
        source: 'web',
        idempotencyKey: 'idem-void-first',
      },
      { lotId: lot.id },
    );

    await expect(
      voidLot(
        {
          db,
          clock: getFixedClock(voidedAt),
          source: 'web',
          idempotencyKey: 'idem-void-second',
        },
        { lotId: lot.id },
      ),
    ).rejects.toThrow(InvalidTransitionError);

    await expect(
      voidLot(
        {
          db,
          clock: getFixedClock(voidedAt),
          source: 'web',
          idempotencyKey: 'idem-void-missing',
        },
        { lotId: StockLotIdSchema.parse('missing-lot') },
      ),
    ).rejects.toThrow(Lot.StockLotNotFoundError);
  });

  it('読み取り後に別リクエストでversionが進んだ場合はロールバックする', async () => {
    const { db } = setupDb();
    const lot = await seedLot(db);

    await db.insert(stockEvents).values({
      id: 'evt-concurrent-void',
      lotId: lot.id,
      lotVersion: 2,
      operationId: 'op-concurrent',
      eventType: 'consume',
      beforeState: toSnapshot(lot),
      afterState: { ...toSnapshot(lot), version: 2, quantityText: '2パック' },
      reason: null,
      note: null,
      revertOfEventId: null,
      revertedAt: null,
      createdAt: voidedAtIso,
    });

    await expect(
      voidLot(
        {
          db,
          clock: getFixedClock(voidedAt),
          source: 'web',
          idempotencyKey: 'idem-void-race',
        },
        { lotId: lot.id },
      ),
    ).rejects.toThrow();

    expect(await getLotById(db, lot.id)).toMatchObject({ status: 'full', version: 1 });
    const savedOps = await db.select().from(operations);
    expect(savedOps.find((op) => op.idempotencyKey === 'idem-void-race')).toBeUndefined();
  });
});
