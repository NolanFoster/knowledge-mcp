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
    "List OKF bundles with metadata, index status, and sync warnings (including mid-reindex cap degradation).",
    {},
    async () => {
      try {
        return jsonToolResult(await service.listBundles(getPrincipal()));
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
      query: z.string().describe("FTS5 query"),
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
    "Audit a bundle: summary counts first, then findings (stale/draft/deprecated, broken links, case mismatches, missing sources, unindexed, duplicates, conformance, cap warnings). Supports checks[], limit, cursor.",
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
