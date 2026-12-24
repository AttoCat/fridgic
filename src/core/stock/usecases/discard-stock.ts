import type { OperationResult } from '../../operations/runner';
import type { DiscardReason } from '../constants';
import * as Lot from '../domain';
import { getLotsByIds } from '../queries';
import {
  assertNonEmptyItems,
  assertUniqueLotIds,
  planLotTransition,
  runStockCommand,
  type NonEmptyArray,
  type StockCommandContext,
} from './shared';
import { summarizeFoodNames } from './summary';

export type DiscardStockItem = Readonly<{
  lotId: Lot.StockLotId;
  reason: DiscardReason;
}>;

export type DiscardStockCommand = Readonly<{
  items: NonEmptyArray<DiscardStockItem>;
  note?: string | null;
}>;

export const discardStock = async (
  ctx: StockCommandContext,
  command: DiscardStockCommand,
): Promise<OperationResult> => {
  assertNonEmptyItems(command.items);
  assertUniqueLotIds(command.items);
  const items = command.items.map(({ lotId, reason }) => ({ lotId, reason }));

  return runStockCommand(
    ctx,
    'discard_stock',
    { items, note: command.note },
    async (scope, note) => {
      const currentLots = await getLotsByIds(
        ctx.db,
        items.map((item) => item.lotId),
      );
      const lotsById = new Map(currentLots.map((lot) => [lot.id, lot]));

      const plans = items.map((item) => {
        const current = lotsById.get(item.lotId);
        if (!current) {
          throw new Lot.StockLotNotFoundError(item.lotId);
        }
        const next = Lot.discard(current, scope.now);
        return {
          lot: next,
          statements: planLotTransition(
            ctx.db,
            scope,
            { eventType: 'discard', reason: item.reason },
            current,
            next,
            note,
          ),
        };
      });

      return {
        summary: summarizeFoodNames(
          plans.map(({ lot }) => lot.foodName),
          '廃棄',
        ),
        statements: plans.flatMap((plan) => plan.statements),
      };
    },
  );
};
