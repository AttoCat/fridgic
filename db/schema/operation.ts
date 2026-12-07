import { sqliteTable, text, uniqueIndex } from 'void/schema-d1';
import { OPERATION_KINDS, OPERATION_SOURCES } from '../../src/core/operations/constants';

export const operations = sqliteTable(
  'operations',
  {
    id: text('id').primaryKey(),
    kind: text('kind', { enum: OPERATION_KINDS }).notNull(),
    source: text('source', { enum: OPERATION_SOURCES }).notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    summary: text('summary').notNull(),
    requestHash: text('request_hash').notNull(),
    createdAt: text('created_at').notNull(),
    revertedAt: text('reverted_at'),
    revertOfOperationId: text('revert_of_operation_id'),
  },
  (table) => [
    uniqueIndex('operations_idempotency_key_unique').on(table.idempotencyKey),
    uniqueIndex('operations_revert_of_operation_id_unique').on(table.revertOfOperationId),
  ],
);
