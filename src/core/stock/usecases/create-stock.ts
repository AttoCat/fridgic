import { generateId } from '@lib/id';
import type { OperationResult } from '../../operations/runner';
import * as Lot from '../domain';
import {
  assertNonEmptyItems,
  planLotCreation,
  runStockCommand,
  type NonEmptyArray,
  type StockCommandContext,
} from './shared';
import { summarizeFoodNames } from './summary';

export type CreateStockItem = Omit<Lot.CreateLotInput, 'id'>;

export type CreateStockCommand = Readonly<{
  items: NonEmptyArray<CreateStockItem>;
  note?: string | null;
}>;

export const createStock = async (
  ctx: StockCommandContext,
  command: CreateStockCommand,
): Promise<OperationResult> => {
  assertNonEmptyItems(command.items);
  const items = command.items.map((item) => ({ ...item }));

  return runStockCommand(ctx, 'create_stock', { items, note: command.note }, (scope, note) => {
    const plans = items.map((item) => {
      const lot = Lot.create(
        {
          ...item,
          id: generateId<'StockLot'>(),
        },
        scope.now,
      );
      return {
        lot,
        statements: planLotCreation(ctx.db, scope, lot, note),
      };
    });

    return {
      summary: summarizeFoodNames(
        plans.map(({ lot }) => lot.foodName),
        '登録',
      ),
      statements: plans.flatMap((plan) => plan.statements),
    };
  });
};
