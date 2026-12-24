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
import { moveLot } from './move-lot';
import { createStockTestDb } from './test-helpers';
import { undoStockOperation } from './undo-stock-operation';

const createdAt = parseInstant('2026-12-09T08:00:00Z');
const movedAt = parseInstant('2026-12-10T10:00:00Z');
const movedAtIso = movedAt.toString();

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
      idempotencyKey: 'seed-move-lot',
    },
    {
      items: [
        {
          foodName: '鶏むね肉',
          category: 'meat_fish',
          location: 'fridge',
          status: 'full',
          quantityText: '300g',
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

describe('moveLot', () => {
  it('保管場所を変更し、moveイベント・Operationを保存し、Undoで元の場所へ戻せる', async () => {
    const { db } = setupDb();
    const lot = await seedLot(db);

    const outcome = await moveLot(
      {
        db,
        clock: getFixedClock(movedAt),
        source: 'mcp',
        idempotencyKey: 'idem-move-single',
      },
      { lotId: lot.id, location: 'freezer', note: '冷凍保存へ移動' },
    );

    expect(outcome.status).toBe('executed');

    const savedLot = await getLotById(db, lot.id);
    expect(savedLot.location).toBe('freezer');
    expect(savedLot.status).toBe('full');
    expect(savedLot.version).toBe(2);
    expect(savedLot.updatedAt.equals(movedAt)).toBe(true);

    const events = await findStockEventsByOperationId(db, outcome.operationId);
    expect(events).toHaveLength(1);
    expect(StockEventSchema.parse(events[0])).toEqual({
      id: events[0]!.id,
      lotId: lot.id,
      lotVersion: 2,
      operationId: outcome.operationId,
      eventType: 'move',
      beforeState: toSnapshot(lot),
      afterState: toSnapshot(savedLot),
      reason: null,
      note: '冷凍保存へ移動',
      revertOfEventId: null,
      revertedAt: null,
      createdAt: movedAtIso,
    });

    const [op] = await db.select().from(operations).where(eq(operations.id, outcome.operationId));
    expect(op).toEqual({
      id: outcome.operationId,
      kind: 'move_lot',
      source: 'mcp',
      idempotencyKey: 'idem-move-single',
      summary: '鶏むね肉を移動',
      requestHash: expect.stringMatching(/^[0-9a-f]{64}$/),
      createdAt: movedAtIso,
      revertedAt: null,
      revertOfOperationId: null,
    });

    await undoStockOperation(
      {
        db,
        clock: getFixedClock(parseInstant('2026-12-10T11:00:00Z')),
        source: 'mcp',
        idempotencyKey: 'idem-undo-move',
      },
      { targetOperationId: outcome.operationId },
    );

    expect(await getLotById(db, lot.id)).toMatchObject({ location: 'fridge', version: 3 });
  });

  it('同じidempotencyKeyと同一コマンドの再実行はreplayedを返し、移動先が異なればIdempotencyConflictErrorを投げる', async () => {
    const { db } = setupDb();
    const lot = await seedLot(db);
    const ctx = {
      db,
      clock: getFixedClock(movedAt),
      source: 'web' as const,
      idempotencyKey: 'idem-move-replay',
    };

    const first = await moveLot(ctx, { lotId: lot.id, location: 'freezer' });
    const second = await moveLot(ctx, { lotId: lot.id, location: 'freezer', note: null });
    expect(second).toEqual({ status: 'replayed', operationId: first.operationId });
    expect((await getLotById(db, lot.id)).version).toBe(2);

    await expect(moveLot(ctx, { lotId: lot.id, location: 'veggie' })).rejects.toThrow(
      IdempotencyConflictError,
    );
  });

  it('終了済みロットはInvalidTransitionError、存在しないロットIDはStockLotNotFoundErrorを投げる', async () => {
    const { db } = setupDb();
    const lot = await seedLot(db);

    await consumeStock(
      {
        db,
        clock: getFixedClock(movedAt),
        source: 'web',
        idempotencyKey: 'idem-close-before-move',
      },
      { items: [{ lotId: lot.id, status: 'closed' }] },
    );

    await expect(
      moveLot(
        {
          db,
          clock: getFixedClock(movedAt),
          source: 'web',
          idempotencyKey: 'idem-move-closed',
        },
        { lotId: lot.id, location: 'freezer' },
      ),
    ).rejects.toThrow(InvalidTransitionError);

    await expect(
      moveLot(
        {
          db,
          clock: getFixedClock(movedAt),
          source: 'web',
          idempotencyKey: 'idem-move-missing',
        },
        { lotId: StockLotIdSchema.parse('missing-lot'), location: 'freezer' },
      ),
    ).rejects.toThrow(Lot.StockLotNotFoundError);
  });

  it('読み取り後に別リクエストでversionが進んだ場合はロールバックする', async () => {
    const { db } = setupDb();
    const lot = await seedLot(db);

    await db.insert(stockEvents).values({
      id: 'evt-concurrent-move',
      lotId: lot.id,
      lotVersion: 2,
      operationId: 'op-concurrent',
      eventType: 'move',
      beforeState: toSnapshot(lot),
      afterState: { ...toSnapshot(lot), version: 2, location: 'veggie' },
      reason: null,
      note: null,
      revertOfEventId: null,
      revertedAt: null,
      createdAt: movedAtIso,
    });

    await expect(
      moveLot(
        {
          db,
          clock: getFixedClock(movedAt),
          source: 'web',
          idempotencyKey: 'idem-move-race',
        },
        { lotId: lot.id, location: 'freezer' },
      ),
    ).rejects.toThrow();

    expect(await getLotById(db, lot.id)).toMatchObject({ location: 'fridge', version: 1 });
    const savedOps = await db.select().from(operations);
    expect(savedOps.find((op) => op.idempotencyKey === 'idem-move-race')).toBeUndefined();
  });
});
