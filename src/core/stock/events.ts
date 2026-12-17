import { idSchema, type Id } from '@lib/id';
import { z } from 'zod';
import { type OperationId } from '../operations/domain';
import { OperationIdSchema } from '../operations/snapshot';
import { ADJUST_REASONS, DISCARD_REASONS, type EventType } from './constants';
import type { ActiveStockLot, StockLot } from './domain';
import { StockLotIdSchema, StockLotSnapshot, toSnapshot } from './snapshot';

export type StockEventId = Id<'StockEvent'>;

export const StockEventIdSchema = idSchema<'StockEvent'>();

const BaseStockEvent = z.object({
  id: StockEventIdSchema,
  lotId: StockLotIdSchema,
  lotVersion: StockLotSnapshot.shape.version,
  operationId: OperationIdSchema,
  note: z.string().nullable(),
  revertedAt: z.string().nullable(),
  createdAt: z.string(),
  beforeState: StockLotSnapshot,
  afterState: StockLotSnapshot,
  reason: z.null(),
  revertOfEventId: z.null(),
});

const CreatedStockEventSchema = BaseStockEvent.extend({
  eventType: z.literal('create'),
  beforeState: z.null(),
});

const TransitionStockEventSchema = z.discriminatedUnion('eventType', [
  BaseStockEvent.extend({ eventType: z.literal('split') }),
  BaseStockEvent.extend({ eventType: z.literal('edit') }),
  BaseStockEvent.extend({ eventType: z.literal('adjust'), reason: z.enum(ADJUST_REASONS) }),
  BaseStockEvent.extend({ eventType: z.literal('consume') }),
  BaseStockEvent.extend({ eventType: z.literal('move') }),
  BaseStockEvent.extend({ eventType: z.literal('discard'), reason: z.enum(DISCARD_REASONS) }),
  BaseStockEvent.extend({ eventType: z.literal('void') }),
]);

const RevertStockEventSchema = BaseStockEvent.extend({
  eventType: z.literal('revert'),
  revertOfEventId: StockEventIdSchema,
});

export const StockEventSchema = z.discriminatedUnion('eventType', [
  CreatedStockEventSchema,
  ...TransitionStockEventSchema.options,
  RevertStockEventSchema,
]);

export type StockEvent = z.infer<typeof StockEventSchema>;
export type CreatedStockEvent = z.infer<typeof CreatedStockEventSchema>;
export type TransitionStockEvent = z.infer<typeof TransitionStockEventSchema>;
export type RevertStockEvent = z.infer<typeof RevertStockEventSchema>;

export type StockEventMeta = Readonly<{
  id: StockEventId;
  operationId: OperationId;
  note?: string | null;
}>;

export const makeCreatedEvent = (
  created: ActiveStockLot,
  meta: StockEventMeta,
): CreatedStockEvent => {
  if (created.version !== 1) {
    throw new Error('Created lot must have version 1');
  }
  return CreatedStockEventSchema.parse({
    id: meta.id,
    lotId: created.id,
    lotVersion: created.version,
    operationId: meta.operationId,
    eventType: 'create',
    beforeState: null,
    afterState: toSnapshot(created),
    revertOfEventId: null,
    reason: null,
    note: meta.note ?? null,
    createdAt: created.createdAt.toString(),
    revertedAt: null,
  });
};

export type TransitionEventInput =
  | Readonly<{
      eventType: 'adjust';
      reason: Extract<TransitionStockEvent, { eventType: 'adjust' }>['reason'];
    }>
  | Readonly<{
      eventType: 'discard';
      reason: Extract<TransitionStockEvent, { eventType: 'discard' }>['reason'];
    }>
  | Readonly<{
      eventType: Exclude<TransitionStockEvent['eventType'], 'adjust' | 'discard'>;
      reason?: null;
    }>;

export const makeTransitionEvent = (
  input: TransitionEventInput,
  before: StockLot,
  after: StockLot,
  meta: StockEventMeta,
): TransitionStockEvent => {
  if (before.id !== after.id) {
    throw new Error('Lot ID mismatch between before and after');
  }
  if (after.version !== before.version + 1) {
    throw new Error('Lot version must increment by 1');
  }
  return TransitionStockEventSchema.parse({
    id: meta.id,
    lotId: after.id,
    lotVersion: after.version,
    operationId: meta.operationId,
    eventType: input.eventType,
    beforeState: toSnapshot(before),
    afterState: toSnapshot(after),
    revertOfEventId: null,
    reason: input.reason ?? null,
    note: meta.note ?? null,
    createdAt: after.updatedAt.toString(),
    revertedAt: null,
  });
};

export const canRevertEvent = (targetEvent: StockEvent) => {
  return targetEvent.revertedAt === null && targetEvent.eventType !== 'revert';
};

export const makeRevertEvent = (
  targetEvent: StockEvent,
  current: StockLot,
  after: StockLot,
  meta: StockEventMeta,
): RevertStockEvent => {
  if (!canRevertEvent(targetEvent)) {
    throw new Error('Target event cannot be reverted');
  }
  if (current.id !== targetEvent.lotId || after.id !== targetEvent.lotId) {
    throw new Error('Lot ID mismatch on revert');
  }
  if (current.version !== targetEvent.lotVersion) {
    throw new Error('Lot has changed since target event');
  }
  if (after.version !== current.version + 1) {
    throw new Error('Lot version must increment by 1');
  }
  return RevertStockEventSchema.parse({
    id: meta.id,
    lotId: after.id,
    lotVersion: after.version,
    operationId: meta.operationId,
    eventType: 'revert',
    beforeState: toSnapshot(current),
    afterState: toSnapshot(after),
    revertOfEventId: targetEvent.id,
    reason: null,
    note: meta.note ?? null,
    createdAt: after.updatedAt.toString(),
    revertedAt: null,
  });
};

// 以下は EVENT_TYPES と StockEventSchema の対応をコンパイル時に検知するためのもの
type MissingInSchema = Exclude<EventType, StockEvent['eventType']>;
type ExtraInSchema = Exclude<StockEvent['eventType'], EventType>;
type AssertExhaustive = [MissingInSchema, ExtraInSchema] extends [never, never] ? true : never;
const _assertExhaustive: AssertExhaustive = true;
