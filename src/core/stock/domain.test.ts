import { parseCalendarDate, parseInstant, type Instant } from '@lib/clock';
import { describe, expect, it } from 'vitest';
import { ACTIVE_STATUSES, ENDED_STATUSES, LOCATIONS, STATUSES } from './constants';
import type { SplitLotInput, StockLot, UncheckedStockLot } from './domain';
import * as Lot from './domain';
import { StockLotSnapshot, toSnapshot } from './snapshot';
import { InvalidTransitionError } from './transition';

const createdAt = parseInstant('2026-11-19T15:30:00Z');
const occurredAt = parseInstant('2026-11-19T16:30:00Z');
const beforeCreation = parseInstant('2026-11-19T15:29:59Z');

const activeLot: StockLot = Object.freeze({
  id: 'testId' as Lot.StockLotId,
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
  version: 1,
  endedAt: null,
  createdAt,
  updatedAt: createdAt,
});

const closedLot: StockLot = Object.freeze({
  ...activeLot,
  status: 'closed',
  quantityText: '0',
  version: 3,
  endedAt: occurredAt,
  updatedAt: occurredAt,
});

const voidedLot: StockLot = Object.freeze({
  ...activeLot,
  status: 'voided',
  endedAt: occurredAt,
  updatedAt: occurredAt,
});

const endedLots = [closedLot, voidedLot];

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
  version: 1,
  endedAt: null,
  createdAt: '2026-11-19T15:30:00Z',
  updatedAt: '2026-11-19T15:30:00Z',
});

describe('create', () => {
  it('作成・更新時刻を設定し、有効なロットを作成する', () => {
    expect(Lot.create(activeLot, occurredAt)).toEqual({
      ...activeLot,
      createdAt: occurredAt,
      version: 1,
      updatedAt: occurredAt,
    });
  });

  it.each(['foodName', 'quantityText'] as const)('%s が空白のみの場合は拒否する', (field) => {
    expect(() => Lot.create({ ...activeLot, [field]: '  ' }, occurredAt)).toThrow(
      Lot.InvariantViolationError,
    );
  });
});

describe('edit', () => {
  it('指定したメタデータだけを更新し、その他の情報を保持してversionを進める', () => {
    const newExpiry = parseCalendarDate('2026-11-25');
    expect(
      Lot.edit(
        activeLot,
        {
          foodName: '王林りんご',
          category: 'other',
          expiresOn: newExpiry,
          expiryType: 'best_before',
          expirySource: 'user_input',
          memo: '甘め',
        },
        occurredAt,
      ),
    ).toEqual({
      ...activeLot,
      foodName: '王林りんご',
      category: 'other',
      expiresOn: newExpiry,
      expiryType: 'best_before',
      expirySource: 'user_input',
      memo: '甘め',
      version: 2,
      updatedAt: occurredAt,
    });
  });

  it('一部フィールドのみ指定でき、undefinedプロパティで既存値を消さない', () => {
    expect(Lot.edit(activeLot, { foodName: '青りんご', memo: undefined }, occurredAt)).toEqual({
      ...activeLot,
      foodName: '青りんご',
      memo: activeLot.memo,
      version: 2,
      updatedAt: occurredAt,
    });
  });

  it('nullableフィールド（memo・期限）を明示的にnullへクリアできる', () => {
    expect(
      Lot.edit(
        activeLot,
        {
          expiresOn: null,
          expiryType: null,
          expirySource: 'estimated',
          memo: null,
        },
        occurredAt,
      ),
    ).toEqual({
      ...activeLot,
      expiresOn: null,
      expiryType: null,
      expirySource: 'estimated',
      memo: null,
      version: 2,
      updatedAt: occurredAt,
    });
  });

  it('closed済みロットのメタデータも状態や終了時刻を保ったまま編集できる', () => {
    const editedAt = parseInstant('2026-11-19T17:30:00Z');
    expect(Lot.edit(closedLot, { foodName: 'ふじりんご', memo: '使い切りメモ' }, editedAt)).toEqual(
      {
        ...closedLot,
        foodName: 'ふじりんご',
        memo: '使い切りメモ',
        version: 4,
        updatedAt: editedAt,
      },
    );
  });

  it('voidedロットは編集できない', () => {
    expect(() => Lot.edit(voidedLot, { foodName: '別名' }, occurredAt)).toThrow(
      InvalidTransitionError,
    );
  });

  it.each([
    ['空オブジェクト', {}],
    ['全フィールドがundefined', { foodName: undefined, memo: undefined }],
    ['編集対象外のキーのみ', { location: 'freezer' } as unknown as Lot.EditLotInput],
  ] as const)('変更対象が指定されていない場合（%s）は拒否する', (_, input) => {
    expect(() => Lot.edit(activeLot, input, occurredAt)).toThrow(Lot.InvariantViolationError);
  });

  it.each([
    ['空白のみのfoodName', { foodName: '   ' }],
    ['expiresOnだけnull', { expiresOn: null }],
    ['expiryTypeだけnull', { expiryType: null }],
    [
      'user_inputなのに期限をnullにする',
      { expirySource: 'user_input' as const, expiresOn: null, expiryType: null },
    ],
  ] as const)('不変条件に違反する編集（%s）は拒否する', (_, input) => {
    expect(() => Lot.edit(activeLot, input, occurredAt)).toThrow(Lot.InvariantViolationError);
  });
});

