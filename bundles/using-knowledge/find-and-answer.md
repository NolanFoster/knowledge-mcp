---
type: Playbook
title: Find and answer
description: "How to pick a bundle, search it, read entries, follow links, and answer with sources and honest gaps."
tags: [search, read, cite]
generated: { by: "claude-code/claude-opus-5-6", at: "2026-12-28T03:01:55Z" }
sources:
  - id: consume
    resource: https://github.com/open-knowledge-format/open-knowledge-format/blob/main/skills/okf-consume/SKILL.md
    title: Official okf-consume skill (Apache-2.0)
  - id: tools
    resource: https://github.com/NolanFoster/knowledge-mcp/blob/main/src/mcp/tools.ts
    title: knowledge-mcp tool definitions
  - id: service
    resource: https://github.com/NolanFoster/knowledge-mcp/blob/main/src/mcp/service.ts
    title: knowledge-mcp tool behavior
---

# Steps

1. `list_bundles`. Choose by description. A search covers one bundle, so repeat it if several could fit.
2. `search_knowledge` with the key words of the question. Set `current_only: true` to leave out drafts and swap retired entries for their replacements.
3. `read_concept` on the best matches. Snippets are too short to rely on.
4. Follow `outgoing_links` that bear on the question. Use `traverse_graph` to see what surrounds an entry.
5. Check `trust_tier`, `status` and `freshness`. See [judge-trust](judge-trust.md).

# If the search finds little

- Try synonyms and the words an author would use, then fewer words.
- A warning that no entry matches every word means the results are loose. Check that they fit.
- Look for a second entry on the same topic before answering, so that you notice conflicts.

# Answering

- Give the answer first, then the entry ids and the sources they cite.
- Say when an entry you used is a draft, stale or unverified.
- Say what the bundle does not cover. Label anything you add from general knowledge.
- For an `Attested Computation`, use its computation exactly as written. This server never runs it, so do not present a number as its result.
