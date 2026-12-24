import { getFixedClock, parseCalendarDate, parseInstant } from '@lib/clock';
import { operations, stockEvents, stockLots } from '@schema';
import { afterEach, describe, expect, it } from 'vitest';
import { eq } from 'void/db';
import type { TestDb } from '../../../infrastructure/db.test-helpers';
import { IdempotencyConflictError } from '../../operations/runner';
import * as Lot from '../domain';
import { findStockEventsByOperationId, getLotById } from '../queries';
import { fromSnapshot, StockLotIdSchema, StockLotSnapshot, toSnapshot } from '../snapshot';
import { InvalidTransitionError } from '../transition';
import { consumeStock } from './consume-stock';
import { createStock } from './create-stock';
import { EmptyStockCommandItemsError, type NonEmptyArray } from './shared';
import { splitLot, type SplitLotChildItem } from './split-lot';
import { createStockTestDb } from './test-helpers';
import { undoStockOperation } from './undo-stock-operation';

const createdAt = parseInstant('2026-12-09T08:00:00Z');
const splitAt = parseInstant('2026-12-10T10:00:00Z');
const splitAtIso = splitAt.toString();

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
      idempotencyKey: 'seed-split-lot',
    },
    {
      items: [
        {
          foodName: '豚こま肉',
          category: 'meat_fish',
          location: 'fridge',
          status: 'full',
          quantityText: '600g',
          expiresOn: parseCalendarDate('2026-12-12'),
          expiryType: 'use_by',
          expirySource: 'user_input',
          purchaseItemId: 'pi-1',
          memo: '大容量パック',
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

const frozenChild: SplitLotChildItem = Object.freeze({
  status: 'full',
  quantityText: '200g',
  location: 'freezer',
  expiresOn: parseCalendarDate('2027-01-10'),
  expiryType: 'best_before',
  expirySource: 'estimated',
});

describe('splitLot', () => {
  it('元ロット更新と複数子ロット作成を1つのOperationで原子的に保存する', async () => {
    const { db } = setupDb();
    const lot = await seedLot(db);

    const outcome = await splitLot(
      {
        db,
        clock: getFixedClock(splitAt),
        source: 'mcp',
        idempotencyKey: 'idem-split-multi',
      },
      {
        lotId: lot.id,
        source: { status: 'low', quantityText: '200g' },
        children: [frozenChild, { ...frozenChild, quantityText: '200g(下味付き)' }],
        note: '2食分を冷凍へ小分け',
      },
    );

    expect(outcome.status).toBe('executed');

    const savedSource = await getLotById(db, lot.id);
    expect(savedSource).toMatchObject({
      status: 'low',
      quantityText: '200g',
      version: 2,
      endedAt: null,
    });

    const events = await findStockEventsByOperationId(db, outcome.operationId);
    expect(events).toHaveLength(3);
    const splitEvent = events.find((e) => e.eventType === 'split');
    const createEvents = events.filter((e) => e.eventType === 'create');
    expect(splitEvent?.lotId).toBe(lot.id);
    expect(splitEvent?.note).toBe('2食分を冷凍へ小分け');
    expect(createEvents).toHaveLength(2);

    const childLots = await Promise.all(createEvents.map((e) => getLotById(db, e.lotId)));
    expect(childLots[0]!.id).not.toBe(childLots[1]!.id);
    for (const child of childLots) {
      expect(child).toMatchObject({
        foodName: '豚こま肉',
        category: 'meat_fish',
        location: 'freezer',
        status: 'full',
        purchaseItemId: 'pi-1',
        memo: '大容量パック',
        version: 1,
      });
    }

    const [op] = await db.select().from(operations).where(eq(operations.id, outcome.operationId));
    expect(op).toEqual({
      id: outcome.operationId,
      kind: 'split_lot',
      source: 'mcp',
      idempotencyKey: 'idem-split-multi',
      summary: '豚こま肉を分割',
      requestHash: expect.stringMatching(/^[0-9a-f]{64}$/),
      createdAt: splitAtIso,
      revertedAt: null,
      revertOfOperationId: null,
    });
  });

  it('全量分割で元ロットをclosedにし、Undoすると元ロット復元＋全子ロットvoidedが1操作で戻る', async () => {
    const { db } = setupDb();
    const lot = await seedLot(db);

    const splitOp = await splitLot(
      {
        db,
        clock: getFixedClock(splitAt),
        source: 'web',
        idempotencyKey: 'idem-split-full',
      },
      {
        lotId: lot.id,
        source: { status: 'closed' },
        children: [frozenChild, { ...frozenChild, quantityText: '400g' }],
      },
    );

    const closedSource = await getLotById(db, lot.id);
    expect(closedSource.status).toBe('closed');
    expect(closedSource.quantityText).toBe('0');
    expect(closedSource.endedAt?.equals(splitAt)).toBe(true);

    const splitEvents = await findStockEventsByOperationId(db, splitOp.operationId);
    const childIds = splitEvents.filter((e) => e.eventType === 'create').map((e) => e.lotId);
    expect(childIds).toHaveLength(2);

    const undoAt = parseInstant('2026-12-10T11:00:00Z');
    const undone = await undoStockOperation(
      {
        db,
        clock: getFixedClock(undoAt),
        source: 'web',
        idempotencyKey: 'idem-undo-split',
      },
      { targetOperationId: splitOp.operationId },
    );

    expect(undone.status).toBe('executed');
    const restoredSource = await getLotById(db, lot.id);
    expect(restoredSource).toMatchObject({
      status: 'full',
      quantityText: '600g',
      endedAt: null,
      version: 3,
    });
    for (const childId of childIds) {
      expect(await getLotById(db, childId)).toMatchObject({
        status: 'voided',
        version: 2,
      });
    }
  });

  it('分割後に子ロットの1つでも後続変更があれば、分割のUndoは元ロットも子ロットも一切戻さない', async () => {
    const { db } = setupDb();
    const lot = await seedLot(db);

    const splitOp = await splitLot(
      {
        db,
        clock: getFixedClock(splitAt),
        source: 'web',
        idempotencyKey: 'idem-split-for-conflict-undo',
      },
      {
        lotId: lot.id,
        source: { status: 'half', quantityText: '200g' },
        children: [frozenChild, { ...frozenChild, quantityText: '200g(予備)' }],
      },
    );

    const splitEvents = await findStockEventsByOperationId(db, splitOp.operationId);
    const [child1Id, child2Id] = splitEvents
      .filter((e) => e.eventType === 'create')
      .map((e) => e.lotId);

    await consumeStock(
      {
        db,
        clock: getFixedClock(parseInstant('2026-12-10T10:30:00Z')),
        source: 'web',
        idempotencyKey: 'idem-consume-child1',
      },
      { items: [{ lotId: child1Id!, status: 'closed' }] },
    );

    await expect(
      undoStockOperation(
        {
          db,
          clock: getFixedClock(parseInstant('2026-12-10T11:00:00Z')),
          source: 'web',
          idempotencyKey: 'idem-undo-split-conflict',
        },
        { targetOperationId: splitOp.operationId },
      ),
    ).rejects.toThrow('Lot has changed since target event');

    expect(await getLotById(db, lot.id)).toMatchObject({ status: 'half', version: 2 });
    expect(await getLotById(db, child2Id!)).toMatchObject({ status: 'full', version: 1 });
  });

  it('同じidempotencyKeyと同一コマンドの再実行はreplayedを返し、内容が異なればIdempotencyConflictErrorを投げる', async () => {
    const { db } = setupDb();
    const lot = await seedLot(db);
    const ctx = {
      db,
      clock: getFixedClock(splitAt),
      source: 'web' as const,
      idempotencyKey: 'idem-split-replay',
    };

    const first = await splitLot(ctx, {
      lotId: lot.id,
      source: { status: 'half', quantityText: '400g' },
      children: [frozenChild],
    });
    const second = await splitLot(ctx, {
      lotId: lot.id,
      source: { status: 'half', quantityText: '400g' },
      children: [frozenChild],
      note: null,
    });

    expect(second).toEqual({ status: 'replayed', operationId: first.operationId });
    expect(await db.select().from(stockLots)).toHaveLength(2);

    await expect(
      splitLot(ctx, {
        lotId: lot.id,
        source: { status: 'low', quantityText: '200g' },
        children: [frozenChild],
      }),
    ).rejects.toThrow(IdempotencyConflictError);
  });

  it('空のchildren・存在しないロットID・終了済みロットを拒否する', async () => {
    const { db } = setupDb();
    const lot = await seedLot(db);

    await expect(
      splitLot(
        {
          db,
          clock: getFixedClock(splitAt),
          source: 'web',
          idempotencyKey: 'idem-split-empty',
        },
        {
          lotId: lot.id,
          source: { status: 'closed' },
          children: [] as unknown as NonEmptyArray<SplitLotChildItem>,
        },
      ),
    ).rejects.toThrow(EmptyStockCommandItemsError);

    await expect(
      splitLot(
        {
          db,
          clock: getFixedClock(splitAt),
          source: 'web',
          idempotencyKey: 'idem-split-missing',
        },
        {
          lotId: StockLotIdSchema.parse('missing-lot'),
          source: { status: 'closed' },
          children: [frozenChild],
        },
      ),
    ).rejects.toThrow(Lot.StockLotNotFoundError);

    await consumeStock(
      {
        db,
        clock: getFixedClock(splitAt),
        source: 'web',
        idempotencyKey: 'idem-close-before-split',
      },
      { items: [{ lotId: lot.id, status: 'closed' }] },
    );

    await expect(
      splitLot(
        {
          db,
          clock: getFixedClock(splitAt),
          source: 'web',
          idempotencyKey: 'idem-split-closed',
        },
        {
          lotId: lot.id,
          source: { status: 'closed' },
          children: [frozenChild],
        },
      ),
    ).rejects.toThrow(InvalidTransitionError);
  });

  it('読み取り後に別リクエストで元ロットのversionが進んだ場合は子ロット含め全ロールバックする', async () => {
    const { db } = setupDb();
    const lot = await seedLot(db);

    await db.insert(stockEvents).values({
      id: 'evt-concurrent-split',
      lotId: lot.id,
      lotVersion: 2,
      operationId: 'op-concurrent',
      eventType: 'consume',
      beforeState: toSnapshot(lot),
      afterState: { ...toSnapshot(lot), version: 2, quantityText: '500g' },
      reason: null,
      note: null,
      revertOfEventId: null,
      revertedAt: null,
      createdAt: splitAtIso,
    });

    await expect(
      splitLot(
        {
          db,
          clock: getFixedClock(splitAt),
          source: 'mcp',
          idempotencyKey: 'idem-split-race',
        },
        {
          lotId: lot.id,
          source: { status: 'half', quantityText: '400g' },
          children: [frozenChild],
        },
      ),
    ).rejects.toThrow();

    expect(await db.select().from(stockLots)).toHaveLength(1);
    expect(await getLotById(db, lot.id)).toMatchObject({ status: 'full', version: 1 });
    const savedOps = await db.select().from(operations);
    expect(savedOps.find((op) => op.idempotencyKey === 'idem-split-race')).toBeUndefined();
  });
});
