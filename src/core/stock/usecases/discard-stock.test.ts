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
import { discardStock, type DiscardStockItem } from './discard-stock';
import {
  DuplicateStockLotTargetError,
  EmptyStockCommandItemsError,
  type NonEmptyArray,
} from './shared';
import { createStockTestDb } from './test-helpers';
import { undoStockOperation } from './undo-stock-operation';

const createdAt = parseInstant('2026-12-09T08:00:00Z');
const discardedAt = parseInstant('2026-12-10T10:00:00Z');
const discardedAtIso = discardedAt.toString();

const testDbs: TestDb[] = [];

afterEach(() => {
  for (const testDb of testDbs.splice(0)) testDb.close();
});

const setupDb = () => {
  const testDb = createStockTestDb();
  testDbs.push(testDb);
  return testDb;
};

const seedLots = async (db: TestDb['db']): Promise<[Lot.ActiveStockLot, Lot.ActiveStockLot]> => {
  const outcome = await createStock(
    {
      db,
      clock: getFixedClock(createdAt),
      source: 'web',
      idempotencyKey: 'seed-discard-lots',
    },
    {
      items: [
        {
          foodName: 'レタス',
          category: 'vegetable',
          location: 'veggie',
          status: 'half',
          quantityText: '1/2玉',
          expiresOn: null,
          expiryType: null,
          expirySource: 'estimated',
          purchaseItemId: null,
          memo: null,
        },
        {
          foodName: '豆腐',
          category: 'tofu_natto',
          location: 'fridge',
          status: 'full',
          quantityText: '1丁',
          expiresOn: null,
          expiryType: null,
          expirySource: 'estimated',
          purchaseItemId: null,
          memo: null,
        },
      ],
    },
  );
  if (outcome.status !== 'executed') throw new Error('Failed to seed lots');
  const lots = (await db.select().from(stockLots)).map((row) =>
    fromSnapshot(StockLotSnapshot.parse(row)),
  );
  const lettuce = lots.find((lot) => lot.foodName === 'レタス');
  const tofu = lots.find((lot) => lot.foodName === '豆腐');
  if (
    !lettuce ||
    !tofu ||
    lettuce.status === 'closed' ||
    lettuce.status === 'voided' ||
    tofu.status === 'closed' ||
    tofu.status === 'voided'
  ) {
    throw new Error('Failed to load seeded active lots');
  }
  return [lettuce, tofu];
};

