import { stockEvents, stockLots } from '@schema';
import { and, eq } from 'void/db';
import type { BatchStatement, Database } from '../../infrastructure/db';
import type { ActiveStockLot, StockLot } from './domain';
import type { StockEvent } from './events';
import { toSnapshot } from './snapshot';

export const insertStockLot = (db: Database, stockLot: ActiveStockLot): BatchStatement => {
  const row = toSnapshot(stockLot);
  return db.insert(stockLots).values(row);
};

export const updateStockLot = (
  db: Database,
  next: StockLot,
  expectedVersion: number,
): BatchStatement => {
  const { id, createdAt: _createdAt, ...values } = toSnapshot(next);
  return db
    .update(stockLots)
    .set(values)
    .where(and(eq(stockLots.id, id), eq(stockLots.version, expectedVersion)));
};

export const insertStockEvent = (db: Database, stockEvent: StockEvent): BatchStatement => {
  return db.insert(stockEvents).values(stockEvent);
};
