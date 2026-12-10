import { operations } from '@schema';
import type { BatchStatement, Database } from '../../infrastructure/db';
import { Operation } from './domain';
import { toSnapshot } from './snapshot';

export const insertOperation = (db: Database, operation: Operation): BatchStatement => {
  return db.insert(operations).values(toSnapshot(operation));
};
