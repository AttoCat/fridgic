import { isAfter, type Instant } from '@lib/clock';
import { type Id } from '@lib/id';
import type { OperationKind, OperationSource } from './constants';

export type OperationId = Id<'OperationId'>;

export type Operation = Readonly<{
  id: OperationId;
  kind: OperationKind;
  source: OperationSource;
  idempotencyKey: string;
  summary: string;
  requestHash: string;
  createdAt: Instant;
  revertedAt: Instant | null;
  revertOfOperationId: OperationId | null;
}>;

export type CreateOperationInput = Omit<Operation, 'revertedAt'>;
export const createOperation = (input: CreateOperationInput): Operation => {
  const operation: Operation = {
    ...input,
    revertedAt: null,
  };
  assertInvariants(operation);

  return operation;
};

export const assertInvariants = (operation: Operation) => {
  const fail = (message: string): never => {
    throw new InvariantViolationError(operation.id, message);
  };
  if (operation.id.trim() === '') fail('id must not be empty.');
  if (operation.summary.trim() === '') fail('summary must not be empty.');
  if (operation.requestHash.trim() === '') fail('requestHash must not be empty.');
  if (operation.idempotencyKey.trim() === '') fail('idempotencyKey must not be empty.');
  if (operation.kind !== 'undo' && operation.revertOfOperationId !== null) {
    fail('when operation kind is not undo, revertOfOperationId must be null.');
  }
  if (
    operation.kind === 'undo' &&
    (operation.revertOfOperationId === null || operation.revertOfOperationId.trim() === '')
  ) {
    fail('when operation kind is undo, revertOfOperationId must not be empty.');
  }
  if (operation.kind === 'undo' && operation.revertOfOperationId === operation.id) {
    fail('undo operation must not revert itself.');
  }
  if (operation.kind === 'undo' && operation.revertedAt !== null) {
    fail('undo operation must not have revertedAt.');
  }
  if (operation.revertedAt !== null && isAfter(operation.createdAt, operation.revertedAt)) {
    fail('revertedAt must not be before createdAt.');
  }
};

export class InvariantViolationError extends Error {
  constructor(operationId: string, message: string) {
    super(`Operation ${operationId}: ${message}`);
    this.name = 'InvariantViolationError';
  }
}
