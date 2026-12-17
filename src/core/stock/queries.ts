import { stockEvents, stockLots } from '@schema';
import { eq, inArray, ne } from 'void/db';
import type { Database } from '../../infrastructure/db';
import type { OperationId } from '../operations/domain';
import { StockLotNotFoundError, type StockLot, type StockLotId } from './domain';
import { StockEventSchema, type StockEvent } from './events';
import { fromSnapshot, StockLotSnapshot } from './snapshot';

function toDomain(row: typeof stockLots.$inferSelect): StockLot {
  return fromSnapshot(StockLotSnapshot.parse(row));
}

export const findLotById = async (db: Database, id: StockLotId): Promise<StockLot | null> => {
  const rows = await db.select().from(stockLots).where(eq(stockLots.id, id)).limit(1);

  return rows[0] ? toDomain(rows[0]) : null;
};

export const findLotsByIds = async (
  db: Database,
  ids: readonly StockLotId[],
): Promise<StockLot[]> => {
  if (ids.length === 0) return [];

  const rows = await db
    .select()
    .from(stockLots)
    .where(inArray(stockLots.id, [...ids]));

  return rows.map(toDomain);
};

export const getLotById = async (db: Database, id: StockLotId): Promise<StockLot> => {
  const lot = await findLotById(db, id);

  if (!lot) {
    throw new StockLotNotFoundError(id);
  }

  return lot;
};

export const getLotsByIds = async (
  db: Database,
  ids: readonly StockLotId[],
): Promise<StockLot[]> => {
  const lots = await findLotsByIds(db, ids);
  const lotsById = new Map(lots.map((lot) => [lot.id, lot]));

  return ids.map((id) => {
    const lot = lotsById.get(id);
    if (!lot) {
      throw new StockLotNotFoundError(id);
    }
    return lot;
  });
};

export const findStockEventsByOperationId = async (
  db: Database,
  operationId: OperationId,
): Promise<StockEvent[]> => {
  const rows = await db.select().from(stockEvents).where(eq(stockEvents.operationId, operationId));

  return rows.map((row) => StockEventSchema.parse(row));
};

export const listKnownFoodNames = async (db: Database): Promise<string[]> => {
  const lots = await db
    .selectDistinct({ name: stockLots.foodName })
    .from(stockLots)
    .where(ne(stockLots.status, 'voided'))
    .orderBy(stockLots.foodName);
  return lots.map((row) => row.name);
};
