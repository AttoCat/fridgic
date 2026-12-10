import { createRequestHash } from '@lib/hash';
import { generateId } from '@lib/id';
import { runOperation, type OperationResult } from '../../operations/runner';
import {
  consume,
  StockLotNotFoundError,
  type ConsumeLotInput,
  type StockLot,
  type StockLotId,
} from '../domain';
import { makeTransitionEvent, type TransitionStockEvent } from '../events';
import { findLotsByIds } from '../queries';
import { insertStockEvent, updateStockLot } from '../statements';
import {
  assertNonEmptyItems,
  assertUniqueLotIds,
  type NonEmptyArray,
  type StockCommandContext,
} from './shared';
import { summarizeFoodNames } from './summary';

export type ConsumeStockItem = ConsumeLotInput &
  Readonly<{
    lotId: StockLotId;
  }>;

export type ConsumeStockCommand = Readonly<{
  items: NonEmptyArray<ConsumeStockItem>;
  note?: string | null;
}>;

export type ConsumedStockEntry = Readonly<{
  lot: StockLot;
  event: TransitionStockEvent;
}>;

export type ConsumeStockResult = Readonly<{
  consumed: readonly ConsumedStockEntry[];
}>;

const toConsumeLotInput = (item: ConsumeStockItem): ConsumeLotInput =>
  item.status === 'closed'
    ? { status: 'closed' }
    : { status: item.status, quantityText: item.quantityText };

export const consumeStock = async (
  ctx: StockCommandContext,
  command: ConsumeStockCommand,
): Promise<OperationResult<ConsumeStockResult>> => {
  assertNonEmptyItems(command.items);
  assertUniqueLotIds(command.items);
  const items = command.items.map((item) => ({
    lotId: item.lotId,
    ...toConsumeLotInput(item),
  }));
  const note = command.note ?? null;

  const requestHash = await createRequestHash({
    kind: 'consume_stock',
    command: { items, note },
  });

  return runOperation({ ...ctx, requestHash }, 'consume_stock', async (scope) => {
    const foundLots = await findLotsByIds(
      ctx.db,
      items.map((item) => item.lotId),
    );
    const lotsById = new Map(foundLots.map((lot) => [lot.id, lot]));

    const plans = items.map((item) => {
      const current = lotsById.get(item.lotId);
      if (!current) {
        throw new StockLotNotFoundError(item.lotId);
      }
      const next = consume(current, item, scope.now);
      const event = makeTransitionEvent({ eventType: 'consume' }, current, next, {
        id: generateId<'StockEvent'>(),
        operationId: scope.operationId,
        note,
      });

      return {
        entry: { lot: next, event },
        statements: [
          updateStockLot(ctx.db, next, current.version),
          insertStockEvent(ctx.db, event),
        ],
      };
    });

    const consumed = plans.map((plan) => plan.entry);
    return {
      summary: summarizeFoodNames(
        consumed.map(({ lot }) => lot.foodName),
        '消費',
      ),
      statements: plans.flatMap((plan) => plan.statements),
      result: { consumed },
    };
  });
};
