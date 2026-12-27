import { DatabaseSync } from "node:sqlite";
import type { SqlDb } from "./sql.js";

/** `node:sqlite` adapter for the Node stdio entry point and tests. Not used on Workers. */
export class NodeSqlDb implements SqlDb {
  readonly raw: DatabaseSync;

  constructor(filename = ":memory:") {
    this.raw = new DatabaseSync(filename);
  }

  exec(sql: string): void {
    this.raw.exec(sql);
  }

  run(sql: string, ...params: unknown[]): { changes: number } {
    const result = this.raw.prepare(sql).run(...(params as never[]));
    return { changes: Number(result.changes ?? 0) };
  }

  all<T extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    ...params: unknown[]
  ): T[] {
    return this.raw.prepare(sql).all(...(params as never[])) as T[];
  }

  get<T extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    ...params: unknown[]
  ): T | undefined {
    return this.raw.prepare(sql).get(...(params as never[])) as T | undefined;
  }

  close(): void {
    this.raw.close();
  }
}
