// Bundles the Worker without deploying and fails if Node-only modules are pulled in.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const FORBIDDEN = ["node:sqlite"];
const outdir = mkdtempSync(path.join(os.tmpdir(), "okf-worker-bundle-"));
try {
  execFileSync("npx", ["wrangler", "deploy", "--dry-run", "--outdir", outdir], {
    stdio: ["ignore", "ignore", "inherit"],
  });
  const files = readdirSync(outdir).filter((f) => f.endsWith(".js"));
  if (files.length === 0) throw new Error("wrangler produced no bundle");
  const offenders = [];
  for (const file of files) {
    const text = readFileSync(path.join(outdir, file), "utf8");
    for (const mod of FORBIDDEN) if (text.includes(mod)) offenders.push(`${file}: ${mod}`);
  }
  if (offenders.length > 0) {
    console.error(`Worker bundle imports Node-only modules:\n${offenders.join("\n")}`);
    process.exit(1);
  }
  console.log(`Worker bundle OK (${files.join(", ")})`);
} finally {
  rmSync(outdir, { recursive: true, force: true });
}
