#!/usr/bin/env node
/**
 * Local Node stdio MCP entry point with filesystem BundleStore + SQLite on disk.
 *
 * Usage:
 *   knowledge-mcp --bundle finance=/path/to/examples/finance-bundle
 *   OKF_BUNDLES=finance=./examples/finance-bundle knowledge-mcp
 */

import { mkdir } from "node:fs/promises";
import path from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { FsBundleStore } from "./store/fs.js";
import { createLocalKnowledgeService } from "./mcp/create-service.js";
import { SERVER_INSTRUCTIONS } from "./mcp/instructions.js";
import { registerOkfResources, registerOkfTools } from "./mcp/tools.js";
import {
  authConfigFromEnv,
  principalFromTokenMode,
  type Principal,
} from "./auth/index.js";
import { capsFromEnv } from "./okf/caps.js";

function parseBundles(): Record<string, string> {
  const out: Record<string, string> = {};
  const env = process.env.OKF_BUNDLES;
  if (env) {
    for (const part of env.split(",")) {
      const [id, p] = part.split("=");
      if (id && p) out[id.trim()] = path.resolve(p.trim());
    }
  }
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--bundle" && args[i + 1]) {
      const [id, p] = args[i + 1]!.split("=");
      if (id && p) out[id.trim()] = path.resolve(p.trim());
      i++;
    }
  }
  if (Object.keys(out).length === 0) {
    out.finance = path.resolve(
      path.dirname(new URL(import.meta.url).pathname),
      "../examples/finance-bundle",
    );
  }
  return out;
}

async function main(): Promise<void> {
  const bundles = parseBundles();
  const store = new FsBundleStore({
    bundles,
    draftsRoot: path.resolve(process.cwd(), ".okf-drafts"),
    feedbackRoot: path.resolve(process.cwd(), ".okf-feedback"),
  });
  const caps = capsFromEnv(process.env as Record<string, string | undefined>);
  const auth = authConfigFromEnv(
    process.env as Record<string, string | undefined>,
  );

  const dataDir = process.env.OKF_INDEX_DIR
    ? path.resolve(process.env.OKF_INDEX_DIR)
    : path.resolve(process.cwd(), ".okf-index");
  await mkdir(dataDir, { recursive: true });

  const service = await createLocalKnowledgeService({
    store,
    bundleIds: Object.keys(bundles),
    sqlitePath: (id) => path.join(dataDir, `${id}.sqlite`),
    caps,
    directWriteBundles: (process.env.OKF_DIRECT_WRITE_BUNDLES ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
  });

  const principal: Principal = principalFromTokenMode(auth, auth.authToken);

  const server = new McpServer(
    { name: "knowledge-mcp", version: "0.3.0" },
    { instructions: SERVER_INSTRUCTIONS },
  );

  registerOkfTools(server, service, () => principal);
  registerOkfResources(server, service, () => principal);

  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
