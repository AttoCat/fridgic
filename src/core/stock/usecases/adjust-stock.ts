import type { OperationResult } from '../../operations/runner';
import type { AdjustReason } from '../constants';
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

export type AdjustStockItem = Lot.AdjustLotInput &
  Readonly<{
    lotId: Lot.StockLotId;
    reason: AdjustReason;
  }>;

export type AdjustStockCommand = Readonly<{
  items: NonEmptyArray<AdjustStockItem>;
  note?: string | null;
}>;

const toAdjustLotInput = (item: AdjustStockItem): Lot.AdjustLotInput =>
  item.status === 'closed'
    ? { status: 'closed' }
    : { status: item.status, quantityText: item.quantityText };

export const adjustStock = async (
  ctx: StockCommandContext,
  command: AdjustStockCommand,
): Promise<OperationResult> => {
  assertNonEmptyItems(command.items);
  assertUniqueLotIds(command.items);
  const items = command.items.map((item) => ({
    lotId: item.lotId,
    reason: item.reason,
    ...toAdjustLotInput(item),
  }));

  return runStockCommand(
    ctx,
    'adjust_stock',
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
        const next = Lot.adjust(current, item, scope.now);
        return {
          lot: next,
          statements: planLotTransition(
            ctx.db,
            scope,
            { eventType: 'adjust', reason: item.reason },
            current,
            next,
            note,
          ),
        };
      });

      return {
        summary: summarizeFoodNames(
          plans.map(({ lot }) => lot.foodName),
          '補正',
        ),
        statements: plans.flatMap((plan) => plan.statements),
      };
    },
  );
};
