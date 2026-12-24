import type { OperationResult } from '../../operations/runner';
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

export type ConsumeStockItem = Lot.ConsumeLotInput &
  Readonly<{
    lotId: Lot.StockLotId;
  }>;

export type ConsumeStockCommand = Readonly<{
  items: NonEmptyArray<ConsumeStockItem>;
  note?: string | null;
}>;

const toConsumeLotInput = (item: ConsumeStockItem): Lot.ConsumeLotInput =>
  item.status === 'closed'
    ? { status: 'closed' }
    : { status: item.status, quantityText: item.quantityText };

export const consumeStock = async (
  ctx: StockCommandContext,
  command: ConsumeStockCommand,
): Promise<OperationResult> => {
  assertNonEmptyItems(command.items);
  assertUniqueLotIds(command.items);
  const items = command.items.map((item) => ({
    lotId: item.lotId,
    ...toConsumeLotInput(item),
  }));

  return runStockCommand(
    ctx,
    'consume_stock',
    { items, note: command.note },
    async (scope, note) => {
      const foundLots = await getLotsByIds(
        ctx.db,
        items.map((item) => item.lotId),
      );
      const lotsById = new Map(foundLots.map((lot) => [lot.id, lot]));

      const plans = items.map((item) => {
        const current = lotsById.get(item.lotId);
        if (!current) {
          throw new Lot.StockLotNotFoundError(item.lotId);
        }
        const next = Lot.consume(current, item, scope.now);
        return {
          lot: next,
          statements: planLotTransition(
            ctx.db,
            scope,
            { eventType: 'consume' },
            current,
            next,
            note,
          ),
        };
      });

      return {
        summary: summarizeFoodNames(
          plans.map(({ lot }) => lot.foodName),
          '消費',
        ),
        statements: plans.flatMap((plan) => plan.statements),
      };
    },
  );
};
