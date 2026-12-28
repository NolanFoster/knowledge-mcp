/**
 * Bundle indexer: chunked cold-start/full reindex + write-through updates.
 */

import {
  analyzeMarkdownFile,
  collectEdges,
  type ConceptRecord,
} from "../okf/concept.js";
import { bundleCapWarning, type OkfCaps, DEFAULT_CAPS } from "../okf/caps.js";
import { PathGuardError } from "../okf/paths.js";
import type { BundleStore } from "../store/types.js";
import type { SqlDb } from "./sql.js";
import { migrate } from "./sql.js";
import {
  SYNC_KEYS,
  type SyncState,
  type SyncStatus,
} from "./schema.js";

export interface IndexerOptions {
  bundleId: string;
  store: BundleStore;
  db: SqlDb;
  caps?: OkfCaps;
  batchSize?: number;
  nowMs?: number;
}

export class BundleIndexer {
  readonly bundleId: string;
  private readonly store: BundleStore;
  private readonly db: SqlDb;
  private readonly caps: OkfCaps;
  private readonly batchSize: number;
  private nowMs: number;

  constructor(opts: IndexerOptions) {
    this.bundleId = opts.bundleId;
    this.store = opts.store;
    this.db = opts.db;
    this.caps = opts.caps ?? DEFAULT_CAPS;
    this.batchSize = opts.batchSize ?? 50;
    this.nowMs = opts.nowMs ?? Date.now();
    migrate(this.db);
    this.ensureSyncDefaults();
  }

  setNow(nowMs: number): void {
    this.nowMs = nowMs;
  }

  getSyncState(): SyncState {
    return {
      status: (this.getSync(SYNC_KEYS.status) as SyncStatus) ?? "indexing",
      warnings: JSON.parse(this.getSync(SYNC_KEYS.warnings) ?? "[]") as string[],
      revision: this.getSync(SYNC_KEYS.revision),
      cursor: this.getSync(SYNC_KEYS.cursor),
      indexedFiles: Number(this.getSync(SYNC_KEYS.indexedFiles) ?? "0"),
      indexedBytes: Number(this.getSync(SYNC_KEYS.indexedBytes) ?? "0"),
      lastError: this.getSync(SYNC_KEYS.lastError),
    };
  }

