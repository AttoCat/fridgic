import { getFixedClock, parseCalendarDate, parseInstant } from '@lib/clock';
import { operations, stockEvents, stockLots } from '@schema';
import { afterEach, describe, expect, it } from 'vitest';
import { eq } from 'void/db';
import type { TestDb } from '../../../infrastructure/db.test-helpers';
import { IdempotencyConflictError } from '../../operations/runner';
import { StockLotNotFoundError, type ActiveStockLot } from '../domain';
import { StockEventSchema } from '../events';
import { getLotById } from '../queries';
import { fromSnapshot, StockLotIdSchema, StockLotSnapshot, toSnapshot } from '../snapshot';
import { InvalidTransitionError } from '../transition';
import { consumeStock, type ConsumeStockItem } from './consume-stock';
import { createStock } from './create-stock';
import {
  DuplicateStockLotTargetError,
  EmptyStockCommandItemsError,
  type NonEmptyArray,
} from './shared';
import { createStockTestDb } from './test-helpers';

const createdAt = parseInstant('2026-12-09T08:00:00Z');
const consumedAt = parseInstant('2026-12-10T09:30:00Z');
const consumedAtIso = consumedAt.toString();

const testDbs: TestDb[] = [];

afterEach(() => {
  for (const testDb of testDbs.splice(0)) testDb.close();
});

const setupDb = () => {
  const testDb = createStockTestDb();
  testDbs.push(testDb);
  return testDb;
};

const seedTestLots = async (db: TestDb['db']): Promise<[ActiveStockLot, ActiveStockLot]> => {
  const outcome = await createStock(
    {
      db,
      clock: getFixedClock(createdAt),
      source: 'web',
      idempotencyKey: 'seed-initial-lots',
    },
    {
      items: [
        {
          foodName: '卵',
          category: 'dairy_egg',
          location: 'fridge',
          status: 'low',
          quantityText: '2個',
          expiresOn: parseCalendarDate('2026-12-11'),
          expiryType: 'best_before',
          expirySource: 'user_input',
          purchaseItemId: null,
          memo: '古いパック',
        },
        {
          foodName: '卵',
          category: 'dairy_egg',
          location: 'fridge',
          status: 'full',
          quantityText: '10個',
          expiresOn: parseCalendarDate('2026-12-24'),
          expiryType: 'best_before',
          expirySource: 'user_input',
          purchaseItemId: null,
          memo: '新しいパック',
        },
      ],
    },
  );
  if (outcome.status !== 'executed') throw new Error('Failed to seed lots');
  const lots = (await db.select().from(stockLots)).map((row) =>
    fromSnapshot(StockLotSnapshot.parse(row)),
  );
  const oldEggs = lots.find((lot) => lot.memo === '古いパック');
  const newEggs = lots.find((lot) => lot.memo === '新しいパック');
  if (
    !oldEggs ||
    !newEggs ||
    oldEggs.status === 'closed' ||
    oldEggs.status === 'voided' ||
    newEggs.status === 'closed' ||
    newEggs.status === 'voided'
  ) {
    throw new Error('Failed to load seeded active lots');
  }
  return [oldEggs, newEggs];
};