describe('discardStock', () => {
  it('1ロットの廃棄でロット終了・discardイベント・Operationを保存する', async () => {
    const { db } = setupDb();
    const [lettuce] = await seedLots(db);

    const outcome = await discardStock(
      {
        db,
        clock: getFixedClock(discardedAt),
        source: 'web',
        idempotencyKey: 'idem-discard-single',
      },
      {
        items: [{ lotId: lettuce.id, reason: 'spoiled' }],
        note: 'しおれていた',
      },
    );

    expect(outcome.status).toBe('executed');

    const savedLot = await getLotById(db, lettuce.id);
    expect(savedLot.status).toBe('closed');
    expect(savedLot.quantityText).toBe('0');
    expect(savedLot.endedAt?.equals(discardedAt)).toBe(true);
    expect(savedLot.version).toBe(2);

    const events = await findStockEventsByOperationId(db, outcome.operationId);
    expect(events).toHaveLength(1);
    expect(StockEventSchema.parse(events[0])).toEqual({
      id: events[0]!.id,
      lotId: lettuce.id,
      lotVersion: 2,
      operationId: outcome.operationId,
      eventType: 'discard',
      beforeState: toSnapshot(lettuce),
      afterState: toSnapshot(savedLot),
      reason: 'spoiled',
      note: 'しおれていた',
      revertOfEventId: null,
      revertedAt: null,
      createdAt: discardedAtIso,
    });

    const [op] = await db.select().from(operations).where(eq(operations.id, outcome.operationId));
    expect(op).toEqual({
      id: outcome.operationId,
      kind: 'discard_stock',
      source: 'web',
      idempotencyKey: 'idem-discard-single',
      summary: 'レタスを廃棄',
      requestHash: expect.stringMatching(/^[0-9a-f]{64}$/),
      createdAt: discardedAtIso,
      revertedAt: null,
      revertOfOperationId: null,
    });
  });

  it('複数ロットをそれぞれの理由で一括廃棄でき、Undoでまとめて復元できる', async () => {
    const { db } = setupDb();
    const [lettuce, tofu] = await seedLots(db);

    const outcome = await discardStock(
      {
        db,
        clock: getFixedClock(discardedAt),
        source: 'mcp',
        idempotencyKey: 'idem-discard-multi',
      },
      {
        items: [
          { lotId: lettuce.id, reason: 'spoiled' },
          { lotId: tofu.id, reason: 'expired' },
        ],
        note: '冷蔵庫掃除',
      },
    );

    expect(outcome.status).toBe('executed');
    expect(await getLotById(db, lettuce.id)).toMatchObject({ status: 'closed', version: 2 });
    expect(await getLotById(db, tofu.id)).toMatchObject({ status: 'closed', version: 2 });

    const events = await findStockEventsByOperationId(db, outcome.operationId);
    expect(events).toHaveLength(2);
    expect(events.find((e) => e.lotId === lettuce.id)?.reason).toBe('spoiled');
    expect(events.find((e) => e.lotId === tofu.id)?.reason).toBe('expired');

    const [op] = await db.select().from(operations).where(eq(operations.id, outcome.operationId));
    expect(op?.summary).toBe('レタス・豆腐を廃棄');

    await undoStockOperation(
      {
        db,
        clock: getFixedClock(parseInstant('2026-12-10T11:00:00Z')),
        source: 'mcp',
        idempotencyKey: 'idem-undo-discard-multi',
      },
      { targetOperationId: outcome.operationId },
    );

    expect(await getLotById(db, lettuce.id)).toMatchObject({
      status: 'half',
      quantityText: '1/2玉',
      endedAt: null,
      version: 3,
    });
    expect(await getLotById(db, tofu.id)).toMatchObject({
      status: 'full',
      quantityText: '1丁',
      endedAt: null,
      version: 3,
    });
  });

  it('同じidempotencyKeyと同一コマンドの再実行はreplayedを返し、reasonが異なればIdempotencyConflictErrorを投げる', async () => {
    const { db } = setupDb();
    const [lettuce] = await seedLots(db);
    const ctx = {
      db,
      clock: getFixedClock(discardedAt),
      source: 'web' as const,
      idempotencyKey: 'idem-discard-replay',
    };

    const first = await discardStock(ctx, { items: [{ lotId: lettuce.id, reason: 'spoiled' }] });
    const second = await discardStock(ctx, {
      items: [{ lotId: lettuce.id, reason: 'spoiled' }],
      note: null,
    });
    expect(second).toEqual({ status: 'replayed', operationId: first.operationId });
    expect((await getLotById(db, lettuce.id)).version).toBe(2);

    await expect(
      discardStock(ctx, { items: [{ lotId: lettuce.id, reason: 'expired' }] }),
    ).rejects.toThrow(IdempotencyConflictError);
  });

  it('存在しないロットIDや終了済みロットが含まれる場合は他ロットも更新しない', async () => {
    const { db } = setupDb();
    const [lettuce, tofu] = await seedLots(db);

    await expect(
      discardStock(
        {
          db,
          clock: getFixedClock(discardedAt),
          source: 'mcp',
          idempotencyKey: 'idem-discard-missing',
        },
        {
          items: [
            { lotId: lettuce.id, reason: 'spoiled' },
            { lotId: StockLotIdSchema.parse('missing-lot'), reason: 'expired' },
          ],
        },
      ),
    ).rejects.toThrow(Lot.StockLotNotFoundError);
    expect(await getLotById(db, lettuce.id)).toMatchObject({ status: 'half', version: 1 });

    await consumeStock(
      {
        db,
        clock: getFixedClock(discardedAt),
        source: 'web',
        idempotencyKey: 'idem-close-tofu',
      },
      { items: [{ lotId: tofu.id, status: 'closed' }] },
    );

    await expect(
      discardStock(
        {
          db,
          clock: getFixedClock(discardedAt),
          source: 'mcp',
          idempotencyKey: 'idem-discard-closed',
        },
        {
          items: [
            { lotId: lettuce.id, reason: 'spoiled' },
            { lotId: tofu.id, reason: 'expired' },
          ],
        },
      ),
    ).rejects.toThrow(InvalidTransitionError);
    expect(await getLotById(db, lettuce.id)).toMatchObject({ status: 'half', version: 1 });
  });

  it('重複lotId・空配列を拒否する', async () => {
    const { db } = setupDb();
    const [lettuce] = await seedLots(db);

    await expect(
      discardStock(
        {
          db,
          clock: getFixedClock(discardedAt),
          source: 'web',
          idempotencyKey: 'idem-discard-dup',
        },
        {
          items: [
            { lotId: lettuce.id, reason: 'spoiled' },
            { lotId: lettuce.id, reason: 'expired' },
          ],
        },
      ),
    ).rejects.toThrow(DuplicateStockLotTargetError);

    await expect(
      discardStock(
        {
          db,
          clock: getFixedClock(discardedAt),
          source: 'web',
          idempotencyKey: 'idem-discard-empty',
        },
        { items: [] as unknown as NonEmptyArray<DiscardStockItem> },
      ),
    ).rejects.toThrow(EmptyStockCommandItemsError);
  });

  it('読み取り後に別リクエストでversionが進んだ場合はバッチ全体をロールバックする', async () => {
    const { db } = setupDb();
    const [lettuce, tofu] = await seedLots(db);

    await db.insert(stockEvents).values({
      id: 'evt-concurrent-discard',
      lotId: tofu.id,
      lotVersion: 2,
      operationId: 'op-concurrent',
      eventType: 'consume',
      beforeState: toSnapshot(tofu),
      afterState: { ...toSnapshot(tofu), version: 2, status: 'half', quantityText: '1/2丁' },
      reason: null,
      note: null,
      revertOfEventId: null,
      revertedAt: null,
      createdAt: discardedAtIso,
    });

    await expect(
      discardStock(
        {
          db,
          clock: getFixedClock(discardedAt),
          source: 'mcp',
          idempotencyKey: 'idem-discard-race',
        },
        {
          items: [
            { lotId: lettuce.id, reason: 'spoiled' },
            { lotId: tofu.id, reason: 'expired' },
          ],
        },
      ),
    ).rejects.toThrow();

    expect(await getLotById(db, lettuce.id)).toMatchObject({ status: 'half', version: 1 });
    const savedOps = await db.select().from(operations);
    expect(savedOps.find((op) => op.idempotencyKey === 'idem-discard-race')).toBeUndefined();
  });
});
