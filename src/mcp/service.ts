/**
 * Knowledge service implementing OKF MCP tool semantics.
 */

import {
  analyzeMarkdownFile,
  applyBodyPatch,
  appendLogEntry,
  nearestLogPath,
  patchFrontmatterLossless,
  unifiedDiff,
  wrapUntrusted,
  guardBundlePath,
  isReservedBasename,
  PathGuardError,
  type OkfCaps,
  DEFAULT_CAPS,
  capsFromEnv,
} from "../okf/index.js";
import { authorize, type Principal, AuthError } from "../auth/index.js";
import { BundleIndexer } from "../indexing/indexer.js";
import type { SqlDb } from "../indexing/sql-db.js";
import type { BundleStore } from "../store/types.js";
import { PreconditionFailedError } from "../store/types.js";

export interface BundleRuntime {
  store: BundleStore;
  db: SqlDb;
  indexer: BundleIndexer;
  /** When true, propose/revise write directly into the bundle. */
  directWrite?: boolean;
}

export interface KnowledgeServiceOptions {
  bundles: Map<string, BundleRuntime>;
  caps?: OkfCaps;
  nowMs?: number;
  /** Actor string for generated.by */
  actor?: string;
}

export class KnowledgeService {
  private readonly bundles: Map<string, BundleRuntime>;
  private readonly caps: OkfCaps;
  private nowMs: number;
  private readonly actor: string;

  constructor(opts: KnowledgeServiceOptions) {
    this.bundles = opts.bundles;
    this.caps = opts.caps ?? DEFAULT_CAPS;
    this.nowMs = opts.nowMs ?? Date.now();
    this.actor = opts.actor ?? "knowledge-mcp/0.3.0";
  }

  setNow(nowMs: number): void {
    this.nowMs = nowMs;
    for (const b of this.bundles.values()) b.indexer.setNow(nowMs);
  }

  private rt(bundleId: string): BundleRuntime {
    const b = this.bundles.get(bundleId);
    if (!b) throw new Error(`unknown bundle: ${bundleId}`);
    return b;
  }

  async listBundles(principal: Principal) {
    const out = [];
    for (const [id, rt] of this.bundles) {
      authorize(principal, id, "read");
      const state = rt.indexer.getSyncState();
      let meta: Record<string, unknown> = {};
      const indexFile = await rt.store.getFile(id, "index.md");
      if (indexFile?.text) {
        const { parseFrontmatter } = await import("../okf/frontmatter.js");
        const fm = parseFrontmatter(indexFile.text);
        if (fm.data) meta = fm.data;
      }
      out.push({
        id,
        title: meta.title ?? id,
        description: meta.description ?? null,
        license: meta.license ?? null,
        okf_version: meta.okf_version ?? null,
        index_status: state.status,
        warnings: state.warnings,
        revision: state.revision,
      });
    }
    return { bundles: out };
  }

  async searchKnowledge(
    principal: Principal,
    args: {
      bundle: string;
      query: string;
      limit?: number;
      current_only?: boolean;
    },
  ) {
    authorize(principal, args.bundle, "read");
    const rt = this.rt(args.bundle);
    return rt.indexer.search(args.query, {
      limit: args.limit,
      currentOnly: args.current_only,
    });
  }

  async readConcept(
    principal: Principal,
    args: { bundle: string; id: string },
  ) {
    authorize(principal, args.bundle, "read");
    const rt = this.rt(args.bundle);
    const row = rt.indexer.getConcept(args.id);
    if (!row) throw new Error(`concept not found: ${args.id}`);

    const path = String(row.path);
    const file = await rt.store.getFile(args.bundle, path);
    const content = file?.text ?? String(row.body ?? "");
    const edges = rt.indexer.listEdges(String(row.id));
    const attestation =
      row.attestation_json != null
        ? JSON.parse(String(row.attestation_json))
        : null;

    return {
      id: row.id,
      path: row.path,
      type: row.type,
      title: row.title,
      description: row.description,
      status: row.status,
      trust_tier: row.trust_tier,
      freshness: row.freshness,
      sources:
        row.sources_json != null ? JSON.parse(String(row.sources_json)) : [],
      frontmatter:
        row.frontmatter_json != null
          ? JSON.parse(String(row.frontmatter_json))
          : {},
      content: wrapUntrusted(content),
      etag: file?.etag ?? null,
      incoming_links: edges.incoming,
      outgoing_links: edges.outgoing,
      attestation,
      index_status: rt.indexer.getSyncState().status,
    };
  }

