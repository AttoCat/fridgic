import { parseInstant } from '@lib/clock';
import { idSchema } from '@lib/id';
import { z } from 'zod';
import { OPERATION_KINDS, OPERATION_SOURCES } from './constants';
import { Operation, assertInvariants } from './domain';

export const OperationIdSchema = idSchema<'OperationId'>();

export const OperationSnapshotSchema = z.object({
  id: OperationIdSchema,
  kind: z.enum(OPERATION_KINDS),
  source: z.enum(OPERATION_SOURCES),
  idempotencyKey: z.string().min(1),
  summary: z.string().min(1),
  requestHash: z.string().min(1),
  createdAt: z.iso.datetime({ offset: true }),
  revertedAt: z.iso.datetime({ offset: true }).nullable(),
  revertOfOperationId: OperationIdSchema.nullable(),
});

export type OperationSnapshot = z.infer<typeof OperationSnapshotSchema>;

export const toSnapshot = (operation: Operation): OperationSnapshot => ({
  ...operation,
  createdAt: operation.createdAt.toString(),
  revertedAt: operation.revertedAt?.toString() ?? null,
});

export const fromSnapshot = (snapshot: OperationSnapshot): Operation => {
  const operation: Operation = {
    ...snapshot,
    createdAt: parseInstant(snapshot.createdAt),
    revertedAt: snapshot.revertedAt === null ? null : parseInstant(snapshot.revertedAt),
  };

  assertInvariants(operation);

  return operation;
};
