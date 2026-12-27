import { describe, expect, it } from "vitest";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

describe("stdio entry point (review item 5)", () => {
  it("creates a nested OKF_INDEX_DIR and answers MCP initialize", async () => {
    const tmp = await mkdtemp(path.join(os.tmpdir(), "okf-stdio-"));
    const indexDir = path.join(tmp, "does", "not", "exist", "yet");
    try {
      const child = spawn(
        process.execPath,
        ["--import", "tsx", "src/stdio.ts", "--bundle", "finance=examples/finance-bundle"],
        {
          env: { ...process.env, OKF_INDEX_DIR: indexDir, NODE_NO_WARNINGS: "1" },
          stdio: ["pipe", "pipe", "pipe"],
        },
      );
      let stderr = "";
      child.stderr.on("data", (d) => (stderr += d));

      const response = await new Promise<Record<string, unknown>>((resolve, reject) => {
        let buf = "";
        child.stdout.on("data", (d) => {
          buf += d;
          const line = buf.split("\n").find((l) => l.trim().startsWith("{"));
          if (line) resolve(JSON.parse(line));
        });
        child.on("exit", (code) => reject(new Error(`exited ${code}: ${stderr}`)));
        child.stdin.write(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "initialize",
            params: {
              protocolVersion: "2025-03-26",
              capabilities: {},
              clientInfo: { name: "test", version: "0" },
            },
          }) + "\n",
        );
      });
      child.kill();

      expect(response.id).toBe(1);
      expect((response.result as { serverInfo: { name: string } }).serverInfo.name).toBe(
        "knowledge-mcp",
      );
      expect(existsSync(path.join(indexDir, "finance.sqlite"))).toBe(true);
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  });
});
