import { getFixedClock, parseCalendarDate, parseInstant } from '@lib/clock';
import { operations, stockEvents, stockLots } from '@schema';
import { afterEach, describe, expect, it } from 'vitest';
import type { TestDb } from '../../../infrastructure/db.test-helpers';
import { IdempotencyConflictError } from '../../operations/runner';
import { InvariantViolationError } from '../domain';
import { StockEventSchema } from '../events';
import { fromSnapshot, StockLotSnapshot, toSnapshot } from '../snapshot';
import { createStock, type CreateStockItem } from './create-stock';
import { EmptyStockCommandItemsError, type NonEmptyArray } from './shared';
import { createStockTestDb } from './test-helpers';

const now = parseInstant('2026-12-09T08:00:00Z');
const nowIso = now.toString();
const testDbs: TestDb[] = [];

afterEach(() => {
  for (const testDb of testDbs.splice(0)) testDb.close();
});

const setupDb = () => {
  const testDb = createStockTestDb();
  testDbs.push(testDb);
  return testDb;
};

const milkItem: CreateStockItem = Object.freeze({
  foodName: '牛乳',
  category: 'dairy_egg',
  location: 'fridge',
  status: 'full',
  quantityText: '1本(1000ml)',
  expiresOn: parseCalendarDate('2026-12-16'),
  expiryType: 'use_by',
  expirySource: 'user_input',
  purchaseItemId: null,
  memo: '特売品',
});

const eggItem: CreateStockItem = Object.freeze({
  foodName: '卵',
  category: 'dairy_egg',
  location: 'fridge',
  status: 'half',
  quantityText: '6個',
  expiresOn: parseCalendarDate('2026-12-20'),
  expiryType: 'best_before',
  expirySource: 'user_input',
  purchaseItemId: null,
  memo: null,
});

