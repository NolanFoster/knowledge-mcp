---
type: Playbook
title: Clarify the goal
description: "How to turn a vague request into a clear outcome, and when to ask before starting."
tags: [goal, scope, clarify, success-criteria]
sources:
  - id: define-goal
    resource: https://github.com/openai/skills/blob/main/skills/.curated/define-goal/SKILL.md
    title: OpenAI skills, define-goal
  - id: brainstorming
    resource: https://github.com/obra/superpowers/blob/main/skills/brainstorming/SKILL.md
    title: obra/superpowers, brainstorming
  - id: grill-me
    resource: https://github.com/mattpocock/skills/tree/main/skills/productivity
    title: mattpocock/skills, productivity skills (grill-me, handoff)
---

A clear goal says what will be true when the work is done and how anyone can tell.

# Decide whether to ask

- **The request is clear and small.** Do it. Say what you did and any defaults you chose.
- **Something important is missing and a wrong guess would waste real work**, such as the audience, the deadline, the format or what "done" means. Ask first.
- **Something is missing but has an obvious default.** Pick the default, do the work, and say what you assumed.

Ask the few questions that change the result, in one message. Do not send a questionnaire.

# Write the goal

State it in one or two sentences that name:

1. **Outcome**: what will be true, not the activity. "A one-page proposal the team can approve" rather than "work on the proposal".
2. **Audience and use**: who reads or uses it, and for what.
3. **Done when**: the check that shows it is finished, such as a review, a number or a decision.
4. **Constraints**: deadline, length, format, budget, and anything fixed.
5. **Out of scope**: only when it could be mistaken for in scope.

Show the goal to the user when the request was vague, and let them correct it before longer work starts.

# Watch for

- A request that names a solution when the real need is different. Ask what problem it solves.
- Goals that cannot be checked ("make it better"). Ask what better looks like.
- Scope that grows while you work. Note the addition and confirm it rather than absorbing it silently.
