import { getFixedClock, parseInstant } from '@lib/clock';
import { operations, stockEvents } from '@schema';
import { afterEach, describe, expect, it } from 'vitest';
import { eq } from 'void/db';
import type { TestDb } from '../../../infrastructure/db.test-helpers';
import { OperationNotFoundError, OperationNotRevertibleError } from '../../operations/runner';
import { OperationIdSchema } from '../../operations/snapshot';
import { findStockEventsByOperationId, getLotById } from '../queries';
import { consumeStock } from './consume-stock';
import { createStock } from './create-stock';
import { createStockTestDb } from './test-helpers';
import { undoStockOperation } from './undo-stock-operation';

const testDbs: TestDb[] = [];
afterEach(() => {
  for (const db of testDbs.splice(0)) db.close();
});

const baseEggItem = Object.freeze({
  foodName: '卵',
  category: 'dairy_egg' as const,
  location: 'fridge' as const,
  status: 'full' as const,
  quantityText: '10個',
  expiresOn: null,
  expiryType: null,
  expirySource: 'estimated' as const,
  purchaseItemId: null,
  memo: null,
});

const setup = async () => {
  const testDb = createStockTestDb();
  testDbs.push(testDb);
  const ctx = {
    db: testDb.db,
    clock: getFixedClock(parseInstant('2026-12-17T00:00:00Z')),
    source: 'web' as const,
    idempotencyKey: 'create',
  };
  const created = await createStock(ctx, {
    items: [baseEggItem],
  });
  const [event] = await findStockEventsByOperationId(ctx.db, created.operationId);
  return { ctx, created, lotId: event.lotId };
};