describe('edit', () => {
  it('指定したメタデータだけを更新し、その他の情報を保持してversionを進める', () => {
    const newExpiry = parseCalendarDate('2026-11-25');
    expect(
      Lot.edit(
        activeLot,
        {
          foodName: '王林りんご',
          category: 'other',
          expiresOn: newExpiry,
          expiryType: 'best_before',
          expirySource: 'user_input',
          memo: '甘め',
        },
        occurredAt,
      ),
    ).toEqual({
      ...activeLot,
      foodName: '王林りんご',
      category: 'other',
      expiresOn: newExpiry,
      expiryType: 'best_before',
      expirySource: 'user_input',
      memo: '甘め',
      version: 2,
      updatedAt: occurredAt,
    });
  });

  it('一部フィールドのみ指定でき、undefinedプロパティで既存値を消さない', () => {
    expect(Lot.edit(activeLot, { foodName: '青りんご', memo: undefined }, occurredAt)).toEqual({
      ...activeLot,
      foodName: '青りんご',
      memo: activeLot.memo,
      version: 2,
      updatedAt: occurredAt,
    });
  });

  it('nullableフィールド（memo・期限）を明示的にnullへクリアできる', () => {
    expect(
      Lot.edit(
        activeLot,
        {
          expiresOn: null,
          expiryType: null,
          expirySource: 'estimated',
          memo: null,
        },
        occurredAt,
      ),
    ).toEqual({
      ...activeLot,
      expiresOn: null,
      expiryType: null,
      expirySource: 'estimated',
      memo: null,
      version: 2,
      updatedAt: occurredAt,
    });
  });

  it('closed済みロットのメタデータも状態や終了時刻を保ったまま編集できる', () => {
    const editedAt = parseInstant('2026-11-19T17:30:00Z');
    expect(Lot.edit(closedLot, { foodName: 'ふじりんご', memo: '使い切りメモ' }, editedAt)).toEqual(
      {
        ...closedLot,
        foodName: 'ふじりんご',
        memo: '使い切りメモ',
        version: 4,
        updatedAt: editedAt,
      },
    );
  });

  it('voidedロットは編集できない', () => {
    expect(() => Lot.edit(voidedLot, { foodName: '別名' }, occurredAt)).toThrow(
      InvalidTransitionError,
    );
  });

  it.each([
    ['空オブジェクト', {}],
    ['全フィールドがundefined', { foodName: undefined, memo: undefined }],
    ['編集対象外のキーのみ', { location: 'freezer' } as unknown as Lot.EditLotInput],
  ] as const)('変更対象が指定されていない場合（%s）は拒否する', (_, input) => {
    expect(() => Lot.edit(activeLot, input, occurredAt)).toThrow(Lot.InvariantViolationError);
  });

  it.each([
    ['空白のみのfoodName', { foodName: '   ' }],
    ['expiresOnだけnull', { expiresOn: null }],
    ['expiryTypeだけnull', { expiryType: null }],
    [
      'user_inputなのに期限をnullにする',
      { expirySource: 'user_input' as const, expiresOn: null, expiryType: null },
    ],
  ] as const)('不変条件に違反する編集（%s）は拒否する', (_, input) => {
    expect(() => Lot.edit(activeLot, input, occurredAt)).toThrow(Lot.InvariantViolationError);
  });
});

