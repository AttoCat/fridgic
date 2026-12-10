import type { OperationContext } from '../../operations/runner';
import type { StockLotId } from '../domain';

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

export const assertUniqueLotIds = (items: readonly Readonly<{ lotId: StockLotId }>[]): void => {
  const seen = new Set<StockLotId>();
  for (const { lotId } of items) {
    if (seen.has(lotId)) {
      throw new DuplicateStockLotTargetError(lotId);
    }
    seen.add(lotId);
  }
};
