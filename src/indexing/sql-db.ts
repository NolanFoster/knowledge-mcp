/**
 * Thin SQLite adapter usable from Node (`node:sqlite`) and tests.
 * Durable Object path uses a compatible wrapper in bundle-index-do.ts.
 */

import { DatabaseSync } from "node:sqlite";
import { SCHEMA_SQL } from "./schema.js";

export interface SqlExecResult {
  rows?: Record<string, unknown>[];
  changes?: number;
}

export interface SqlDb {
  exec(sql: string): void;
  run(sql: string, ...params: unknown[]): { changes: number };
  all<T extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    ...params: unknown[]
  ): T[];
  get<T extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    ...params: unknown[]
  ): T | undefined;
  prepare(sql: string): {
    run(...params: unknown[]): { changes: number };
    all(...params: unknown[]): Record<string, unknown>[];
    get(...params: unknown[]): Record<string, unknown> | undefined;
  };
}

export class NodeSqlDb implements SqlDb {
  readonly raw: DatabaseSync;

  constructor(filename = ":memory:") {
    this.raw = new DatabaseSync(filename);
    this.raw.exec("PRAGMA foreign_keys = ON;");
  }

  exec(sql: string): void {
    this.raw.exec(sql);
  }

  run(sql: string, ...params: unknown[]): { changes: number } {
    const stmt = this.raw.prepare(sql);
    const result = stmt.run(...(params as never[]));
    return { changes: Number(result.changes ?? 0) };
  }

  all<T extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    ...params: unknown[]
  ): T[] {
    const stmt = this.raw.prepare(sql);
    return stmt.all(...(params as never[])) as T[];
  }

  get<T extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    ...params: unknown[]
  ): T | undefined {
    const stmt = this.raw.prepare(sql);
    return stmt.get(...(params as never[])) as T | undefined;
  }

  prepare(sql: string) {
    const stmt = this.raw.prepare(sql);
    return {
      run: (...params: unknown[]) => {
        const result = stmt.run(...(params as never[]));
        return { changes: Number(result.changes ?? 0) };
      },
      all: (...params: unknown[]) =>
        stmt.all(...(params as never[])) as Record<string, unknown>[],
      get: (...params: unknown[]) =>
        stmt.get(...(params as never[])) as Record<string, unknown> | undefined,
    };
  }

  close(): void {
    this.raw.close();
  }
}

export function migrate(db: SqlDb): void {
  db.exec(SCHEMA_SQL);
}
