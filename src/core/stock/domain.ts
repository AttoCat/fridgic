import { CalendarDate, Instant, isAfter } from '@lib/clock';
import { Id } from '@lib/id';
import {
  ACTIVE_STATUSES,
  ActiveStockStatus,
  Category,
  ExpirySource,
  ExpiryType,
  Location,
  StockStatus,
} from './constants';
import { validateTransition } from './transition';

export type StockLotId = Id<'StockLot'>;

export type StockLotBase = Readonly<{
  id: StockLotId;
  foodName: string;
  category: Category;
  location: Location;
  quantityText: string;
  expiresOn: CalendarDate | null;
  expiryType: ExpiryType | null;
  expirySource: ExpirySource;
  purchaseItemId: string | null;
  memo: string | null;
  // ロット単位の更新番号。作成は1、操作ごとに1増やす。
  version: number;
  createdAt: Instant;
  updatedAt: Instant;
}>;

export type ActiveStockLot = StockLotBase & Readonly<{ status: ActiveStockStatus; endedAt: null }>;
export type ClosedStockLot = StockLotBase & Readonly<{ status: 'closed'; endedAt: Instant }>;
export type VoidedStockLot = StockLotBase & Readonly<{ status: 'voided'; endedAt: Instant }>;

export type StockLot = ActiveStockLot | ClosedStockLot | VoidedStockLot;

// プロパティの型的には正しいが、ドメインの不変条件が未検証の状態
export type UncheckedStockLot = StockLotBase &
  Readonly<{
    status: StockStatus;
    endedAt: Instant | null;
  }>;

export type CreateLotInput = Readonly<{
  id: StockLotId;
  foodName: string;
  category: Category;
  location: Location;
  status: ActiveStockStatus;
  quantityText: string;
  expiresOn: CalendarDate | null;
  expiryType: ExpiryType | null;
  expirySource: ExpirySource;
  purchaseItemId: string | null;
  memo: string | null;
}>;

export const create = (input: CreateLotInput, occurredAt: Instant): ActiveStockLot => {
  return checked({
    ...input,
    endedAt: null,
    version: 1,
    createdAt: occurredAt,
    updatedAt: occurredAt,
  });
};

const EDITABLE_KEYS = [
  'foodName',
  'category',
  'expiresOn',
  'expiryType',
  'expirySource',
  'memo',
] as const satisfies readonly (keyof StockLotBase)[];

export type EditLotInput = Readonly<Partial<Pick<StockLotBase, (typeof EDITABLE_KEYS)[number]>>>;

export const edit = (lot: StockLot, input: EditLotInput, occurredAt: Instant): StockLot => {
  validateTransition('edit', lot.status, lot.status);
  if (EDITABLE_KEYS.every((key) => input[key] === undefined)) {
    throw new InvariantViolationError(lot.id, 'edit must specify at least one field.');
  }
  return checkedUpdate(lot, {
    ...lot,
    foodName: input.foodName !== undefined ? input.foodName : lot.foodName,
    category: input.category !== undefined ? input.category : lot.category,
    expiresOn: input.expiresOn !== undefined ? input.expiresOn : lot.expiresOn,
    expiryType: input.expiryType !== undefined ? input.expiryType : lot.expiryType,
    expirySource: input.expirySource !== undefined ? input.expirySource : lot.expirySource,
    memo: input.memo !== undefined ? input.memo : lot.memo,
    updatedAt: occurredAt,
  });
};

export type ConsumeLotInput =
  | Readonly<{
      status: 'closed';
    }>
  | Readonly<{
      quantityText: string;
      status: ActiveStockStatus;
    }>;

export const consume = (lot: StockLot, input: ConsumeLotInput, occurredAt: Instant): StockLot => {
  validateTransition('consume', lot.status, input.status);
  if (input.status === 'closed') {
    return checkedUpdate(lot, {
      ...lot,
      status: 'closed',
      quantityText: '0',
      endedAt: occurredAt,
      updatedAt: occurredAt,
    });
  }
  return checkedUpdate(lot, {
    ...lot,
    status: input.status,
    quantityText: input.quantityText,
    endedAt: null,
    updatedAt: occurredAt,
  });
};

export const discard = (lot: StockLot, occurredAt: Instant): ClosedStockLot => {
  validateTransition('discard', lot.status, 'closed');
  return checkedUpdate(lot, {
    ...lot,
    status: 'closed',
    quantityText: '0',
    endedAt: occurredAt,
    updatedAt: occurredAt,
  });
};

export type AdjustLotInput =
  | Readonly<{
      status: ActiveStockStatus;
      quantityText: string;
    }>
  | Readonly<{
      status: 'closed';
    }>;

export const adjust = (lot: StockLot, input: AdjustLotInput, occurredAt: Instant): StockLot => {
  validateTransition('adjust', lot.status, input.status);
  if (input.status === 'closed') {
    return checkedUpdate(lot, {
      ...lot,
      status: 'closed',
      quantityText: '0',
      endedAt: occurredAt,
      updatedAt: occurredAt,
    });
  }
  return checkedUpdate(lot, {
    ...lot,
    status: input.status,
    quantityText: input.quantityText,
    endedAt: null,
    updatedAt: occurredAt,
  });
};

export type MoveLotInput = Readonly<{
  location: Location;
}>;

export const move = (lot: StockLot, input: MoveLotInput, occurredAt: Instant): StockLot => {
  validateTransition('move', lot.status, lot.status);
  return checkedUpdate(lot, {
    ...lot,
    location: input.location,
    updatedAt: occurredAt,
  });
};

