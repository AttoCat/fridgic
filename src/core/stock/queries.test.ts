import { parseCalendarDate, parseInstant } from '@lib/clock';
import { stockLots } from '@schema';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { createDb } from 'void/db';
import type { Database } from '../../infrastructure/db';
import { InvariantViolationError, StockLotNotFoundError, type StockLotId } from './domain';
import { findLotById, findLotsByIds, getLotById, listKnownFoodNames } from './queries';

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

const connections: DatabaseSync[] = [];

afterEach(() => {
  for (const connection of connections.splice(0)) connection.close();
});

// Execute Drizzle's generated SQL in SQLite through the D1 read interface.
const databaseReturning = (rows: Row[]): Database => {
  const connection = new DatabaseSync(':memory:');
  connections.push(connection);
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
  const session = {
    prepare: (sql: string) => ({
      bind: (...params: SQLInputValue[]) => ({
        raw: async () => {
          const statement = connection.prepare(sql);
          statement.setReturnArrays(true);
          return statement.all(...params);
        },
      }),
    }),
  };
  return createDb({ withSession: () => session } as unknown as D1Database);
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
      findLotById(databaseReturning([{ ...row, status: 'unknown' }]), id),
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
