import { parseInstant } from '@lib/clock';
import { describe, expect, it } from 'vitest';
import {
  assertInvariants,
  createOperation,
  InvariantViolationError,
  type CreateOperationInput,
  type Operation,
  type OperationId,
} from './domain';
import { OperationIdSchema } from './snapshot';

const createdAt = parseInstant('2026-12-03T15:00:00Z');
const revertedAt = parseInstant('2026-12-03T15:10:00Z');
const beforeCreation = parseInstant('2026-12-03T14:59:59Z');

const operationId = OperationIdSchema.parse('op-1');
const targetOperationId = OperationIdSchema.parse('op-target');

const baseInput: CreateOperationInput = Object.freeze({
  id: operationId,
  kind: 'consume_stock',
  source: 'web',
  idempotencyKey: 'idem-1',
  summary: 'りんごを半分消費',
  requestHash: 'hash-1',
  createdAt,
  revertOfOperationId: null,
});

const undoInput: CreateOperationInput = Object.freeze({
  ...baseInput,
  id: OperationIdSchema.parse('op-undo'),
  kind: 'undo',
  summary: '直前の操作を取り消し',
  revertOfOperationId: targetOperationId,
});

const baseOperation: Operation = Object.freeze({
  ...baseInput,
  revertedAt: null,
});

const undoOperation: Operation = Object.freeze({
  ...undoInput,
  revertedAt: null,
});

describe('assertInvariants', () => {
  it('通常の操作を受け入れる', () => {
    expect(() => assertInvariants(baseOperation)).not.toThrow();
  });

  it('取消済みの通常操作を受け入れる', () => {
    expect(() => assertInvariants({ ...baseOperation, revertedAt })).not.toThrow();
    expect(() => assertInvariants({ ...baseOperation, revertedAt: createdAt })).not.toThrow();
  });

  it('undo 操作を受け入れる', () => {
    expect(() => assertInvariants(undoOperation)).not.toThrow();
  });

  const invalidOperations: { name: string; operation: Operation }[] = [
    {
      name: 'IDが空文字である',
      operation: { ...baseOperation, id: '' as OperationId },
    },
    {
      name: 'IDが空白のみである',
      operation: { ...baseOperation, id: '   ' as OperationId },
    },
    {
      name: 'summaryが空白のみである',
      operation: { ...baseOperation, summary: '  ' },
    },
    {
      name: 'requestHashが空白のみである',
      operation: { ...baseOperation, requestHash: '  ' },
    },
    {
      name: 'idempotencyKeyが空白のみである',
      operation: { ...baseOperation, idempotencyKey: '  ' },
    },
    {
      name: 'undo以外でrevertOfOperationIdがある',
      operation: { ...baseOperation, revertOfOperationId: targetOperationId },
    },
    {
      name: 'undo以外でrevertOfOperationIdが空文字',
      operation: { ...baseOperation, revertOfOperationId: '' as OperationId },
    },
    {
      name: 'undoなのにrevertOfOperationIdがnull',
      operation: { ...undoOperation, revertOfOperationId: null },
    },
    {
      name: 'undoなのにrevertOfOperationIdが空文字',
      operation: { ...undoOperation, revertOfOperationId: '' as OperationId },
    },
    {
      name: 'undoなのにrevertOfOperationIdが空白のみ',
      operation: { ...undoOperation, revertOfOperationId: '   ' as OperationId },
    },
    {
      name: 'undoが自分自身を参照している',
      operation: { ...undoOperation, revertOfOperationId: undoOperation.id },
    },
    {
      name: 'undoにrevertedAtがある',
      operation: { ...undoOperation, revertedAt },
    },
    {
      name: 'revertedAtがcreatedAtより前である',
      operation: { ...baseOperation, revertedAt: beforeCreation },
    },
  ];

  it.each(invalidOperations)('$name 場合は拒否する', ({ operation }) => {
    expect(() => assertInvariants(operation)).toThrow(InvariantViolationError);
  });
});

describe('createOperation', () => {
  it('通常操作をrevertedAt=nullで生成する', () => {
    expect(createOperation(baseInput)).toEqual(baseOperation);
  });

  it('undo操作をrevertedAt=nullで生成する', () => {
    expect(createOperation(undoInput)).toEqual(undoOperation);
  });

  it('不変条件を満たさない入力は拒否する', () => {
    expect(() => createOperation({ ...baseInput, summary: '   ' })).toThrow(
      InvariantViolationError,
    );
    expect(() =>
      createOperation({ ...baseInput, kind: 'undo', revertOfOperationId: null }),
    ).toThrow(InvariantViolationError);
  });
});
