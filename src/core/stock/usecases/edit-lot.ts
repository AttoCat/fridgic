import type { OperationResult } from '../../operations/runner';
import * as Lot from '../domain';
import { getLotById } from '../queries';
import { planLotTransition, runStockCommand, type StockCommandContext } from './shared';
import { summarizeFoodNames } from './summary';

export type EditLotCommand = Readonly<{
  lotId: Lot.StockLotId;
  patch: Lot.EditLotInput;
  note?: string | null;
}>;

export const editLot = async (
  ctx: StockCommandContext,
  command: EditLotCommand,
): Promise<OperationResult> => {
  return runStockCommand(ctx, 'edit_lot', command, async (scope, note) => {
    const current = await getLotById(ctx.db, command.lotId);
    const next = Lot.edit(current, command.patch, scope.now);
    return {
      summary: summarizeFoodNames([next.foodName], '更新'),
      statements: planLotTransition(ctx.db, scope, { eventType: 'edit' }, current, next, note),
    };
  });
};
