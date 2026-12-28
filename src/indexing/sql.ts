import { SCHEMA_SQL } from "./schema.js";

/** Minimal synchronous SQLite surface shared by `node:sqlite` and Durable Object SQL storage. */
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
}

export function migrate(db: SqlDb): void {
  db.exec(SCHEMA_SQL);
}
