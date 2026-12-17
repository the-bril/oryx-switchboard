import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

export function createTestD1(): D1Database {
  const sqlite = new DatabaseSync(":memory:");
  const migrationSql = readFileSync(
    resolve(process.cwd(), "../../packages/database/migrations/0000_round_marvex.sql"),
    "utf8",
  );
  for (const stmt of migrationSql.split("--> statement-breakpoint")) {
    const trimmed = stmt.trim();
    if (trimmed) sqlite.exec(trimmed);
  }

  const wrapStatement = (query: string, params: unknown[] = []): D1PreparedStatement => {
    const bindParams = params.map((p) => (p === undefined ? null : p)) as SQLInputValue[];
    return {
      bind(...values: unknown[]) {
        return wrapStatement(query, values);
      },
      async first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
        const stmt = sqlite.prepare(query);
        const row = stmt.get(...bindParams) as Record<string, unknown> | undefined;
        if (!row) return null;
        if (colName) return (row[colName] as T) ?? null;
        return row as T;
      },
      async run<T = Record<string, unknown>>(): Promise<D1Result<T>> {
        const stmt = sqlite.prepare(query);
        const res = stmt.run(...bindParams);
        return {
          success: true,
          results: [],
          meta: {
            duration: 0,
            size_after: 0,
            rows_read: 0,
            rows_written: Number(res.changes ?? 0),
            last_row_id: Number(res.lastInsertRowid ?? 0),
            changed_db: Number(res.changes ?? 0) > 0,
            changes: Number(res.changes ?? 0),
          },
        } as D1Result<T>;
      },
      async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
        const stmt = sqlite.prepare(query);
        const rows = stmt.all(...bindParams) as T[];
        return {
          success: true,
          results: rows,
          meta: {
            duration: 0,
            size_after: 0,
            rows_read: rows.length,
            rows_written: 0,
            last_row_id: 0,
            changed_db: false,
            changes: 0,
          },
        } as D1Result<T>;
      },
      async raw<T = unknown[]>(): Promise<T[]> {
        const stmt = sqlite.prepare(query);
        stmt.setReturnArrays(true);
        return stmt.all(...bindParams) as T[];
      },
    } as D1PreparedStatement;
  };

  return {
    prepare(query: string) {
      return wrapStatement(query);
    },
    async batch<T = unknown>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]> {
      const out: D1Result<T>[] = [];
      for (const s of statements) out.push(await s.all<T>());
      return out;
    },
    async exec(query: string): Promise<D1ExecResult> {
      sqlite.exec(query);
      return { count: 1, duration: 0 };
    },
    async dump(): Promise<ArrayBuffer> {
      return new ArrayBuffer(0);
    },
    withSession() {
      throw new Error("Not implemented in test mock");
    },
  } as unknown as D1Database;
}
