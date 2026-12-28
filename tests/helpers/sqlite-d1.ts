/**
 * node:sqlite DatabaseSync adapter implementing the D1 prepare/bind/all/first/run/batch
 * API with transactional batch and foreign_keys ON.
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import type {
  D1PreparedStatement,
  D1Result,
  RegistryD1Database,
} from "../../src/registry/d1.js";

type Bound = unknown[];

const MIGRATION_PATH = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../migrations/0001_registry.sql",
);

export class SqliteD1Database implements RegistryD1Database {
  private readonly db: DatabaseSync;
  /** Serialize batches like single-threaded D1. */
  private chain: Promise<unknown> = Promise.resolve();

  constructor(db: DatabaseSync) {
    this.db = db;
    this.db.exec("PRAGMA foreign_keys = ON");
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.chain.then(fn, fn);
    this.chain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  static openMemory(): SqliteD1Database {
    return new SqliteD1Database(new DatabaseSync(":memory:"));
  }

  static openMigrated(): SqliteD1Database {
    const db = SqliteD1Database.openMemory();
    db.applyMigration(readFileSync(MIGRATION_PATH, "utf8"));
    return db;
  }

  prepare(query: string): D1PreparedStatement {
    return new SqlitePreparedStatement(this.db, query, []);
  }

  async batch<T = Record<string, unknown>>(
    statements: D1PreparedStatement[],
  ): Promise<D1Result<T>[]> {
    return this.enqueue(async () => {
      this.db.exec("BEGIN");
      try {
        const out: D1Result<T>[] = [];
        for (const stmt of statements) {
          const sql =
            stmt instanceof SqlitePreparedStatement ? stmt.queryText : "";
          const isSelect = /^\s*SELECT\b/i.test(sql);
          const result = isSelect ? await stmt.all<T>() : await stmt.run<T>();
          out.push(result);
        }
        this.db.exec("COMMIT");
        return out;
      } catch (e) {
        try {
          this.db.exec("ROLLBACK");
        } catch {
          // ignore
        }
        throw e;
      }
    });
  }

  applyMigration(sql: string): void {
    this.db.exec(sql);
  }
}

class SqlitePreparedStatement implements D1PreparedStatement {
  constructor(
    private readonly db: DatabaseSync,
    private readonly query: string,
    private readonly values: Bound,
  ) {}

  get queryText(): string {
    return this.query;
  }

  bind(...values: unknown[]): D1PreparedStatement {
    return new SqlitePreparedStatement(this.db, this.query, values);
  }

  private params(): Parameters<ReturnType<DatabaseSync["prepare"]>["get"]> {
    return this.values as Parameters<
      ReturnType<DatabaseSync["prepare"]>["get"]
    >;
  }

  async first<T = Record<string, unknown>>(
    colName?: string,
  ): Promise<T | null> {
    const row = this.db.prepare(this.query).get(...this.params()) as
      | Record<string, unknown>
      | undefined;
    if (row == null) return null;
    if (colName) return (row[colName] as T) ?? null;
    return row as T;
  }

  async run<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    const info = this.db.prepare(this.query).run(...this.params());
    const changes = Number(info.changes ?? 0);
    const lastRowId = Number(info.lastInsertRowid ?? 0);
    let results: T[] = [];
    if (/\bRETURNING\b/i.test(this.query)) {
      try {
        results = this.db.prepare(this.query).all(...this.params()) as T[];
      } catch {
        results = [];
      }
    }
    return {
      success: true,
      meta: {
        changes,
        last_row_id: lastRowId,
        duration: 0,
        size_after: 0,
        rows_read: 0,
        rows_written: changes,
        changed_db: changes > 0,
      },
      results,
    };
  }

  async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    const rows = this.db.prepare(this.query).all(...this.params()) as T[];
    return {
      success: true,
      meta: {
        changes: 0,
        last_row_id: 0,
        duration: 0,
        size_after: 0,
        rows_read: rows.length,
        rows_written: 0,
        changed_db: false,
      },
      results: rows,
    };
  }

  async raw<T = unknown[]>(): Promise<T[]> {
    const rows = this.db.prepare(this.query).all(...this.params()) as Record<
      string,
      unknown
    >[];
    return rows.map((r) => Object.values(r)) as T[];
  }
}
