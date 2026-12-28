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
| `list_bundles` | Bundle metadata + index status (registry: paginated `limit`/`cursor`) |
| `search_knowledge` | Ranked FTS5 snippets for plain questions or FTS5 syntax, trust tier, freshness, `current_only` |
| `read_concept` | Full Markdown in untrusted delimiters + links + attestation metadata |
| `traverse_graph` | Hop-limited graph walk with cycle detection and caps |
| `audit_bundle` | Summary counts + paginated findings (`feedback` check needs `feedback_review` in registry mode) |
| `propose_concept` | Validate, require `sources[]`, stage draft (or direct write) |
| `revise_concept` | Lossless `frontmatter_patch` + body patch, `ifMatch`, dry-run diff |
| `submit_feedback` | Report feedback (account principals only in registry mode; D1 rate-limited) |
| `list_feedback` | List feedback; registry readers without review see only their own items |
| `resolve_feedback` | Mark feedback resolved |
| `list_drafts` | List staged proposals (registry: writers see all; contributors see their own); pass `proposal_id` for content + unified diff |
| `apply_draft` | Promote a staged proposal via write-through (`promote_status` defaults to `stable`) |
| `discard_draft` | Delete a staged proposal without touching the live bundle |
| `create_bundle` / `update_bundle` / `delete_bundle` | Private bundle lifecycle (registry) |
| `share_bundle` / `revoke_bundle_access` / `list_bundle_members` | Membership (registry) |
| `admin_create_catalog_bundle` | Operator catalog create (registry, `okf:admin`) |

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

### Automatic deploys

