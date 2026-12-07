import { operations } from '@schema';
import type { BatchStatement, Database } from '../../infrastructure/db';
import { Operation } from './domain';

export const insertOperation = (db: Database, operation: Operation): BatchStatement => {
  return db.insert(operations).values({
    id: operation.id,
    kind: operation.kind,
    source: operation.source,
    idempotencyKey: operation.idempotencyKey,
    requestHash: operation.requestHash,
    summary: operation.summary,
    createdAt: operation.createdAt.toString(),
    revertedAt: operation.revertedAt?.toString() ?? null,
    revertOfOperationId: operation.revertOfOperationId,
  });
};