  /** Start or continue a chunked full reindex. Returns true when complete. */
  async reindexChunk(): Promise<{ done: boolean; state: SyncState }> {
    this.setSync(SYNC_KEYS.status, "indexing");

    let fileList = this.getSync("file_list");
    if (!fileList || fileList === "") {
      const files = await this.store.listFiles(this.bundleId);
      fileList = JSON.stringify(files);
      this.setSync("file_list", fileList);
      this.setSync(SYNC_KEYS.reindexOffset, "0");
      this.setSync(SYNC_KEYS.indexedFiles, "0");
      this.setSync(SYNC_KEYS.indexedBytes, "0");
      this.setSync(SYNC_KEYS.warnings, "[]");
      // Clear prior index
      this.db.exec("DELETE FROM edges");
      this.db.exec("DELETE FROM sources");
      this.db.exec("DELETE FROM concepts_fts");
      this.db.exec("DELETE FROM concepts");
      this.db.exec("DELETE FROM files");
    }

    const files = JSON.parse(fileList) as string[];
    const offset = Number(this.getSync(SYNC_KEYS.reindexOffset) ?? "0");
    let indexedFiles = Number(this.getSync(SYNC_KEYS.indexedFiles) ?? "0");
    let indexedBytes = Number(this.getSync(SYNC_KEYS.indexedBytes) ?? "0");
    const warnings = JSON.parse(
      this.getSync(SYNC_KEYS.warnings) ?? "[]",
    ) as string[];

    const end = Math.min(offset + this.batchSize, files.length);
    for (let i = offset; i < end; i++) {
      const path = files[i]!;
      if (indexedFiles >= this.caps.maxBundleFiles) {
        const w = bundleCapWarning("files", this.caps);
        if (!warnings.includes(w)) warnings.push(w);
        this.setSync(SYNC_KEYS.status, "degraded");
        this.setSync(SYNC_KEYS.warnings, JSON.stringify(warnings));
        await this.finishReindexMeta(warnings, "degraded");
        return { done: true, state: this.getSyncState() };
      }

      let file;
      try {
        file = await this.store.getFile(this.bundleId, path);
      } catch (e) {
        if (e instanceof PathGuardError) {
          warnings.push(`path guard rejected ${path}: ${e.message}`);
          continue;
        }
        throw e;
      }
      if (!file) continue;

      if (indexedBytes + file.size > this.caps.maxBundleBytes) {
        const w = bundleCapWarning("bytes", this.caps);
        if (!warnings.includes(w)) warnings.push(w);
        this.setSync(SYNC_KEYS.status, "degraded");
        this.setSync(SYNC_KEYS.warnings, JSON.stringify(warnings));
        await this.finishReindexMeta(warnings, "degraded");
        return { done: true, state: this.getSyncState() };
      }

      const text = file.text ?? new TextDecoder().decode(file.body);
      const result = analyzeMarkdownFile(path, text, this.caps, this.nowMs);
      if (result.warning) warnings.push(`${path}: ${result.warning}`);

      this.db.run(
        `INSERT OR REPLACE INTO files(path, etag, size, updated_at, is_concept, reserved, warning)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        result.path,
        file.etag,
        file.size,
        file.updatedAt ?? null,
        result.concept ? 1 : 0,
        result.reserved ? 1 : 0,
        result.warning ?? null,
      );

      indexedBytes += file.size;
      indexedFiles += 1;

      if (result.concept) {
        this.upsertConcept(result.concept);
      }
    }

    this.setSync(SYNC_KEYS.reindexOffset, String(end));
    this.setSync(SYNC_KEYS.indexedFiles, String(indexedFiles));
    this.setSync(SYNC_KEYS.indexedBytes, String(indexedBytes));
    this.setSync(SYNC_KEYS.warnings, JSON.stringify(warnings));

    if (end >= files.length) {
      const status: SyncStatus = warnings.some((w) =>
        w.includes("tripped mid-reindex"),
      )
        ? "degraded"
        : "ready";
      await this.finishReindexMeta(warnings, status);
      return { done: true, state: this.getSyncState() };
    }

    return { done: false, state: this.getSyncState() };
  }

  /** Run reindex until complete (for tests / local). */
  async reindexAll(): Promise<SyncState> {
    this.setSync("file_list", null);

    let done = false;
    let guard = 0;
    while (!done && guard++ < 100_000) {
      const result = await this.reindexChunk();
      done = result.done;
    }
    return this.getSyncState();
  }

  /**
   * Write-through: validate already done by caller → storage put confirmed →
   * update index for this path only.
   */
  async indexAfterWrite(
    path: string,
    text: string,
    etag: string,
    size: number,
  ): Promise<void> {
    const result = analyzeMarkdownFile(path, text, this.caps, this.nowMs);
    this.db.run(
      `INSERT OR REPLACE INTO files(path, etag, size, updated_at, is_concept, reserved, warning)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      result.path,
      etag,
      size,
      new Date(this.nowMs).toISOString(),
      result.concept ? 1 : 0,
      result.reserved ? 1 : 0,
      result.warning ?? null,
    );

    // Remove prior concept/edges if path was a concept
    const prev = this.db.get<{ id: string }>(
      `SELECT id FROM concepts WHERE path = ?`,
      result.path,
    );
    if (prev?.id) {
      this.deleteConcept(prev.id);
    }

    if (result.concept) {
      this.upsertConcept(result.concept);
    }

    const rev = await this.store.getRevision(this.bundleId);
    this.setSync(SYNC_KEYS.revision, rev);
    const cursor = await this.store.getCursor(this.bundleId);
    this.setSync(SYNC_KEYS.cursor, cursor);
  }

  async removePath(path: string): Promise<void> {
    const prev = this.db.get<{ id: string }>(
      `SELECT id FROM concepts WHERE path = ?`,
      path,
    );
    if (prev?.id) this.deleteConcept(prev.id);
    this.db.run(`DELETE FROM files WHERE path = ?`, path);
  }

  search(query: string, opts?: { limit?: number; currentOnly?: boolean }) {
    const limit = opts?.limit ?? 20;
    const currentOnly = opts?.currentOnly ?? false;
    const state = this.getSyncState();

    const match = (fts: string) =>
      this.db.all(
        `SELECT c.id, c.path, c.type, c.title, c.description, c.status,
                c.trust_tier, c.freshness, c.superseded_by, c.sources_json,
                snippet(concepts_fts, 2, '«', '»', '…', 24) AS snippet,
                bm25(concepts_fts) AS rank
         FROM concepts_fts
         JOIN concepts c ON c.id = concepts_fts.id
         WHERE concepts_fts MATCH ?
         ORDER BY rank
         LIMIT ?`,
        fts,
        limit * 3,
      );

    let rows: Array<Record<string, unknown>> = [];
    let valid = true;
    let relaxed = false;
    try {
      rows = match(query);
    } catch {
      valid = false;
    }
    // Questions and punctuation are not FTS5 syntax, and FTS5 wants every word to
    // match. A valid query that uses operators is taken at its word.
    if (rows.length === 0 && !(valid && usesFtsSyntax(query))) {
      const terms = searchTerms(query);
      if (terms.length > 0) {
        rows = match(terms.join(" "));
        if (rows.length === 0 && terms.length > 1) {
          rows = match(terms.join(" OR "));
          relaxed = rows.length > 0;
        }
      }
    }

    const results: Array<Record<string, unknown>> = [];
    const missingSources: string[] = [];

    const seen = new Set<string>();
    for (const row of rows) {
      if (seen.has(String(row.id))) continue;
      if (currentOnly) {
        const status = String(row.status ?? "stable");
        if (status !== "stable" && status !== "") {
          if (status === "deprecated" && row.superseded_by) {
            const repl = this.db.get(
              `SELECT id, path, type, title, description, status, trust_tier, freshness,
                      superseded_by, sources_json FROM concepts WHERE path = ? OR id = ?`,
              String(row.superseded_by).replace(/^\//, ""),
              String(row.superseded_by).replace(/^\//, "").replace(/\.md$/, ""),
            );
            if (repl && !seen.has(String(repl.id))) {
              seen.add(String(repl.id));
              results.push({
                ...repl,
                snippet: row.snippet,
                replaced: row.path,
                sources_missing: sourcesMissing(repl.sources_json),
              });
            }
          }
          continue;
        }
      }

      const sourcesMissingFlag = sourcesMissing(row.sources_json);
      if (sourcesMissingFlag) missingSources.push(String(row.id));
      seen.add(String(row.id));
      results.push({
        id: row.id,
        path: row.path,
        type: row.type,
        title: row.title,
        description: row.description,
        status: row.status,
        trust_tier: row.trust_tier,
        freshness: row.freshness,
        snippet: row.snippet,
        rank: row.rank,
        sources_missing: sourcesMissingFlag,
      });
      if (results.length >= limit) break;
    }

    return {
      results,
      index_status: state.status,
      warnings: [
        ...state.warnings,
        ...(relaxed
          ? ["no entry matches every word; showing entries that match any of them"]
          : []),
        ...(missingSources.length
          ? [`missing sources on: ${missingSources.join(", ")}`]
          : []),
      ],
    };
  }

  getConcept(idOrPath: string): Record<string, unknown> | null {
    const row =
      this.db.get(`SELECT * FROM concepts WHERE id = ? OR path = ?`, idOrPath, idOrPath) ??
      this.db.get(
        `SELECT * FROM concepts WHERE id = ? OR path = ?`,
        idOrPath.replace(/\.md$/, ""),
        idOrPath.endsWith(".md") ? idOrPath : `${idOrPath}.md`,
      );
    return row ?? null;
  }

  /** What a table of contents needs, without bodies. */
  listSummaries(): Array<Record<string, unknown>> {
    return this.db.all(
      `SELECT id, path, type, title, description, status, trust_tier, freshness
       FROM concepts ORDER BY path`,
    );
  }

  listConcepts(): Array<Record<string, unknown>> {
    return this.db.all(`SELECT * FROM concepts`);
  }

  listIndexedFiles(): Array<Record<string, unknown>> {
    return this.db.all(`SELECT * FROM files`);
  }

  listInternalEdges(): Array<Record<string, unknown>> {
    return this.db.all(`SELECT * FROM edges WHERE external = 0`);
  }

  listEdges(conceptId: string) {
    const outgoing = this.db.all(
      `SELECT * FROM edges WHERE from_id = ?`,
      conceptId,
    );
    const incoming = this.db.all(
      `SELECT * FROM edges WHERE to_path = ? OR to_path = ?`,
      `${conceptId}.md`,
      conceptId,
    );
    return { outgoing, incoming };
  }

  private upsertConcept(c: ConceptRecord): void {
    this.db.run(
      `INSERT OR REPLACE INTO concepts(
        id, path, type, title, description, status, tags_json, sources_json,
        frontmatter_json, trust_tier, freshness, stale_after, superseded_by,
        generated_at, body, attestation_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      c.id,
      c.path,
      c.type,
      c.title,
      c.description,
      c.trust.status,
      JSON.stringify(c.tags),
      JSON.stringify(c.sources),
      JSON.stringify(c.data),
      c.trust.trustTier,
      c.trust.freshness,
      c.trust.staleAfter,
      c.trust.supersededBy,
      c.trust.generatedAt,
      c.body,
      c.attestation ? JSON.stringify(c.attestation) : null,
    );

    this.db.run(`DELETE FROM concepts_fts WHERE id = ?`, c.id);
    this.db.run(
      `INSERT INTO concepts_fts(id, title, description, body, tags)
       VALUES (?, ?, ?, ?, ?)`,
      c.id,
      c.title ?? "",
      c.description ?? "",
      c.body,
      c.tags.join(" "),
    );

    this.db.run(`DELETE FROM sources WHERE concept_id = ?`, c.id);
    for (const src of c.sources) {
      if (!src || typeof src !== "object") continue;
      const s = src as Record<string, unknown>;
      this.db.run(
        `INSERT OR REPLACE INTO sources(concept_id, source_id, resource, title, author)
         VALUES (?, ?, ?, ?, ?)`,
        c.id,
        s.id != null ? String(s.id) : "",
        s.resource != null ? String(s.resource) : "",
        s.title != null ? String(s.title) : null,
        s.author != null ? String(s.author) : null,
      );
    }

    this.db.run(`DELETE FROM edges WHERE from_id = ?`, c.id);
    for (const edge of collectEdges(c.path, c.data, c.body)) {
      this.db.run(
        `INSERT OR REPLACE INTO edges(from_id, to_path, kind, field, external)
         VALUES (?, ?, ?, ?, ?)`,
        c.id,
        edge.toPath,
        edge.kind,
        edge.field ?? "",
        edge.external ? 1 : 0,
      );
    }
  }

  private deleteConcept(id: string): void {
    this.db.run(`DELETE FROM edges WHERE from_id = ?`, id);
    this.db.run(`DELETE FROM sources WHERE concept_id = ?`, id);
    this.db.run(`DELETE FROM concepts_fts WHERE id = ?`, id);
    this.db.run(`DELETE FROM concepts WHERE id = ?`, id);
  }

  private async finishReindexMeta(
    warnings: string[],
    status: SyncStatus,
  ): Promise<void> {
    this.setSync(SYNC_KEYS.status, status);
    this.setSync(SYNC_KEYS.warnings, JSON.stringify(warnings));
    this.setSync(SYNC_KEYS.lastError, null);
    this.db.run(`DELETE FROM sync_state WHERE key = ?`, "file_list");
    this.db.run(`DELETE FROM sync_state WHERE key = ?`, SYNC_KEYS.reindexOffset);
    try {
      const rev = await this.store.getRevision(this.bundleId);
      this.setSync(SYNC_KEYS.revision, rev);
      const cursor = await this.store.getCursor(this.bundleId);
      this.setSync(SYNC_KEYS.cursor, cursor);
    } catch {
      // ignore
    }
  }

  private ensureSyncDefaults(): void {
    if (!this.getSync(SYNC_KEYS.status)) {
      this.setSync(SYNC_KEYS.status, "indexing");
    }
    if (!this.getSync(SYNC_KEYS.warnings)) {
      this.setSync(SYNC_KEYS.warnings, "[]");
    }
  }

  private getSync(key: string): string | null {
    const row = this.db.get<{ value: string }>(
      `SELECT value FROM sync_state WHERE key = ?`,
      key,
    );
    return row?.value ?? null;
  }

  private setSync(key: string, value: string | null): void {
    if (value == null) {
      this.db.run(`DELETE FROM sync_state WHERE key = ?`, key);
      return;
    }
    this.db.run(
      `INSERT OR REPLACE INTO sync_state(key, value) VALUES (?, ?)`,
      key,
      value,
    );
  }
}

function sourcesMissing(sourcesJson: unknown): boolean {
  if (sourcesJson == null || sourcesJson === "") return true;
  try {
    const arr = JSON.parse(String(sourcesJson)) as unknown;
    return !Array.isArray(arr) || arr.length === 0;
  } catch {
    return true;
  }
}

const STOP_WORDS = new Set(
  (
    "a about an and any are as at be been by can could did do does for from had has have how i if in into is it its " +
    "me my of on or our s should t that the their there these this to us was we were what when where which who why " +
    "will with would you your"
  ).split(" "),
);

function usesFtsSyntax(query: string): boolean {
  return /["*:^(){}+]|\b(?:AND|OR|NOT|NEAR)\b/.test(query);
}

/** Words of a plain-language query, quoted for FTS5, without filler words. */
function searchTerms(query: string): string[] {
  const words = [
    ...new Set(query.toLowerCase().match(/[\p{L}\p{N}\p{M}]+/gu) ?? []),
  ].slice(0, 32);
  const content = words.filter((w) => !STOP_WORDS.has(w));
  return (content.length > 0 ? content : words).map((w) => `"${w}"`);
}
