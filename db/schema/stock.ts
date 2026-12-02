import { integer, sqliteTable, text, uniqueIndex } from 'void/schema-d1';
import { EVENT_TYPES } from '../../src/core/stock/constants';
import type { StockLotSnapshot } from '../../src/core/stock/snapshot';

export const stockLots = sqliteTable('stock_lots', {
  id: text('id').primaryKey(),
  foodName: text('food_name').notNull(),
  category: text('category').notNull(),
  location: text('location').notNull(),
  status: text('status').notNull(),
  quantityText: text('quantity_text').notNull(),
  expiresOn: text('expires_on'),
  expiryType: text('expiry_type'),
  expirySource: text('expiry_source').notNull(),
  purchaseItemId: text('purchase_item_id'),
  memo: text('memo'),
  version: integer('version').notNull().default(1),
  endedAt: text('ended_at'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const stockEvents = sqliteTable(
  'stock_events',
  {
    id: text('id').primaryKey(),
    lotId: text('lot_id').notNull(),
    lotVersion: integer('lot_version').notNull(),
    operationId: text('operation_id').notNull(),
    eventType: text('event_type', { enum: EVENT_TYPES }).notNull(),
    beforeState: text('before_state', { mode: 'json' }).$type<StockLotSnapshot | null>(),
    afterState: text('after_state', { mode: 'json' }).$type<StockLotSnapshot>().notNull(),
    reason: text('reason'),
    note: text('note'),
    revertOfEventId: text('revert_of_event_id'),
    revertedAt: text('reverted_at'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [uniqueIndex('stock_events_lot_version_unique').on(table.lotId, table.lotVersion)],
);
