import { db } from 'void/db';

export type Database = typeof db;

export type BatchStatements = Parameters<Database['batch']>[0];
export type BatchStatement = BatchStatements[number];

export const executeBatch = async (db: Database, statements: BatchStatements) => {
  return db.batch(statements);
};