  async traverseGraph(
    principal: Principal,
    args: {
      bundle: string;
      start: string;
      hops?: number;
      max_nodes?: number;
      token_budget?: number;
    },
  ) {
    authorize(principal, args.bundle, "read");
    const rt = this.rt(args.bundle);
    const hops = Math.min(Math.max(args.hops ?? 1, 1), 3);
    const maxNodes = args.max_nodes ?? 50;
    const tokenBudget = args.token_budget ?? 8000;

    const start = rt.indexer.getConcept(args.start);
    if (!start) throw new Error(`start concept not found: ${args.start}`);

    const visited = new Set<string>();
    const nodes: Array<Record<string, unknown>> = [];
    const edges: Array<Record<string, unknown>> = [];
    let truncated = false;
    let truncateReason: string | undefined;
    let tokens = 0;

    type QueueItem = { id: string; depth: number };
    const queue: QueueItem[] = [{ id: String(start.id), depth: 0 }];

    while (queue.length > 0) {
      const item = queue.shift()!;
      if (visited.has(item.id)) continue;
      visited.add(item.id);

      const concept = rt.indexer.getConcept(item.id);
      if (!concept) continue;

      const approx =
        String(concept.title ?? "").length +
        String(concept.description ?? "").length +
        40;
      if (nodes.length >= maxNodes) {
        truncated = true;
        truncateReason = `max_nodes=${maxNodes}`;
        break;
      }
      if (tokens + approx > tokenBudget) {
        truncated = true;
        truncateReason = `token_budget=${tokenBudget}`;
        break;
      }

      nodes.push({
        id: concept.id,
        path: concept.path,
        type: concept.type,
        title: concept.title,
        trust_tier: concept.trust_tier,
        freshness: concept.freshness,
        depth: item.depth,
      });
      tokens += approx;

      if (item.depth >= hops) continue;
      const { outgoing } = rt.indexer.listEdges(String(concept.id));
      for (const e of outgoing) {
        if (Number(e.external) === 1) continue;
        edges.push({
          from: concept.id,
          to: e.to_path,
          kind: e.kind,
          field: e.field || undefined,
        });
        const toId = String(e.to_path).replace(/\.md$/, "");
        if (!visited.has(toId)) {
          queue.push({ id: toId, depth: item.depth + 1 });
        }
      }
    }

    return {
      nodes,
      edges,
      truncated,
      ...(truncated ? { reason: truncateReason } : {}),
      visited: visited.size,
    };
  }