Connect the repository to the Worker with [Workers Builds](https://developers.cloudflare.com/workers/ci-cd/builds/) (Worker → Settings → Builds). The hosted instance uses build command `npm run ci` and deploy command `npx wrangler deploy -c wrangler.production.jsonc`. For your own registry instance, put your database id in that file. D1 migrations and guide bundle uploads are not part of the deploy.

### Legacy mode (default)

Without a `REGISTRY_DB` D1 binding, behavior is unchanged: set `OKF_BUNDLE_IDS` (comma-separated, default `finance`), upload each bundle under `bundles/<id>/…` in R2, then `POST /admin/reindex?bundle=<id>` with a token that has `okf:write`. Each bundle's index lives in its own `BundleIndexDO`; bundles listed in `OKF_DIRECT_WRITE_BUNDLES` accept `direct: true` writes.

Local **stdio** (`npm run stdio -- --bundle id=path`) is unaffected by registry mode.

### Registry mode (multi-tenant)

Bind D1 as `REGISTRY_DB` (see commented block in `wrangler.jsonc`), apply migrations, and configure OAuth. Registry mode **requires** `OAUTH_JWKS_URL`, `OAUTH_ISSUER`, and `OAUTH_AUDIENCE` (fail-closed `500 registry_misconfigured` otherwise). D1 is the source of truth for existence, visibility, ownership, membership, and generation; `OKF_BUNDLE_IDS` is only the seed list for import.

```bash
npx wrangler d1 create okf-registry
# uncomment d1_databases + triggers.crons in wrangler.jsonc
npx wrangler d1 migrations apply okf-registry --remote
npm run deploy
# seed imported catalog rows (okf:admin):
curl -X POST "$HOST/admin/registry/import" -H "Authorization: Bearer $TOKEN"
```

Until import runs, the registry is empty (all bundles hidden).

| Visibility | Who can see content |
| --- | --- |
| `public` | Callers with a base read scope (`mcp:okf`, `okf:read`, `okf:write`, `mcp:all`); non-account only if `OKF_PUBLIC_ANONYMOUS_READ=true` |
| `shared` | Callers who satisfy `required_scope`, hold a per-bundle/`okf:catalog:*` scope, are members, or `okf:admin` |
| `private` | Owner and `bundle_members` only (no scope grants access; optional `OKF_ADMIN_PRIVATE_READ` for admin read/audit) |

A role never exceeds the token it is used with. Owners and members need a read scope to read, `okf:feedback` or `okf:write` to submit feedback, and `okf:write` to propose, write, manage or delete; `create_bundle` needs `okf:write`, `okf:bundles:create` or `okf:admin`. `mcp:okf` and `mcp:all` carry the full role.

Lifecycle MCP tools (registry only): `create_bundle`, `update_bundle`, `delete_bundle`, `share_bundle`, `revoke_bundle_access`, `list_bundle_members`, `admin_create_catalog_bundle`. Cron (`*/10 * * * *`) purges `deleting` rows after `purge_after` and stuck `provisioning` rows older than 1 hour.

`list_bundles` in registry mode is a single D1 query (limit/cursor; max 100) and does **not** return live `warnings` / `license` / `okf_version` (avoids DO/R2 fan-out).

#### Migrating from `OKF_BUNDLE_IDS`

1. Enable `REGISTRY_DB` + OAuth env vars; deploy.
2. `POST /admin/registry/import` with `okf:admin` — inserts each `OKF_BUNDLE_IDS` entry with `legacy_write=1`, visibility from `OKF_LEGACY_IMPORT_VISIBILITY` (default `shared`), `required_scope` from `OKF_LEGACY_IMPORT_REQUIRED_SCOPE` (default `okf:read`), and `direct_write` from `OKF_DIRECT_WRITE_BUNDLES`.
3. Imported rows keep legacy-equivalent write/feedback for `okf:write` / `mcp:okf` via `legacy_write`. Gateway tokens retain read on imported shared bundles with `required_scope=okf:read`.

### Auth

| Mode | Env | Behavior |
| --- | --- | --- |
| Static gateway | `AUTH_TOKEN` | Bearer token; **read-only** (`okf:read`) unless `OKF_ALLOW_WRITES=true` adds `okf:write`. No effect on writes/feedback in registry mode. |
| Static feedback | `OKF_ALLOW_FEEDBACK=true` | Adds `okf:feedback` in legacy/static-token mode only |
| OAuth 2.1 | `OAUTH_JWKS_URL`, `OAUTH_AUDIENCE`, `OAUTH_ISSUER` | ES256 / RS256 / EdDSA; required for registry mode. If the server has several addresses, list each `https://<host>/mcp` in `OAUTH_AUDIENCE`, comma-separated |

**In legacy mode, bundles are shared.** Everyone the issuer signs in gets the scopes in their token on every bundle. If the issuer has open sign-up, set `OKF_ALLOWED_SUBJECTS` to a comma-separated list of token `sub` values; anyone else gets **403**. It also works in registry mode, where it limits who can sign in at all.

Scopes (legacy):

| Scope | Grants |
| --- | --- |
| `mcp:okf` / `okf:read` | Read tools, `list_feedback`, `list_drafts`, `audit_bundle` |
| `okf:write` | Writes, drafts, resolve feedback, `/admin/reindex`, feedback |
| `okf:feedback` | `submit_feedback` only |
| `mcp:all` | Base read in registry mode; satisfies `required_scope` values `mcp:okf` and `okf:read` |

Additional registry scopes: `okf:admin`, `okf:catalog:read`, `okf:catalog:write`, `okf:bundles:create` (when `OKF_REQUIRE_CREATE_SCOPE=true`), and per-bundle `okf:bundle:<id>:<read\|feedback\|propose\|write>`.

| Registry env | Default | Purpose |
| --- | --- | --- |
| `OKF_PUBLIC_ANONYMOUS_READ` | `false` | Non-account read of public bundles |
| `OKF_ADMIN_PRIVATE_READ` | `false` | `okf:admin` may read private bundles |
| `OKF_REQUIRE_CREATE_SCOPE` | `false` | Require `okf:bundles:create` for `create_bundle` |
| `OKF_DEFAULT_MAX_PRIVATE_BUNDLES` | `10` | Per-account private quota |
| `OKF_DEFAULT_MAX_MEMBERS_PER_BUNDLE` | `50` | Member cap (includes owner) |
| `OKF_FEEDBACK_PER_HOUR` | `30` | D1-backed feedback rate limit |
| `OKF_LEGACY_IMPORT_VISIBILITY` | `shared` | Import visibility |
| `OKF_LEGACY_IMPORT_REQUIRED_SCOPE` | `okf:read` | Import `required_scope` |

With no auth configured (local development only) access is anonymous and read-only unless `OKF_ALLOW_WRITES=true` and/or `OKF_ALLOW_FEEDBACK=true`.

Tools run as the principal that opened the MCP session. A session can only be continued by the same subject with at least the scopes it was opened with; anything else gets **403**. Bundle membership is re-read from D1 on every call (revocation is immediate).

RFC 9728 metadata: `GET /.well-known/oauth-protected-resource`. Missing or invalid tokens return **401** and insufficient scope returns **403**, both with `WWW-Authenticate`; set `OAUTH_UPGRADE_URL` to include an upgrade hint in `error_description`.

### Size caps

| Variable | Default |
| --- | --- |
| `OKF_MAX_FRONTMATTER_BYTES` | 65536 |
| `OKF_MAX_FILE_BYTES` | 1048576 |
| `OKF_MAX_BUNDLE_BYTES` | 268435456 |
| `OKF_MAX_BUNDLE_FILES` | 10000 |

When a bundle-byte or bundle-file cap trips mid-reindex, the index is marked `degraded` and a warning is recorded in `sync_state.warnings` (surfaced by `list_bundles`, `search_knowledge`, and `audit_bundle`).

## Web page

`/bundles` is a small page for people: browse and search bundles, read entries, publish or discard drafts, close feedback, and manage names, access and deletion. What someone can do follows their role, exactly as over MCP. It needs registry mode and is off until `WEB_CLIENT_ID` is set.

1. Register a public OAuth client at your issuer (PKCE, no secret) with redirect URI `https://<host>/bundles/callback` and scopes `okf:read okf:feedback okf:write`.
2. Set `WEB_CLIENT_ID` to its client id.

| Variable | Purpose |
| --- | --- |
| `WEB_CLIENT_ID` | OAuth client id of the page; unset disables it |
| `OKF_ADMIN_SUBJECTS` | Comma-separated token subjects that can create, edit and delete catalog bundles on this page. Not applied to MCP connections, so agents never get it. It has no effect on other people's private bundles |
| `OKF_SUBJECT_FROM_EMAIL` | `sha256` if the issuer's `sub` is the SHA-256 hex of the lowercase email, which allows sharing by email address |

Tokens stay in HttpOnly cookies, and entry text is always shown as text, never as HTML.

## Guide bundle for agents

[`bundles/using-knowledge/`](bundles/using-knowledge/) teaches agents to use this server: finding and citing answers, judging trust, writing, publishing, sharing and fixing errors. The server's startup instructions point to it when it is listed. To offer it, upload it to `bundles/using-knowledge/` in R2, create a `shared` catalog bundle with that id (`admin_create_catalog_bundle`), then `POST /admin/reindex?bundle=using-knowledge`. For stdio, add `--bundle using-knowledge=./bundles/using-knowledge`.

## Shared productivity catalog

[`bundles/agent-productivity/`](bundles/agent-productivity/) is a shared admin catalog of everyday productivity playbooks (clarify goals, capture and prioritize tasks, inbox triage, meetings, planning, research, writing, decisions, status, weekly review, knowledge, handoffs). To offer it, upload it to `bundles/agent-productivity/` in R2, create a `shared` catalog bundle with id `agent-productivity`, title `Agent productivity`, `required_scope` `okf:read` (`admin_create_catalog_bundle`), then `POST /admin/reindex?bundle=agent-productivity`. For stdio, add `--bundle agent-productivity=./bundles/agent-productivity`.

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
