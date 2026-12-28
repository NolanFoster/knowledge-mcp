/** Shared SQL schema for disposable per-bundle indexes. */

export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS files (
  path TEXT PRIMARY KEY,
  etag TEXT,
  size INTEGER,
  updated_at TEXT,
  is_concept INTEGER NOT NULL DEFAULT 0,
  reserved INTEGER NOT NULL DEFAULT 0,
  warning TEXT
);

CREATE TABLE IF NOT EXISTS concepts (
  id TEXT PRIMARY KEY,
  path TEXT NOT NULL UNIQUE,
  type TEXT NOT NULL,
  title TEXT,
  description TEXT,
  status TEXT,
  tags_json TEXT,
  sources_json TEXT,
  frontmatter_json TEXT,
  trust_tier TEXT,
  freshness TEXT,
  stale_after TEXT,
  superseded_by TEXT,
  generated_at TEXT,
  body TEXT,
  attestation_json TEXT
);

CREATE VIRTUAL TABLE IF NOT EXISTS concepts_fts USING fts5(
  id UNINDEXED,
  title,
  description,
  body,
  tags
);

CREATE TABLE IF NOT EXISTS sources (
  concept_id TEXT NOT NULL,
  source_id TEXT,
  resource TEXT,
  title TEXT,
  author TEXT,
  PRIMARY KEY (concept_id, source_id, resource)
);

CREATE TABLE IF NOT EXISTS edges (
  from_id TEXT NOT NULL,
  to_path TEXT NOT NULL,
  kind TEXT NOT NULL,
  field TEXT,
  external INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (from_id, to_path, kind, field)
);

CREATE TABLE IF NOT EXISTS sync_state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`;

export type SyncStatus = "indexing" | "ready" | "degraded";

export interface SyncState {
  status: SyncStatus;
  warnings: string[];
  revision: string | null;
  cursor: string | null;
  indexedFiles: number;
  indexedBytes: number;
  lastError: string | null;
}

export const SYNC_KEYS = {
  status: "status",
  warnings: "warnings",
  revision: "revision",
  cursor: "cursor",
  indexedFiles: "indexed_files",
  indexedBytes: "indexed_bytes",
  lastError: "last_error",
  reindexOffset: "reindex_offset",
} as const;