describe('consume', () => {
  it('部分消費すると残量・状態・更新時刻を変更し、その他の情報を保持する', () => {
    expect(Lot.consume(activeLot, { quantityText: '1/2個', status: 'half' }, occurredAt)).toEqual({
      ...activeLot,
      quantityText: '1/2個',
      status: 'half',
      version: 2,
      updatedAt: occurredAt,
    });
  });

  it('残量段階が同じでも数量テキストを更新できる', () => {
    const lot: StockLot = { ...activeLot, status: 'low', quantityText: '2切れ' };
    expect(Lot.consume(lot, { status: 'low', quantityText: '1切れ' }, occurredAt)).toEqual({
      ...lot,
      quantityText: '1切れ',
      version: 2,
      updatedAt: occurredAt,
    });
  });

  it.each(ACTIVE_STATUSES)('%sから使い切ると残量を0にし、終了・更新時刻を設定する', (status) => {
    const lot: StockLot = { ...activeLot, status };
    expect(Lot.consume(lot, { status: 'closed' }, occurredAt)).toEqual({
      ...lot,
      status: 'closed',
      quantityText: '0',
      endedAt: occurredAt,
      version: 2,
      updatedAt: occurredAt,
    });
  });

  it('消費で残量段階を増やすことはできない', () => {
    const lot: StockLot = { ...activeLot, status: 'low' };
    expect(() => Lot.consume(lot, { status: 'half', quantityText: '1/2個' }, occurredAt)).toThrow(
      InvalidTransitionError,
    );
  });

  it.each(endedLots)('$status の在庫は部分消費も全量消費もできない', (lot) => {
    expect(() => Lot.consume(lot, { status: 'low', quantityText: '1切れ' }, occurredAt)).toThrow(
      InvalidTransitionError,
    );
    expect(() => Lot.consume(lot, { status: 'closed' }, occurredAt)).toThrow(
      InvalidTransitionError,
    );
  });
});

describe('discard', () => {
  it.each(ACTIVE_STATUSES)('%sを廃棄すると残量を0にし、終了・更新時刻を設定する', (status) => {
    const lot: StockLot = { ...activeLot, status };
    expect(Lot.discard(lot, occurredAt)).toEqual({
      ...lot,
      status: 'closed',
      quantityText: '0',
      endedAt: occurredAt,
      version: 2,
      updatedAt: occurredAt,
    });
  });

  it.each(endedLots)('$status の在庫は廃棄できない', (lot) => {
    expect(() => Lot.discard(lot, occurredAt)).toThrow(InvalidTransitionError);
  });
});

