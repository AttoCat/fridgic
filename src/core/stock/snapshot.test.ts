import { parseCalendarDate, parseInstant } from '@lib/clock';
import { describe, expect, it } from 'vitest';
import { InvariantViolationError, type StockLot, type StockLotId } from './domain';
import { fromSnapshot, StockLotSnapshot, toSnapshot } from './snapshot';

const createdAt = parseInstant('2026-11-19T15:30:00Z');
const occurredAt = parseInstant('2026-11-19T16:30:00Z');

const activeLot: StockLot = Object.freeze({
  id: 'testId' as StockLotId,
  foodName: 'りんご',
  category: 'vegetable',
  location: 'fridge',
  status: 'full',
  quantityText: '1個',
  expiresOn: parseCalendarDate('2026-11-20'),
  expiryType: 'use_by',
  expirySource: 'estimated',
  purchaseItemId: 'purchase-item-id',
  memo: '開封済み',
  version: 7,
  endedAt: null,
  createdAt,
  updatedAt: createdAt,
});

const closedLot: StockLot = Object.freeze({
  ...activeLot,
  status: 'closed',
  quantityText: '0',
  endedAt: occurredAt,
  updatedAt: occurredAt,
});

const voidedLot: StockLot = Object.freeze({
  ...activeLot,
  status: 'voided',
  endedAt: occurredAt,
  updatedAt: occurredAt,
});

const activeSnapshot = StockLotSnapshot.parse({
  id: 'testId',
  foodName: 'りんご',
  category: 'vegetable',
  location: 'fridge',
  status: 'full',
  quantityText: '1個',
  expiresOn: '2026-11-20',
  expiryType: 'use_by',
  expirySource: 'estimated',
  purchaseItemId: 'purchase-item-id',
  memo: '開封済み',
  version: 7,
  endedAt: null,
  createdAt: '2026-11-19T15:30:00Z',
  updatedAt: '2026-11-19T15:30:00Z',
});

describe('toSnapshot / fromSnapshot', () => {
  it.each([undefined, 0, -1, 1.5, Infinity, Number.MAX_SAFE_INTEGER + 1])(
    'versionが欠落・不正なsnapshotを拒否する: %s',
    (version) => {
      expect(StockLotSnapshot.safeParse({ ...activeSnapshot, version }).success).toBe(false);
    },
  );

  it('全フィールドを保持し、日付・時刻を文字列に変換する', () => {
    expect(toSnapshot(activeLot)).toEqual(activeSnapshot);
    expect(StockLotSnapshot.safeParse(toSnapshot(activeLot)).success).toBe(true);
  });

  it('文字列の日付・時刻からドメインの値へ復元する', () => {
    const lot = fromSnapshot(activeSnapshot);
    expect(lot).toEqual(activeLot);
    expect(lot.expiresOn?.equals(activeLot.expiresOn!)).toBe(true);
    expect(lot.createdAt.equals(createdAt)).toBe(true);
    expect(lot.updatedAt.equals(createdAt)).toBe(true);
  });

  it.each([activeLot, closedLot, voidedLot])('$status のJSON保存・復元で情報を失わない', (lot) => {
    const json: unknown = JSON.parse(JSON.stringify(toSnapshot(lot)));
    const restored = fromSnapshot(StockLotSnapshot.parse(json));
    expect(restored).toEqual(lot);
    expect(restored.endedAt?.equals(lot.endedAt!)).toBe(lot.endedAt === null ? undefined : true);
  });

  it('nullableな情報をnullのまま保存・復元する', () => {
    const lot: StockLot = {
      ...activeLot,
      expiresOn: null,
      expiryType: null,
      purchaseItemId: null,
      memo: null,
      version: 7,
    };
    const snapshot = toSnapshot(lot);
    expect(snapshot).toEqual({
      ...activeSnapshot,
      expiresOn: null,
      expiryType: null,
      purchaseItemId: null,
      memo: null,
      version: 7,
    });
    expect(fromSnapshot(snapshot)).toEqual(lot);
  });

  it('構造が正しくても不変条件を満たさないスナップショットは復元できない', () => {
    const snapshot = StockLotSnapshot.parse({
      ...activeSnapshot,
      status: 'closed',
      endedAt: occurredAt.toString(),
    });
    expect(() => fromSnapshot(snapshot)).toThrow(InvariantViolationError);
  });

  it.each([
    { expiresOn: '2026-13-01' },
    { createdAt: 'invalid-instant' },
    { updatedAt: 'invalid-instant' },
    { status: 'closed', quantityText: '0', endedAt: 'invalid-instant' },
  ])('不正な日付・時刻は復元できない: %j', (patch) => {
    const snapshot = StockLotSnapshot.parse({ ...activeSnapshot, ...patch });
    expect(() => fromSnapshot(snapshot)).toThrow(RangeError);
  });
});
