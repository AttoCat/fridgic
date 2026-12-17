import { getFixedClock, parseCalendarDate, parseInstant } from '@lib/clock';
import { operations, stockEvents, stockLots } from '@schema';
import { afterEach, describe, expect, it } from 'vitest';
import { eq } from 'void/db';
import type { TestDb } from '../../../infrastructure/db.test-helpers';
import { IdempotencyConflictError } from '../../operations/runner';
import { StockLotNotFoundError, type ActiveStockLot } from '../domain';
import { StockEventSchema } from '../events';
import { findStockEventsByOperationId, getLotById } from '../queries';
import { fromSnapshot, StockLotIdSchema, StockLotSnapshot, toSnapshot } from '../snapshot';
import { InvalidTransitionError } from '../transition';
import { adjustStock, type AdjustStockItem } from './adjust-stock';
import { consumeStock } from './consume-stock';
import { createStock } from './create-stock';
import {
  DuplicateStockLotTargetError,
  EmptyStockCommandItemsError,
  type NonEmptyArray,
} from './shared';
import { createStockTestDb } from './test-helpers';
import { undoStockOperation } from './undo-stock-operation';

const createdAt = parseInstant('2026-12-09T08:00:00Z');
const consumedAt = parseInstant('2026-12-10T09:00:00Z');
const adjustedAt = parseInstant('2026-12-10T10:30:00Z');
const adjustedAtIso = adjustedAt.toString();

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
          foodName: '牛乳',
          category: 'dairy_egg',
          location: 'fridge',
          status: 'half',
          quantityText: '500ml',
          expiresOn: parseCalendarDate('2026-12-15'),
          expiryType: 'use_by',
          expirySource: 'user_input',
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
  const eggs = lots.find((lot) => lot.foodName === '卵');
  const milk = lots.find((lot) => lot.foodName === '牛乳');
  if (
    !eggs ||
    !milk ||
    eggs.status === 'closed' ||
    eggs.status === 'voided' ||
    milk.status === 'closed' ||
    milk.status === 'voided'
  ) {
    throw new Error('Failed to load seeded active lots');
  }
  return [eggs, milk];
};