describe('adjust', () => {
  it.each(ACTIVE_STATUSES)('%s から棚卸しで残量を増やせる', (status) => {
    const lot: StockLot = { ...activeLot, status, quantityText: '1切れ' };
    expect(Lot.adjust(lot, { status: 'full', quantityText: '2個' }, occurredAt)).toEqual({
      ...lot,
      status: 'full',
      quantityText: '2個',
      version: 2,
      updatedAt: occurredAt,
    });
  });

  it('棚卸しで残量を減らせる', () => {
    expect(Lot.adjust(activeLot, { status: 'low', quantityText: '1切れ' }, occurredAt)).toEqual({
      ...activeLot,
      status: 'low',
      quantityText: '1切れ',
      version: 2,
      updatedAt: occurredAt,
    });
  });

  it.each(ACTIVE_STATUSES)('%sから在庫なしに補正できる', (status) => {
    const lot: StockLot = { ...activeLot, status };
    expect(Lot.adjust(lot, { status: 'closed' }, occurredAt)).toEqual({
      ...lot,
      status: 'closed',
      quantityText: '0',
      endedAt: occurredAt,
      version: 2,
      updatedAt: occurredAt,
    });
  });

  it.each(ACTIVE_STATUSES)('棚卸しでclosedから%sに再開できる', (status) => {
    const reopenedAt = parseInstant('2026-11-19T17:30:00Z');
    expect(Lot.adjust(closedLot, { status, quantityText: '1個' }, reopenedAt)).toEqual({
      ...closedLot,
      status,
      quantityText: '1個',
      endedAt: null,
      version: closedLot.version + 1,
      updatedAt: reopenedAt,
    });
  });

  it.each(ACTIVE_STATUSES)('無効化済みロットは棚卸しで%sに再開できない', (status) => {
    expect(() => Lot.adjust(voidedLot, { status, quantityText: '1個' }, occurredAt)).toThrow(
      InvalidTransitionError,
    );
  });

  it.each(endedLots)('$status は棚卸しで再終了できない', (lot) => {
    expect(() => Lot.adjust(lot, { status: 'closed' }, occurredAt)).toThrow(InvalidTransitionError);
  });
});

describe('move', () => {
  it.each(ACTIVE_STATUSES)('%s の在庫を移動しても残量・期限などの情報を保持する', (status) => {
    const lot: StockLot = { ...activeLot, status };
    expect(Lot.move(lot, { location: 'freezer' }, occurredAt)).toEqual({
      ...lot,
      location: 'freezer',
      version: 2,
      updatedAt: occurredAt,
    });
  });

  it.each(LOCATIONS)('%s へ移動でき、同じ場所の指定も受け入れる', (location) => {
    expect(Lot.move(activeLot, { location }, occurredAt)).toEqual({
      ...activeLot,
      location,
      version: 2,
      updatedAt: occurredAt,
    });
  });

  it.each(endedLots)('$status の在庫は移動できない', (lot) => {
    expect(() => Lot.move(lot, { location: 'freezer' }, occurredAt)).toThrow(
      InvalidTransitionError,
    );
  });
});

describe('void', () => {
  it.each(ACTIVE_STATUSES)('%sを無効化すると残量を保持し、終了・更新時刻を設定する', (status) => {
    const lot: StockLot = { ...activeLot, status };
    expect(Lot.void(lot, occurredAt)).toEqual({
      ...lot,
      status: 'voided',
      endedAt: occurredAt,
      version: 2,
      updatedAt: occurredAt,
    });
  });

  it('終了済みロットも無効化でき、終了・更新時刻を無効化時刻にする', () => {
    const voidedAt = parseInstant('2026-11-19T17:30:00Z');
    expect(Lot.void(closedLot, voidedAt)).toEqual({
      ...closedLot,
      status: 'voided',
      endedAt: voidedAt,
      version: 4,
      updatedAt: voidedAt,
    });
  });

  it('無効化済みロットを再度無効化できない', () => {
    expect(() => Lot.void(voidedLot, occurredAt)).toThrow(InvalidTransitionError);
  });
});

