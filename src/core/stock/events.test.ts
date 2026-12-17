import { parseInstant } from '@lib/clock';
import { describe, expect, expectTypeOf, it } from 'vitest';
import type { OperationId } from '../operations/domain';
import { EVENT_TYPES, type EventType } from './constants';
import { create } from './domain';
import {
  makeCreatedEvent,
  makeRevertEvent,
  makeTransitionEvent,
  StockEventIdSchema,
  StockEventSchema,
  type TransitionEventInput,
} from './events';
import { StockLotIdSchema, toSnapshot } from './snapshot';

const createdAt = parseInstant('2026-11-30T00:00:00Z');

const lot = create(
  {
    id: StockLotIdSchema.parse('lot-id'),
    foodName: 'りんご',
    category: 'vegetable',
    location: 'fridge',
    status: 'full',
    quantityText: '1個',
    expiresOn: null,
    expiryType: null,
    expirySource: 'estimated',
    purchaseItemId: null,
    memo: null,
  },
  createdAt,
);
const snapshot = toSnapshot(lot);

const baseEvent = {
  id: 'event-id',
  lotId: snapshot.id,
  lotVersion: snapshot.version,
  operationId: 'operation-id',
  note: null,
  revertedAt: null,
  createdAt: snapshot.createdAt,
  beforeState: snapshot,
  afterState: snapshot,
  reason: null,
  revertOfEventId: null,
};

const otherLotId = StockLotIdSchema.parse('other-lot');
const updatedAt = parseInstant('2026-11-30T01:00:00Z');
const meta = {
  id: StockEventIdSchema.parse('event-id'),
  operationId: 'operation-id' as OperationId,
};

describe('makeCreatedEvent', () => {
  it('作成時刻とversionを使い、変更前の状態を持たない', () => {
    const event = makeCreatedEvent(lot, meta);
    expect(event).toEqual({ ...baseEvent, eventType: 'create', beforeState: null });
    expectTypeOf(event.eventType).toEqualTypeOf<'create'>();
  });

  it('作成済みロットの更新をcreateとして記録できない', () => {
    expect(() => makeCreatedEvent({ ...lot, version: 2, updatedAt }, meta)).toThrow(
      'Created lot must have version 1',
    );
  });

  it('versionは1でなければいけない', () => {
    expect(() => makeCreatedEvent({ ...lot, version: 2 }, meta)).toThrow(
      'Created lot must have version 1',
    );
  });
});

describe('makeTransitionEvent', () => {
  const before = lot;
  const after = { ...lot, version: 2, updatedAt };

  it('before/after・version・更新時刻を記録する', () => {
    expect(makeTransitionEvent({ eventType: 'consume' }, before, after, meta)).toEqual({
      ...baseEvent,
      eventType: 'consume',
      lotVersion: 2,
      afterState: { ...snapshot, version: 2, updatedAt: updatedAt.toString() },
      createdAt: updatedAt.toString(),
    });
  });

  it.each([1, 3])('versionを1進めない更新は拒否する: %s', (version) => {
    expect(() =>
      makeTransitionEvent({ eventType: 'consume' }, before, { ...after, version }, meta),
    ).toThrow('Lot version must increment by 1');
  });

  it('別ロットへの更新は拒否する', () => {
    expect(() =>
      makeTransitionEvent({ eventType: 'move' }, before, { ...after, id: otherLotId }, meta),
    ).toThrow('Lot ID mismatch');
  });

  it('adjustとdiscardの理由を記録する', () => {
    expect(
      makeTransitionEvent({ eventType: 'adjust', reason: 'reconciliation' }, before, after, meta)
        .reason,
    ).toBe('reconciliation');
    expect(
      makeTransitionEvent({ eventType: 'discard', reason: 'expired' }, before, after, meta).reason,
    ).toBe('expired');
  });

  it('editイベントを理由なしで記録できる', () => {
    const edited = { ...after, foodName: '青りんご' };
    expect(makeTransitionEvent({ eventType: 'edit' }, before, edited, meta)).toEqual({
      ...baseEvent,
      eventType: 'edit',
      lotVersion: 2,
      afterState: {
        ...snapshot,
        foodName: '青りんご',
        version: 2,
        updatedAt: updatedAt.toString(),
      },
      createdAt: updatedAt.toString(),
    });
  });

  it('型を迂回した不正な理由も実行時に拒否する', () => {
    const input = { eventType: 'consume', reason: 'expired' } as unknown as TransitionEventInput;
    expect(() => makeTransitionEvent(input, before, after, meta)).toThrow();
  });
});

