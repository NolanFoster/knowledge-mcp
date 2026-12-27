# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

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
