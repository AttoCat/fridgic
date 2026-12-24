import { getFixedClock, parseCalendarDate, parseInstant } from '@lib/clock';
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
import { editLot } from './edit-lot';
import { createStockTestDb } from './test-helpers';
import { undoStockOperation } from './undo-stock-operation';
import { voidLot } from './void-lot';

const createdAt = parseInstant('2026-12-09T08:00:00Z');
const editedAt = parseInstant('2026-12-10T10:30:00Z');
const editedAtIso = editedAt.toString();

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
      idempotencyKey: 'seed-edit-lot',
    },
    {
      items: [
        {
          foodName: 'りんご',
          category: 'vegetable',
          location: 'fridge',
          status: 'full',
          quantityText: '3個',
          expiresOn: parseCalendarDate('2026-12-16'),
          expiryType: 'best_before',
          expirySource: 'user_input',
          purchaseItemId: null,
          memo: '特売品',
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

describe('editLot', () => {
  it('メタデータの部分更新でロット更新・editイベント・Operationを保存する', async () => {
    const { db } = setupDb();
    const lot = await seedLot(db);
    const nextExpiry = parseCalendarDate('2026-12-20');

    const outcome = await editLot(
      {
        db,
        clock: getFixedClock(editedAt),
        source: 'web',
        idempotencyKey: 'idem-edit-single',
      },
      {
        lotId: lot.id,
        patch: {
          foodName: '王林りんご',
          expiresOn: nextExpiry,
          memo: null,
        },
        note: '品種を追記',
      },
    );

    expect(outcome.status).toBe('executed');

    const savedLot = await getLotById(db, lot.id);
    expect(savedLot.foodName).toBe('王林りんご');
    expect(savedLot.category).toBe('vegetable');
    expect(savedLot.expiresOn?.equals(nextExpiry)).toBe(true);
    expect(savedLot.memo).toBeNull();
    expect(savedLot.version).toBe(2);
    expect(savedLot.updatedAt.equals(editedAt)).toBe(true);

    const events = await findStockEventsByOperationId(db, outcome.operationId);
    expect(events).toHaveLength(1);
    expect(StockEventSchema.parse(events[0])).toEqual({
      id: events[0]!.id,
      lotId: lot.id,
      lotVersion: 2,
      operationId: outcome.operationId,
      eventType: 'edit',
      beforeState: toSnapshot(lot),
      afterState: toSnapshot(savedLot),
      reason: null,
      note: '品種を追記',
      revertOfEventId: null,
      revertedAt: null,
      createdAt: editedAtIso,
    });

    const [op] = await db.select().from(operations).where(eq(operations.id, outcome.operationId));
    expect(op).toEqual({
      id: outcome.operationId,
      kind: 'edit_lot',
      source: 'web',
      idempotencyKey: 'idem-edit-single',
      summary: '王林りんごを更新',
      requestHash: expect.stringMatching(/^[0-9a-f]{64}$/),
      createdAt: editedAtIso,
      revertedAt: null,
      revertOfOperationId: null,
    });
  });

  it('closed済みロットも編集でき、Undoで元のメタデータに戻せる', async () => {
    const { db } = setupDb();
    const lot = await seedLot(db);
    const closedAt = parseInstant('2026-12-10T09:00:00Z');

    await consumeStock(
      {
        db,
        clock: getFixedClock(closedAt),
        source: 'web',
        idempotencyKey: 'idem-close-for-edit',
      },
      { items: [{ lotId: lot.id, status: 'closed' }] },
    );

    const edited = await editLot(
      {
        db,
        clock: getFixedClock(editedAt),
        source: 'mcp',
        idempotencyKey: 'idem-edit-closed',
      },
      { lotId: lot.id, patch: { foodName: 'ふじりんご', memo: '食べきった' } },
    );

    expect(await getLotById(db, lot.id)).toMatchObject({
      foodName: 'ふじりんご',
      memo: '食べきった',
      status: 'closed',
      version: 3,
    });

    await undoStockOperation(
      {
        db,
        clock: getFixedClock(parseInstant('2026-12-10T11:00:00Z')),
        source: 'mcp',
        idempotencyKey: 'idem-undo-edit-closed',
      },
      { targetOperationId: edited.operationId },
    );

    expect(await getLotById(db, lot.id)).toMatchObject({
      foodName: 'りんご',
      memo: '特売品',
      status: 'closed',
      version: 4,
    });
  });

  it('同じidempotencyKeyと同一コマンド（undefined省略・note省略含む）の再実行はreplayedを返す', async () => {
    const { db } = setupDb();
    const lot = await seedLot(db);
    const ctx = {
      db,
      clock: getFixedClock(editedAt),
      source: 'web' as const,
      idempotencyKey: 'idem-edit-replay',
    };

    const first = await editLot(ctx, {
      lotId: lot.id,
      patch: { foodName: '青りんご' },
    });
    const second = await editLot(ctx, {
      lotId: lot.id,
      patch: { foodName: '青りんご', memo: undefined },
      note: null,
    });

    expect(second).toEqual({ status: 'replayed', operationId: first.operationId });
    expect((await getLotById(db, lot.id)).version).toBe(2);
  });

  it('同じidempotencyKeyでpatch・lotId・noteのいずれかが異なる場合はIdempotencyConflictErrorを投げる', async () => {
    const { db } = setupDb();
    const lot = await seedLot(db);
    const ctx = {
      db,
      clock: getFixedClock(editedAt),
      source: 'web' as const,
      idempotencyKey: 'idem-edit-conflict',
    };

    await editLot(ctx, { lotId: lot.id, patch: { foodName: '青りんご' }, note: 'メモ1' });

    await expect(
      editLot(ctx, { lotId: lot.id, patch: { foodName: '赤りんご' }, note: 'メモ1' }),
    ).rejects.toThrow(IdempotencyConflictError);
    await expect(
      editLot(ctx, {
        lotId: StockLotIdSchema.parse('other-lot'),
        patch: { foodName: '青りんご' },
        note: 'メモ1',
      }),
    ).rejects.toThrow(IdempotencyConflictError);
    await expect(
      editLot(ctx, { lotId: lot.id, patch: { foodName: '青りんご' }, note: 'メモ2' }),
    ).rejects.toThrow(IdempotencyConflictError);
  });

  it('存在しないロットIDはStockLotNotFoundErrorを投げる', async () => {
    const { db } = setupDb();

    await expect(
      editLot(
        {
          db,
          clock: getFixedClock(editedAt),
          source: 'web',
          idempotencyKey: 'idem-edit-missing',
        },
        { lotId: StockLotIdSchema.parse('missing-lot'), patch: { foodName: '別名' } },
      ),
    ).rejects.toThrow(Lot.StockLotNotFoundError);
  });

  it('voidedロットはInvalidTransitionError、空パッチはInvariantViolationErrorを投げる', async () => {
    const { db } = setupDb();
    const lot = await seedLot(db);

    await expect(
      editLot(
        {
          db,
          clock: getFixedClock(editedAt),
          source: 'web',
          idempotencyKey: 'idem-edit-empty-patch',
        },
        { lotId: lot.id, patch: {} },
      ),
    ).rejects.toThrow(Lot.InvariantViolationError);

    await voidLot(
      {
        db,
        clock: getFixedClock(editedAt),
        source: 'web',
        idempotencyKey: 'idem-void-before-edit',
      },
      { lotId: lot.id },
    );

    await expect(
      editLot(
        {
          db,
          clock: getFixedClock(editedAt),
          source: 'web',
          idempotencyKey: 'idem-edit-voided',
        },
        { lotId: lot.id, patch: { foodName: '変更不可' } },
      ),
    ).rejects.toThrow(InvalidTransitionError);
  });

  it('読み取り後に別リクエストでversionが進んだ場合はロールバックする', async () => {
    const { db } = setupDb();
    const lot = await seedLot(db);

    await db.insert(stockEvents).values({
      id: 'evt-concurrent-edit',
      lotId: lot.id,
      lotVersion: 2,
      operationId: 'op-concurrent',
      eventType: 'edit',
      beforeState: toSnapshot(lot),
      afterState: { ...toSnapshot(lot), version: 2, foodName: '先行変更' },
      reason: null,
      note: null,
      revertOfEventId: null,
      revertedAt: null,
      createdAt: editedAtIso,
    });

    await expect(
      editLot(
        {
          db,
          clock: getFixedClock(editedAt),
          source: 'web',
          idempotencyKey: 'idem-edit-race',
        },
        { lotId: lot.id, patch: { foodName: '後続変更' } },
      ),
    ).rejects.toThrow();

    expect(await getLotById(db, lot.id)).toMatchObject({ foodName: 'りんご', version: 1 });
    const savedOps = await db.select().from(operations);
    expect(savedOps.find((op) => op.idempotencyKey === 'idem-edit-race')).toBeUndefined();
  });
});