const operations = [
  {
    name: '部分消費',
    run: (lot: StockLot, at = occurredAt) =>
      Lot.consume(lot, { status: 'half', quantityText: '1/2個' }, at),
  },
  {
    name: '全量消費',
    run: (lot: StockLot, at = occurredAt) => Lot.consume(lot, { status: 'closed' }, at),
  },
  { name: '廃棄', run: (lot: StockLot, at = occurredAt) => Lot.discard(lot, at) },
  {
    name: '残量補正',
    run: (lot: StockLot, at = occurredAt) =>
      Lot.adjust(lot, { status: 'low', quantityText: '1切れ' }, at),
  },
  {
    name: '在庫なしへの補正',
    run: (lot: StockLot, at = occurredAt) => Lot.adjust(lot, { status: 'closed' }, at),
  },
  {
    name: '移動',
    run: (lot: StockLot, at = occurredAt) => Lot.move(lot, { location: 'freezer' }, at),
  },
  {
    name: '編集',
    run: (lot: StockLot, at = occurredAt) => Lot.edit(lot, { foodName: '青りんご' }, at),
  },
  { name: '無効化', run: (lot: StockLot, at = occurredAt) => Lot.void(lot, at) },
];

const splitInput: SplitLotInput = {
  source: { status: 'half', quantityText: '1/2個' },
  children: [
    {
      id: 'child-id' as Lot.StockLotId,
      status: 'full',
      quantityText: '1/2個',
      location: 'freezer',
      expiresOn: parseCalendarDate('2026-12-19'),
      expiryType: 'best_before',
      expirySource: 'estimated',
    },
  ],
};

describe('split', () => {
  it('元ロットの残量を更新し、共通情報を引き継いだ複数の子ロットを作成できる', () => {
    const input: SplitLotInput = {
      source: { status: 'low', quantityText: '100g' },
      children: [
        { ...splitInput.children[0], quantityText: '200g' },
        {
          ...splitInput.children[0],
          id: 'second-child-id' as Lot.StockLotId,
          location: 'fridge',
          status: 'half',
          quantityText: '50g',
          expiresOn: null,
          expiryType: null,
        },
      ],
    };
    const { remaining, extracted } = Lot.split(activeLot, input, occurredAt);

    expect(remaining).toEqual({ ...activeLot, ...input.source, version: 2, updatedAt: occurredAt });
    expect(extracted).toEqual(
      input.children.map((child) => ({
        ...activeLot,
        ...child,
        createdAt: occurredAt,
        version: 1,
        updatedAt: occurredAt,
      })),
    );
    expect(toSnapshot(activeLot)).toEqual(activeSnapshot);
  });

  it.each(ACTIVE_STATUSES)('%s の全量を分割すると元ロットを終了する', (status) => {
    const { remaining, extracted } = Lot.split(
      { ...activeLot, status },
      {
        source: { status: 'closed' },
        children: [
          splitInput.children[0],
          { ...splitInput.children[0], id: 'second-child-id' as Lot.StockLotId },
        ],
      },
      occurredAt,
    );
    expect(remaining).toEqual({
      ...activeLot,
      status: 'closed',
      quantityText: '0',
      endedAt: occurredAt,
      version: 2,
      updatedAt: occurredAt,
    });
    expect(extracted).toHaveLength(2);
    expect(extracted.every((child) => child.status === 'full' && child.endedAt === null)).toBe(
      true,
    );
  });

  it('分割は元ロットのversionだけを進め、子は1から始める', () => {
    const { remaining, extracted } = Lot.split(
      { ...activeLot, version: 7 },
      splitInput,
      occurredAt,
    );
    expect(remaining.version).toBe(8);
    expect(extracted.map((child) => child.version)).toEqual([1]);
  });

  it('子が0件の場合は実行時にも拒否する', () => {
    const input = { ...splitInput, children: [] } as unknown as SplitLotInput;
    expect(() => Lot.split(activeLot, input, occurredAt)).toThrow(Lot.InvariantViolationError);
  });

  it.each([
    ['子同士のIDが重複する', [splitInput.children[0], splitInput.children[0]]],
    ['1件目の子が元と同じIDの', [{ ...splitInput.children[0], id: activeLot.id }]],
    [
      '2件目以降の子が元と同じIDの',
      [splitInput.children[0], { ...splitInput.children[0], id: activeLot.id }],
    ],
  ] as const)('%s場合は分割を拒否する', (_, children) => {
    expect(() =>
      Lot.split(activeLot, { source: splitInput.source, children: children }, occurredAt),
    ).toThrow(Lot.InvariantViolationError);
  });

  it('分割で元ロットの残量段階を増やすことはできない', () => {
    expect(() => Lot.split({ ...activeLot, status: 'low' }, splitInput, occurredAt)).toThrow(
      InvalidTransitionError,
    );
  });

  it('子の検証に失敗しても元ロットは変更しない', () => {
    expect(() =>
      Lot.split(
        activeLot,
        {
          ...splitInput,
          children: [
            splitInput.children[0],
            {
              ...splitInput.children[0],
              id: 'invalid-child' as Lot.StockLotId,
              quantityText: '',
            },
          ],
        },
        occurredAt,
      ),
    ).toThrow(Lot.InvariantViolationError);
    expect(toSnapshot(activeLot)).toEqual(activeSnapshot);
  });

  it('全量分割でも前回更新より古い操作時刻を拒否する', () => {
    expect(() =>
      Lot.split(
        { ...activeLot, updatedAt: occurredAt },
        {
          ...splitInput,
          source: { status: 'closed' },
        },
        createdAt,
      ),
    ).toThrow(Lot.InvariantViolationError);
  });

  it.each(endedLots)('$status のロットは分割できない', (lot) => {
    expect(() => Lot.split(lot, splitInput, occurredAt)).toThrow(InvalidTransitionError);
  });
});