describe('createStock', () => {
  it('1件のロット・createイベント・Operationを原子的に保存する', async () => {
    const { db } = setupDb();

    const outcome = await createStock(
      {
        db,
        clock: getFixedClock(now),
        source: 'web',
        idempotencyKey: 'idem-create-single',
      },
      { items: [milkItem], note: '買い物帰りに登録' },
    );

    expect(outcome.status).toBe('executed');

    const savedLotRows = await db.select().from(stockLots);
    expect(savedLotRows).toHaveLength(1);
    const savedLot = fromSnapshot(StockLotSnapshot.parse(savedLotRows[0]));
    expect(savedLot).toEqual({
      ...milkItem,
      id: savedLot.id,
      version: 1,
      endedAt: null,
      createdAt: now,
      updatedAt: now,
    });

    const savedEvents = await db.select().from(stockEvents);
    expect(savedEvents).toHaveLength(1);
    const savedEvent = StockEventSchema.parse(savedEvents[0]);
    expect(savedEvent).toEqual({
      id: savedEvent.id,
      lotId: savedLot.id,
      lotVersion: 1,
      operationId: outcome.operationId,
      eventType: 'create',
      beforeState: null,
      afterState: toSnapshot(savedLot),
      reason: null,
      note: '買い物帰りに登録',
      revertOfEventId: null,
      revertedAt: null,
      createdAt: nowIso,
    });

    const savedOperations = await db.select().from(operations);
    expect(savedOperations).toEqual([
      {
        id: outcome.operationId,
        kind: 'create_stock',
        source: 'web',
        idempotencyKey: 'idem-create-single',
        summary: '牛乳を登録',
        requestHash: expect.stringMatching(/^[0-9a-f]{64}$/),
        createdAt: nowIso,
        revertedAt: null,
        revertOfOperationId: null,
      },
    ]);
  });

  it('複数件のロットを1つのOperationとして一括登録できる', async () => {
    const { db } = setupDb();

    const outcome = await createStock(
      {
        db,
        clock: getFixedClock(now),
        source: 'mcp',
        idempotencyKey: 'idem-create-multi',
      },
      { items: [milkItem, eggItem], note: '初期在庫をまとめて登録' },
    );

    expect(outcome.status).toBe('executed');

    const savedLots = await db.select().from(stockLots);
    expect(savedLots).toHaveLength(2);
    const [firstLot, secondLot] = savedLots;
    expect(firstLot!.id).not.toBe(secondLot!.id);

    const savedEvents = await db.select().from(stockEvents);
    expect(savedEvents).toHaveLength(2);
    expect(savedEvents.map((e) => e.operationId)).toEqual([
      outcome.operationId,
      outcome.operationId,
    ]);
    expect(new Set(savedEvents.map((e) => e.lotId))).toEqual(
      new Set([firstLot!.id, secondLot!.id]),
    );

    const savedOperations = await db.select().from(operations);
    expect(savedOperations).toHaveLength(1);
    expect(savedOperations[0]?.summary).toBe('牛乳・卵を登録');
  });

  it('同じidempotencyKeyと同一コマンド（note省略とnote=null含む）の再実行ではreplayedを返し二重登録しない', async () => {
    const { db } = setupDb();
    const ctx = {
      db,
      clock: getFixedClock(now),
      source: 'mcp' as const,
      idempotencyKey: 'idem-create-replay',
    };

    const first = await createStock(ctx, { items: [milkItem, eggItem] });
    expect(first.status).toBe('executed');

    const second = await createStock(ctx, { items: [milkItem, eggItem], note: null });
    expect(second).toEqual({
      status: 'replayed',
      operationId: first.operationId,
    });

    expect(await db.select().from(stockLots)).toHaveLength(2);
    expect(await db.select().from(stockEvents)).toHaveLength(2);
    expect(await db.select().from(operations)).toHaveLength(1);
  });

  it.each([
    { label: '数量が異なる', items: [{ ...milkItem, quantityText: '2本' }] as const },
    { label: '件数が異なる', items: [milkItem, eggItem] as const },
    { label: '順番が異なる', items: [eggItem, milkItem] as const },
  ])(
    '同じidempotencyKeyでコマンド内容が異なる場合（$label）はIdempotencyConflictErrorを投げる',
    async ({ items }) => {
      const { db } = setupDb();
      const ctx = {
        db,
        clock: getFixedClock(now),
        source: 'web' as const,
        idempotencyKey: 'idem-create-conflict',
      };

      await createStock(ctx, { items: [milkItem] });

      await expect(createStock(ctx, { items })).rejects.toThrow(IdempotencyConflictError);
      expect(await db.select().from(stockLots)).toHaveLength(1);
    },
  );

  it('itemsが空配列の場合はDBに書き込まずEmptyStockCommandItemsErrorを投げる', async () => {
    const { db } = setupDb();

    await expect(
      createStock(
        {
          db,
          clock: getFixedClock(now),
          source: 'web',
          idempotencyKey: 'idem-create-empty',
        },
        { items: [] as unknown as NonEmptyArray<CreateStockItem> },
      ),
    ).rejects.toThrow(EmptyStockCommandItemsError);

    expect(await db.select().from(operations)).toHaveLength(0);
    expect(await db.select().from(stockLots)).toHaveLength(0);
  });

  it('複数件のうち1件でも不変条件に違反する場合は1件も保存しない', async () => {
    const { db } = setupDb();

    await expect(
      createStock(
        {
          db,
          clock: getFixedClock(now),
          source: 'web',
          idempotencyKey: 'idem-create-partial-invalid',
        },
        {
          items: [
            milkItem,
            {
              ...eggItem,
              expiresOn: null,
              expiryType: null,
              expirySource: 'user_input',
            },
          ],
        },
      ),
    ).rejects.toThrow(InvariantViolationError);

    expect(await db.select().from(operations)).toHaveLength(0);
    expect(await db.select().from(stockLots)).toHaveLength(0);
    expect(await db.select().from(stockEvents)).toHaveLength(0);
  });
});
