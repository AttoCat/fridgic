import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { createDb } from 'void/db';
import type { Database } from './db';

type QueryResult = {
  success: true;
  results: Record<string, unknown>[];
  meta: { changes: number };
};

type BoundStatement = {
  sql: string;
  params: SQLInputValue[];
  bind: (...params: SQLInputValue[]) => BoundStatement;
  raw: (options?: { columnNames?: boolean }) => Promise<unknown[][]>;
  all: () => Promise<QueryResult>;
  run: () => Promise<QueryResult>;
  first: (columnName?: string) => Promise<unknown>;
};

export type TestDb = Readonly<{
  db: Database;
  connection: DatabaseSync;
  close: () => void;
}>;

export const createTestDb = (): TestDb => {
  const connection = new DatabaseSync(':memory:');

  const totalChanges = () =>
    Number((connection.prepare('SELECT total_changes() AS n').get() as { n: number }).n);

  const execute = (sql: string, params: SQLInputValue[]): QueryResult => {
    const statement = connection.prepare(sql);
    const before = totalChanges();

    let results: Record<string, unknown>[];

    if (statement.columns().length > 0) {
      results = statement.all(...params);
    } else {
      statement.run(...params);
      results = [];
    }

    return {
      results,
      success: true,
      meta: { changes: totalChanges() - before },
    };
  };

  const prepare = (sql: string, params: SQLInputValue[] = []): BoundStatement => ({
    sql,
    params,

    bind: (...values) => prepare(sql, values),

    raw: async (options) => {
      const statement = connection.prepare(sql);
      statement.setReturnArrays(true);

      const rows = statement.all(...params) as unknown as unknown[][];

      if (options?.columnNames) {
        return [statement.columns().map((c) => c.name), ...rows];
      }

      return rows;
    },

    all: async () => execute(sql, params),
    run: async () => execute(sql, params),

    first: async (columnName) => {
      const row = connection.prepare(sql).get(...params);
      if (!row) return null;

      if (columnName === undefined) return row;
      if (!(columnName in row)) {
        throw new Error(`Column not found: ${columnName}`);
      }
      return row[columnName];
    },
  });

  const session = {
    prepare,
    getBookmark: () => null,

    batch: async (statements: BoundStatement[]) => {
      connection.exec('BEGIN');
      try {
        const results = statements.map((s) => execute(s.sql, s.params));
        connection.exec('COMMIT');
        return results;
      } catch (error) {
        connection.exec('ROLLBACK');
        throw error;
      }
    },
  };

  const db = createDb({
    withSession: () => session,
  } as unknown as D1Database);

  return {
    db,
    connection,
    close: () => connection.close(),
  };
};
