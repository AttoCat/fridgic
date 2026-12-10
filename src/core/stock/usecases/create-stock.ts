import { createRequestHash } from '@lib/hash';
import { generateId } from '@lib/id';
import type { BatchStatement, Database } from '../../../infrastructure/db';
import { runOperation, type OperationResult, type OperationScope } from '../../operations/runner';
import { create, type ActiveStockLot, type CreateLotInput } from '../domain';
import { makeCreatedEvent, type CreatedStockEvent } from '../events';
import { insertStockEvent, insertStockLot } from '../statements';
import { assertNonEmptyItems, type NonEmptyArray, type StockCommandContext } from './shared';
import { summarizeFoodNames } from './summary';

export type CreateStockItem = Omit<CreateLotInput, 'id'>;

export type CreateStockCommand = Readonly<{
  items: NonEmptyArray<CreateStockItem>;
  note?: string | null;
}>;

export type CreatedStockEntry = Readonly<{
  lot: ActiveStockLot;
  event: CreatedStockEvent;
}>;

export type CreateStockResult = Readonly<{
  created: readonly CreatedStockEntry[];
}>;

const planCreatedStockLot = (
  db: Database,
  scope: OperationScope,
  item: CreateStockItem,
  note: string | null,
): Readonly<{
  entry: CreatedStockEntry;
  statements: readonly BatchStatement[];
}> => {
  const lot = create(
    {
      ...item,
      id: generateId<'StockLot'>(),
    },
    scope.now,
  );
  const event = makeCreatedEvent(lot, {
    id: generateId<'StockEvent'>(),
    operationId: scope.operationId,
    note,
  });

  return {
    entry: { lot, event },
    statements: [insertStockLot(db, lot), insertStockEvent(db, event)],
  };
};

export const createStock = async (
  ctx: StockCommandContext,
  command: CreateStockCommand,
): Promise<OperationResult<CreateStockResult>> => {
  assertNonEmptyItems(command.items);
  const items = command.items.map((item) => ({ ...item }));
  const note = command.note ?? null;

  const requestHash = await createRequestHash({
    kind: 'create_stock',
    command: {
      items: items.map((item) => ({
        ...item,
        expiresOn: item.expiresOn?.toString() ?? null,
      })),
      note: note,
    },
  });

  return runOperation({ ...ctx, requestHash }, 'create_stock', (scope) => {
    const plans = items.map((item) => planCreatedStockLot(ctx.db, scope, item, note));
    const created = plans.map((plan) => plan.entry);
    return {
      summary: summarizeFoodNames(
        created.map(({ lot }) => lot.foodName),
        '登録',
      ),
      statements: plans.flatMap((plan) => plan.statements),
      result: { created },
    };
  });
};
