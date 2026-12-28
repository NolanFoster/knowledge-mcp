/**
 * Knowledge service implementing OKF MCP tool semantics.
 */

import {
  analyzeMarkdownFile,
  applyBodyPatch,
  parseFrontmatter,
  patchFrontmatterLossless,
  unifiedDiff,
  wrapUntrusted,
  guardBundlePath,
  isReservedBasename,
  pathFromConceptId,
  conceptIdFromPath,
  PathGuardError,
  type OkfCaps,
  DEFAULT_CAPS,
  capsFromEnv,
} from "../okf/index.js";
import { type Principal, AuthError } from "../auth/index.js";
import {
  authorizeBundle,
  isAccountPrincipal,
} from "../auth/bundle-authorize.js";
import type { BundleIndexClient } from "../indexing/client.js";
import type { BundleStore } from "../store/types.js";
import {
  StaticDirectory,
  type AuthorizedRuntime,
  type BundleDirectory,
  type RegistryDirectory,
} from "../registry/directory.js";
import {
  BundleLifecycle,
  checkFeedbackRateLimit,
  LifecycleError,
} from "../registry/lifecycle.js";
import type { BundleAction, RegistryEnvConfig } from "../registry/types.js";
import type { RegistryD1Database } from "../registry/d1.js";
import {
  PreconditionFailedError,
  FEEDBACK_BOUNDS,
  FEEDBACK_KINDS,
  guardOpaqueId,
  type FeedbackKind,
  type FeedbackRecord,
  type FeedbackStatus,
} from "../store/types.js";

export interface BundleRuntime {
  store: BundleStore;
  index: BundleIndexClient;
  /** When true, propose/revise write directly into the bundle. */
  directWrite?: boolean;
}

export interface KnowledgeServiceOptions {
  /** Legacy static map; wrapped in StaticDirectory when `directory` is omitted. */
  bundles?: Map<string, BundleRuntime>;
  directory?: BundleDirectory;
  /** Registry D1 + config enable lifecycle tools and feedback rate limiting. */
  registryDb?: RegistryD1Database;
  registryConfig?: RegistryEnvConfig;
  caps?: OkfCaps;
  nowMs?: number;
  /** Actor string for generated.by */
  actor?: string;
  /** Page size when collecting open feedback for audit_bundle (default 500). */
  feedbackAuditPageSize?: number;
}

export class KnowledgeService {
  private readonly directory: BundleDirectory;
  private readonly caps: OkfCaps;
  private readonly fixedNowMs?: number;
  private readonly actor: string;
  private readonly feedbackAuditPageSize: number;
  private readonly lifecycle: BundleLifecycle | null;
  private readonly registryDb: RegistryD1Database | null;
  private readonly registryConfig: RegistryEnvConfig | null;

  constructor(opts: KnowledgeServiceOptions) {
    if (opts.directory) {
      this.directory = opts.directory;
    } else if (opts.bundles) {
      this.directory = new StaticDirectory(opts.bundles);
    } else {
      throw new Error("KnowledgeService requires bundles or directory");
    }
    this.caps = opts.caps ?? DEFAULT_CAPS;
    this.fixedNowMs = opts.nowMs;
    this.actor = opts.actor ?? "knowledge-mcp/0.3.0";
    this.feedbackAuditPageSize = opts.feedbackAuditPageSize ?? 500;
    this.registryDb = opts.registryDb ?? null;
    this.registryConfig = opts.registryConfig ?? null;
    if (
      this.directory.mode === "registry" &&
      this.registryDb &&
      this.registryConfig
    ) {
      this.lifecycle = new BundleLifecycle(
        this.registryDb,
        this.directory as RegistryDirectory,
        (this.directory as RegistryDirectory).store,
        this.registryConfig,
        () => this.nowMs,
      );
    } else {
      this.lifecycle = null;
    }
  }

  /** A service lives as long as its MCP session, so read the clock on each use. */
  private get nowMs(): number {
    return this.fixedNowMs ?? Date.now();
  }

  get mode(): "legacy" | "registry" {
    return this.directory.mode;
  }

  private async rt(
    principal: Principal,
    bundleArg: string,
    action: BundleAction,
  ): Promise<AuthorizedRuntime> {
    return this.directory.resolve(principal, bundleArg, action);
  }

