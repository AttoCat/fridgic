import { parseCalendarDate, parseInstant } from '@lib/clock';
import { stockEvents, stockLots } from '@schema';
import { afterEach, describe, expect, it } from 'vitest';
import type { Database } from '../../infrastructure/db';
import { createTestDb, type TestDb } from '../../infrastructure/db.test-helpers';
import { OperationIdSchema } from '../operations/snapshot';
import { InvariantViolationError, StockLotNotFoundError, type StockLotId } from './domain';
import {
  findLotById,
  findLotsByIds,
  findStockEventsByOperationId,
  getLotById,
  getLotsByIds,
  listKnownFoodNames,
} from './queries';
import { StockLotSnapshot } from './snapshot';

type Row = typeof stockLots.$inferSelect;

const row: Row = {
  id: 'lot-id',
  foodName: 'りんご',
  category: 'vegetable',
  location: 'fridge',
  status: 'full',
  quantityText: '1個',
  expiresOn: '2026-11-20',
  expiryType: 'use_by',
  expirySource: 'estimated',
  purchaseItemId: null,
  memo: null,
  version: 7,
  endedAt: null,
  createdAt: '2026-11-19T15:30:00Z',
  updatedAt: '2026-11-19T15:30:00Z',
};

const testDbs: TestDb[] = [];

afterEach(() => {
  for (const testDb of testDbs.splice(0)) testDb.close();
});