describe('revert', () => {
  it('create 操作を取り消すと、ステータスは voided になる', () => {
    expect(Lot.revert(activeLot, null, occurredAt)).toEqual({
      ...activeLot,
      status: 'voided',
      version: 2,
      updatedAt: occurredAt,
      endedAt: occurredAt,
    });
  });
  it('変更操作を取り消すと、状態が巻き戻る', () => {
    expect(Lot.revert(closedLot, activeLot, occurredAt)).toEqual({
      ...activeLot,
      version: 4,
      updatedAt: occurredAt,
    });
  });
  it('別ロットIDを持つLotには戻せない', () => {
    expect(() => {
      Lot.revert(closedLot, { ...activeLot, id: 'other-id' as Lot.StockLotId }, occurredAt);
    }).toThrow('Lot ID mismatch');
  });
  it('前回の更新より古い操作時刻は拒否する', () => {
    expect(() => Lot.revert(closedLot, activeLot, createdAt)).toThrow(Lot.InvariantViolationError);
  });
});

describe('操作に共通する保証', () => {
  it.each(operations)('$name は同じ時刻の操作でもversionを1増やす', ({ run }) => {
    const lot = { ...activeLot, version: 7, updatedAt: occurredAt };
    expect(run(lot).version).toBe(8);
    expect(lot.version).toBe(7);
  });

  it('versionが安全な整数の上限に達した場合は更新を拒否する', () => {
    expect(() =>
      Lot.move(
        { ...activeLot, version: Number.MAX_SAFE_INTEGER },
        { location: 'freezer' },
        occurredAt,
      ),
    ).toThrow(Lot.InvariantViolationError);
  });

  it.each([
    ...operations,
    {
      name: '分割',
      run: (lot: StockLot, at: Instant) => Lot.split(lot, splitInput, at),
    },
  ])('$name は前回の更新時より古い操作時刻を拒否する', ({ run }) => {
    expect(() => run({ ...activeLot, updatedAt: occurredAt }, createdAt)).toThrow(
      Lot.InvariantViolationError,
    );
  });
  it.each(operations)('$name は入力を変更せず、新しいロットを返す', ({ run }) => {
    const before = toSnapshot(activeLot);
    expect(run(activeLot)).not.toBe(activeLot);
    expect(toSnapshot(activeLot)).toEqual(before);
  });

  it.each(['consume', 'adjust'] as const)('%s は空の数量テキストを拒否する', (operation) => {
    const run = operation === 'consume' ? Lot.consume : Lot.adjust;
    expect(() => run(activeLot, { status: 'half', quantityText: '' }, occurredAt)).toThrow(
      Lot.InvariantViolationError,
    );
  });
});

