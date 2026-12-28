---
type: Reference
title: Start here
description: "Routes each knowledge task (answer, save, publish, share, report, fix an error) to the entry that explains it."
tags: [start, guide]
generated: { by: "claude-code/claude-opus-5-6", at: "2026-12-28T03:01:55Z" }
sources:
  - id: readme
    resource: https://github.com/NolanFoster/knowledge-mcp/blob/main/README.md
    title: knowledge-mcp README
  - id: tools
    resource: https://github.com/NolanFoster/knowledge-mcp/blob/main/src/mcp/tools.ts
    title: knowledge-mcp tool definitions
---

Read the one entry that matches the task. Each stands on its own.

| Task | Entry |
| --- | --- |
| Answer a question from a bundle | [find-and-answer](find-and-answer.md) |
| Decide whether an entry can be relied on, or settle a conflict | [judge-trust](judge-trust.md) |
| Save something new, correct an entry, or retire one | [write-an-entry](write-an-entry.md) |
| Check a draft and make it live | [review-and-publish](review-and-publish.md) |
| Flag a mistake in a bundle you cannot edit | [report-a-problem](report-a-problem.md) |
| Create a bundle, give someone access, or remove it | [share-and-roles](share-and-roles.md) |
| Understand an error or an empty result | [fix-errors](fix-errors.md) |

# Terms

- **Bundle**: a collection of entries with its own access list. Tools take its `id` from `list_bundles`, not its title.
- **Entry** (the tools say *concept*): one Markdown file. Its id is its path without `.md`.
- **Draft**: a staged change. It is not in the live bundle or in search until it is applied. Bundles set to direct write skip this step.
