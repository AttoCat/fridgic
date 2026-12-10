import { parseInstant } from '@lib/clock';
import { describe, expect, it } from 'vitest';
import { InvariantViolationError, type Operation } from './domain';
import { fromSnapshot, OperationIdSchema, OperationSnapshotSchema, toSnapshot } from './snapshot';

const createdAt = parseInstant('2026-12-03T15:00:00Z');
const revertedAt = parseInstant('2026-12-03T15:10:00Z');

const operationId = OperationIdSchema.parse('op-1');
const targetOperationId = OperationIdSchema.parse('op-target');

const normalOperation: Operation = Object.freeze({
  id: operationId,
  kind: 'consume_stock',
  source: 'web',
  idempotencyKey: 'idem-1',
  summary: 'りんごを半分消費',
  requestHash: 'hash-1',
  createdAt,
  revertedAt: null,
  revertOfOperationId: null,
});

const revertedOperation: Operation = Object.freeze({
  ...normalOperation,
  revertedAt,
});

const undoOperation: Operation = Object.freeze({
  ...normalOperation,
  id: OperationIdSchema.parse('op-undo'),
  kind: 'undo',
  source: 'mcp',
  summary: '直前の操作を取り消し',
  revertOfOperationId: targetOperationId,
});

const normalSnapshot = OperationSnapshotSchema.parse({
  id: 'op-1',
  kind: 'consume_stock',
  source: 'web',
  idempotencyKey: 'idem-1',
  summary: 'りんごを半分消費',
  requestHash: 'hash-1',
  createdAt: '2026-12-03T15:00:00Z',
  revertedAt: null,
  revertOfOperationId: null,
});

describe('toSnapshot / fromSnapshot', () => {
  it('全フィールドを保持し、時刻を文字列に変換する', () => {
    expect(toSnapshot(normalOperation)).toEqual(normalSnapshot);
    expect(OperationSnapshotSchema.safeParse(toSnapshot(normalOperation)).success).toBe(true);
  });

  it('文字列の時刻からドメインの値へ復元する', () => {
    const restored = fromSnapshot(normalSnapshot);
    expect(restored).toEqual(normalOperation);
    expect(restored.createdAt.equals(createdAt)).toBe(true);
    expect(restored.revertedAt).toBeNull();
  });

  it.each([
    { label: '通常操作', operation: normalOperation },
    { label: '取消済み操作', operation: revertedOperation },
    { label: 'undo操作', operation: undoOperation },
  ])('$label のJSON保存・復元で情報を失わない', ({ operation }) => {
    const json: unknown = JSON.parse(JSON.stringify(toSnapshot(operation)));
    const restored = fromSnapshot(OperationSnapshotSchema.parse(json));
    expect(restored).toEqual(operation);
    expect(restored.createdAt.equals(operation.createdAt)).toBe(true);
    expect(
      restored.revertedAt === null
        ? operation.revertedAt === null
        : restored.revertedAt.equals(operation.revertedAt!),
    ).toBe(true);
  });

  it('オフセット付きのISO日時文字列から復元できる', () => {
    const snapshot = OperationSnapshotSchema.parse({
      ...normalSnapshot,
      createdAt: '2026-12-04T00:00:00+09:00',
      revertedAt: '2026-12-04T00:10:00+09:00',
    });
    const restored = fromSnapshot(snapshot);
    expect(restored.createdAt.equals(createdAt)).toBe(true);
    expect(restored.revertedAt?.equals(revertedAt)).toBe(true);
  });

  it.each([
    { id: '' },
    { kind: 'unknown_kind' },
    { source: 'cli' },
    { idempotencyKey: '' },
    { summary: '' },
    { requestHash: '' },
    { createdAt: 'not-a-datetime' },
    { createdAt: '2026-12-03T15:00:00' },
    { revertedAt: 'not-a-datetime' },
    { revertOfOperationId: '' },
  ])('構造が不正なスナップショットをスキーマで拒否する: %j', (patch) => {
    expect(OperationSnapshotSchema.safeParse({ ...normalSnapshot, ...patch }).success).toBe(false);
  });

  it.each([
    { label: 'summaryが空白のみ', patch: { summary: '   ' } },
    { label: 'undo以外でrevertOfOperationIdがある', patch: { revertOfOperationId: 'op-target' } },
    { label: 'undoなのにrevertOfOperationIdがnull', patch: { kind: 'undo' } },
    {
      label: 'revertedAtがcreatedAtより前',
      patch: { revertedAt: '2026-12-03T14:59:59Z' },
    },
  ])('構造が正しくても不変条件を満たさないスナップショットは復元できない: $label', ({ patch }) => {
    const snapshot = OperationSnapshotSchema.parse({ ...normalSnapshot, ...patch });
    expect(() => fromSnapshot(snapshot)).toThrow(InvariantViolationError);
  });
});