  async auditBundle(
    principal: Principal,
    args: {
      bundle: string;
      checks?: string[];
      limit?: number;
      cursor?: string;
    },
  ) {
    authorize(principal, args.bundle, "audit");
    const rt = this.rt(args.bundle);
    const state = rt.indexer.getSyncState();
    const checks = new Set(
      args.checks ?? [
        "stale",
        "draft",
        "deprecated",
        "broken_links",
        "case_mismatch",
        "missing_sources",
        "unindexed",
        "duplicate_paths",
        "conformance",
        "caps",
      ],
    );

    const findings: Array<Record<string, unknown>> = [];
    const concepts = rt.indexer.listConcepts();
    const files = rt.indexer.listIndexedFiles();
    const fileSet = new Set(files.map((f) => String(f.path)));
    const lowerMap = new Map<string, string[]>();
    for (const f of fileSet) {
      const low = f.toLowerCase();
      const list = lowerMap.get(low) ?? [];
      list.push(f);
      lowerMap.set(low, list);
    }

    const summary = {
      files: files.length,
      concepts: concepts.length,
      index_status: state.status,
      warnings: state.warnings,
    };

    if (checks.has("caps")) {
      for (const w of state.warnings) {
        if (w.includes("tripped mid-reindex") || w.includes("exceeds OKF_MAX")) {
          findings.push({ check: "caps", severity: "warning", message: w });
        }
      }
    }

    for (const c of concepts) {
      if (checks.has("stale") && c.freshness === "stale") {
        findings.push({
          check: "stale",
          severity: "warning",
          path: c.path,
          message: `stale_after ${c.stale_after}`,
        });
      }
      if (checks.has("draft") && c.status === "draft") {
        findings.push({
          check: "draft",
          severity: "info",
          path: c.path,
          message: "status is draft",
        });
      }
      if (checks.has("deprecated") && c.status === "deprecated") {
        findings.push({
          check: "deprecated",
          severity: "info",
          path: c.path,
          message: `deprecated; superseded_by=${c.superseded_by ?? "none"}`,
        });
      }
      if (checks.has("missing_sources")) {
        let sources: unknown[] = [];
        try {
          sources = JSON.parse(String(c.sources_json ?? "[]"));
        } catch {
          sources = [];
        }
        if (!Array.isArray(sources) || sources.length === 0) {
          findings.push({
            check: "missing_sources",
            severity: "warning",
            path: c.path,
            message: "concept has no sources[]",
          });
        }
      }
    }

    if (checks.has("conformance")) {
      const mdPaths = [
        ...new Set([
          ...files.map((f) => String(f.path)).filter((p) => p.endsWith(".md")),
          ...(await rt.store.listFiles(args.bundle)).filter((p) =>
            p.endsWith(".md"),
          ),
        ]),
      ];
      for (const p of mdPaths) {
        if (isReservedBasename(p)) continue;
        const file = await rt.store.getFile(args.bundle, p);
        if (!file?.text) continue;
        const analyzed = analyzeMarkdownFile(p, file.text, this.caps, this.nowMs);
        if (analyzed.parse.hasDuplicateKeys) {
          findings.push({
            check: "conformance",
            severity: "error",
            path: p,
            message: "duplicate YAML keys",
          });
        }
        if (analyzed.parse.hasAnchorsOrAliases) {
          findings.push({
            check: "conformance",
            severity: "error",
            path: p,
            message: "YAML anchors/aliases present",
          });
        }
        for (const err of analyzed.parse.errors) {
          if (!/duplicate|anchor/i.test(err)) {
            findings.push({
              check: "conformance",
              severity: "warning",
              path: p,
              message: err,
            });
          }
        }
      }
    }

    if (checks.has("broken_links") || checks.has("case_mismatch")) {
      const edges = rt.indexer.listInternalEdges();
      for (const e of edges) {
        const to = String(e.to_path);
        if (!to.endsWith(".md") && !fileSet.has(to)) {
          // might be concept id without .md
        }
        const candidates = [to, to.endsWith(".md") ? to : `${to}.md`];
        const exists = candidates.some((p) => fileSet.has(p));
        if (!exists && checks.has("broken_links")) {
          const lowerHit = candidates
            .map((p) => lowerMap.get(p.toLowerCase()))
            .find((x) => x && x.length);
          if (lowerHit && checks.has("case_mismatch")) {
            findings.push({
              check: "case_mismatch",
              severity: "warning",
              from: e.from_id,
              to,
              message: `case mismatch; actual=${lowerHit[0]}`,
            });
          } else if (checks.has("broken_links")) {
            findings.push({
              check: "broken_links",
              severity: "info",
              from: e.from_id,
              to,
              message: "target not in bundle",
            });
          }
        }
      }
    }

    if (checks.has("duplicate_paths")) {
      for (const [low, paths] of lowerMap) {
        if (paths.length > 1) {
          findings.push({
            check: "duplicate_paths",
            severity: "error",
            message: `case-duplicate paths: ${paths.join(", ")}`,
            key: low,
          });
        }
      }
    }

    if (checks.has("unindexed")) {
      for (const f of files) {
        if (Number(f.is_concept) === 1) continue;
        if (Number(f.reserved) === 1) continue;
        const p = String(f.path);
        if (!p.endsWith(".md")) continue;
        const file = await rt.store.getFile(args.bundle, p);
        if (!file?.text) continue;
        const analyzed = analyzeMarkdownFile(p, file.text, this.caps, this.nowMs);
        if (analyzed.concept) {
          findings.push({
            check: "unindexed",
            severity: "warning",
            path: p,
            message: "concept file present on store but missing from index",
          });
        }
      }
    }

    // Pagination
    const limit = args.limit ?? 100;
    const offset = args.cursor ? Number(args.cursor) || 0 : 0;
    const page = findings.slice(offset, offset + limit);
    const next =
      offset + limit < findings.length ? String(offset + limit) : null;

    return {
      summary,
      findings: page,
      next_cursor: next,
      total_findings: findings.length,
    };
  }

