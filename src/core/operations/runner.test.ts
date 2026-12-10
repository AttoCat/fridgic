import { getFixedClock, parseInstant } from '@lib/clock';
import { operations, stockEvents, stockLots } from '@schema';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTestDb, type TestDb } from '../../infrastructure/db.test-helpers';
import { StockLotIdSchema, type StockLotSnapshot } from '../stock/snapshot';
import { InvariantViolationError } from './domain';
import { IdempotencyConflictError, runOperation } from './runner';
import { OperationIdSchema } from './snapshot';

const now = parseInstant('2026-12-03T15:00:00Z');
const nowIso = now.toString();
const testDbs: TestDb[] = [];

const baseLotSnapshot: StockLotSnapshot = {
  id: StockLotIdSchema.parse('lot-1'),
  foodName: 'りんご',
  category: 'vegetable',
  location: 'fridge',
  status: 'full',
  quantityText: '3個',
  expiresOn: null,
  expiryType: null,
  expirySource: 'user_input',
  purchaseItemId: null,
  memo: null,
  version: 1,
  endedAt: null,
  createdAt: nowIso,
  updatedAt: nowIso,
};

afterEach(() => {
  for (const testDb of testDbs.splice(0)) testDb.close();
});

const setupTestDb = () => {
  const testDb = createTestDb();
  testDbs.push(testDb);
  testDb.connection.exec(`
    CREATE TABLE operations (
      id TEXT PRIMARY KEY NOT NULL,
      kind TEXT NOT NULL,
      source TEXT NOT NULL,
      idempotency_key TEXT NOT NULL,
      summary TEXT NOT NULL,
      request_hash TEXT NOT NULL,
      created_at TEXT NOT NULL,
      reverted_at TEXT,
      revert_of_operation_id TEXT
    );
    CREATE UNIQUE INDEX operations_idempotency_key_unique ON operations (idempotency_key);
    CREATE UNIQUE INDEX operations_revert_of_operation_id_unique ON operations (revert_of_operation_id);

    CREATE TABLE stock_lots (
      id TEXT PRIMARY KEY NOT NULL,
      food_name TEXT NOT NULL,
      category TEXT NOT NULL,
      location TEXT NOT NULL,
      status TEXT NOT NULL,
      quantity_text TEXT NOT NULL,
      expires_on TEXT,
      expiry_type TEXT,
      expiry_source TEXT NOT NULL,
      purchase_item_id TEXT,
      memo TEXT,
      version INTEGER NOT NULL DEFAULT 1,
      ended_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE stock_events (
      id TEXT PRIMARY KEY NOT NULL,
      lot_id TEXT NOT NULL,
      lot_version INTEGER NOT NULL,
      operation_id TEXT NOT NULL,
      event_type TEXT NOT NULL,
      before_state TEXT,
      after_state TEXT NOT NULL,
      reason TEXT,
      note TEXT,
      revert_of_event_id TEXT,
      reverted_at TEXT,
      created_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX stock_events_lot_version_unique ON stock_events (lot_id, lot_version);
    CREATE UNIQUE INDEX stock_events_revert_of_event_id_unique ON stock_events (revert_of_event_id);
  `);
  return testDb;
};

