import { createRequestHash } from '@lib/hash';
import { generateId } from '@lib/id';
import type { BatchStatement, Database } from '../../../infrastructure/db';
import type { StockOperationKind } from '../../operations/constants';
import {
  runOperation,
  type OperationContext,
  type OperationPlan,
  type OperationResult,
  type OperationScope,
} from '../../operations/runner';
import type * as Lot from '../domain';
import { makeCreatedEvent, makeTransitionEvent, type TransitionEventInput } from '../events';
import { insertStockEvent, insertStockLot, updateStockLot } from '../statements';

export type NonEmptyArray<T> = readonly [T, ...T[]];

export type StockCommandContext = Omit<OperationContext, 'requestHash' | 'revertOfOperationId'>;

export class EmptyStockCommandItemsError extends Error {
  constructor() {
    super('Command items must contain at least one item.');
    this.name = 'EmptyStockCommandItemsError';
  }
}

export class DuplicateStockLotTargetError extends Error {
  constructor(lotId: string) {
    super(`Duplicate StockLot ID in a single command: ${lotId}`);
    this.name = 'DuplicateStockLotTargetError';
  }
}

export function assertNonEmptyItems<T>(items: readonly T[]): asserts items is NonEmptyArray<T> {
  if (items.length === 0) {
    throw new EmptyStockCommandItemsError();
  }
}

export const mapNonEmpty = <T, U>(
  items: NonEmptyArray<T>,
  fn: (item: T) => U,
): NonEmptyArray<U> => {
  const [first, ...rest] = items;
  return [fn(first), ...rest.map(fn)];
};

export const assertUniqueLotIds = (items: readonly Readonly<{ lotId: Lot.StockLotId }>[]): void => {
  const seen = new Set<Lot.StockLotId>();
  for (const { lotId } of items) {
    if (seen.has(lotId)) {
      throw new DuplicateStockLotTargetError(lotId);
    }
    seen.add(lotId);
  }
};

export const runStockCommand = async <
  K extends StockOperationKind,
  TCommand extends Readonly<{ note?: string | null }>,
>(
  ctx: StockCommandContext,
  kind: K,
  command: TCommand,
  build: (scope: OperationScope, note: string | null) => OperationPlan | Promise<OperationPlan>,
): Promise<OperationResult> => {
  const note = command.note ?? null;
  const requestHash = await createRequestHash({
    kind,
    command: { ...command, note },
  });
  return runOperation({ ...ctx, requestHash }, kind, (scope) => build(scope, note));
};

export const planLotCreation = (
  db: Database,
  scope: OperationScope,
  created: Lot.ActiveStockLot,
  note: string | null,
): readonly BatchStatement[] => [
  insertStockLot(db, created),
  insertStockEvent(
    db,
    makeCreatedEvent(created, {
      id: generateId<'StockEvent'>(),
      operationId: scope.operationId,
      note,
    }),
  ),
];

export const planLotTransition = (
  db: Database,
  scope: OperationScope,
  eventInput: TransitionEventInput,
  current: Lot.StockLot,
  next: Lot.StockLot,
  note: string | null,
): readonly BatchStatement[] => [
  updateStockLot(db, current, next),
  insertStockEvent(
    db,
    makeTransitionEvent(eventInput, current, next, {
      id: generateId<'StockEvent'>(),
      operationId: scope.operationId,
      note,
    }),
  ),
];
