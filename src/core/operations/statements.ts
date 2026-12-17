import type { Instant } from '@lib/clock';
import { operations } from '@schema';
import { and, eq, isNull } from 'void/db';
import type { BatchStatement, Database } from '../../infrastructure/db';
import type { Operation, OperationId } from './domain';
import { toSnapshot } from './snapshot';

export const insertOperation = (db: Database, operation: Operation): BatchStatement => {
  return db.insert(operations).values(toSnapshot(operation));
};

export const markOperationReverted = (
  db: Database,
  operationId: OperationId,
  revertedAt: Instant,
): BatchStatement => {
  return db
    .update(operations)
    .set({ revertedAt: revertedAt.toString() })
    .where(and(eq(operations.id, operationId), isNull(operations.revertedAt)));
};
