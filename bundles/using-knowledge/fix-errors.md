---
type: Reference
title: Fix errors
description: "What common errors and empty results mean, and what to do about each."
tags: [error, troubleshooting, permission]
generated: { by: "claude-code/claude-opus-5-6", at: "2026-12-28T03:01:55Z" }
sources:
  - id: service
    resource: https://github.com/NolanFoster/knowledge-mcp/blob/main/src/mcp/service.ts
    title: knowledge-mcp tool behavior
  - id: authz
    resource: https://github.com/NolanFoster/knowledge-mcp/blob/main/src/auth/bundle-authorize.ts
    title: knowledge-mcp access rules
  - id: lifecycle
    resource: https://github.com/NolanFoster/knowledge-mcp/blob/main/src/registry/lifecycle.ts
    title: knowledge-mcp bundle management
---

| Message | Meaning | Do this |
| --- | --- | --- |
| `unknown bundle` | It does not exist, or you have no access. The server does not say which | Check the id with `list_bundles`; ask the owner for access |
| `insufficient_scope: requires write` (or another action) | Your role, or the access given to this app, is too low | Stage a draft or send feedback instead, ask the owner for a higher role, or reconnect the app with write access |
| `concept not found` | Wrong id | Search for it. The id is the path without `.md` |
| `sources[] is required` | No source was given | Add a real one: see [write-an-entry](write-an-entry.md) |
| `not a valid OKF concept` | The content has no frontmatter or no `type` | Start `content` with a `---` block that includes `type` |
| `body_patch find string not found` | The text is not an exact match | Copy it from `read_concept` |
| `base revision mismatch`, `ifMatch mismatch`, `live file appeared after draft was staged` | Someone changed the entry first | Redo the change on the live version: see [review-and-publish](review-and-publish.md) |
| `draft not found` | Already applied or discarded | Read the live entry |
| `confirm must equal the resolved bundle id` | `delete_bundle` needs the id repeated | Ask the user, then pass the id |
| `quota_exceeded` | You own the most private bundles allowed | Reuse or delete one |
| `member_limit_reached` | The bundle is full | Remove someone, or ask the operator |
| `rate_limited` | Too much feedback in the last hour | Wait, and combine reports |

Do not retry an unchanged call after a permission error.

# Empty or odd results

- **An entry you just wrote is missing from search**: it is still a draft. Apply it.
- **`current_only` hides an entry**: its status is not `stable`.
- **`index_status` is not `ready`**: results may be incomplete. Try again shortly, and tell the user if it stays that way.
- **Nothing found**: use fewer or different words, then try another bundle.
