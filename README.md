# knowledge-mcp

Standalone **OKF v0.3** MCP server. Index Markdown knowledge bundles, search with FTS5, traverse concept graphs, audit conformance, and propose lossless frontmatter revisions — over Cloudflare Workers (R2 + Durable Object SQLite) or local Node stdio.

[![License](https://img.shields.io/badge/license-Apache%202.0-blue.svg)](LICENSE)

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/NolanFoster/knowledge-mcp)

## What it does

- Treats a directory of Markdown + YAML frontmatter as an [Open Knowledge Format](https://github.com/open-knowledge-format/open-knowledge-format) v0.3 bundle
- Builds a disposable per-bundle SQLite index (`files`, `concepts`, `concepts_fts`, `sources`, `edges`, `sync_state`)
- Exposes LLM-first MCP tools and `okf://` resources with untrusted-content delimiters
- Preserves frontmatter fidelity on edits (YAML CST / in-place scalar updates — no silent re-serialization of untouched keys)
- Never executes Attested Computation runtimes; metadata only

## MCP tools

| Tool | Purpose |
| --- | --- |
| `list_bundles` | Bundle metadata, index status, sync warnings |
| `search_knowledge` | Ranked FTS5 snippets, trust tier, freshness, `current_only` |
| `read_concept` | Full Markdown in untrusted delimiters + links + attestation metadata |
| `traverse_graph` | Hop-limited graph walk with cycle detection and caps |
| `audit_bundle` | Summary counts + paginated findings (includes open `feedback` by default) |
| `propose_concept` | Validate, require `sources[]`, stage draft (or direct write) |
| `revise_concept` | Lossless `frontmatter_patch` + body patch, `ifMatch`, dry-run diff |
| `submit_feedback` | Report stale/inaccurate/missing/contradiction feedback (stored outside the live bundle) |
| `list_feedback` | List open/resolved feedback with filters and pagination |
| `resolve_feedback` | Mark feedback resolved (`okf:write`) |
| `list_drafts` | List staged proposals; pass `proposal_id` for content + unified diff |
| `apply_draft` | Promote a staged proposal via write-through (`promote_status` defaults to `current`) |
| `discard_draft` | Delete a staged proposal without touching the live bundle |

Resources: `okf://<bundle>/<path>` (same path guard, auth, and untrusted wrapping as tools).

Feedback and drafts are stored **outside** the live bundle root so they never pollute OKF concept files: `_feedback/` and `_drafts/` in R2, `.okf-feedback/` and `.okf-drafts/` on the filesystem.

## Quick start (local stdio)

```bash
npm install
npm test
npm run stdio -- --bundle finance=./examples/finance-bundle
```

MCP client config example:

```json
{
  "mcpServers": {
    "knowledge": {
      "command": "npx",
      "args": ["tsx", "src/stdio.ts", "--bundle", "finance=./examples/finance-bundle"]
    }
  }
}
```

## Cloudflare Workers

```bash
npm install
npx wrangler login
npx wrangler r2 bucket create okf-bundles
npx wrangler queues create okf-dirty-paths
npm run deploy
```

Set `OKF_BUNDLE_IDS` (comma-separated, default `finance`), upload each bundle under `bundles/<id>/…` in R2, then `POST /admin/reindex?bundle=<id>` with a token that has `okf:write`. Each bundle's index lives in its own `BundleIndexDO` (Durable Object SQLite); writes and reindex chunks for a bundle run one at a time through that object. Bundles listed in `OKF_DIRECT_WRITE_BUNDLES` accept `direct: true` writes; everything else is staged as drafts.

### Auth

| Mode | Env | Behavior |
| --- | --- | --- |
| Static gateway | `AUTH_TOKEN` | Bearer token; **read-only** (`okf:read`) unless `OKF_ALLOW_WRITES=true` adds `okf:write` |
| Static feedback | `OKF_ALLOW_FEEDBACK=true` | Adds `okf:feedback` so callers can `submit_feedback` without full write access |
| OAuth 2.1 | `OAUTH_JWKS_URL`, `OAUTH_AUDIENCE`, optional `OAUTH_ISSUER` | ES256 / RS256 / EdDSA; every request needs a valid bearer token |

**Bundles are shared.** Everyone the issuer signs in gets the scopes in their token on every bundle. If the issuer has open sign-up, set `OKF_ALLOWED_SUBJECTS` to a comma-separated list of token `sub` values; anyone else gets **403**.

Scopes:

| Scope | Grants |
| --- | --- |
| `mcp:okf` / `okf:read` | Read tools, `list_feedback`, `list_drafts`, `audit_bundle` |
| `okf:write` | `propose_concept`, `revise_concept`, `apply_draft`, `discard_draft`, `resolve_feedback`, `/admin/reindex`, and feedback submission |
| `okf:feedback` | `submit_feedback` only (OAuth); also granted by `OKF_ALLOW_FEEDBACK=true` in static-token mode |
| `mcp:okf` | Also permits `submit_feedback` in OAuth mode (feedback is outside the live bundle) |

With no auth configured (local development only) access is anonymous and read-only unless `OKF_ALLOW_WRITES=true` and/or `OKF_ALLOW_FEEDBACK=true`.

Tools run as the principal that opened the MCP session. A session can only be continued by the same subject with at least the scopes it was opened with; anything else gets **403**.

RFC 9728 metadata: `GET /.well-known/oauth-protected-resource` (`scopes_supported` includes `okf:feedback`). Missing or invalid tokens return **401** and insufficient scope returns **403**, both with `WWW-Authenticate`; set `OAUTH_UPGRADE_URL` to include an upgrade hint in `error_description`.

### Size caps

| Variable | Default |
| --- | --- |
| `OKF_MAX_FRONTMATTER_BYTES` | 65536 |
| `OKF_MAX_FILE_BYTES` | 1048576 |
| `OKF_MAX_BUNDLE_BYTES` | 268435456 |
| `OKF_MAX_BUNDLE_FILES` | 10000 |

When a bundle-byte or bundle-file cap trips mid-reindex, the index is marked `degraded` and a warning is recorded in `sync_state.warnings` (surfaced by `list_bundles`, `search_knowledge`, and `audit_bundle`).

## Example bundle

See [`examples/finance-bundle/`](examples/finance-bundle/) — a neutral sample using `example.com` placeholders.

## Development

```bash
npm run lint
npm run typecheck
npm test              # includes an end-to-end run of the Worker in workerd
npm run check:worker  # bundles the Worker and fails if node:sqlite leaks in
```

## License

Apache-2.0. See [LICENSE](LICENSE).