describe('runOperation', () => {
  it('Operation自体とすべてのSQL文を保存する', async () => {
    const { db } = setupTestDb();

    const outcome = await runOperation(
      {
        db,
        clock: getFixedClock(now),
        source: 'web',
        idempotencyKey: 'idem-1',
        requestHash: 'hash-1',
      },
      'create_stock',
      (scope) => ({
        summary: 'りんごを追加',
        statements: [
          db.insert(stockLots).values(baseLotSnapshot),
          db.insert(stockEvents).values({
            id: 'evt-1',
            lotId: baseLotSnapshot.id,
            lotVersion: 1,
            operationId: scope.operationId,
            eventType: 'create',
            beforeState: null,
            afterState: baseLotSnapshot,
            reason: null,
            note: null,
            revertOfEventId: null,
            revertedAt: null,
            createdAt: scope.now.toString(),
          }),
        ],
        result: { lotId: baseLotSnapshot.id },
      }),
    );

    expect(outcome.status).toBe('executed');
    if (outcome.status !== 'executed') throw new Error('Expected executed');
    expect(outcome.result).toEqual({ lotId: 'lot-1' });

    const savedOperations = await db.select().from(operations);
    expect(savedOperations).toEqual([
      {
        id: outcome.operationId,
        kind: 'create_stock',
        source: 'web',
        idempotencyKey: 'idem-1',
        summary: 'りんごを追加',
        requestHash: 'hash-1',
        createdAt: nowIso,
        revertedAt: null,
        revertOfOperationId: null,
      },
    ]);

    const savedLots = await db.select().from(stockLots);
    expect(savedLots).toHaveLength(1);
    expect(savedLots[0]).toMatchObject({
      id: 'lot-1',
      foodName: 'りんご',
      version: 1,
    });

    const savedEvents = await db.select().from(stockEvents);
    expect(savedEvents).toHaveLength(1);
    expect(savedEvents[0]).toMatchObject({
      id: 'evt-1',
      lotId: 'lot-1',
      lotVersion: 1,
      operationId: outcome.operationId,
      eventType: 'create',
    });
  });

  it('途中のSQL文が失敗した場合、すべてロールバックする', async () => {
    const { db } = setupTestDb();

    await expect(
      runOperation(
        {
          db,
          clock: getFixedClock(now),
          source: 'web',
          idempotencyKey: 'idem-rollback',
          requestHash: 'hash-1',
        },
        'create_stock',
        (scope) => ({
          summary: 'ロールバック確認',
          statements: [
            db.insert(stockLots).values(baseLotSnapshot),
            db.insert(stockEvents).values({
              id: 'evt-1',
              lotId: baseLotSnapshot.id,
              lotVersion: 1,
              operationId: scope.operationId,
              eventType: 'create',
              beforeState: null,
              afterState: baseLotSnapshot,
              reason: null,
              note: null,
              revertOfEventId: null,
              revertedAt: null,
              createdAt: scope.now.toString(),
            }),
            // 同一 (lot_id, lot_version) でユニーク制約違反を発生させる
            db.insert(stockEvents).values({
              id: 'evt-2',
              lotId: baseLotSnapshot.id,
              lotVersion: 1,
              operationId: scope.operationId,
              eventType: 'create',
              beforeState: null,
              afterState: baseLotSnapshot,
              reason: null,
              note: null,
              revertOfEventId: null,
              revertedAt: null,
              createdAt: scope.now.toString(),
            }),
          ],
          result: undefined,
        }),
      ),
    ).rejects.toThrow();

    expect(await db.select().from(operations)).toHaveLength(0);
    expect(await db.select().from(stockLots)).toHaveLength(0);
    expect(await db.select().from(stockEvents)).toHaveLength(0);
  });

  it('buildが失敗した場合、SQL文を実行しない', async () => {
    const { db } = setupTestDb();
    const batchSpy = vi.spyOn(db, 'batch');

    await expect(
      runOperation(
        {
          db,
          clock: getFixedClock(now),
          source: 'web',
          idempotencyKey: 'idem-build-error',
          requestHash: 'hash-1',
        },
        'create_stock',
        () => {
          throw new Error('build failed');
        },
      ),
    ).rejects.toThrow('build failed');

    expect(batchSpy).not.toHaveBeenCalled();
    expect(await db.select().from(operations)).toHaveLength(0);
  });

  it('同じidempotencyKeyとrequestHashで再実行するとreplayedを返しbuildを呼ばない', async () => {
    const { db } = setupTestDb();
    const ctx = {
      db,
      clock: getFixedClock(now),
      source: 'web' as const,
      idempotencyKey: 'idem-replay',
      requestHash: 'hash-same',
    };

    const first = await runOperation(ctx, 'create_stock', () => ({
      summary: 'りんごを追加',
      statements: [db.insert(stockLots).values(baseLotSnapshot)],
      result: { lotId: baseLotSnapshot.id },
    }));
    expect(first.status).toBe('executed');

    const secondBuild = vi.fn(() => ({
      summary: '再実行',
      statements: [],
      result: { lotId: 'lot-2' },
    }));
    const second = await runOperation(ctx, 'create_stock', secondBuild);

    expect(second).toEqual({
      status: 'replayed',
      operationId: first.operationId,
    });
    expect(secondBuild).not.toHaveBeenCalled();
    expect(await db.select().from(operations)).toHaveLength(1);
    expect(await db.select().from(stockLots)).toHaveLength(1);
  });

  it('同じidempotencyKeyでrequestHashが異なる場合はIdempotencyConflictErrorを投げる', async () => {
    const { db } = setupTestDb();

    await runOperation(
      {
        db,
        clock: getFixedClock(now),
        source: 'web',
        idempotencyKey: 'idem-conflict',
        requestHash: 'hash-1',
      },
      'create_stock',
      () => ({
        summary: '初回',
        statements: [],
        result: undefined,
      }),
    );

    const secondBuild = vi.fn(() => ({
      summary: '別内容',
      statements: [],
      result: undefined,
    }));

    await expect(
      runOperation(
        {
          db,
          clock: getFixedClock(now),
          source: 'web',
          idempotencyKey: 'idem-conflict',
          requestHash: 'hash-2',
        },
        'create_stock',
        secondBuild,
      ),
    ).rejects.toThrow(IdempotencyConflictError);

    expect(secondBuild).not.toHaveBeenCalled();
  });

  it('事前チェック後にidempotencyKeyが競合した場合、requestHashが一致すればreplayedを返す', async () => {
    const { db } = setupTestDb();
    const racedOperationId = OperationIdSchema.parse('op-raced');

    const outcome = await runOperation(
      {
        db,
        clock: getFixedClock(now),
        source: 'web',
        idempotencyKey: 'idem-race-replay',
        requestHash: 'hash-same',
      },
      'create_stock',
      async () => {
        // 事前チェック通過後〜executeBatch実行前に別リクエストが先行コミットした状況を再現
        await db.insert(operations).values({
          id: racedOperationId,
          kind: 'create_stock',
          source: 'web',
          idempotencyKey: 'idem-race-replay',
          summary: '先行リクエスト',
          requestHash: 'hash-same',
          createdAt: nowIso,
          revertedAt: null,
          revertOfOperationId: null,
        });

        return {
          summary: '後続リクエスト',
          statements: [db.insert(stockLots).values(baseLotSnapshot)],
          result: { lotId: baseLotSnapshot.id },
        };
      },
    );

    expect(outcome).toEqual({
      status: 'replayed',
      operationId: racedOperationId,
    });
    expect(await db.select().from(stockLots)).toHaveLength(0);
  });

  it('事前チェック後に同一のundoリクエストが競合した場合、revert_of_operation_id制約違反でもreplayedを返す', async () => {
    const { db } = setupTestDb();
    const targetOperationId = OperationIdSchema.parse('op-target-race');
    const racedOperationId = OperationIdSchema.parse('op-undo-raced');

    const outcome = await runOperation(
      {
        db,
        clock: getFixedClock(now),
        source: 'mcp',
        idempotencyKey: 'idem-undo-race-replay',
        requestHash: 'hash-undo-same',
        revertOfOperationId: targetOperationId,
      },
      'undo',
      async () => {
        await db.insert(operations).values({
          id: racedOperationId,
          kind: 'undo',
          source: 'mcp',
          idempotencyKey: 'idem-undo-race-replay',
          summary: '先行undoリクエスト',
          requestHash: 'hash-undo-same',
          createdAt: nowIso,
          revertedAt: null,
          revertOfOperationId: targetOperationId,
        });

        return {
          summary: '後続undoリクエスト',
          statements: [db.insert(stockLots).values(baseLotSnapshot)],
          result: { reverted: targetOperationId },
        };
      },
    );

    expect(outcome).toEqual({
      status: 'replayed',
      operationId: racedOperationId,
    });
    expect(await db.select().from(stockLots)).toHaveLength(0);
  });

  it('事前チェック後にidempotencyKeyが競合した場合、requestHashが異なればIdempotencyConflictErrorを投げる', async () => {
    const { db } = setupTestDb();
    const racedOperationId = OperationIdSchema.parse('op-raced-conflict');

    await expect(
      runOperation(
        {
          db,
          clock: getFixedClock(now),
          source: 'web',
          idempotencyKey: 'idem-race-conflict',
          requestHash: 'hash-2',
        },
        'create_stock',
        async () => {
          await db.insert(operations).values({
            id: racedOperationId,
            kind: 'create_stock',
            source: 'web',
            idempotencyKey: 'idem-race-conflict',
            summary: '先行リクエスト',
            requestHash: 'hash-1',
            createdAt: nowIso,
            revertedAt: null,
            revertOfOperationId: null,
          });

          return {
            summary: '後続リクエスト',
            statements: [db.insert(stockLots).values(baseLotSnapshot)],
            result: undefined,
          };
        },
      ),
    ).rejects.toThrow(IdempotencyConflictError);

    expect(await db.select().from(stockLots)).toHaveLength(0);
  });

  it('undo操作でrevertOfOperationIdを保存できる', async () => {
    const { db } = setupTestDb();
    const targetOperationId = OperationIdSchema.parse('op-target');

    const outcome = await runOperation(
      {
        db,
        clock: getFixedClock(now),
        source: 'mcp',
        idempotencyKey: 'idem-undo',
        requestHash: 'hash-undo',
        revertOfOperationId: targetOperationId,
      },
      'undo',
      () => ({
        summary: '直前の操作を取り消し',
        statements: [],
        result: { reverted: targetOperationId },
      }),
    );

    expect(outcome.status).toBe('executed');
    const savedOperations = await db.select().from(operations);
    expect(savedOperations).toEqual([
      {
        id: outcome.operationId,
        kind: 'undo',
        source: 'mcp',
        idempotencyKey: 'idem-undo',
        summary: '直前の操作を取り消し',
        requestHash: 'hash-undo',
        createdAt: nowIso,
        revertedAt: null,
        revertOfOperationId: targetOperationId,
      },
    ]);
  });

  it('同じidempotencyKeyとrequestHashでもkindが異なる場合はIdempotencyConflictErrorを投げる', async () => {
    const { db } = setupTestDb();

    await runOperation(
      {
        db,
        clock: getFixedClock(now),
        source: 'web',
        idempotencyKey: 'idem-kind-conflict',
        requestHash: 'hash-same',
      },
      'consume_stock',
      () => ({
        summary: '消費',
        statements: [],
        result: undefined,
      }),
    );

    const secondBuild = vi.fn(() => ({
      summary: '廃棄',
      statements: [],
      result: undefined,
    }));

    await expect(
      runOperation(
        {
          db,
          clock: getFixedClock(now),
          source: 'web',
          idempotencyKey: 'idem-kind-conflict',
          requestHash: 'hash-same',
        },
        'discard_stock',
        secondBuild,
      ),
    ).rejects.toThrow(IdempotencyConflictError);

    expect(secondBuild).not.toHaveBeenCalled();
  });

  it('同じidempotencyKeyとrequestHashでもrevertOfOperationIdが異なるundoはIdempotencyConflictErrorを投げる', async () => {
    const { db } = setupTestDb();

    await runOperation(
      {
        db,
        clock: getFixedClock(now),
        source: 'mcp',
        idempotencyKey: 'idem-undo-target-conflict',
        requestHash: 'hash-same',
        revertOfOperationId: OperationIdSchema.parse('op-target-1'),
      },
      'undo',
      () => ({
        summary: '1件目を取り消し',
        statements: [],
        result: undefined,
      }),
    );

    const secondBuild = vi.fn(() => ({
      summary: '2件目を取り消し',
      statements: [],
      result: undefined,
    }));

    await expect(
      runOperation(
        {
          db,
          clock: getFixedClock(now),
          source: 'mcp',
          idempotencyKey: 'idem-undo-target-conflict',
          requestHash: 'hash-same',
          revertOfOperationId: OperationIdSchema.parse('op-target-2'),
        },
        'undo',
        secondBuild,
      ),
    ).rejects.toThrow(IdempotencyConflictError);

    expect(secondBuild).not.toHaveBeenCalled();
  });

  it.each([
    {
      label: 'idempotencyKeyが空白のみ',
      kind: 'create_stock' as const,
      patch: { idempotencyKey: '   ' },
    },
    {
      label: 'requestHashが空白のみ',
      kind: 'create_stock' as const,
      patch: { requestHash: '   ' },
    },
    {
      label: 'undo以外でrevertOfOperationIdがある',
      kind: 'create_stock' as const,
      patch: { revertOfOperationId: OperationIdSchema.parse('op-target') },
    },
    {
      label: 'undoなのにrevertOfOperationIdがない',
      kind: 'undo' as const,
      patch: {},
    },
  ])(
    '不正なコンテキスト（$label）の場合はbuildもbatchも呼ばずInvariantViolationErrorを投げる',
    async ({ kind, patch }) => {
      const { db } = setupTestDb();
      const batchSpy = vi.spyOn(db, 'batch');
      const build = vi.fn(() => ({
        summary: '実行されない',
        statements: [],
        result: undefined,
      }));

      await expect(
        runOperation(
          {
            db,
            clock: getFixedClock(now),
            source: 'web',
            idempotencyKey: 'idem-invalid-ctx',
            requestHash: 'hash-1',
            ...patch,
          },
          kind,
          build,
        ),
      ).rejects.toThrow(InvariantViolationError);

      expect(build).not.toHaveBeenCalled();
      expect(batchSpy).not.toHaveBeenCalled();
    },
  );

  it('buildが空白のみのsummaryを返した場合はbatchを呼ばずInvariantViolationErrorを投げる', async () => {
    const { db } = setupTestDb();
    const batchSpy = vi.spyOn(db, 'batch');

    await expect(
      runOperation(
        {
          db,
          clock: getFixedClock(now),
          source: 'web',
          idempotencyKey: 'idem-empty-summary',
          requestHash: 'hash-1',
        },
        'create_stock',
        () => ({
          summary: '   ',
          statements: [db.insert(stockLots).values(baseLotSnapshot)],
          result: undefined,
        }),
      ),
    ).rejects.toThrow(InvariantViolationError);

    expect(batchSpy).not.toHaveBeenCalled();
    expect(await db.select().from(operations)).toHaveLength(0);
    expect(await db.select().from(stockLots)).toHaveLength(0);
  });

  it('idempotencyKey以外のユニーク制約違反（二重undo）はIdempotencyConflictErrorに変換せず再スローする', async () => {
    const { db } = setupTestDb();
    const targetOperationId = OperationIdSchema.parse('op-target');

    await runOperation(
      {
        db,
        clock: getFixedClock(now),
        source: 'mcp',
        idempotencyKey: 'idem-undo-1',
        requestHash: 'hash-undo-1',
        revertOfOperationId: targetOperationId,
      },
      'undo',
      () => ({
        summary: '1回目の取り消し',
        statements: [],
        result: undefined,
      }),
    );

    const err = await runOperation(
      {
        db,
        clock: getFixedClock(now),
        source: 'mcp',
        idempotencyKey: 'idem-undo-2',
        requestHash: 'hash-undo-2',
        revertOfOperationId: targetOperationId,
      },
      'undo',
      () => ({
        summary: '2回目の取り消し',
        statements: [],
        result: undefined,
      }),
    ).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(IdempotencyConflictError);
    expect(await db.select().from(operations)).toHaveLength(1);
  });
});
