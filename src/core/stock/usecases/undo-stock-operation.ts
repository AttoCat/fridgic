import { createRequestHash } from '@lib/hash';
import { generateId } from '@lib/id';
import { isStockOperationKind } from '../../operations/constants';
import type { OperationId } from '../../operations/domain';
import {
  OperationNotRevertibleError,
  runOperation,
  type OperationResult,
} from '../../operations/runner';
import { revert, StockLotNotFoundError } from '../domain';
import { makeRevertEvent } from '../events';
import { findStockEventsByOperationId, getLotsByIds } from '../queries';
import { fromSnapshot } from '../snapshot';
import { insertStockEvent, markStockEventReverted, updateStockLot } from '../statements';
import type { StockCommandContext } from './shared';
import { summarizeFoodNames } from './summary';

export type UndoStockCommand = Readonly<{
  targetOperationId: OperationId;
  note?: string | null;
}>;

export const undoStockOperation = async (
  ctx: StockCommandContext,
  command: UndoStockCommand,
): Promise<OperationResult> => {
  const targetOperationId = command.targetOperationId;
  const note = command.note ?? null;
  const requestHash = await createRequestHash({
    kind: 'undo',
    command: {
      targetOperationId,
      note,
    },
  });

  return runOperation(
    { ...ctx, requestHash, revertOfOperationId: targetOperationId },
    'undo',
    async (scope) => {
      if (!isStockOperationKind(scope.targetOperation.kind)) {
        throw new OperationNotRevertibleError(
          scope.targetOperation.id,
          `operation kind "${scope.targetOperation.kind}" is not supported by undoStockOperation.`,
        );
      }

      const events = await findStockEventsByOperationId(ctx.db, scope.targetOperation.id);
      if (events.length === 0) {
        throw new Error('Target operation has no stock events');
      }

      const lotIds = Array.from(new Set(events.map((event) => event.lotId)));
      const lots = await getLotsByIds(ctx.db, lotIds);
      const lotsById = new Map(lots.map((lot) => [lot.id, lot]));

      const plans = events.map((event) => {
        const lot = lotsById.get(event.lotId);
        if (!lot) {
          throw new StockLotNotFoundError(event.lotId);
        }
        const before = event.beforeState === null ? null : fromSnapshot(event.beforeState);
        const revertedLot = revert(lot, before, scope.now);
        const newEvent = makeRevertEvent(event, lot, revertedLot, {
          id: generateId<'StockEvent'>(),
          operationId: scope.operationId,
          note,
        });
        return {
          lot: revertedLot,
          statements: [
            updateStockLot(ctx.db, revertedLot, lot.version),
            insertStockEvent(ctx.db, newEvent),
            markStockEventReverted(ctx.db, event.id, scope.now),
          ],
        };
      });

      return {
        summary: summarizeFoodNames(
          plans.map(({ lot }) => lot.foodName),
          '取り消し',
        ),
        statements: plans.flatMap((plan) => plan.statements),
      };
    },
  );
};