export type SplitLotInput = Readonly<{
  source:
    | Readonly<{
        status: ActiveStockStatus;
        quantityText: string;
      }>
    | Readonly<{
        status: 'closed';
      }>;
  children: readonly [SplitLotChildInput, ...SplitLotChildInput[]];
}>;

export type SplitLotChildInput = Readonly<{
  id: StockLotId;
  status: ActiveStockStatus;
  quantityText: string;
  location: Location;
  expiresOn: CalendarDate | null;
  expiryType: ExpiryType | null;
  expirySource: ExpirySource;
}>;

export const split = (
  lot: StockLot,
  input: SplitLotInput,
  occurredAt: Instant,
): {
  remaining: ActiveStockLot | ClosedStockLot;
  extracted: ActiveStockLot[];
} => {
  validateTransition('split', lot.status, input.source.status);
  if (input.children.length === 0)
    throw new InvariantViolationError(lot.id, 'split must have at least one child.');
  if (input.children.length + 1 !== new Set([lot.id, ...input.children.map(({ id }) => id)]).size) {
    throw new InvariantViolationError(lot.id, 'split lot IDs must be unique.');
  }
  const remaining =
    input.source.status === 'closed'
      ? checkedUpdate(lot, {
          ...lot,
          status: 'closed' as const,
          quantityText: '0',
          endedAt: occurredAt,
          updatedAt: occurredAt,
        })
      : checkedUpdate(lot, {
          ...lot,
          status: input.source.status,
          quantityText: input.source.quantityText,
          endedAt: null,
          updatedAt: occurredAt,
        });

  const extracted = input.children.map((child) =>
    create(
      {
        ...child,
        foodName: lot.foodName,
        category: lot.category,
        purchaseItemId: lot.purchaseItemId,
        memo: lot.memo,
      },
      occurredAt,
    ),
  );

  return { remaining, extracted };
};

const voidLot = (lot: StockLot, occurredAt: Instant): VoidedStockLot => {
  validateTransition('void', lot.status, 'voided');
  return checkedUpdate(lot, {
    ...lot,
    status: 'voided',
    endedAt: occurredAt,
    updatedAt: occurredAt,
  });
};

export { voidLot as void };

export const revert = (
  current: StockLot,
  previous: StockLot | null,
  occurredAt: Instant,
): StockLot => {
  // create の取り消しは voided に遷移させる
  if (previous === null) {
    return checkedUpdate(current, {
      ...current,
      status: 'voided',
      endedAt: occurredAt,
      updatedAt: occurredAt,
    });
  }

  // それ以外の取り消しは previous の状態を復元しつつ、updatedAt と version だけ進める
  if (previous.id !== current.id) {
    throw new Error('Lot ID mismatch');
  }

  return checkedUpdate(current, {
    ...previous,
    updatedAt: occurredAt,
  });
};

export class InvariantViolationError extends Error {
  constructor(lotId: string, message: string) {
    super(`StockLot ${lotId}: ${message}`);
  }
}

const isActive = (status: StockStatus): boolean =>
  (ACTIVE_STATUSES as readonly string[]).includes(status);

export function assertInvariants(lot: UncheckedStockLot): asserts lot is StockLot {
  const fail = (message: string): never => {
    throw new InvariantViolationError(lot.id, message);
  };
  if (isActive(lot.status) && lot.endedAt !== null)
    fail('endedAt must be null when status is active.');
  if (!isActive(lot.status) && lot.endedAt === null)
    fail('endedAt must be set when status is ended');
  if (!Number.isSafeInteger(lot.version) || lot.version < 1)
    fail('version must be a positive safe integer.');
  if (lot.id.trim() === '') fail('id must not be empty.');
  if (lot.foodName.trim() === '') fail('foodName must not be empty.');
  if (lot.quantityText.trim() === '') fail('quantityText must not be empty.');
  if (lot.status === 'closed' && lot.quantityText !== '0')
    fail('when status is closed, quantityText must be "0"');
  if (isAfter(lot.createdAt, lot.updatedAt)) fail('updatedAt must not be before createdAt.');
  if (lot.endedAt !== null && isAfter(lot.createdAt, lot.endedAt))
    fail('endedAt must not be before createdAt');
  if (lot.endedAt !== null && isAfter(lot.endedAt, lot.updatedAt))
    fail('endedAt must not be after updatedAt.');
  if ((lot.expiryType === null) !== (lot.expiresOn === null))
    fail('Neither or both of expiryType and expiresOn must be null.');
  if (lot.expirySource === 'user_input' && lot.expiresOn === null)
    fail('when expirySource is user_input, expiresOn must not be null.');
}

const checked = <T extends StockLot>(lot: T): T => {
  assertInvariants(lot);
  return lot;
};
type WithoutVersion<T> = T extends unknown ? Omit<T, 'version'> : never;
type StockLotUpdate = WithoutVersion<StockLot>;

const checkedUpdate = <T extends StockLotUpdate>(
  current: StockLot,
  next: T,
): T & { readonly version: number } => {
  if (isAfter(current.updatedAt, next.updatedAt)) {
    throw new InvariantViolationError(current.id, 'updatedAt must not move backwards.');
  }

  const candidate = {
    ...next,
    version: current.version + 1,
  };
  assertInvariants(candidate);
  return candidate;
};

export class StockLotNotFoundError extends Error {
  constructor(lotId: string) {
    super(`StockLot ID: ${lotId} was not found.`);
  }
}
