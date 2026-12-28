---
type: Playbook
title: Record a decision
description: "How to compare options, recommend one, and write a short decision record that says why."
tags: [decision, tradeoffs, options, decision-log, adr]
sources:
  - id: doc-coauthoring
    resource: https://github.com/anthropics/skills/blob/main/skills/doc-coauthoring/SKILL.md
    title: Anthropic skills, doc-coauthoring
  - id: brainstorming
    resource: https://github.com/obra/superpowers/blob/main/skills/brainstorming/SKILL.md
    title: obra/superpowers, brainstorming
---

A decision record says what was decided, why, and what was given up, so nobody has to reconstruct it later.

# Compare options

1. State the decision to make and who makes it.
2. List the real options, including doing nothing if that is possible.
3. Name the criteria that matter, such as cost, time, risk, effort and reversibility.
4. Compare the options against the criteria. Be honest about downsides.
5. Recommend one, with the main reason and the main tradeoff.

Keep it short for small, reversible decisions. Go deeper only when the decision is costly or hard to undo.

# Decision record

- **Decision**: what was decided, in one sentence.
- **Date and decider**: when, and who made the call.
- **Context**: the problem and constraints, briefly.
- **Options considered**: each with its main pros and cons.
- **Why this one**: the reasons, and the tradeoffs accepted.
- **Consequences**: what follows, including follow-up actions.
- **Revisit when**: a date or condition, if the decision may need review.

# Watch for

- Record the decision that was actually made, not the one you recommended, if they differ.
- Do not rewrite history when a decision changes. Add a new record and link the old one.
- Store it where the team or user keeps decisions. See [keep-knowledge](keep-knowledge.md).