describe('makeRevertEvent', () => {
  const current = { ...lot, version: 2, updatedAt };
  const revertedAt = parseInstant('2026-11-30T02:00:00Z');
  const restored = { ...lot, version: 3, updatedAt: revertedAt };
  const target = makeTransitionEvent({ eventType: 'consume' }, lot, current, meta);
  const revertMeta = { ...meta, id: StockEventIdSchema.parse('revert-event') };

  it('取消対象を参照し、versionを進めたイベントを作る', () => {
    const event = makeRevertEvent(target, current, restored, revertMeta);
    expect(event).toEqual({
      ...baseEvent,
      id: revertMeta.id,
      eventType: 'revert',
      lotVersion: 3,
      beforeState: { ...snapshot, version: 2, updatedAt: updatedAt.toString() },
      afterState: { ...snapshot, version: 3, updatedAt: revertedAt.toString() },
      revertOfEventId: target.id,
      createdAt: revertedAt.toString(),
    });
    expectTypeOf(event.eventType).toEqualTypeOf<'revert'>();
  });

  it('作成イベントの取消も記録できる', () => {
    const created = makeCreatedEvent(lot, meta);
    const voided = { ...lot, version: 2, updatedAt: revertedAt };
    expect(makeRevertEvent(created, lot, voided, revertMeta).revertOfEventId).toBe(created.id);
  });

  it('取消済みイベントを再度取り消せない', () => {
    expect(() =>
      makeRevertEvent(
        { ...target, revertedAt: revertedAt.toString() },
        current,
        restored,
        revertMeta,
      ),
    ).toThrow('Target event cannot be reverted');
  });

  it('取消イベント自体を取り消せない', () => {
    const revertEvent = makeRevertEvent(target, current, restored, revertMeta);
    expect(() => makeRevertEvent(revertEvent, restored, { ...restored, version: 4 }, meta)).toThrow(
      'Target event cannot be reverted',
    );
  });

  it('後続変更のあるロットを取り消せない', () => {
    const newer = { ...current, version: 3 };
    expect(() => makeRevertEvent(target, newer, { ...newer, version: 4 }, revertMeta)).toThrow(
      'Lot has changed since target event',
    );
  });

  it.each([
    ['取消前ロット', { ...current, id: otherLotId }, restored],
    ['取消後ロット', current, { ...restored, id: otherLotId }],
  ] as const)('別ロットの%sを拒否する', (_, before, after) => {
    expect(() => makeRevertEvent(target, before, after, revertMeta)).toThrow(
      'Lot ID mismatch on revert',
    );
  });

  it.each([1, 2, 4])('versionを1進めない取消は拒否する: %s', (version) => {
    expect(() => makeRevertEvent(target, current, { ...restored, version }, revertMeta)).toThrow(
      'Lot version must increment by 1',
    );
  });
});

describe('StockEventSchema', () => {
  const validEventFor = (eventType: EventType) => ({
    ...baseEvent,
    eventType,
    beforeState: eventType === 'create' ? null : snapshot,
    reason: eventType === 'adjust' ? 'reconciliation' : eventType === 'discard' ? 'expired' : null,
    revertOfEventId: eventType === 'revert' ? 'original-event-id' : null,
  });

  it('create では変更前の状態を持てない', () => {
    expect(StockEventSchema.safeParse({ ...baseEvent, eventType: 'create' }).success).toBe(false);
  });

  it.each(EVENT_TYPES.filter((type) => type !== 'create'))(
    '%s では変更前の状態が必要',
    (eventType) => {
      const event = validEventFor(eventType);
      expect(StockEventSchema.safeParse({ ...event, beforeState: null }).success).toBe(false);
    },
  );

  it.each([
    { eventType: 'adjust', reason: null },
    { eventType: 'adjust', reason: 'expired' },
    { eventType: 'discard', reason: null },
    { eventType: 'discard', reason: 'reconciliation' },
    { eventType: 'consume', reason: 'expired' },
    { eventType: 'edit', reason: 'reconciliation' },
  ])('イベントと対応しない理由を拒否する: %j', (fields) => {
    expect(StockEventSchema.safeParse({ ...baseEvent, ...fields }).success).toBe(false);
  });

  it('revert では取消対象が必要', () => {
    expect(
      StockEventSchema.safeParse({ ...baseEvent, eventType: 'revert', revertOfEventId: null })
        .success,
    ).toBe(false);
  });

  it('通常の変更イベントは取消対象を持てない', () => {
    expect(
      StockEventSchema.safeParse({
        ...baseEvent,
        eventType: 'consume',
        revertOfEventId: 'original-event-id',
      }).success,
    ).toBe(false);
  });

  it('空のoperationIdを拒否し、パース結果はOperationId型になる', () => {
    expect(
      StockEventSchema.safeParse({ ...validEventFor('create'), operationId: '' }).success,
    ).toBe(false);
    const parsed = StockEventSchema.parse(validEventFor('create'));
    expectTypeOf(parsed.operationId).toEqualTypeOf<OperationId>();
  });
});
