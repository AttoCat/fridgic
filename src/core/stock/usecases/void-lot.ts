import type { OperationResult } from '../../operations/runner';
import * as Lot from '../domain';
import { getLotById } from '../queries';
import { planLotTransition, runStockCommand, type StockCommandContext } from './shared';
import { summarizeFoodNames } from './summary';

export type VoidLotCommand = Readonly<{
  lotId: Lot.StockLotId;
  note?: string | null;
}>;

export const voidLot = async (
  ctx: StockCommandContext,
  command: VoidLotCommand,
): Promise<OperationResult> => {
  return runStockCommand(
    ctx,
    'void_lot',
    { lotId: command.lotId, note: command.note },
    async (scope, note) => {
      const current = await getLotById(ctx.db, command.lotId);
      const next = Lot.void(current, scope.now);
      return {
        summary: summarizeFoodNames([next.foodName], '無効化'),
        statements: planLotTransition(ctx.db, scope, { eventType: 'void' }, current, next, note),
      };
    },
  );
};
