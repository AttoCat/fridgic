import { Clock, Instant } from '@lib/clock';
import { generateId } from '@lib/id';
import { BatchStatement, Database, executeBatch } from '../../infrastructure/db';
import { OperationKind, OperationSource } from './constants';
import { createOperation, InvariantViolationError, OperationId } from './domain';
import { findOperationByIdempotencyKey } from './queries';
import { insertOperation } from './statements';

export type OperationPlan<T> = Readonly<{
  summary: string;
  statements: readonly BatchStatement[];
  result: T;
}>;

export type OperationContext = Readonly<{
  db: Database;
  clock: Clock;
  source: OperationSource;
  idempotencyKey: string;
  requestHash: string;
  revertOfOperationId?: OperationId;
}>;

export type OperationScope = Readonly<{
  operationId: OperationId;
  now: Instant;
}>;

type OperationBuilder<T> = (scope: OperationScope) => OperationPlan<T> | Promise<OperationPlan<T>>;

export type OperationResult<T> =
  | Readonly<{ status: 'executed'; operationId: OperationId; result: T }>
  | Readonly<{ status: 'replayed'; operationId: OperationId }>;

const isOperationUniqueError = (err: unknown): boolean => {
  const visited = new Set<unknown>();
  let current: unknown = err;

  while (current !== null && current !== undefined && !visited.has(current)) {
    visited.add(current);
    if (
      typeof current === 'object' &&
      'message' in current &&
      typeof current.message === 'string' &&
      (current.message.includes('UNIQUE constraint failed: operations.idempotency_key') ||
        current.message.includes('UNIQUE constraint failed: operations.revert_of_operation_id'))
    ) {
      return true;
    }
    current = typeof current === 'object' && 'cause' in current ? current.cause : undefined;
  }

  return false;
};

const assertOperationContext = (kind: OperationKind, ctx: OperationContext) => {
  const fail = (message: string): never => {
    throw new InvariantViolationError('(pending)', message);
  };
  if (ctx.idempotencyKey.trim() === '') fail('idempotencyKey must not be empty.');
  if (ctx.requestHash.trim() === '') fail('requestHash must not be empty.');
  if (kind !== 'undo' && ctx.revertOfOperationId !== undefined) {
    fail('when operation kind is not undo, revertOfOperationId must be null.');
  }
  if (
    kind === 'undo' &&
    (ctx.revertOfOperationId === undefined || ctx.revertOfOperationId.trim() === '')
  ) {
    fail('when operation kind is undo, revertOfOperationId must not be empty.');
  }
};

const resolveExistingOperation = <T>(
  existing: Readonly<{
    id: OperationId;
    kind: OperationKind;
    requestHash: string;
    revertOfOperationId: OperationId | null;
  }>,
  expected: Readonly<{
    kind: OperationKind;
    requestHash: string;
    revertOfOperationId: OperationId | null;
  }>,
): OperationResult<T> => {
  if (
    existing.requestHash !== expected.requestHash ||
    existing.kind !== expected.kind ||
    existing.revertOfOperationId !== expected.revertOfOperationId
  ) {
    throw new IdempotencyConflictError();
  }
  return {
    status: 'replayed',
    operationId: existing.id,
  };
};

export const runOperation = async <T>(
  ctx: OperationContext,
  kind: OperationKind,
  build: OperationBuilder<T>,
): Promise<OperationResult<T>> => {
  assertOperationContext(kind, ctx);

  const identity = {
    kind,
    requestHash: ctx.requestHash,
    revertOfOperationId: ctx.revertOfOperationId ?? null,
  };

  const existing = await findOperationByIdempotencyKey(ctx.db, ctx.idempotencyKey);
  if (existing) {
    return resolveExistingOperation<T>(existing, identity);
  }

  const scope: OperationScope = {
    operationId: generateId<'OperationId'>(),
    now: ctx.clock.now(),
  };
  const plan = await build(scope);

  try {
    await executeBatch(ctx.db, [
      insertOperation(
        ctx.db,
        createOperation({
          id: scope.operationId,
          kind,
          source: ctx.source,
          idempotencyKey: ctx.idempotencyKey,
          requestHash: ctx.requestHash,
          summary: plan.summary,
          createdAt: scope.now,
          revertOfOperationId: identity.revertOfOperationId,
        }),
      ),
      ...plan.statements,
    ]);
  } catch (err) {
    if (isOperationUniqueError(err)) {
      const raced = await findOperationByIdempotencyKey(ctx.db, ctx.idempotencyKey);
      if (raced) {
        return resolveExistingOperation<T>(raced, identity);
      }
    }
    throw err;
  }

  return {
    status: 'executed',
    operationId: scope.operationId,
    result: plan.result,
  };
};

export class IdempotencyConflictError extends Error {
  constructor() {
    super(`Operation conflicted.`);
    this.name = 'IdempotencyConflictError';
  }
}
