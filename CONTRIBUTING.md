# Contributing

Thanks for helping improve knowledge-mcp.

## Development setup

1. Use Node.js 22+.
2. `npm install`
3. `npm test`
4. `npm run lint && npm run typecheck`

## Guidelines

- Keep the repository generic open-source: no personal names, private domains, or project-specific branding in samples. Use `examples/finance-bundle/` and `example.com`.
- Prefer lossless frontmatter edits; never re-serialize untouched YAML.
- Run the shared path guard before any `BundleStore` adapter call.
- Attested Computation handling must stay non-executing (metadata only).
- Add or update tests for behavior changes.

## Pull requests

- Keep PRs focused.
- Ensure CI (`lint`, `typecheck`, `test`) is green.
- Update `CHANGELOG.md` for user-visible changes.

## Code of conduct

Participation is governed by [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).