describe('adjustStock', () => {
  it('1ロットの残量補正でロット更新・adjustイベント・Operationを保存する', async () => {
    const { db } = setupDb();
    const [eggs] = await seedTestLots(db);

    const outcome = await adjustStock(
      {
        db,
        clock: getFixedClock(adjustedAt),
        source: 'web',
        idempotencyKey: 'idem-adjust-single',
      },
      {
        items: [
          {
            lotId: eggs.id,
            status: 'full',
            quantityText: '6個',
            reason: 'count_error',
          },
        ],
        note: '冷蔵庫の奥にも残っていた',
      },
    );

    expect(outcome.status).toBe('executed');

    const savedLot = await getLotById(db, eggs.id);
    expect(savedLot.status).toBe('full');
    expect(savedLot.quantityText).toBe('6個');
    expect(savedLot.version).toBe(2);
    expect(savedLot.endedAt).toBeNull();
    expect(savedLot.updatedAt.equals(adjustedAt)).toBe(true);

    const adjustEvents = await findStockEventsByOperationId(db, outcome.operationId);
    expect(adjustEvents).toHaveLength(1);
    expect(StockEventSchema.parse(adjustEvents[0])).toEqual({
      id: adjustEvents[0]!.id,
      lotId: eggs.id,
      lotVersion: 2,
      operationId: outcome.operationId,
      eventType: 'adjust',
      beforeState: toSnapshot(eggs),
      afterState: toSnapshot(savedLot),
      reason: 'count_error',
      note: '冷蔵庫の奥にも残っていた',
      revertOfEventId: null,
      revertedAt: null,
      createdAt: adjustedAtIso,
    });

    const [adjustOp] = await db
      .select()
      .from(operations)
      .where(eq(operations.id, outcome.operationId));
    expect(adjustOp).toEqual({
      id: outcome.operationId,
      kind: 'adjust_stock',
      source: 'web',
      idempotencyKey: 'idem-adjust-single',
      summary: '卵を補正',
      requestHash: expect.stringMatching(/^[0-9a-f]{64}$/),
      createdAt: adjustedAtIso,
      revertedAt: null,
      revertOfOperationId: null,
    });
  });

  it('複数ロットをそれぞれの理由で1つのOperationとして補正できる', async () => {
    const { db } = setupDb();
    const [eggs, milk] = await seedTestLots(db);

    const outcome = await adjustStock(
      {
        db,
        clock: getFixedClock(adjustedAt),
        source: 'mcp',
        idempotencyKey: 'idem-adjust-multi',
      },
      {
        items: [
          { lotId: eggs.id, status: 'closed', reason: 'reconciliation' },
          { lotId: milk.id, status: 'low', quantityText: '150ml', reason: 'forgot_to_record' },
        ],
        note: '週末の棚卸し',
      },
    );

    expect(outcome.status).toBe('executed');

    const savedEggs = await getLotById(db, eggs.id);
    expect(savedEggs.status).toBe('closed');
    expect(savedEggs.quantityText).toBe('0');
    expect(savedEggs.endedAt?.equals(adjustedAt)).toBe(true);
    expect(savedEggs.version).toBe(2);

    const savedMilk = await getLotById(db, milk.id);
    expect(savedMilk.status).toBe('low');
    expect(savedMilk.quantityText).toBe('150ml');
    expect(savedMilk.endedAt).toBeNull();
    expect(savedMilk.version).toBe(2);

    const events = await findStockEventsByOperationId(db, outcome.operationId);
    expect(events).toHaveLength(2);
    expect(events.find((e) => e.lotId === eggs.id)?.reason).toBe('reconciliation');
    expect(events.find((e) => e.lotId === milk.id)?.reason).toBe('forgot_to_record');

    const [op] = await db.select().from(operations).where(eq(operations.id, outcome.operationId));
    expect(op?.summary).toBe('卵・牛乳を補正');
  });

  it('closed済みロットをadjustで再開でき、さらにUndoでclosedに戻せる', async () => {
    const { db } = setupDb();
    const [eggs] = await seedTestLots(db);

    await consumeStock(
      {
        db,
        clock: getFixedClock(consumedAt),
        source: 'web',
        idempotencyKey: 'idem-close-eggs',
      },
      { items: [{ lotId: eggs.id, status: 'closed' }] },
    );

    const reopened = await adjustStock(
      {
        db,
        clock: getFixedClock(adjustedAt),
        source: 'web',
        idempotencyKey: 'idem-reopen-eggs',
      },
      {
        items: [
          {
            lotId: eggs.id,
            status: 'low',
            quantityText: '1個',
            reason: 'consumption_mistake',
          },
        ],
      },
    );

    expect(reopened.status).toBe('executed');
    const reopenedLot = await getLotById(db, eggs.id);
    expect(reopenedLot).toMatchObject({
      status: 'low',
      quantityText: '1個',
      endedAt: null,
      version: 3,
    });

    const undoneAt = parseInstant('2026-12-10T11:00:00Z');
    await undoStockOperation(
      {
        db,
        clock: getFixedClock(undoneAt),
        source: 'web',
        idempotencyKey: 'idem-undo-reopen',
      },
      { targetOperationId: reopened.operationId },
    );

    const revertedLot = await getLotById(db, eggs.id);
    expect(revertedLot.status).toBe('closed');
    expect(revertedLot.quantityText).toBe('0');
    expect(revertedLot.endedAt?.equals(consumedAt)).toBe(true);
    expect(revertedLot.version).toBe(4);
  });

  it('同じidempotencyKeyと同一コマンド（note省略とnote=null含む）の再実行ではreplayedを返す', async () => {
    const { db } = setupDb();
    const [eggs] = await seedTestLots(db);
    const ctx = {
      db,
      clock: getFixedClock(adjustedAt),
      source: 'web' as const,
      idempotencyKey: 'idem-adjust-replay',
    };

    const first = await adjustStock(ctx, {
      items: [{ lotId: eggs.id, status: 'closed', reason: 'reconciliation' }],
    });
    expect(first.status).toBe('executed');

    // すでに closed だが同一キーのリプレイなので遷移エラーにならず replayed を返す
    const second = await adjustStock(ctx, {
      items: [{ lotId: eggs.id, status: 'closed', reason: 'reconciliation' }],
      note: null,
    });
    expect(second).toEqual({
      status: 'replayed',
      operationId: first.operationId,
    });
    expect((await getLotById(db, eggs.id)).version).toBe(2);
  });

  it('同じidempotencyKeyでreasonや数量が異なる場合はIdempotencyConflictErrorを投げる', async () => {
    const { db } = setupDb();
    const [, milk] = await seedTestLots(db);
    const ctx = {
      db,
      clock: getFixedClock(adjustedAt),
      source: 'web' as const,
      idempotencyKey: 'idem-adjust-conflict',
    };

    await adjustStock(ctx, {
      items: [{ lotId: milk.id, status: 'low', quantityText: '200ml', reason: 'count_error' }],
    });

    await expect(
      adjustStock(ctx, {
        items: [
          { lotId: milk.id, status: 'low', quantityText: '200ml', reason: 'forgot_to_record' },
        ],
      }),
    ).rejects.toThrow(IdempotencyConflictError);
  });

  it('存在しないロットIDが含まれる場合はStockLotNotFoundErrorを投げ、他のロットも更新しない', async () => {
    const { db } = setupDb();
    const [eggs] = await seedTestLots(db);

    await expect(
      adjustStock(
        {
          db,
          clock: getFixedClock(adjustedAt),
          source: 'mcp',
          idempotencyKey: 'idem-adjust-missing',
        },
        {
          items: [
            { lotId: eggs.id, status: 'closed', reason: 'reconciliation' },
            {
              lotId: StockLotIdSchema.parse('missing-lot'),
              status: 'closed',
              reason: 'reconciliation',
            },
          ],
        },
      ),
    ).rejects.toThrow(StockLotNotFoundError);

    expect(await getLotById(db, eggs.id)).toMatchObject({ status: 'low', version: 1 });
  });

  it('許可されない遷移（closed→closed）が含まれる場合はInvalidTransitionErrorを投げ、他のロットも更新しない', async () => {
    const { db } = setupDb();
    const [eggs, milk] = await seedTestLots(db);

    await consumeStock(
      {
        db,
        clock: getFixedClock(consumedAt),
        source: 'web',
        idempotencyKey: 'idem-close-first',
      },
      { items: [{ lotId: eggs.id, status: 'closed' }] },
    );

    await expect(
      adjustStock(
        {
          db,
          clock: getFixedClock(adjustedAt),
          source: 'mcp',
          idempotencyKey: 'idem-adjust-invalid-transition',
        },
        {
          items: [
            { lotId: milk.id, status: 'low', quantityText: '100ml', reason: 'count_error' },
            { lotId: eggs.id, status: 'closed', reason: 'reconciliation' },
          ],
        },
      ),
    ).rejects.toThrow(InvalidTransitionError);

    expect(await getLotById(db, milk.id)).toMatchObject({ status: 'half', version: 1 });
  });

  it('同一コマンド内に同じlotIdが重複している場合はDuplicateStockLotTargetErrorを投げる', async () => {
    const { db } = setupDb();
    const [eggs] = await seedTestLots(db);

    await expect(
      adjustStock(
        {
          db,
          clock: getFixedClock(adjustedAt),
          source: 'mcp',
          idempotencyKey: 'idem-adjust-dup',
        },
        {
          items: [
            { lotId: eggs.id, status: 'half', quantityText: '4個', reason: 'count_error' },
            { lotId: eggs.id, status: 'closed', reason: 'reconciliation' },
          ],
        },
      ),
    ).rejects.toThrow(DuplicateStockLotTargetError);

    expect((await getLotById(db, eggs.id)).version).toBe(1);
  });

  it('itemsが空配列の場合はEmptyStockCommandItemsErrorを投げる', async () => {
    const { db } = setupDb();

    await expect(
      adjustStock(
        {
          db,
          clock: getFixedClock(adjustedAt),
          source: 'web',
          idempotencyKey: 'idem-adjust-empty',
        },
        { items: [] as unknown as NonEmptyArray<AdjustStockItem> },
      ),
    ).rejects.toThrow(EmptyStockCommandItemsError);
  });

  it('読み取り後に別リクエストで対象ロットのversionが進んだ場合、バッチ全体をロールバックする', async () => {
    const { db } = setupDb();
    const [eggs, milk] = await seedTestLots(db);

    await db.insert(stockEvents).values({
      id: 'evt-concurrent',
      lotId: milk.id,
      lotVersion: 2,
      operationId: 'op-concurrent',
      eventType: 'adjust',
      beforeState: toSnapshot(milk),
      afterState: { ...toSnapshot(milk), version: 2, quantityText: '400ml' },
      reason: 'count_error',
      note: null,
      revertOfEventId: null,
      revertedAt: null,
      createdAt: adjustedAtIso,
    });

    await expect(
      adjustStock(
        {
          db,
          clock: getFixedClock(adjustedAt),
          source: 'mcp',
          idempotencyKey: 'idem-adjust-version-race',
        },
        {
          items: [
            { lotId: eggs.id, status: 'closed', reason: 'reconciliation' },
            { lotId: milk.id, status: 'low', quantityText: '100ml', reason: 'count_error' },
          ],
        },
      ),
    ).rejects.toThrow();

    expect(await getLotById(db, eggs.id)).toMatchObject({ status: 'low', version: 1 });
    const savedOps = await db.select().from(operations);
    expect(savedOps.find((op) => op.idempotencyKey === 'idem-adjust-version-race')).toBeUndefined();
  });
});
