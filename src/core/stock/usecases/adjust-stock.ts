import { createRequestHash } from '@lib/hash';
import { generateId } from '@lib/id';
import { runOperation, type OperationResult } from '../../operations/runner';
import type { AdjustReason } from '../constants';
import { adjust, StockLotNotFoundError, type AdjustLotInput, type StockLotId } from '../domain';
import { makeTransitionEvent } from '../events';
import { getLotsByIds } from '../queries';
import { insertStockEvent, updateStockLot } from '../statements';
import {
  assertNonEmptyItems,
  assertUniqueLotIds,
  type NonEmptyArray,
  type StockCommandContext,
} from './shared';
import { summarizeFoodNames } from './summary';

export type AdjustStockItem = AdjustLotInput &
  Readonly<{
    lotId: StockLotId;
    reason: AdjustReason;
  }>;

export type AdjustStockCommand = Readonly<{
  items: NonEmptyArray<AdjustStockItem>;
  note?: string | null;
}>;

const toAdjustLotInput = (item: AdjustStockItem): AdjustLotInput =>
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
  const note = command.note ?? null;

  const requestHash = await createRequestHash({
    kind: 'adjust_stock',
    command: { items, note },
  });

  return runOperation({ ...ctx, requestHash }, 'adjust_stock', async (scope) => {
    const currentLots = await getLotsByIds(
      ctx.db,
      items.map((item) => item.lotId),
    );
    const lotsById = new Map(currentLots.map((lot) => [lot.id, lot]));

    const plans = items.map((item) => {
      const current = lotsById.get(item.lotId);
      if (!current) {
        throw new StockLotNotFoundError(item.lotId);
      }
      const next = adjust(current, item, scope.now);
      const event = makeTransitionEvent(
        { eventType: 'adjust', reason: item.reason },
        current,
        next,
        {
          id: generateId<'StockEvent'>(),
          operationId: scope.operationId,
          note,
        },
      );

      return {
        lot: next,
        statements: [
          updateStockLot(ctx.db, next, current.version),
          insertStockEvent(ctx.db, event),
        ],
      };
    });

    return {
      summary: summarizeFoodNames(
        plans.map(({ lot }) => lot.foodName),
        '補正',
      ),
      statements: plans.flatMap((plan) => plan.statements),
    };
  });
};
