import type { OperationResult } from '../../operations/runner';
import * as Lot from '../domain';
import { getLotById } from '../queries';
import { planLotTransition, runStockCommand, type StockCommandContext } from './shared';
import { summarizeFoodNames } from './summary';

export type MoveLotCommand = Lot.MoveLotInput &
  Readonly<{
    lotId: Lot.StockLotId;
    note?: string | null;
  }>;

export const moveLot = async (
  ctx: StockCommandContext,
  command: MoveLotCommand,
): Promise<OperationResult> => {
  return runStockCommand(
    ctx,
    'move_lot',
    { lotId: command.lotId, location: command.location, note: command.note },
    async (scope, note) => {
      const current = await getLotById(ctx.db, command.lotId);
      const next = Lot.move(current, { location: command.location }, scope.now);
      return {
        summary: summarizeFoodNames([next.foodName], '移動'),
        statements: planLotTransition(ctx.db, scope, { eventType: 'move' }, current, next, note),
      };
    },
  );
};