describe('undoStockOperation', () => {
  it('作成を取り消すとvoidedにし、取り消し履歴を保存する。同じ要求の再送は再実行しない', async () => {
    const { ctx, created, lotId } = await setup();
    const undoCtx = { ...ctx, idempotencyKey: 'undo' };
    const command = { targetOperationId: created.operationId };
    const result = await undoStockOperation(undoCtx, command);
    expect(result.status).toBe('executed');
    expect(await getLotById(ctx.db, lotId)).toMatchObject({ status: 'voided', version: 2 });
    const [event] = await findStockEventsByOperationId(ctx.db, result.operationId);
    expect(event).toMatchObject({
      eventType: 'revert',
      beforeState: { status: 'full' },
      afterState: { status: 'voided' },
    });
    const [original] = await findStockEventsByOperationId(ctx.db, created.operationId);
    expect(original.revertedAt).not.toBeNull();
    const [operation] = await ctx.db
      .select()
      .from(operations)
      .where(eq(operations.id, created.operationId));
    expect(operation.revertedAt).not.toBeNull();
    expect(await undoStockOperation(undoCtx, command)).toEqual({ ...result, status: 'replayed' });
    await expect(
      undoStockOperation({ ...ctx, idempotencyKey: 'another-undo' }, command),
    ).rejects.toThrow(OperationNotRevertibleError);
  });

  it('消費を取り消すと消費前の残量と状態に戻し、バージョンを進める', async () => {
    const { ctx, lotId } = await setup();
    const consumed = await consumeStock(
      { ...ctx, idempotencyKey: 'consume' },
      {
        items: [{ lotId, status: 'closed' }],
      },
    );
    await undoStockOperation(
      { ...ctx, idempotencyKey: 'undo' },
      { targetOperationId: consumed.operationId },
    );
    expect(await getLotById(ctx.db, lotId)).toMatchObject({
      status: 'full',
      quantityText: '10個',
      version: 3,
      endedAt: null,
    });
  });

  it('複数ロットをまとめて更新した操作も1つのUndoで全ロットを復元する', async () => {
    const testDb = createStockTestDb();
    testDbs.push(testDb);
    const ctx = {
      db: testDb.db,
      clock: getFixedClock(parseInstant('2026-12-17T00:00:00Z')),
      source: 'mcp' as const,
      idempotencyKey: 'create-multi',
    };
    const created = await createStock(ctx, {
      items: [baseEggItem, { ...baseEggItem, foodName: '牛乳', quantityText: '1本' }],
    });
    const createdEvents = await findStockEventsByOperationId(ctx.db, created.operationId);
    const [eggLotId, milkLotId] = createdEvents.map((e) => e.lotId);

    const consumed = await consumeStock(
      { ...ctx, idempotencyKey: 'consume-multi' },
      {
        items: [
          { lotId: eggLotId, status: 'half', quantityText: '5個' },
          { lotId: milkLotId, status: 'closed' },
        ],
      },
    );

    const undone = await undoStockOperation(
      { ...ctx, idempotencyKey: 'undo-multi' },
      { targetOperationId: consumed.operationId, note: '誤操作の取り消し' },
    );

    expect(undone.status).toBe('executed');
    expect(await getLotById(ctx.db, eggLotId)).toMatchObject({
      status: 'full',
      quantityText: '10個',
      version: 3,
    });
    expect(await getLotById(ctx.db, milkLotId)).toMatchObject({
      status: 'full',
      quantityText: '1本',
      version: 3,
      endedAt: null,
    });
    const [undoOp] = await ctx.db
      .select()
      .from(operations)
      .where(eq(operations.id, undone.operationId));
    expect(undoOp?.summary).toBe('卵・牛乳を取り消し');
  });

  it('対象操作の後に変更があれば取り消さず、履歴も追加しない', async () => {
    const { ctx, created, lotId } = await setup();
    await consumeStock(
      { ...ctx, idempotencyKey: 'consume' },
      { items: [{ lotId, status: 'closed' }] },
    );
    await expect(
      undoStockOperation(
        { ...ctx, idempotencyKey: 'undo' },
        { targetOperationId: created.operationId },
      ),
    ).rejects.toThrow('Lot has changed since target event');
    expect(await getLotById(ctx.db, lotId)).toMatchObject({ status: 'closed', version: 2 });
    expect(await ctx.db.select().from(stockEvents)).toHaveLength(2);
  });

  it('存在しない操作IDを指定した場合はOperationNotFoundErrorを投げる', async () => {
    const { ctx } = await setup();
    await expect(
      undoStockOperation(
        { ...ctx, idempotencyKey: 'undo-missing' },
        { targetOperationId: OperationIdSchema.parse('op-does-not-exist') },
      ),
    ).rejects.toThrow(OperationNotFoundError);
  });

  it('undo操作自体を取り消そうとした場合はOperationNotRevertibleErrorを投げる', async () => {
    const { ctx, created } = await setup();
    const undone = await undoStockOperation(
      { ...ctx, idempotencyKey: 'undo-1' },
      { targetOperationId: created.operationId },
    );

    await expect(
      undoStockOperation(
        { ...ctx, idempotencyKey: 'undo-2' },
        { targetOperationId: undone.operationId },
      ),
    ).rejects.toThrow(OperationNotRevertibleError);
  });

  it('在庫単独以外の操作（record_purchase等）は取り消さずOperationNotRevertibleErrorを投げる', async () => {
    const { ctx, created, lotId } = await setup();
    await ctx.db
      .update(operations)
      .set({ kind: 'record_purchase' })
      .where(eq(operations.id, created.operationId));

    await expect(
      undoStockOperation(
        { ...ctx, idempotencyKey: 'undo-purchase' },
        { targetOperationId: created.operationId },
      ),
    ).rejects.toThrow(OperationNotRevertibleError);

    expect(await getLotById(ctx.db, lotId)).toMatchObject({ status: 'full', version: 1 });
    const [op] = await ctx.db
      .select()
      .from(operations)
      .where(eq(operations.id, created.operationId));
    expect(op?.revertedAt).toBeNull();
  });
});
