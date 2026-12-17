import { operations } from '@schema';
import { eq } from 'void/db';
import type { Database } from '../../infrastructure/db';
import type { Operation, OperationId } from './domain';
import { fromSnapshot, OperationSnapshotSchema } from './snapshot';

export const toDomain = (row: typeof operations.$inferSelect): Operation => {
  return fromSnapshot(OperationSnapshotSchema.parse(row));
};

export const findOperationById = async (
  db: Database,
  id: OperationId,
): Promise<Operation | null> => {
  const result = await db.query.operations.findFirst({
    where: eq(operations.id, id),
  });
  if (result === undefined) return null;
  return toDomain(result);
};

export const findOperationByIdempotencyKey = async (
  db: Database,
  key: string,
): Promise<Operation | null> => {
  const result = await db.query.operations.findFirst({
    where: eq(operations.idempotencyKey, key),
  });
  if (result === undefined) return null;
  return toDomain(result);
};