  async proposeConcept(
    principal: Principal,
    args: {
      bundle: string;
      path: string;
      content: string;
      sources: unknown[];
      dry_run?: boolean;
      direct?: boolean;
    },
  ) {
    authorize(principal, args.bundle, "propose");
    const rt = this.rt(args.bundle);
    const path = guardBundlePath(args.path);

    if (!args.sources || args.sources.length === 0) {
      throw new Error("sources[] is required");
    }

    let content = args.content;
    // Ensure sources, status draft, generated.by
    content = patchFrontmatterLossless(content, {
      sources: args.sources,
      status: "draft",
      generated: {
        by: this.actor,
        at: new Date(this.nowMs).toISOString(),
      },
    });

    const analyzed = analyzeMarkdownFile(path, content, this.caps, this.nowMs);
    if (analyzed.warning?.includes("exceeds")) {
      throw new Error(analyzed.warning);
    }
    if (!analyzed.concept) {
      throw new Error(
        `not a valid OKF concept: ${analyzed.skippedReason ?? "unknown"}`,
      );
    }
    if (analyzed.parse.hasDuplicateKeys || analyzed.parse.hasAnchorsOrAliases) {
      throw new Error(analyzed.parse.errors.join("; "));
    }

    const bodyBytes = new TextEncoder().encode(content);
    if (bodyBytes.byteLength > this.caps.maxFileBytes) {
      throw new Error(`file exceeds OKF_MAX_FILE_BYTES (${this.caps.maxFileBytes})`);
    }

    if (args.dry_run) {
      return {
        dry_run: true,
        path,
        content: wrapUntrusted(content),
        findings: analyzed.parse.errors.concat(analyzed.parse.warnings),
        trust_tier: analyzed.concept.trust.trustTier,
      };
    }

    const direct = args.direct || rt.directWrite;
    if (direct) {
      return this.writeThrough(rt, args.bundle, path, content, null, "Creation");
    }

    if (!rt.store.openProposal) {
      throw new Error("store does not support proposals");
    }
    const proposal = await rt.store.openProposal(args.bundle);
    const put = await proposal.putDraft(path, bodyBytes);
    return {
      staged: true,
      proposal_id: proposal.proposalId,
      draft_prefix: proposal.draftPrefix,
      path,
      etag: put.etag,
      status: "draft",
      note: "Draft staged outside bundle root; not live until applied.",
    };
  }

  async reviseConcept(
    principal: Principal,
    args: {
      bundle: string;
      id: string;
      frontmatter_patch?: Record<string, unknown>;
      body?: string;
      body_patch?: Array<{ find: string; replace: string }>;
      sources: unknown[];
      base_revision?: string;
      ifMatch?: string;
      dry_run?: boolean;
      direct?: boolean;
    },
  ) {
    authorize(principal, args.bundle, "write");
    const rt = this.rt(args.bundle);

    if (!args.sources || args.sources.length === 0) {
      throw new Error("sources[] is required");
    }

    const row = rt.indexer.getConcept(args.id);
    if (!row) throw new Error(`concept not found: ${args.id}`);
    const path = String(row.path);
    const file = await rt.store.getFile(args.bundle, path);
    if (!file?.text) throw new Error(`file missing: ${path}`);

    const ifMatch = args.ifMatch ?? args.base_revision ?? file.etag;
    if (ifMatch && file.etag !== ifMatch) {
      throw new PreconditionFailedError(
        `base_revision/ifMatch mismatch: expected ${ifMatch}, got ${file.etag}`,
      );
    }

    let content = file.text;
    if (args.body != null || args.body_patch) {
      content = applyBodyPatch(content, {
        body: args.body,
        body_patch: args.body_patch,
      });
    }

    const patch = {
      ...(args.frontmatter_patch ?? {}),
      sources: args.sources,
      generated: {
        by: this.actor,
        at: new Date(this.nowMs).toISOString(),
      },
    };
    // Default revise stages as draft unless direct
    if (!args.direct && !rt.directWrite) {
      (patch as Record<string, unknown>).status = "draft";
    }
    content = patchFrontmatterLossless(content, patch);

    const analyzed = analyzeMarkdownFile(path, content, this.caps, this.nowMs);
    if (analyzed.parse.hasDuplicateKeys || analyzed.parse.hasAnchorsOrAliases) {
      throw new Error(analyzed.parse.errors.join("; "));
    }
    if (analyzed.warning?.includes("exceeds")) {
      throw new Error(analyzed.warning);
    }

    const diff = unifiedDiff(file.text, content, path);

    if (args.dry_run) {
      return {
        dry_run: true,
        path,
        diff,
        findings: analyzed.parse.errors.concat(analyzed.parse.warnings),
        content: wrapUntrusted(content),
      };
    }

    const direct = args.direct || rt.directWrite;
    if (direct) {
      const result = await this.writeThrough(
        rt,
        args.bundle,
        path,
        content,
        file.etag,
        "Update",
      );
      return { ...result, diff };
    }

    if (!rt.store.openProposal) {
      throw new Error("store does not support proposals");
    }
    const proposal = await rt.store.openProposal(args.bundle);
    const put = await proposal.putDraft(path, new TextEncoder().encode(content));
    return {
      staged: true,
      proposal_id: proposal.proposalId,
      draft_prefix: proposal.draftPrefix,
      path,
      etag: put.etag,
      diff,
      status: "draft",
    };
  }

