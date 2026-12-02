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
