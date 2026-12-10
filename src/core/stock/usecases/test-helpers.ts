import { createTestDb, type TestDb } from '../../../infrastructure/db.test-helpers';

export const createStockTestDb = (): TestDb => {
  const testDb = createTestDb();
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
