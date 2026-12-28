---
type: Playbook
title: Follow up after a meeting
description: "How to turn notes or a transcript into decisions, action items with owners and dates, and a follow-up draft."
tags: [meeting, follow-up, action-items, notes, transcript]
sources:
  - id: notion-meeting
    resource: https://github.com/openai/skills/blob/main/skills/.curated/notion-meeting-intelligence/SKILL.md
    title: OpenAI skills, notion-meeting-intelligence
  - id: kwp-meeting
    resource: https://github.com/anthropics/knowledge-work-plugins/blob/main/legal/skills/meeting-briefing/SKILL.md
    title: Anthropic knowledge-work-plugins, meeting-briefing skill
---

Separate what was decided, what someone committed to, and what is still open. Do not turn discussion into decisions.

# Steps

1. Read the notes or transcript. Note where the recording or notes are incomplete.
2. Pull out:
   - **Decisions**: what was agreed, and by whom.
   - **Action items**: who does what, by when.
   - **Open questions**: raised but not settled.
   - **Key points**: context worth keeping, kept short.
3. For each action item, record the owner and due date only if they were stated. If either is missing, mark it "owner not stated" or "no date given" instead of guessing.
4. Add the user's action items to their task list, if they want that. See [capture-and-track-tasks](capture-and-track-tasks.md).
5. Draft the follow-up message for the user to review.

# Follow-up draft

- One line on what the meeting was for.
- Decisions.
- Action items, as a list with owner and date.
- Open questions and the next meeting, if set.

# Watch for

- Transcripts mishear names and numbers. Flag uncertain names rather than assigning work to the wrong person.
- A suggestion ("we could") is not a commitment ("I will").
- Never send the follow-up without the user's approval.