  /** Read-only okf:// resource — same path guard + authorize + untrusted wrap. */
  async readResource(
    principal: Principal,
    uri: string,
  ): Promise<{ uri: string; text: string; mimeType: string }> {
    const parsed = parseOkfUri(uri);
    authorize(principal, parsed.bundle, "read");
    const path = guardBundlePath(parsed.path);
    const rt = this.rt(parsed.bundle);
    const file = await rt.store.getFile(parsed.bundle, path);
    if (!file?.text) throw new Error(`not found: ${uri}`);
    return {
      uri,
      mimeType: "text/markdown",
      text: wrapUntrusted(file.text),
    };
  }

  /**
   * Write-through: serialize via logical queue → put file → append log.md
   * with ifMatch → update index ONLY after storage confirms.
   */
  private async writeThrough(
    rt: BundleRuntime,
    bundleId: string,
    path: string,
    content: string,
    ifMatch: string | null,
    logKind: string,
  ) {
    // Validate size
    const bytes = new TextEncoder().encode(content);
    if (bytes.byteLength > this.caps.maxFileBytes) {
      throw new Error(`refusing write: exceeds OKF_MAX_FILE_BYTES`);
    }

    const put = await rt.store.putFile(bundleId, path, bytes, {
      ifMatch: ifMatch ?? undefined,
      contentType: "text/markdown; charset=utf-8",
    });

    // Append to nearest log.md in same queued step
    const logPath = nearestLogPath(path);
    const existingLog = await rt.store.getFile(bundleId, logPath);
    const logText = appendLogEntry(existingLog?.text, {
      kind: logKind,
      summary: `${logKind === "Creation" ? "Created" : "Updated"} concept`,
      linkPath: path,
    });
    await rt.store.putFile(
      bundleId,
      logPath,
      new TextEncoder().encode(logText),
      { ifMatch: existingLog?.etag, contentType: "text/markdown; charset=utf-8" },
    );

    // Index only after storage confirms
    await rt.indexer.indexAfterWrite(path, content, put.etag, bytes.byteLength);

    return { path, etag: put.etag, written: true };
  }
}

export function parseOkfUri(uri: string): { bundle: string; path: string } {
  // okf://<bundle>/<path>
  if (!uri.startsWith("okf://")) {
    throw new PathGuardError("URI must start with okf://");
  }
  const rest = uri.slice("okf://".length);
  const slash = rest.indexOf("/");
  if (slash < 0) throw new PathGuardError("okf URI missing path");
  const bundle = rest.slice(0, slash);
  const path = rest.slice(slash + 1);
  if (!bundle) throw new PathGuardError("okf URI missing bundle");
  return { bundle, path };
}

export function jsonToolResult(data: unknown, isError = false) {
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(data, null, 2),
      },
    ],
    isError,
  };
}

export function errorToolResult(err: unknown) {
  if (err instanceof AuthError) {
    return jsonToolResult(
      { error: err.code, message: err.message, status: err.status },
      true,
    );
  }
  if (err instanceof PreconditionFailedError || err instanceof PathGuardError) {
    return jsonToolResult(
      { error: err.name, message: err.message },
      true,
    );
  }
  return jsonToolResult(
    {
      error: "Error",
      message: err instanceof Error ? err.message : String(err),
    },
    true,
  );
}

export { capsFromEnv };
