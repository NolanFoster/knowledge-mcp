---
type: Playbook
title: Review and publish
description: "How to check a staged draft, compare it with the live entry, apply or discard it, and handle edit conflicts."
tags: [draft, apply, publish, conflict]
generated: { by: "claude-code/claude-opus-5-6", at: "2026-12-28T03:01:55Z" }
sources:
  - id: tools
    resource: https://github.com/NolanFoster/knowledge-mcp/blob/main/src/mcp/tools.ts
    title: knowledge-mcp tool definitions
  - id: service
    resource: https://github.com/NolanFoster/knowledge-mcp/blob/main/src/mcp/service.ts
    title: knowledge-mcp tool behavior
  - id: readme
    resource: https://github.com/NolanFoster/knowledge-mcp/blob/main/README.md
    title: knowledge-mcp README
---

# Steps

1. `list_drafts` with the bundle shows what is waiting. Contributors only see drafts they staged; editors and owners see everyone's. Add `proposal_id` to get the text and a diff against the live entry.
2. Show the user what will change. Skip this only if they already asked you to publish.
3. `apply_draft` makes it live, sets `status: stable`, and adds a line to the bundle's `log.md`.
4. `read_concept` to confirm it.

Use `discard_draft` to drop a draft. The live entry is not touched.

Applying needs the editor or owner role. A contributor can only stage, so tell them that an editor has to apply it and give them the `proposal_id`.

# What to check

- Every claim has a real source.
- It does not repeat or contradict another entry.
- The description would match how someone would search for it.
- It holds no secrets or private details.

# If the live entry changed first

`apply_draft` refuses with a `base revision mismatch`. Your draft is kept. Read the live entry, make the change again on top of it with `revise_concept`, apply that, and discard the old draft. Passing the new etag as `ifMatch` instead overwrites the other person's edit.

# Applying is not reviewing

A published entry is still `unverified` until a person confirms it. Add a `verified` entry only when someone has checked the content and asked you to record it.
