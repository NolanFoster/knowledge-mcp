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
| `audit_bundle` | Summary counts + paginated findings |
| `propose_concept` | Validate, require `sources[]`, stage draft (or direct write) |
| `revise_concept` | Lossless `frontmatter_patch` + body patch, `ifMatch`, dry-run diff |

Resources: `okf://<bundle>/<path>` (same path guard, auth, and untrusted wrapping as tools).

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
npm run deploy
```

Upload a bundle under `bundles/<id>/…` in R2, then `POST /admin/reindex?bundle=<id>`.

### Auth

| Mode | Env | Behavior |
| --- | --- | --- |
| Static gateway | `AUTH_TOKEN` | Bearer token; **read-only** unless `OKF_ALLOW_WRITES=true` |
| OAuth 2.1 | `OAUTH_JWKS_URL`, `OAUTH_AUDIENCE`, optional `OAUTH_ISSUER` | ES256 / RS256 / EdDSA; scopes `mcp:okf`, `okf:read`, `okf:write` |

RFC 9728 metadata: `GET /.well-known/oauth-protected-resource`. Insufficient scope returns **403** with `WWW-Authenticate` (`error=insufficient_scope`); set `OAUTH_UPGRADE_URL` to include an upgrade hint in `error_description`.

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
npm test
```

## License

Apache-2.0. See [LICENSE](LICENSE).
