import { parseCalendarDate, parseInstant } from '@lib/clock';
import { idSchema } from '@lib/id';
import { z } from 'zod';
import { CATEGORIES, EXPIRY_SOURCES, EXPIRY_TYPES, LOCATIONS, STATUSES } from './constants';
import { assertInvariants, UncheckedStockLot, type StockLot } from './domain';

export const StockLotIdSchema = idSchema<'StockLot'>();

export const StockLotSnapshot = z.object({
  id: StockLotIdSchema,
  foodName: z.string().min(1),
  category: z.enum(CATEGORIES),
  location: z.enum(LOCATIONS),
  status: z.enum(STATUSES),
  quantityText: z.string().min(1),
  expiresOn: z.string().nullable(),
  expiryType: z.enum(EXPIRY_TYPES).nullable(),
  expirySource: z.enum(EXPIRY_SOURCES),
  purchaseItemId: z.string().nullable(),
  memo: z.string().nullable(),
  version: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  endedAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export type StockLotSnapshot = z.infer<typeof StockLotSnapshot>;

export const toSnapshot = (lot: StockLot): StockLotSnapshot => ({
  id: lot.id,
  foodName: lot.foodName,
  category: lot.category,
  location: lot.location,
  status: lot.status,
  quantityText: lot.quantityText,
  expiresOn: lot.expiresOn !== null ? lot.expiresOn.toString() : null,
  expiryType: lot.expiryType,
  expirySource: lot.expirySource,
  purchaseItemId: lot.purchaseItemId,
  memo: lot.memo,
  version: lot.version,
  endedAt: lot.endedAt !== null ? lot.endedAt.toString() : null,
  createdAt: lot.createdAt.toString(),
  updatedAt: lot.updatedAt.toString(),
});

export const fromSnapshot = (s: StockLotSnapshot): StockLot => {
  const lot: UncheckedStockLot = {
    id: s.id,
    foodName: s.foodName,
    category: s.category,
    location: s.location,
    status: s.status,
    quantityText: s.quantityText,
    expiresOn: s.expiresOn === null ? null : parseCalendarDate(s.expiresOn),
    expiryType: s.expiryType,
    expirySource: s.expirySource,
    purchaseItemId: s.purchaseItemId,
    memo: s.memo,
    version: s.version,
    endedAt: s.endedAt === null ? null : parseInstant(s.endedAt),
    createdAt: parseInstant(s.createdAt),
    updatedAt: parseInstant(s.updatedAt),
  };
  assertInvariants(lot);
  return lot;
};
