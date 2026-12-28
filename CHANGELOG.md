# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- `agent-productivity` shared catalog bundle: everyday productivity playbooks for agents
- Neutral, flat look and the Geist font for the `/bundles` page, with checked contrast in light and dark
- `OAUTH_AUDIENCE` accepts a comma-separated list, for servers reached at several addresses
- `/bundles` web page to browse bundles and entries, publish drafts, close feedback and manage access; `OKF_ADMIN_SUBJECTS` can manage catalog bundles there
- `using-knowledge` guide bundle that teaches agents how to use the server, and startup instructions that point to it

- Multi-tenant registry mode via optional D1 `REGISTRY_DB`: private/shared/public bundles, membership roles, paginated `list_bundles`, lazy `BundleIndexDO` creation, generation-checked queue consumer, cron purge, and MCP lifecycle tools (`create_bundle`, `update_bundle`, `delete_bundle`, `share_bundle`, `revoke_bundle_access`, `list_bundle_members`, `admin_create_catalog_bundle`)
- `POST /admin/registry/import` to seed `OKF_BUNDLE_IDS` into the registry with `legacy_write=1`
- D1 `feedback_rate` fixed-window rate limiting for `submit_feedback` in registry mode
- `BundleIndexDO.destroy()` tombstone + generation checks on mutating RPCs
- `guardBundleId()` on every R2 method that interpolates a bundle id

### Changed

- Registry-mode `audit_bundle` feedback check requires `feedback_review` (otherwise `summary.feedback_hidden = true`)
- Registry-mode `list_feedback` falls back to own-items for account callers with read but not `feedback_review`
- Registry-mode `list_drafts` is own-only for propose/`drafts_read` callers; writers (editor/owner/admin) still see every staged proposal, including legacy drafts without `created_by`
- Non-member admins with `OKF_ADMIN_PRIVATE_READ=true` keep all-drafts access on private bundles (`list_drafts` authorizes `drafts_read` before probing write)
- `propose_concept` / `revise_concept` record `created_by` on staged proposals across R2, filesystem, and memory stores; `list_drafts` summaries include `created_by`
- Legacy Worker (no `REGISTRY_DB`) and local stdio behavior unchanged

### Fixed

- Startup instructions and guide say that bundles set to direct write skip the draft step
- Draft and `dry_run` diffs show only the lines that changed; one added line used to mark everything after it as changed
- `apply_draft` publishes entries as `stable`; it wrote `current`, which is not an OKF status, so `current_only` searches hid them
- `search_knowledge` accepts plain questions and punctuation, and falls back to entries that match any word (with a warning) instead of returning nothing
- `current_only` searches list a replacement entry once, not again for each retired entry it replaces
- Registry lifecycle and rate-limit timestamps use the current time instead of the time the MCP session started
- `list_feedback` own-items fallback covers all records, not only the first 50
- Protected resource metadata is also served at `/.well-known/oauth-protected-resource/mcp`, and unknown paths return 404 instead of a 200 text page that clients could mistake for OAuth metadata
- JWKS can be fetched from an issuer on the same Cloudflare account (`global_fetch_strictly_public`)

### Security

- `OKF_ALLOWED_SUBJECTS` limits OAuth access to listed token subjects
- Registry mode: a token's scopes now limit what its owner or member role can do, so a read-only connection cannot change, share or delete private bundles
- No scope grants private content access except `okf:admin` with `OKF_ADMIN_PRIVATE_READ=true`
- Hidden denials are indistinguishable from unknown bundles; authorization precedes DO stub creation
- Reserved subs (`anonymous`, `gateway`, `unknown`) cannot be OAuth account identities or share targets
- `RegistryDirectory.resolve()` does not memoize across tool calls in a session, so revoke, role downgrade, suspend, and delete take effect on the next call

## [0.3.0] — 2026-12-27

### Added

- OKF v0.3 core: concept detection, reserved files, trust tier & freshness, link resolution, Attested Computation metadata (non-executing)
- Lossless frontmatter patching via YAML Document / CST-aware edits; reject duplicate keys and anchors/aliases on writes
- Configurable size caps with mid-reindex `degraded` warnings
- Shared path guard (null bytes, backslashes, `..`, percent-encoding, dot-paths, symlink escape)
- `BundleStore` adapters: Cloudflare R2 and local filesystem (plus in-memory for tests)
- Disposable per-bundle SQLite index with chunked reindex and write-through updates
- MCP tools: `list_bundles`, `search_knowledge`, `read_concept`, `traverse_graph`, `audit_bundle`, `propose_concept`, `revise_concept`
- Read-only `okf://` resources with untrusted-content delimiters
- Auth: static `AUTH_TOKEN` gateway and OAuth 2.1 JWKS (RFC 9728 resource metadata)
- Cloudflare Worker + Durable Object entry (`src/worker.ts`) and Node stdio entry (`src/stdio.ts`)
- Example `examples/finance-bundle/` and GitHub Actions CI

### Security

- MCP tools and resources run as the authenticated principal stored in the session props; sessions are bound to their opener's subject and scopes
- OAuth-only deployments reject requests without a bearer token (401 + `WWW-Authenticate`)
- `mcp:okf` and `okf:read` are read-only; writes and `POST /admin/reindex` require `okf:write`; static tokens get `okf:write` only with `OKF_ALLOW_WRITES=true`
- Filesystem store resolves every existing ancestor with `realpath` before creating files, so symlinked directories cannot redirect writes outside the bundle
- R2 `ifMatch` writes use an atomic conditional PUT (`onlyIf.etagMatches`); lost races, including on `log.md`, raise `PreconditionFailedError`

### Changed

- The Worker indexes through one `BundleIndexDO` per bundle (Durable Object SQLite) instead of an in-session `node:sqlite` index; the Worker bundle no longer pulls in `node:sqlite`
- Write-through (file, `log.md`, index) and reindex chunks are serialized per bundle in both the Durable Object and the Node runtime
- The stdio entry creates `OKF_INDEX_DIR` if it does not exist
