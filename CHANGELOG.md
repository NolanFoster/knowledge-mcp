# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Feedback reporting tools: `submit_feedback`, `list_feedback`, `resolve_feedback` (records stored outside the live bundle as `_feedback/` / `.okf-feedback/`)
- Draft lifecycle tools: `list_drafts`, `apply_draft`, `discard_draft` (staged under `_drafts/` / `.okf-drafts/`)
- `audit_bundle` default checks include `feedback` (open items surfaced as findings with untrusted-wrapped summaries)
- OAuth scope `okf:feedback` (advertised in RFC 9728 `scopes_supported`); static-token env `OKF_ALLOW_FEEDBACK` for feedback without full write access

### Fixed

- Protected resource metadata is also served at `/.well-known/oauth-protected-resource/mcp`, and unknown paths return 404 instead of a 200 text page that clients could mistake for OAuth metadata
- JWKS can be fetched from an issuer on the same Cloudflare account (`global_fetch_strictly_public`)

### Security

- `OKF_ALLOWED_SUBJECTS` limits OAuth access to listed token subjects
- Feedback submission requires `okf:write`, `mcp:okf`, or `okf:feedback` (OAuth) / `OKF_ALLOW_WRITES` or `OKF_ALLOW_FEEDBACK` (static token); resolving feedback still needs `okf:write`
- Feedback and draft FS paths use the same symlink/ancestor `realpath` guards as live bundle writes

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
