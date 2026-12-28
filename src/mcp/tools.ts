import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  errorToolResult,
  jsonToolResult,
  type KnowledgeService,
} from "./service.js";
import type { Principal } from "../auth/index.js";

export type PrincipalProvider = () => Principal;

export function registerOkfTools(
  server: McpServer,
  service: KnowledgeService,
  getPrincipal: PrincipalProvider,
): void {
  server.tool(
    "list_bundles",
    "List OKF bundles with metadata and index status. In registry mode: paginated (limit/cursor), no DO/R2 fan-out; omits warnings/license/okf_version.",
    {
      limit: z.number().int().positive().max(100).optional(),
      cursor: z.string().optional(),
    },
    async (args) => {
      try {
        return jsonToolResult(
          await service.listBundles(getPrincipal(), args),
        );
      } catch (e) {
        return errorToolResult(e);
      }
    },
  );

  server.tool(
    "search_knowledge",
    "Ranked FTS5 search over concepts with trust tier, freshness, current_only (follows superseded_by), missing-sources warnings, and index status.",
    {
      bundle: z.string().describe("Bundle id"),
      query: z.string().describe(
          "Plain words or a question; FTS5 syntax also works. If nothing matches every word, entries matching any word are returned with a warning.",
        ),
      limit: z.number().int().positive().max(100).optional(),
      current_only: z
        .boolean()
        .optional()
        .describe("Exclude non-stable; follow superseded_by"),
    },
    async (args) => {
      try {
        return jsonToolResult(
          await service.searchKnowledge(getPrincipal(), args),
        );
      } catch (e) {
        return errorToolResult(e);
      }
    },
  );

  server.tool(
    "read_concept",
    "Read a concept: full Markdown + frontmatter in untrusted-content delimiters, sources, trust, freshness, links, non-executing attestation metadata.",
    {
      bundle: z.string(),
      id: z.string().describe("Concept id (path without .md) or path"),
    },
    async (args) => {
      try {
        return jsonToolResult(await service.readConcept(getPrincipal(), args));
      } catch (e) {
        return errorToolResult(e);
      }
    },
  );

  server.tool(
    "traverse_graph",
    "Traverse concept graph with visited-set cycle detection. hops 1..3, max_nodes and token_budget caps; truncated:true + reason when capped.",
    {
      bundle: z.string(),
      start: z.string(),
      hops: z.number().int().min(1).max(3).optional(),
      max_nodes: z.number().int().positive().max(500).optional(),
      token_budget: z.number().int().positive().optional(),
    },
    async (args) => {
      try {
        return jsonToolResult(
          await service.traverseGraph(getPrincipal(), args),
        );
      } catch (e) {
        return errorToolResult(e);
      }
    },
  );

  server.tool(
    "audit_bundle",
    "Audit a bundle: summary counts first, then findings (stale/draft/deprecated, broken links, case mismatches, missing sources, unindexed, duplicates, conformance, cap warnings, open feedback). Supports checks[], limit, cursor.",
    {
      bundle: z.string(),
      checks: z.array(z.string()).optional(),
      limit: z.number().int().positive().max(500).optional(),
      cursor: z.string().optional(),
    },
    async (args) => {
      try {
        return jsonToolResult(await service.auditBundle(getPrincipal(), args));
      } catch (e) {
        return errorToolResult(e);
      }
    },
  );

  server.tool(
    "propose_concept",
    "Validate OKF v0.3, require sources[], set status:draft and generated.by, stage under draft prefix outside bundle root (unless direct write). Supports dry_run.",
    {
      bundle: z.string(),
      path: z.string(),
      content: z.string(),
      sources: z.array(z.unknown()).min(1),
      dry_run: z.boolean().optional(),
      direct: z.boolean().optional(),
    },
    async (args) => {
      try {
        return jsonToolResult(
          await service.proposeConcept(getPrincipal(), {
            ...args,
            sources: args.sources as unknown[],
          }),
        );
      } catch (e) {
        return errorToolResult(e);
      }
    },
  );

  server.tool(
    "revise_concept",
    "Lossless frontmatter_patch + optional body/body_patch; requires sources[] and base_revision/ifMatch; stages draft by default; dry_run returns unified diff + findings.",
    {
      bundle: z.string(),
      id: z.string(),
      frontmatter_patch: z.record(z.unknown()).optional(),
      body: z.string().optional(),
      body_patch: z
        .array(z.object({ find: z.string(), replace: z.string() }))
        .optional(),
      sources: z.array(z.unknown()).min(1),
      base_revision: z.string().optional(),
      ifMatch: z.string().optional(),
      dry_run: z.boolean().optional(),
      direct: z.boolean().optional(),
    },
    async (args) => {
      try {
        return jsonToolResult(
          await service.reviseConcept(getPrincipal(), {
            ...args,
            sources: args.sources as unknown[],
            frontmatter_patch: args.frontmatter_patch as
              | Record<string, unknown>
              | undefined,
          }),
        );
      } catch (e) {
        return errorToolResult(e);
      }
    },
  );

  server.tool(
    "submit_feedback",
    "Report actionable feedback on a bundle or concept. Stored outside the live bundle root. Requires okf:write, mcp:okf, or okf:feedback (or OKF_ALLOW_FEEDBACK / OKF_ALLOW_WRITES in static-token mode).",
    {
      bundle: z.string(),
      concept_id: z.string().optional(),
      path: z.string().optional(),
      kind: z.enum([
        "stale",
        "inaccurate",
        "missing",
        "contradiction",
        "other",
      ]),
      summary: z.string(),
      details: z.string().optional(),
      suggested_sources: z.array(z.unknown()).optional(),
    },
    async (args) => {
      try {
        return jsonToolResult(
          await service.submitFeedback(getPrincipal(), {
            ...args,
            suggested_sources: args.suggested_sources as unknown[] | undefined,
          }),
        );
      } catch (e) {
        return errorToolResult(e);
      }
    },
  );

  server.tool(
    "list_feedback",
    "List feedback items for a bundle (filter by status/concept_id/kind; paginated). Untrusted summary/details are wrapped.",
    {
      bundle: z.string(),
      status: z.enum(["open", "resolved", "all"]).optional(),
      concept_id: z.string().optional(),
      kind: z
        .enum(["stale", "inaccurate", "missing", "contradiction", "other"])
        .optional(),
      limit: z.number().int().positive().max(200).optional(),
      cursor: z.string().optional(),
    },
    async (args) => {
      try {
        return jsonToolResult(await service.listFeedback(getPrincipal(), args));
      } catch (e) {
        return errorToolResult(e);
      }
    },
  );

  server.tool(
    "resolve_feedback",
    "Mark a feedback item resolved (requires okf:write). Records resolved_by/resolved_at and optional resolution_note.",
    {
      bundle: z.string(),
      feedback_id: z.string(),
      resolution_note: z.string().optional(),
    },
    async (args) => {
      try {
        return jsonToolResult(
          await service.resolveFeedback(getPrincipal(), args),
        );
      } catch (e) {
        return errorToolResult(e);
      }
    },
  );

  server.tool(
    "list_drafts",
    "List staged proposals for a bundle (registry: writers see all; propose-only callers see their own). Pass proposal_id to return staged content + unified diff against the live file (untrusted-wrapped).",
    {
      bundle: z.string(),
      proposal_id: z.string().optional(),
    },
    async (args) => {
      try {
        return jsonToolResult(await service.listDrafts(getPrincipal(), args));
      } catch (e) {
        return errorToolResult(e);
      }
    },
  );

  server.tool(
    "apply_draft",
    "Promote a staged proposal into the live bundle via write-through (validates Markdown, ifMatch, appends log.md). Defaults promote_status to stable. Deletes staged files only after successful write.",
    {
      bundle: z.string(),
      proposal_id: z.string(),
      path: z.string().optional(),
      ifMatch: z.string().optional(),
      promote_status: z
        .enum(["stable", "current", "draft"])
        .optional()
        .describe("current is an alias for stable"),
    },
    async (args) => {
      try {
        return jsonToolResult(await service.applyDraft(getPrincipal(), args));
      } catch (e) {
        return errorToolResult(e);
      }
    },
  );

  server.tool(
    "discard_draft",
    "Delete a staged proposal (or one path within it) without touching the live bundle.",
    {
      bundle: z.string(),
      proposal_id: z.string(),
      path: z.string().optional(),
    },
    async (args) => {
      try {
        return jsonToolResult(await service.discardDraft(getPrincipal(), args));
      } catch (e) {
        return errorToolResult(e);
      }
    },
  );

  // --- Registry lifecycle (require REGISTRY_DB) ---

  server.tool(
    "create_bundle",
    "Create a private bundle owned by the caller (registry mode). Returns the server-allocated pb- id.",
    {
      title: z.string().optional(),
      description: z.string().optional(),
    },
    async (args) => {
      try {
        return jsonToolResult(await service.createBundle(getPrincipal(), args));
      } catch (e) {
        return errorToolResult(e);
      }
    },
  );

  server.tool(
    "update_bundle",
    "Update bundle metadata (title, description, direct_write). Requires manage.",
    {
      bundle: z.string(),
      title: z.string().optional(),
      description: z.string().optional(),
      direct_write: z.boolean().optional(),
    },
    async (args) => {
      try {
        return jsonToolResult(await service.updateBundle(getPrincipal(), args));
      } catch (e) {
        return errorToolResult(e);
      }
    },
  );

  server.tool(
    "delete_bundle",
    "Soft-delete a bundle (status=deleting). confirm must equal the resolved bundle id.",
    {
      bundle: z.string(),
      confirm: z.string(),
    },
    async (args) => {
      try {
        return jsonToolResult(await service.deleteBundle(getPrincipal(), args));
      } catch (e) {
        return errorToolResult(e);
      }
    },
  );

  server.tool(
    "share_bundle",
    "Grant a role (reader|contributor|editor) on a bundle to another account sub. Requires manage.",
    {
      bundle: z.string(),
      sub: z.string(),
      role: z.enum(["reader", "contributor", "editor"]),
    },
    async (args) => {
      try {
        return jsonToolResult(await service.shareBundle(getPrincipal(), args));
      } catch (e) {
        return errorToolResult(e);
      }
    },
  );

  server.tool(
    "revoke_bundle_access",
    "Revoke a member's access. Cannot revoke the owner. Requires manage.",
    {
      bundle: z.string(),
      sub: z.string(),
    },
    async (args) => {
      try {
        return jsonToolResult(
          await service.revokeBundleAccess(getPrincipal(), args),
        );
      } catch (e) {
        return errorToolResult(e);
      }
    },
  );

  server.tool(
    "list_bundle_members",
    "List members of a bundle. Requires manage or editor.",
    {
      bundle: z.string(),
    },
    async (args) => {
      try {
        return jsonToolResult(
          await service.listBundleMembers(getPrincipal(), args),
        );
      } catch (e) {
        return errorToolResult(e);
      }
    },
  );

  server.tool(
    "admin_create_catalog_bundle",
    "Create a public or shared catalog bundle (okf:admin). id must not start with pb-.",
    {
      id: z.string(),
      visibility: z.enum(["public", "shared"]),
      required_scope: z.string().optional(),
      title: z.string().optional(),
      description: z.string().optional(),
      direct_write: z.boolean().optional(),
    },
    async (args) => {
      try {
        return jsonToolResult(
          await service.adminCreateCatalogBundle(getPrincipal(), args),
        );
      } catch (e) {
        return errorToolResult(e);
      }
    },
  );
}

export function registerOkfResources(
  server: McpServer,
  service: KnowledgeService,
  getPrincipal: PrincipalProvider,
): void {
  server.resource(
    "okf-concept",
    "okf://{bundle}/{path}",
    async (uri) => {
      try {
        const result = await service.readResource(
          getPrincipal(),
          uri.href || String(uri),
        );
        return {
          contents: [
            {
              uri: result.uri,
              mimeType: result.mimeType,
              text: result.text,
            },
          ],
        };
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        return {
          contents: [
            {
              uri: String(uri),
              mimeType: "text/plain",
              text: `Error: ${message}`,
            },
          ],
        };
      }
    },
  );
}
