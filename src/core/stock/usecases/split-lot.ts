import { generateId } from '@lib/id';
import type { OperationResult } from '../../operations/runner';
import * as Lot from '../domain';
import { getLotById } from '../queries';
import {
  assertNonEmptyItems,
  mapNonEmpty,
  planLotCreation,
  planLotTransition,
  runStockCommand,
  type NonEmptyArray,
  type StockCommandContext,
} from './shared';
import { summarizeFoodNames } from './summary';

export type SplitLotChildItem = Omit<Lot.SplitLotChildInput, 'id'>;

export type SplitLotCommand = Readonly<{
  lotId: Lot.StockLotId;
  source: Lot.SplitLotInput['source'];
  children: NonEmptyArray<SplitLotChildItem>;
  note?: string | null;
}>;

const toSplitSource = (source: Lot.SplitLotInput['source']): Lot.SplitLotInput['source'] =>
  source.status === 'closed'
    ? { status: 'closed' }
    : { status: source.status, quantityText: source.quantityText };

export const splitLot = async (
  ctx: StockCommandContext,
  command: SplitLotCommand,
): Promise<OperationResult> => {
  assertNonEmptyItems(command.children);
  const source = toSplitSource(command.source);
  const normalizedChildren = mapNonEmpty(command.children, (child) => ({ ...child }));

  return runStockCommand(
    ctx,
    'split_lot',
    {
      lotId: command.lotId,
      source,
      children: normalizedChildren,
      note: command.note,
    },
    async (scope, note) => {
      const current = await getLotById(ctx.db, command.lotId);
      const childrenWithIds = mapNonEmpty(normalizedChildren, (child) => ({
        ...child,
        id: generateId<'StockLot'>(),
      }));

      const { remaining, extracted } = Lot.split(
        current,
        { source, children: childrenWithIds },
        scope.now,
      );

      return {
        summary: summarizeFoodNames([remaining.foodName], '分割'),
        statements: [
          ...planLotTransition(ctx.db, scope, { eventType: 'split' }, current, remaining, note),
          ...extracted.flatMap((child) => planLotCreation(ctx.db, scope, child, note)),
        ],
      };
    },
  );
};