describe('assertInvariants', () => {
  it.each([0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])(
    '不正なversionを拒否する: %s',
    (version) => {
      expect(() => Lot.assertInvariants({ ...activeLot, version })).toThrow(
        Lot.InvariantViolationError,
      );
    },
  );

  it.each(STATUSES)('%s の正当なロットを受け入れる', (status) => {
    const lot = ACTIVE_STATUSES.some((active) => active === status)
      ? { ...activeLot, status }
      : { ...closedLot, status };
    expect(() => Lot.assertInvariants(lot)).not.toThrow();
  });

  it.each(ACTIVE_STATUSES)('%s に終了時刻がある場合は拒否する', (status) => {
    expect(() => Lot.assertInvariants({ ...activeLot, status, endedAt: occurredAt })).toThrow(
      Lot.InvariantViolationError,
    );
  });

  it.each(ENDED_STATUSES)('%s に終了時刻がない場合は拒否する', (status) => {
    expect(() => Lot.assertInvariants({ ...closedLot, status, endedAt: null })).toThrow(
      Lot.InvariantViolationError,
    );
  });

  const invalidLots: { name: string; patch: Partial<UncheckedStockLot> }[] = [
    { name: 'IDが空', patch: { id: '' as Lot.StockLotId } },
    { name: '食材名が空', patch: { foodName: '' } },
    { name: '数量テキストが空', patch: { quantityText: '' } },
    {
      name: 'closedに残量がある',
      patch: { status: 'closed', endedAt: occurredAt, quantityText: '1個' },
    },
    { name: '更新時刻が作成前', patch: { updatedAt: beforeCreation } },
    { name: '終了時刻が作成前', patch: { status: 'voided', endedAt: beforeCreation } },
    { name: '終了時刻が更新後', patch: { status: 'voided', endedAt: occurredAt } },
    { name: '期限日だけがある', patch: { expiryType: null } },
    { name: '期限種別だけがある', patch: { expiresOn: null } },
    {
      name: '手入力なのに期限がない',
      patch: { expirySource: 'user_input', expiresOn: null, expiryType: null },
    },
  ];

  it.each(invalidLots)('$name 場合は拒否する', ({ patch }) => {
    expect(() => Lot.assertInvariants({ ...activeLot, ...patch })).toThrow(
      Lot.InvariantViolationError,
    );
  });

  it('作成・更新・終了時刻が同じでも受け入れる', () => {
    expect(() =>
      Lot.assertInvariants({ ...closedLot, endedAt: createdAt, updatedAt: createdAt }),
    ).not.toThrow();
  });

  it('voidedは無効化前の残量を保持できる', () => {
    expect(() => Lot.assertInvariants(voidedLot)).not.toThrow();
  });

  it('推定期限が未設定でも受け入れる', () => {
    expect(() =>
      Lot.assertInvariants({ ...activeLot, expiresOn: null, expiryType: null }),
    ).not.toThrow();
  });

  it.each(['use_by', 'best_before'] as const)('手入力の%s と期限日を受け入れる', (expiryType) => {
    expect(() =>
      Lot.assertInvariants({ ...activeLot, expirySource: 'user_input', expiryType }),
    ).not.toThrow();
  });
});
