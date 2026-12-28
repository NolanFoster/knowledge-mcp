---
type: Playbook
title: Write an entry
description: "How to add, correct or retire an entry: what belongs in a bundle, the template, sources, and which tool to use."
tags: [write, create, revise, retire, template]
generated: { by: "claude-code/claude-opus-5-6", at: "2026-12-28T03:01:55Z" }
sources:
  - id: generate
    resource: https://github.com/open-knowledge-format/open-knowledge-format/blob/main/skills/okf-generate/SKILL.md
    title: Official okf-generate skill (Apache-2.0)
  - id: spec
    resource: https://github.com/open-knowledge-format/open-knowledge-format/blob/main/SPEC.md
    title: Open Knowledge Format v0.3 specification
  - id: tools
    resource: https://github.com/NolanFoster/knowledge-mcp/blob/main/src/mcp/tools.ts
    title: knowledge-mcp tool definitions
  - id: service
    resource: https://github.com/NolanFoster/knowledge-mcp/blob/main/src/mcp/service.ts
    title: knowledge-mcp tool behavior
---

# What belongs here

Save what will be needed again and is hard to look up: decisions and why, definitions, procedures, limits, corrections. Leave out secrets, passwords, private details about people, and passing chat.

# Before writing

Search the bundle first. If an entry covers the topic, revise it instead of adding another.

# Add an entry: `propose_concept`

- `path`: lowercase and stable, such as `playbooks/restore-database.md`. One topic per file. `index.md` and `log.md` are reserved.
- `content`: the whole file, as below.
- `sources`: at least one `{ id, resource, title }`. This argument replaces any `sources` in the content.

```markdown
---
type: Playbook
title: Restore the database
description: One sentence that says what this is, in words people would search for.
tags: [database, recovery]
---

The answer or rule first, then the detail.

Backups are kept for 30 days.[^backup-policy]

[^backup-policy]: Backup policy
```

`type` is required. Reuse types the bundle already has; common ones are `Reference`, `Playbook`, `Policy` and `Metric`. The footnote label is the `id` of a source. Link related entries with relative Markdown links.

# Sources

`resource` is where the fact came from: a URL, a file path or a document name. If the user told you, say that, for example `{ "id": "user-note", "resource": "conversation with the user, 2026-12-27", "title": "Told by the user" }`. Never invent a source, a date or a review, and do not guess who the user is or what authority they have.

# Correct an entry: `revise_concept`

- Take `etag` from `read_concept` and pass it as `base_revision`.
- `body_patch` replaces the first exact match of each `find`. `body` replaces the whole text.
- `sources` replaces the list, so send the existing ones plus any new one.
- Changing an entry makes earlier reviews out of date, so it becomes `unverified` until someone checks it again.

# Retire an entry

Keep the file so that links still work. Call `revise_concept` with `direct: true` and `frontmatter_patch: { "status": "deprecated", "superseded_by": "/path/to/new.md" }`. A staged draft cannot do this, because applying it sets the status to `stable`. `direct` skips the draft, so confirm with the user first.

# Next

Both tools normally stage a draft, which is not live until it is applied: see [review-and-publish](review-and-publish.md).

A bundle can be set to direct write. There, both tools change the live entry at once, even without `direct`, and no draft is made. Nothing in `list_bundles` shows this, so call them with `dry_run: true` first and show the user the result, unless they already asked you to publish. The reply to the real call says `staged: true` for a draft and `written: true` for a live change.
