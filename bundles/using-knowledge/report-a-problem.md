---
type: Playbook
title: Report a problem
description: "How to send, list and resolve feedback about entries that are stale, wrong, missing or contradictory."
tags: [feedback, report, correction]
generated: { by: "claude-code/claude-opus-5-6", at: "2026-12-28T03:01:55Z" }
sources:
  - id: tools
    resource: https://github.com/NolanFoster/knowledge-mcp/blob/main/src/mcp/tools.ts
    title: knowledge-mcp tool definitions
  - id: service
    resource: https://github.com/NolanFoster/knowledge-mcp/blob/main/src/mcp/service.ts
    title: knowledge-mcp tool behavior
  - id: authz
    resource: https://github.com/NolanFoster/knowledge-mcp/blob/main/src/auth/bundle-authorize.ts
    title: knowledge-mcp access rules
---

Use feedback when something is wrong and you cannot edit the bundle, or are not sure of the fix. If you can edit it and know the answer, [revise the entry](write-an-entry.md) instead.

# Send it: `submit_feedback`

- `concept_id`: the entry, if there is one.
- `kind`: `stale`, `inaccurate`, `missing`, `contradiction` or `other`.
- `summary`: one sentence that says what is wrong.
- `details`: what you expected and how you know.
- `suggested_sources`: where the right answer is.

The bundle's editors can read your report. Tell the user before sending anything that came from their private work.

# Follow up

`list_feedback` shows open items. If you cannot edit the bundle, you see only your own. Editors fix the entry first, then call `resolve_feedback` with a note on what changed.

Reports about this guide are welcome too: send them to the `using-knowledge` bundle.