describe('consumeStock', () => {
  it('1ロットの部分消費でロット更新・consumeイベント・Operationを保存する', async () => {
    const { db } = setupDb();
    const [, newEggs] = await seedTestLots(db);

    const outcome = await consumeStock(
      {
        db,
        clock: getFixedClock(consumedAt),
        source: 'web',
        idempotencyKey: 'idem-consume-partial',
      },
      {
        items: [
          {
            lotId: newEggs.id,
            status: 'half',
            quantityText: '5個',
          },
        ],
        note: 'オムライスに使用',
      },
    );

    expect(outcome.status).toBe('executed');

    const savedLot = await getLotById(db, newEggs.id);
    expect(savedLot.status).toBe('half');
    expect(savedLot.quantityText).toBe('5個');
    expect(savedLot.version).toBe(2);
    expect(savedLot.endedAt).toBeNull();
    expect(savedLot.updatedAt.equals(consumedAt)).toBe(true);

    const allEvents = await db.select().from(stockEvents);
    // seed 2件 + consume 1件
    expect(allEvents).toHaveLength(3);
    const consumeEventRow = allEvents.find((e) => e.operationId === outcome.operationId);
    const parsedConsumeEvent = StockEventSchema.parse(consumeEventRow);
    expect(parsedConsumeEvent).toEqual({
      id: parsedConsumeEvent.id,
      lotId: newEggs.id,
      lotVersion: 2,
      operationId: outcome.operationId,
      eventType: 'consume',
      beforeState: toSnapshot(newEggs),
      afterState: toSnapshot(savedLot),
      reason: null,
      note: 'オムライスに使用',
      revertOfEventId: null,
      revertedAt: null,
      createdAt: consumedAtIso,
    });

    const allOperations = await db.select().from(operations);
    const consumeOp = allOperations.find((op) => op.id === outcome.operationId);
    expect(consumeOp).toEqual({
      id: outcome.operationId,
      kind: 'consume_stock',
      source: 'web',
      idempotencyKey: 'idem-consume-partial',
      summary: '卵を消費',
      requestHash: expect.stringMatching(/^[0-9a-f]{64}$/),
      createdAt: consumedAtIso,
      revertedAt: null,
      revertOfOperationId: null,
    });
  });

  it('複数ロットをまたぐ消費を1つのOperationで確定できる', async () => {
    const { db } = setupDb();
    const [oldEggs, newEggs] = await seedTestLots(db);

    const outcome = await consumeStock(
      {
        db,
        clock: getFixedClock(consumedAt),
        source: 'mcp',
        idempotencyKey: 'idem-consume-multi',
      },
      {
        items: [
          { lotId: oldEggs.id, status: 'closed' },
          { lotId: newEggs.id, status: 'half', quantityText: '8個' },
        ],
        note: '卵4個をすき焼きに使用',
      },
    );

    expect(outcome.status).toBe('executed');

    const consumeEvents = await db
      .select()
      .from(stockEvents)
      .where(eq(stockEvents.operationId, outcome.operationId));
    expect(consumeEvents).toHaveLength(2);

    const savedOld = await getLotById(db, oldEggs.id);
    expect(savedOld.status).toBe('closed');
    expect(savedOld.quantityText).toBe('0');
    expect(savedOld.endedAt?.equals(consumedAt)).toBe(true);
    expect(savedOld.version).toBe(2);

    const savedNew = await getLotById(db, newEggs.id);
    expect(savedNew.status).toBe('half');
    expect(savedNew.quantityText).toBe('8個');
    expect(savedNew.endedAt).toBeNull();
    expect(savedNew.version).toBe(2);

    const [targetOperation] = await db
      .select()
      .from(operations)
      .where(eq(operations.id, outcome.operationId))
      .limit(1);
    expect(targetOperation?.summary).toBe('卵を消費');
  });

  it('同じidempotencyKeyと同一コマンドで再実行するとreplayedを返し二重消費しない', async () => {
    const { db } = setupDb();
    const [oldEggs] = await seedTestLots(db);
    const ctx = {
      db,
      clock: getFixedClock(consumedAt),
      source: 'web' as const,
      idempotencyKey: 'idem-consume-replay',
    };

    const first = await consumeStock(ctx, {
      items: [{ lotId: oldEggs.id, status: 'closed' }],
    });
    expect(first.status).toBe('executed');

    // すでにロットは closed になっているが、同一キーのリプレイなので遷移エラーにならず replayed を返す
    const second = await consumeStock(ctx, {
      items: [{ lotId: oldEggs.id, status: 'closed' }],
      note: null,
    });
    expect(second).toEqual({
      status: 'replayed',
      operationId: first.operationId,
    });

    const savedOld = await getLotById(db, oldEggs.id);
    expect(savedOld.version).toBe(2);
  });

  it('同じidempotencyKeyで内容が異なる場合はIdempotencyConflictErrorを投げる', async () => {
    const { db } = setupDb();
    const [, newEggs] = await seedTestLots(db);
    const ctx = {
      db,
      clock: getFixedClock(consumedAt),
      source: 'web' as const,
      idempotencyKey: 'idem-consume-conflict',
    };

    await consumeStock(ctx, {
      items: [{ lotId: newEggs.id, status: 'half', quantityText: '6個' }],
    });

    await expect(
      consumeStock(ctx, {
        items: [{ lotId: newEggs.id, status: 'low', quantityText: '2個' }],
      }),
    ).rejects.toThrow(IdempotencyConflictError);
  });

  it('存在しないロットIDが含まれる場合はStockLotNotFoundErrorを投げ、他のロットも更新しない', async () => {
    const { db } = setupDb();
    const [oldEggs] = await seedTestLots(db);

    await expect(
      consumeStock(
        {
          db,
          clock: getFixedClock(consumedAt),
          source: 'mcp',
          idempotencyKey: 'idem-consume-missing',
        },
        {
          items: [
            { lotId: oldEggs.id, status: 'closed' },
            { lotId: StockLotIdSchema.parse('missing-lot'), status: 'closed' },
          ],
        },
      ),
    ).rejects.toThrow(StockLotNotFoundError);

    const savedOld = await getLotById(db, oldEggs.id);
    expect(savedOld.status).toBe('low');
    expect(savedOld.version).toBe(1);
  });

  it('終了済みロットへの消費が含まれる場合はInvalidTransitionErrorを投げ、他のロットも更新しない', async () => {
    const { db } = setupDb();
    const [oldEggs, newEggs] = await seedTestLots(db);

    await consumeStock(
      {
        db,
        clock: getFixedClock(consumedAt),
        source: 'web',
        idempotencyKey: 'idem-close-first',
      },
      { items: [{ lotId: oldEggs.id, status: 'closed' }] },
    );

    const later = parseInstant('2026-12-10T10:00:00Z');
    await expect(
      consumeStock(
        {
          db,
          clock: getFixedClock(later),
          source: 'mcp',
          idempotencyKey: 'idem-consume-already-closed',
        },
        {
          items: [
            { lotId: newEggs.id, status: 'half', quantityText: '5個' },
            { lotId: oldEggs.id, status: 'closed' },
          ],
        },
      ),
    ).rejects.toThrow(InvalidTransitionError);

    // 一緒に指定した newEggs も一切更新されていないこと
    const savedNew = await getLotById(db, newEggs.id);
    expect(savedNew.status).toBe('full');
    expect(savedNew.version).toBe(1);
  });

  it('同一コマンド内に同じlotIdが重複している場合はDuplicateStockLotTargetErrorを投げる', async () => {
    const { db } = setupDb();
    const [, newEggs] = await seedTestLots(db);

    await expect(
      consumeStock(
        {
          db,
          clock: getFixedClock(consumedAt),
          source: 'mcp',
          idempotencyKey: 'idem-consume-dup',
        },
        {
          items: [
            { lotId: newEggs.id, status: 'half', quantityText: '5個' },
            { lotId: newEggs.id, status: 'closed' },
          ],
        },
      ),
    ).rejects.toThrow(DuplicateStockLotTargetError);

    const savedNew = await getLotById(db, newEggs.id);
    expect(savedNew.version).toBe(1);
  });

  it('itemsが空配列の場合はEmptyStockCommandItemsErrorを投げる', async () => {
    const { db } = setupDb();

    await expect(
      consumeStock(
        {
          db,
          clock: getFixedClock(consumedAt),
          source: 'web',
          idempotencyKey: 'idem-consume-empty',
        },
        { items: [] as unknown as NonEmptyArray<ConsumeStockItem> },
      ),
    ).rejects.toThrow(EmptyStockCommandItemsError);
  });

  it('読み取り後に別リクエストで対象ロットのversionが進んだ場合、バッチ全体をロールバックする', async () => {
    const { db } = setupDb();
    const [oldEggs, newEggs] = await seedTestLots(db);

    // newEggs の version=2 のイベントが先行コミットされた競合状態を再現
    await db.insert(stockEvents).values({
      id: 'evt-concurrent',
      lotId: newEggs.id,
      lotVersion: 2,
      operationId: 'op-concurrent',
      eventType: 'consume',
      beforeState: toSnapshot(newEggs),
      afterState: { ...toSnapshot(newEggs), version: 2, quantityText: '9個' },
      reason: null,
      note: null,
      revertOfEventId: null,
      revertedAt: null,
      createdAt: consumedAtIso,
    });

    await expect(
      consumeStock(
        {
          db,
          clock: getFixedClock(consumedAt),
          source: 'mcp',
          idempotencyKey: 'idem-consume-version-race',
        },
        {
          items: [
            { lotId: oldEggs.id, status: 'closed' },
            { lotId: newEggs.id, status: 'half', quantityText: '5個' },
          ],
        },
      ),
    ).rejects.toThrow();

    // 同じバッチ内の oldEggs の更新も Operation 記録もすべてロールバックされていること
    const savedOld = await getLotById(db, oldEggs.id);
    expect(savedOld.status).toBe('low');
    expect(savedOld.version).toBe(1);

    const savedOps = await db.select().from(operations);
    expect(
      savedOps.find((op) => op.idempotencyKey === 'idem-consume-version-race'),
    ).toBeUndefined();
  });
});
