import { Clock, Instant, isAfter } from '@lib/clock';
import { generateId } from '@lib/id';
import { BatchStatement, Database, executeBatch } from '../../infrastructure/db';
import { OperationKind, OperationSource } from './constants';
import { createOperation, InvariantViolationError, Operation, OperationId } from './domain';
import { findOperationById, findOperationByIdempotencyKey } from './queries';
import { insertOperation, markOperationReverted } from './statements';

export type OperationPlan = Readonly<{
  summary: string;
  statements: readonly BatchStatement[];
}>;

export type OperationResult = Readonly<{
  status: 'executed' | 'replayed';
  operationId: OperationId;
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

export type UndoOperationScope = OperationScope &
  Readonly<{
    targetOperation: Operation;
  }>;

type OperationScopeFor<K extends OperationKind> = K extends 'undo'
  ? UndoOperationScope
  : OperationScope;

type OperationBuilder<K extends OperationKind> = (
  scope: OperationScopeFor<K>,
) => OperationPlan | Promise<OperationPlan>;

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

const validateUndoTarget = async (
  db: Database,
  targetOperationId: OperationId,
  now: Instant,
): Promise<Operation> => {
  const target = await findOperationById(db, targetOperationId);
  if (!target) {
    throw new OperationNotFoundError(targetOperationId);
  }
  if (target.kind === 'undo') {
    throw new OperationNotRevertibleError(targetOperationId, 'undo operation cannot be reverted.');
  }
  if (target.revertedAt !== null) {
    throw new OperationNotRevertibleError(targetOperationId, 'operation is already reverted.');
  }
  if (isAfter(target.createdAt, now)) {
    throw new InvariantViolationError(
      targetOperationId,
      'revertedAt must not be before createdAt.',
    );
  }
  return target;
};

const resolveExistingOperation = (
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
): OperationResult => {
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

export const runOperation = async <K extends OperationKind>(
  ctx: OperationContext,
  kind: K,
  build: OperationBuilder<K>,
): Promise<OperationResult> => {
  assertOperationContext(kind, ctx);

  const identity = {
    kind,
    requestHash: ctx.requestHash,
    revertOfOperationId: ctx.revertOfOperationId ?? null,
  };

  const existing = await findOperationByIdempotencyKey(ctx.db, ctx.idempotencyKey);
  if (existing) {
    return resolveExistingOperation(existing, identity);
  }

  const baseScope: OperationScope = {
    operationId: generateId<'OperationId'>(),
    now: ctx.clock.now(),
  };

  try {
    let targetOperation: Operation | null = null;
    if (kind === 'undo') {
      targetOperation = await validateUndoTarget(
        ctx.db,
        identity.revertOfOperationId!,
        baseScope.now,
      );
    }

    const scope = (
      targetOperation !== null ? { ...baseScope, targetOperation } : baseScope
    ) as OperationScopeFor<K>;
    const plan = await build(scope);

    const extraStatements =
      targetOperation !== null
        ? [markOperationReverted(ctx.db, targetOperation.id, baseScope.now)]
        : [];

    await executeBatch(ctx.db, [
      insertOperation(
        ctx.db,
        createOperation({
          id: baseScope.operationId,
          kind,
          source: ctx.source,
          idempotencyKey: ctx.idempotencyKey,
          requestHash: ctx.requestHash,
          summary: plan.summary,
          createdAt: baseScope.now,
          revertOfOperationId: identity.revertOfOperationId,
        }),
      ),
      ...plan.statements,
      ...extraStatements,
    ]);

    return {
      status: 'executed',
      operationId: baseScope.operationId,
    };
  } catch (err) {
    const raced = await findOperationByIdempotencyKey(ctx.db, ctx.idempotencyKey);

    if (raced) {
      return resolveExistingOperation(raced, identity);
    }
    throw err;
  }
};

export class IdempotencyConflictError extends Error {
  constructor() {
    super(`Operation conflicted.`);
    this.name = 'IdempotencyConflictError';
  }
}

export class OperationNotFoundError extends Error {
  constructor(operationId: string) {
    super(`Operation ID: ${operationId} was not found.`);
    this.name = 'OperationNotFoundError';
  }
}

export class OperationNotRevertibleError extends Error {
  constructor(operationId: string, message: string) {
    super(`Operation ${operationId}: ${message}`);
    this.name = 'OperationNotRevertibleError';
  }
}
