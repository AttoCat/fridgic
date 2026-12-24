import type { Instant } from '@lib/clock';
import { stockEvents, stockLots } from '@schema';
import { and, eq, isNull } from 'void/db';
import type { BatchStatement, Database } from '../../infrastructure/db';
import type { ActiveStockLot, StockLot } from './domain';
import type { StockEvent, StockEventId } from './events';
import { toSnapshot } from './snapshot';

export const insertStockLot = (db: Database, stockLot: ActiveStockLot): BatchStatement => {
  const row = toSnapshot(stockLot);
  return db.insert(stockLots).values(row);
};

export const updateStockLot = (db: Database, before: StockLot, after: StockLot): BatchStatement => {
  if (before.id !== after.id) {
    throw new Error('Lot ID mismatch between before and after');
  }
  if (after.version !== before.version + 1) {
    throw new Error('Lot version must increment by 1');
  }
  const { id, createdAt: _createdAt, ...values } = toSnapshot(after);
  return db
    .update(stockLots)
    .set(values)
    .where(and(eq(stockLots.id, id), eq(stockLots.version, before.version)));
};

export const insertStockEvent = (db: Database, stockEvent: StockEvent): BatchStatement => {
  return db.insert(stockEvents).values(stockEvent);
};

export const markStockEventReverted = (
  db: Database,
  eventId: StockEventId,
  revertedAt: Instant,
): BatchStatement => {
  return db
    .update(stockEvents)
    .set({ revertedAt: revertedAt.toString() })
    .where(and(eq(stockEvents.id, eventId), isNull(stockEvents.revertedAt)));
};
