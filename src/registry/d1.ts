/**
 * Minimal D1 surface used by the registry.
 * The in-memory SQLite test double lives in `tests/helpers/sqlite-d1.ts`
 * so Workers bundles never pull `node:sqlite`.
 */

export interface D1Meta {
  changes: number;
  last_row_id: number;
  duration: number;
  size_after: number;
  rows_read: number;
  rows_written: number;
  changed_db: boolean;
}

export interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = Record<string, unknown>>(colName?: string): Promise<T | null>;
  run<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  all<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  raw<T = unknown[]>(options?: { columnNames?: boolean }): Promise<T[]>;
}

export interface D1Result<T = Record<string, unknown>> {
  success: boolean;
  meta: D1Meta;
  results: T[];
  error?: string;
}

/** Subset of Cloudflare D1Database used by registry code. */
export interface RegistryD1Database {
  prepare(query: string): D1PreparedStatement;
  batch<T = Record<string, unknown>>(
    statements: D1PreparedStatement[],
  ): Promise<D1Result<T>[]>;
  exec?(query: string): Promise<D1ExecResult>;
}

export interface D1ExecResult {
  count: number;
  duration: number;
}