const databaseReturning = (rows: Row[]): Database => {
  const testDb = createTestDb();
  testDbs.push(testDb);
  const { connection, db } = testDb;
  connection.exec(`CREATE TABLE stock_lots (
    id TEXT PRIMARY KEY, food_name TEXT NOT NULL, category TEXT NOT NULL,
    location TEXT NOT NULL, status TEXT NOT NULL, quantity_text TEXT NOT NULL,
    expires_on TEXT, expiry_type TEXT, expiry_source TEXT NOT NULL,
    purchase_item_id TEXT, memo TEXT, version INTEGER NOT NULL, ended_at TEXT,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  )`);
  const insert = connection.prepare(
    'INSERT INTO stock_lots VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  );
  for (const row of rows) {
    insert.run(
      row.id,
      row.foodName,
      row.category,
      row.location,
      row.status,
      row.quantityText,
      row.expiresOn,
      row.expiryType,
      row.expirySource,
      row.purchaseItemId,
      row.memo,
      row.version,
      row.endedAt,
      row.createdAt,
      row.updatedAt,
    );
  }
  return db;
};

const id = row.id as StockLotId;

describe('getLotById', () => {
  it('見つかった行をStockLotに復元して返す', async () => {
    expect(await getLotById(databaseReturning([row]), id)).toEqual({
      ...row,
      expiresOn: parseCalendarDate(row.expiresOn!),
      createdAt: parseInstant(row.createdAt),
      updatedAt: parseInstant(row.updatedAt),
    });
  });

  it('見つからない場合は対象IDを含むStockLotNotFoundErrorを投げる', async () => {
    await expect(getLotById(databaseReturning([]), id)).rejects.toThrow(
      new StockLotNotFoundError(id),
    );
  });

  it('復元時の検証エラーをStockLotNotFoundErrorに置き換えずに伝播する', async () => {
    await expect(
      getLotById(databaseReturning([{ ...row, endedAt: row.updatedAt }]), id),
    ).rejects.toThrow(InvariantViolationError);
  });
});

describe('findLotById', () => {
  it('DBの文字列日時を復元してStockLotを返す', async () => {
    expect(await findLotById(databaseReturning([row]), id)).toEqual({
      ...row,
      expiresOn: parseCalendarDate(row.expiresOn!),
      createdAt: parseInstant(row.createdAt),
      updatedAt: parseInstant(row.updatedAt),
    });
  });

  it('見つからない場合はnullを返す', async () => {
    expect(await findLotById(databaseReturning([]), id)).toBeNull();
  });

  it('DBに不明なステータスが入っていた場合は拒否する', async () => {
    await expect(
      findLotById(databaseReturning([{ ...row, status: 'unknown' as Row['status'] }]), id),
    ).rejects.toThrow();
  });

  it('ステータスと終了日時が矛盾している場合は拒否する', async () => {
    await expect(
      findLotById(databaseReturning([{ ...row, endedAt: row.updatedAt }]), id),
    ).rejects.toThrow(InvariantViolationError);
  });
});

describe('listKnownFoodNames', () => {
  it('重複と無効化済みロットを除き、終了済みも含めて名前順に返す', async () => {
    const db = databaseReturning([
      row,
      { ...row, id: 'duplicate' },
      {
        ...row,
        id: 'closed',
        foodName: 'みかん',
        status: 'closed',
        quantityText: '0',
        endedAt: row.updatedAt,
      },
      { ...row, id: 'voided', foodName: 'バナナ', status: 'voided', endedAt: row.updatedAt },
    ]);
    expect(await listKnownFoodNames(db)).toEqual(['みかん', 'りんご']);
  });

  it('在庫がない場合は空配列を返す', async () => {
    expect(await listKnownFoodNames(databaseReturning([]))).toEqual([]);
  });
});

describe('findLotsByIds', () => {
  it('指定IDのロットのみを返し、重複IDと存在しないIDは結果に追加しない', async () => {
    const db = databaseReturning([row, { ...row, id: 'other' }]);
    const lots = await findLotsByIds(db, [id, id, 'missing' as StockLotId]);
    expect(lots.map((lot) => lot.id)).toEqual([id]);
    expect(lots[0].createdAt).toEqual(parseInstant(row.createdAt));
  });

  it('IDが空の場合はDBにアクセスせず空配列を返す', async () => {
    expect(await findLotsByIds({} as Database, [])).toEqual([]);
  });
});

describe('getLotsByIds', () => {
  it('指定したID順にStockLotを返す', async () => {
    const otherId = 'other' as StockLotId;
    const db = databaseReturning([row, { ...row, id: otherId, foodName: 'みかん' }]);
    const lots = await getLotsByIds(db, [otherId, id]);
    expect(lots.map((lot) => lot.id)).toEqual([otherId, id]);
  });

  it('存在しないIDが含まれる場合はStockLotNotFoundErrorを投げる', async () => {
    const db = databaseReturning([row]);
    const missingId = 'missing' as StockLotId;
    await expect(getLotsByIds(db, [id, missingId])).rejects.toThrow(
      new StockLotNotFoundError(missingId),
    );
  });
});

describe('findStockEventsByOperationId', () => {
  const createEventDb = () => {
    const testDb = createTestDb();
    testDbs.push(testDb);
    testDb.connection.exec(`CREATE TABLE stock_events (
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
    )`);
    return testDb.db;
  };

  it('指定したoperationIdに紐づくStockEventのみを検証して返す', async () => {
    const db = createEventDb();
    const snapshot = StockLotSnapshot.parse(row);
    const op1 = OperationIdSchema.parse('op-1');
    const op2 = OperationIdSchema.parse('op-2');

    await db.insert(stockEvents).values([
      {
        id: 'evt-1',
        lotId: row.id,
        lotVersion: 1,
        operationId: op1,
        eventType: 'create',
        beforeState: null,
        afterState: snapshot,
        reason: null,
        note: '登録',
        revertOfEventId: null,
        revertedAt: null,
        createdAt: row.createdAt,
      },
      {
        id: 'evt-2',
        lotId: row.id,
        lotVersion: 2,
        operationId: op2,
        eventType: 'consume',
        beforeState: snapshot,
        afterState: { ...snapshot, version: 2, status: 'half', quantityText: '1/2個' },
        reason: null,
        note: null,
        revertOfEventId: null,
        revertedAt: null,
        createdAt: row.updatedAt,
      },
    ]);

    const events = await findStockEventsByOperationId(db, op1);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      id: 'evt-1',
      operationId: op1,
      eventType: 'create',
      note: '登録',
    });
  });

  it('該当イベントがない場合は空配列を返す', async () => {
    const db = createEventDb();
    expect(await findStockEventsByOperationId(db, OperationIdSchema.parse('op-none'))).toEqual([]);
  });
});
