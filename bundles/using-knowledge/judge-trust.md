---
type: Reference
title: Judge trust
description: "How to read trust tier, status and freshness, and which entry wins when two disagree."
tags: [trust, stale, draft, conflict]
generated: { by: "claude-code/claude-opus-5-6", at: "2026-12-28T03:01:55Z" }
sources:
  - id: spec
    resource: https://github.com/open-knowledge-format/open-knowledge-format/blob/main/SPEC.md
    title: Open Knowledge Format v0.3 specification
  - id: consume
    resource: https://github.com/open-knowledge-format/open-knowledge-format/blob/main/skills/okf-consume/SKILL.md
    title: Official okf-consume skill (Apache-2.0)
---

`read_concept` and `search_knowledge` return three separate signals.

| Signal | Value | Meaning |
| --- | --- | --- |
| `trust_tier` | `human-reviewed` | A person confirmed this version |
| | `machine-confirmed` | Only a team or process confirmed it |
| | `unverified` | Nobody has confirmed it since it last changed |
| `status` | `stable` | Current |
| | `draft` | Incomplete or awaiting review |
| | `deprecated` | Retired. Use `superseded_by` if it is set |
| | anything else | Not current. Show the value |
| `freshness` | `stale` | Past its review date: check again, not necessarily wrong |
| | `unknown` | No review date was set |

Unverified is normal for new entries. Use them, and say so.

# When entries disagree

Prefer, in this order, and stop at the first difference:

1. `stable` or `draft` over any other status
2. The higher trust tier
3. The one that is not stale
4. The later `generated.at` in its frontmatter

Tell the user about the conflict and which entry you followed. If you can write to the bundle, offer to fix the losing entry. If not, see [report-a-problem](report-a-problem.md).