  private async maybeCacheIndex(
    rt: AuthorizedRuntime,
  ): Promise<void> {
    if (this.directory.mode !== "registry") return;
    try {
      const state = await rt.index.getSyncState();
      await (this.directory as RegistryDirectory).cacheIndexState(
        rt.id,
        rt.generation,
        state.status,
        state.revision ?? "",
      );
    } catch {
      // informational cache only
    }
  }

  async listBundles(
    principal: Principal,
    opts?: { limit?: number; cursor?: string },
  ) {
    if (this.directory.mode === "registry") {
      return this.directory.listBundles(principal, opts);
    }

    // Legacy: enrich with index.md frontmatter (unchanged response shape).
    const listed = await this.directory.listBundles(principal);
    const out = [];
    for (const item of listed.bundles) {
      const id = String((item as { id: string }).id);
      const entry = (this.directory as StaticDirectory).getEntry(id);
      if (!entry) continue;
      const state = await entry.index.getSyncState();
      let meta: Record<string, unknown> = {};
      const indexFile = await entry.store.getFile(id, "index.md");
      if (indexFile?.text) {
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

  /** True for public and shared bundles, whoever asks. Not an access check. */
  async isCatalogBundle(principal: Principal, bundle: string): Promise<boolean> {
    if (this.directory.mode !== "registry") return false;
    const { row } = await (
      this.directory as RegistryDirectory
    ).lookupBundleAndMemberBatch(principal, bundle);
    return row != null && row.visibility !== "private";
  }

  /** One bundle with its table of contents and what the caller may do in it. */
  async describeBundle(principal: Principal, args: { bundle: string }) {
    const rt = await this.rt(principal, args.bundle, "read");
    if (!rt.row) throw new Error("describeBundle needs registry mode");
    const flags = (this.directory as RegistryDirectory).flags();
    const may = (action: BundleAction) =>
      authorizeBundle(principal, rt.row!, rt.memberRole, action, flags) === "allow";
    const [entries, state] = await Promise.all([
      rt.index.listSummaries(),
      rt.index.getSyncState(),
    ]);
    await this.maybeCacheIndex(rt);
    return {
      id: rt.id,
      title: rt.row.title,
      description: rt.row.description,
      visibility: rt.row.visibility,
      direct_write: rt.directWrite,
      role: rt.memberRole,
      can: {
        drafts: may("drafts_read"),
        write: may("write"),
        feedback: may("feedback_review"),
        members: may("manage") || rt.memberRole === "editor",
        manage: may("manage"),
        delete: may("delete"),
      },
      entries,
      index_status: state.status,
      warnings: state.warnings,
    };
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
    const rt = await this.rt(principal, args.bundle, "read");
    const result = await rt.index.search(args.query, {
      limit: args.limit,
      currentOnly: args.current_only,
    });
    await this.maybeCacheIndex(rt);
    return result;
  }

  async readConcept(
    principal: Principal,
    args: { bundle: string; id: string },
  ) {
    const rt = await this.rt(principal, args.bundle, "read");
    const row = await rt.index.getConcept(args.id);
    if (!row) throw new Error(`concept not found: ${args.id}`);

    const path = String(row.path);
    const file = await rt.store.getFile(rt.id, path);
    const content = file?.text ?? String(row.body ?? "");
    const edges = await rt.index.listEdges(String(row.id));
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
      index_status: (await rt.index.getSyncState()).status,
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
    const rt = await this.rt(principal, args.bundle, "read");
    const hops = Math.min(Math.max(args.hops ?? 1, 1), 3);
    const maxNodes = args.max_nodes ?? 50;
    const tokenBudget = args.token_budget ?? 8000;

    const start = await rt.index.getConcept(args.start);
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

      const concept = await rt.index.getConcept(item.id);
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
      const { outgoing } = await rt.index.listEdges(String(concept.id));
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
    const rt = await this.rt(principal, args.bundle, "audit");
    const state = await rt.index.getSyncState();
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
        "feedback",
      ],
    );

    const findings: Array<Record<string, unknown>> = [];
    const concepts = await rt.index.listConcepts();
    const files = await rt.index.listIndexedFiles();
    const fileSet = new Set(files.map((f) => String(f.path)));
    const lowerMap = new Map<string, string[]>();
    for (const f of fileSet) {
      const low = f.toLowerCase();
      const list = lowerMap.get(low) ?? [];
      list.push(f);
      lowerMap.set(low, list);
    }

    const summary: Record<string, unknown> = {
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
          ...(await rt.store.listFiles(rt.id)).filter((p) =>
            p.endsWith(".md"),
          ),
        ]),
      ];
      for (const p of mdPaths) {
        if (isReservedBasename(p)) continue;
        const file = await rt.store.getFile(rt.id, p);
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
      const edges = await rt.index.listInternalEdges();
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
        const file = await rt.store.getFile(rt.id, p);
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

    if (checks.has("feedback") && rt.store.listFeedback) {
      // Registry mode: feedback check requires feedback_review; otherwise skip.
      let includeFeedback = true;
      if (this.directory.mode === "registry") {
        const decision = authorizeBundle(
          principal,
          rt.row,
          rt.memberRole,
          "feedback_review",
          (this.directory as RegistryDirectory).flags(),
        );
        if (decision !== "allow") {
          includeFeedback = false;
          summary.feedback_hidden = true;
        }
      }
      if (includeFeedback) {
        let cursor: string | undefined;
        do {
          const page = await rt.store.listFeedback(rt.id, {
            status: "open",
            limit: this.feedbackAuditPageSize,
            cursor,
          });
          for (const item of page.items) {
            findings.push({
              check: "feedback",
              severity: "info",
              feedback_id: item.id,
              kind: item.kind,
              path: item.path ?? null,
              concept_id: item.concept_id ?? null,
              summary: wrapUntrusted(item.summary),
            });
          }
          cursor = page.next_cursor ?? undefined;
        } while (cursor);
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
    // Resolve with propose first; if direct write would happen, also require write.
    let rt = await this.rt(principal, args.bundle, "propose");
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

    const wantsDirect = args.direct || rt.directWrite;
    if (wantsDirect) {
      // Direct write additionally requires write permission (6.4).
      rt = await this.rt(principal, args.bundle, "write");
    }
    const direct = wantsDirect;
    if (direct) {
      const result = await rt.index.writeThrough({
        path,
        content,
        ifMatch: null,
        logKind: "Creation",
      });
      await this.maybeCacheIndex(rt);
      return result;
    }

    if (!rt.store.openProposal) {
      throw new Error("store does not support proposals");
    }
    const live = await rt.store.headFile(rt.id, path);
    const proposal = await rt.store.openProposal(rt.id, {
      createdBy: principal.sub,
    });
    const put = await proposal.putDraft(path, bodyBytes, {
      baseEtag: live?.etag ?? null,
    });
    return {
      staged: true,
      proposal_id: proposal.proposalId,
      draft_prefix: proposal.draftPrefix,
      path,
      etag: put.etag,
      base_etag: live?.etag ?? null,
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
    // Peek direct_write via propose (or write when direct). Legacy: write always.
    let rt: AuthorizedRuntime;
    if (this.directory.mode === "legacy") {
      rt = await this.rt(principal, args.bundle, "write");
    } else {
      // Need row.direct_write to decide; resolve propose first then upgrade.
      rt = await this.rt(principal, args.bundle, "propose");
      const willDirect = args.direct || rt.directWrite;
      if (willDirect) {
        rt = await this.rt(principal, args.bundle, "write");
      }
    }

    if (!args.sources || args.sources.length === 0) {
      throw new Error("sources[] is required");
    }

    const row = await rt.index.getConcept(args.id);
    if (!row) throw new Error(`concept not found: ${args.id}`);
    const path = String(row.path);
    const file = await rt.store.getFile(rt.id, path);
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
      const result = await rt.index.writeThrough({
        path,
        content,
        ifMatch: file.etag,
        logKind: "Update",
      });
      await this.maybeCacheIndex(rt);
      return { ...result, diff };
    }

    if (!rt.store.openProposal) {
      throw new Error("store does not support proposals");
    }
    const proposal = await rt.store.openProposal(rt.id, {
      createdBy: principal.sub,
    });
    const put = await proposal.putDraft(
      path,
      new TextEncoder().encode(content),
      { baseEtag: file.etag },
    );
    return {
      staged: true,
      proposal_id: proposal.proposalId,
      draft_prefix: proposal.draftPrefix,
      path,
      etag: put.etag,
      base_etag: file.etag,
      diff,
      status: "draft",
    };
  }

  async submitFeedback(
    principal: Principal,
    args: {
      bundle: string;
      concept_id?: string;
      path?: string;
      kind: FeedbackKind;
      summary: string;
      details?: string;
      suggested_sources?: unknown[];
    },
  ) {
    const rt = await this.rt(principal, args.bundle, "feedback");
    if (!rt.store.putFeedback) {
      throw new Error("store does not support feedback");
    }
    if (this.directory.mode === "registry") {
      if (!isAccountPrincipal(principal)) {
        throw new AuthError(401, "invalid_token", "account principal required");
      }
      if (this.registryDb && this.registryConfig) {
        await checkFeedbackRateLimit(
          this.registryDb,
          principal.sub,
          this.registryConfig.feedbackPerHour,
          this.nowMs,
        );
      }
    }
    if (!FEEDBACK_KINDS.includes(args.kind)) {
      throw new Error(`invalid feedback kind: ${args.kind}`);
    }
    assertUtf8Bound("summary", args.summary, FEEDBACK_BOUNDS.summary);
    if (args.details != null) {
      assertUtf8Bound("details", args.details, FEEDBACK_BOUNDS.details);
    }
    if (args.suggested_sources != null) {
      const json = JSON.stringify(args.suggested_sources);
      assertUtf8Bound(
        "suggested_sources",
        json,
        FEEDBACK_BOUNDS.suggestedSourcesJson,
      );
    }

    let path: string | undefined;
    let conceptId: string | undefined = args.concept_id;
    if (args.path != null) {
      path = guardBundlePath(args.path);
      conceptId = conceptId ?? conceptIdFromPath(path);
    } else if (args.concept_id != null) {
      conceptId = args.concept_id;
      path = pathFromConceptId(args.concept_id);
      // Validate derived path shape without requiring the file to exist.
      guardBundlePath(path);
    }

    const id = `fb_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
    const record: FeedbackRecord = {
      id,
      bundle: rt.id,
      concept_id: conceptId,
      path,
      kind: args.kind,
      summary: args.summary,
      details: args.details,
      suggested_sources: args.suggested_sources,
      status: "open",
      submitted_by: principal.sub,
      created_at: new Date(this.nowMs).toISOString(),
      resolved_at: null,
      resolved_by: null,
      resolution_note: null,
    };
    await rt.store.putFeedback(rt.id, record);
    return {
      id: record.id,
      bundle: record.bundle,
      status: record.status,
      kind: record.kind,
      concept_id: record.concept_id ?? null,
      path: record.path ?? null,
      created_at: record.created_at,
    };
  }

  async listFeedback(
    principal: Principal,
    args: {
      bundle: string;
      status?: FeedbackStatus | "all";
      concept_id?: string;
      kind?: FeedbackKind;
      limit?: number;
      cursor?: string;
    },
  ) {
    // Prefer feedback_review; fall back to read with own-items filter for accounts.
    let rt: AuthorizedRuntime;
    let ownOnly = false;
    if (this.directory.mode === "registry") {
      try {
        rt = await this.rt(principal, args.bundle, "feedback_review");
      } catch (e) {
        if (e instanceof AuthError && e.code === "insufficient_scope") {
          rt = await this.rt(principal, args.bundle, "read");
          if (!isAccountPrincipal(principal)) {
            throw e;
          }
          ownOnly = true;
        } else {
          throw e;
        }
      }
    } else {
      rt = await this.rt(principal, args.bundle, "read");
    }
    if (!rt.store.listFeedback) {
      throw new Error("store does not support feedback");
    }
    const result = await rt.store.listFeedback(rt.id, {
      status: args.status ?? "open",
      concept_id: args.concept_id,
      kind: args.kind,
      submitted_by: ownOnly ? principal.sub : undefined,
      limit: args.limit,
      cursor: args.cursor,
    });
    return {
      items: result.items.map((item) => mapFeedbackItem(item)),
      next_cursor: result.next_cursor,
      total: result.total,
    };
  }

  async resolveFeedback(
    principal: Principal,
    args: {
      bundle: string;
      feedback_id: string;
      resolution_note?: string;
    },
  ) {
    const rt = await this.rt(principal, args.bundle, "write");
    if (!rt.store.getFeedback || !rt.store.putFeedback) {
      throw new Error("store does not support feedback");
    }
    const id = guardOpaqueId(args.feedback_id, "feedback_id");
    const existing = await rt.store.getFeedback(rt.id, id);
    if (!existing) throw new Error(`feedback not found: ${id}`);
    if (args.resolution_note != null) {
      assertUtf8Bound(
        "resolution_note",
        args.resolution_note,
        FEEDBACK_BOUNDS.resolutionNote,
      );
    }
    const updated: FeedbackRecord = {
      ...existing,
      status: "resolved",
      resolved_at: new Date(this.nowMs).toISOString(),
      resolved_by: principal.sub,
      resolution_note: args.resolution_note ?? existing.resolution_note ?? null,
    };
    await rt.store.putFeedback(rt.id, updated);
    return {
      id: updated.id,
      status: updated.status,
      resolved_at: updated.resolved_at,
      resolved_by: updated.resolved_by,
      resolution_note:
        updated.resolution_note != null
          ? wrapUntrusted(updated.resolution_note)
          : null,
    };
  }

  async listDrafts(
    principal: Principal,
    args: {
      bundle: string;
      proposal_id?: string;
    },
  ) {
    // Registry: authorize drafts_read first (including non-member admins when
    // OKF_ADMIN_PRIVATE_READ=true). Then probe write for all-drafts visibility;
    // propose-only callers stay own-only. Legacy mode is unchanged.
    let rt: AuthorizedRuntime;
    let ownOnly = false;
    if (this.directory.mode === "registry") {
      rt = await this.rt(principal, args.bundle, "drafts_read");
      try {
        await this.rt(principal, args.bundle, "write");
      } catch (e) {
        if (e instanceof AuthError && e.code === "insufficient_scope") {
          ownOnly = true;
        } else if (
          e instanceof Error &&
          e.message.startsWith("unknown bundle:")
        ) {
          // Non-member admin on a private bundle: write is deny_hidden, but
          // drafts_read (and feedback_review) may still be allowed under
          // OKF_ADMIN_PRIVATE_READ. Confirm via feedback_review; otherwise
          // rethrow the hidden denial.
          await this.rt(principal, args.bundle, "feedback_review");
        } else {
          throw e;
        }
      }
    } else {
      rt = await this.rt(principal, args.bundle, "read");
    }
    if (!rt.store.listProposals || !rt.store.openProposalById) {
      throw new Error("store does not support draft listing");
    }

    const visibleToCaller = (createdBy?: string): boolean => {
      if (!ownOnly) return true;
      // Own-only never applies to shared anonymous/gateway principals.
      if (!isAccountPrincipal(principal)) return false;
      return createdBy != null && createdBy === principal.sub;
    };

    if (args.proposal_id == null) {
      const proposals = await rt.store.listProposals(rt.id);
      return {
        drafts: proposals
          .filter((p) => visibleToCaller(p.createdBy))
          .map((p) => ({
            proposal_id: p.proposalId,
            paths: p.paths,
            updated_at: p.updatedAt,
            created_by: p.createdBy ?? null,
          })),
      };
    }

    const proposalId = guardOpaqueId(args.proposal_id, "proposal_id");
    const summaries = await rt.store.listProposals(rt.id);
    const summary = summaries.find((p) => p.proposalId === proposalId);
    if (!summary || !visibleToCaller(summary.createdBy)) {
      throw new Error(`draft not found: ${proposalId}`);
    }
    const handle = await rt.store.openProposalById(rt.id, proposalId);
    if (!handle) throw new Error(`draft not found: ${proposalId}`);
    const paths = await handle.listDrafts();
    const files = [];
    for (const p of paths) {
      const draft = await handle.getDraft(p);
      if (!draft?.text) continue;
      const live = await rt.store.getFile(rt.id, p);
      const liveText = live?.text ?? "";
      files.push({
        path: p,
        etag: draft.etag,
        updated_at: draft.updatedAt ?? null,
        content: wrapUntrusted(draft.text),
        diff: wrapUntrusted(unifiedDiff(liveText, draft.text, p)),
        live_etag: live?.etag ?? null,
      });
    }
    return {
      proposal_id: proposalId,
      paths,
      files,
      created_by: summary.createdBy ?? null,
    };
  }

  async applyDraft(
    principal: Principal,
    args: {
      bundle: string;
      proposal_id: string;
      path?: string;
      ifMatch?: string;
      promote_status?: "stable" | "current" | "draft";
    },
  ) {
    const rt = await this.rt(principal, args.bundle, "write");
    if (
      !rt.store.openProposalById ||
      !rt.store.deleteProposal
    ) {
      throw new Error("store does not support applying drafts");
    }

    const proposalId = guardOpaqueId(args.proposal_id, "proposal_id");
    const handle = await rt.store.openProposalById(rt.id, proposalId);
    if (!handle) throw new Error(`draft not found: ${proposalId}`);

    const allPaths = await handle.listDrafts();
    const paths =
      args.path != null
        ? [guardBundlePath(args.path)]
        : allPaths.map((p) => guardBundlePath(p));
    if (paths.length === 0) {
      throw new Error(`draft ${proposalId} has no staged files`);
    }

    // OKF only knows draft, stable and deprecated. "current" is an older name for
    // stable; written as is, it would hide the concept from current_only searches.
    const promoteStatus = args.promote_status === "draft" ? "draft" : "stable";
    const applied: Array<Record<string, unknown>> = [];

    for (const path of paths) {
      const draft = await handle.getDraft(path);
      if (!draft?.text) {
        throw new Error(`draft file missing: ${path}`);
      }

      let content = draft.text;
      content = patchFrontmatterLossless(content, { status: promoteStatus });

      const analyzed = analyzeMarkdownFile(path, content, this.caps, this.nowMs);
      if (analyzed.warning?.includes("exceeds")) {
        throw new Error(analyzed.warning);
      }
      if (!analyzed.concept) {
        throw new Error(
          `not a valid OKF concept: ${analyzed.skippedReason ?? "unknown"}`,
        );
      }
      if (
        analyzed.parse.hasDuplicateKeys ||
        analyzed.parse.hasAnchorsOrAliases
      ) {
        throw new Error(analyzed.parse.errors.join("; "));
      }

      const bodyBytes = new TextEncoder().encode(content);
      if (bodyBytes.byteLength > this.caps.maxFileBytes) {
        throw new Error(
          `file exceeds OKF_MAX_FILE_BYTES (${this.caps.maxFileBytes})`,
        );
      }

      const live = await rt.store.getFile(rt.id, path);
      const baseMeta = await handle.getDraftBase(path);
      const ifMatch = resolveApplyIfMatch(path, live?.etag ?? null, {
        explicitIfMatch: args.ifMatch,
        baseMeta,
      });

      const result = await rt.index.writeThrough({
        path,
        content,
        ifMatch,
        logKind: live ? "Update" : "Creation",
      });

      // Only delete the staged draft after a successful write-through.
      await rt.store.deleteProposal(rt.id, proposalId, path);
      applied.push({
        path: result.path,
        etag: result.etag,
        status: promoteStatus,
        written: true,
      });
    }

    // If the proposal is now empty, remove its directory/prefix.
    const remaining = await rt.store.openProposalById(rt.id, proposalId);
    if (remaining) {
      const left = await remaining.listDrafts();
      if (left.length === 0) {
        await rt.store.deleteProposal(rt.id, proposalId);
      }
    }

    await this.maybeCacheIndex(rt);
    return {
      proposal_id: proposalId,
      applied,
    };
  }

  async discardDraft(
    principal: Principal,
    args: {
      bundle: string;
      proposal_id: string;
      path?: string;
    },
  ) {
    const rt = await this.rt(principal, args.bundle, "write");
    if (!rt.store.deleteProposal || !rt.store.openProposalById) {
      throw new Error("store does not support discarding drafts");
    }
    const proposalId = guardOpaqueId(args.proposal_id, "proposal_id");
    const existing = await rt.store.openProposalById(rt.id, proposalId);
    if (!existing) throw new Error(`draft not found: ${proposalId}`);
    const path = args.path != null ? guardBundlePath(args.path) : undefined;
    const result = await rt.store.deleteProposal(rt.id, proposalId, path);
    return {
      proposal_id: proposalId,
      deleted: result.deleted,
    };
  }

  /** Read-only okf:// resource — same path guard + authorize + untrusted wrap. */
  async readResource(
    principal: Principal,
    uri: string,
  ): Promise<{ uri: string; text: string; mimeType: string }> {
    const parsed = parseOkfUri(uri);
    const path = guardBundlePath(parsed.path);
    const rt = await this.rt(principal, parsed.bundle, "read");
    const file = await rt.store.getFile(rt.id, path);
    if (!file?.text) throw new Error(`not found: ${uri}`);
    return {
      uri,
      mimeType: "text/markdown",
      text: wrapUntrusted(file.text),
    };
  }

  // --- Registry lifecycle tools (no-ops / errors in legacy mode) ---

  private requireLifecycle(): BundleLifecycle {
    if (!this.lifecycle) {
      throw new LifecycleError(
        "registry_required",
        "bundle lifecycle tools require REGISTRY_DB",
        501,
      );
    }
    return this.lifecycle;
  }

  createBundle(
    principal: Principal,
    args: { title?: string; description?: string },
  ) {
    return this.requireLifecycle().createBundle(principal, args);
  }

  updateBundle(
    principal: Principal,
    args: {
      bundle: string;
      title?: string;
      description?: string;
      direct_write?: boolean;
    },
  ) {
    return this.requireLifecycle().updateBundle(principal, args);
  }

  deleteBundle(
    principal: Principal,
    args: { bundle: string; confirm: string },
  ) {
    return this.requireLifecycle().deleteBundle(principal, args);
  }

  shareBundle(
    principal: Principal,
    args: { bundle: string; sub: string; role: string },
  ) {
    return this.requireLifecycle().shareBundle(principal, args);
  }

  revokeBundleAccess(
    principal: Principal,
    args: { bundle: string; sub: string },
  ) {
    return this.requireLifecycle().revokeBundleAccess(principal, args);
  }

  listBundleMembers(principal: Principal, args: { bundle: string }) {
    return this.requireLifecycle().listBundleMembers(principal, args);
  }

  adminCreateCatalogBundle(
    principal: Principal,
    args: {
      id: string;
      visibility: "public" | "shared";
      required_scope?: string;
      title?: string;
      description?: string;
      direct_write?: boolean;
    },
  ) {
    return this.requireLifecycle().adminCreateCatalogBundle(principal, args);
  }
}

function mapFeedbackItem(item: FeedbackRecord) {
  return {
    id: item.id,
    bundle: item.bundle,
    concept_id: item.concept_id ?? null,
    path: item.path ?? null,
    kind: item.kind,
    summary: wrapUntrusted(item.summary),
    details: item.details != null ? wrapUntrusted(item.details) : null,
    suggested_sources: item.suggested_sources ?? null,
    status: item.status,
    submitted_by: item.submitted_by,
    created_at: item.created_at,
    resolved_at: item.resolved_at ?? null,
    resolved_by: item.resolved_by ?? null,
    resolution_note:
      item.resolution_note != null
        ? wrapUntrusted(item.resolution_note)
        : null,
  };
}

function assertUtf8Bound(label: string, value: string, maxBytes: number): void {
  const bytes = new TextEncoder().encode(value).byteLength;
  if (bytes > maxBytes) {
    throw new Error(`${label} exceeds ${maxBytes} bytes (got ${bytes})`);
  }
}

/**
 * Resolve the live-file precondition for apply_draft.
 * Prefers an explicit ifMatch; otherwise uses the base ETag recorded at staging
 * time so intervening live edits cannot be silently overwritten.
 */
export function resolveApplyIfMatch(
  path: string,
  liveEtag: string | null,
  opts: {
    explicitIfMatch?: string;
    baseMeta: { baseEtag: string | null } | null;
  },
): string | null {
  if (opts.explicitIfMatch != null) {
    if (liveEtag == null) {
      throw new PreconditionFailedError(
        `ifMatch provided but live file missing: ${path}`,
      );
    }
    if (liveEtag !== opts.explicitIfMatch) {
      throw new PreconditionFailedError(
        `ifMatch mismatch for ${path}: expected ${opts.explicitIfMatch}, got ${liveEtag}`,
      );
    }
    return opts.explicitIfMatch;
  }

  if (opts.baseMeta) {
    const expected = opts.baseMeta.baseEtag;
    if (expected == null) {
      if (liveEtag != null) {
        throw new PreconditionFailedError(
          `live file appeared after draft was staged: ${path}`,
        );
      }
      return null;
    }
    if (liveEtag == null || liveEtag !== expected) {
      throw new PreconditionFailedError(
        `base revision mismatch for ${path}: expected ${expected}, got ${liveEtag ?? "missing"}`,
      );
    }
    return expected;
  }

  // Legacy drafts with no recorded base: refuse silent overwrite of live files.
  if (liveEtag != null) {
    throw new PreconditionFailedError(
      `explicit ifMatch required to apply draft over existing file without recorded base revision: ${path}`,
    );
  }
  return null;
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
  if (err instanceof LifecycleError) {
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
