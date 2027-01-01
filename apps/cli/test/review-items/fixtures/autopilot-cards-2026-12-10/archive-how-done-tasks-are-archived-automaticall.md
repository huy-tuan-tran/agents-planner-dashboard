---
kind: question
title: Archive: how done tasks are archived automatically
questionKind: design
autopilotWaited: the word "main" is on the stop list
---

## Question
The automatic archive runs at server start and daily, but the server never writes `plan.json` (apps/server/AGENTS.md), so done **tasks** would only be archived when `archive.ts run` or `plan.ts archive` runs. How should done tasks be archived automatically?

## Context
The archive feature (branch archive-core) is built and tested; its worker found the server may not write plan.json, so the automatic run covers cards only. You asked for automatic archiving by the latest active month (2026-12-09).

## Options
- **A (recommended):** the main session's SessionStart hook runs the board archive once a day per project, through the same core writer `archive.ts` uses (the CLI side, which may write plan.json). The server stays read-only on plan.json; cards keep the server's daily run. Cost: one more hook step (counted in today's eval).
- B: let the server write plan.json for the archive only. Cost: loosens the server guide's single-writer rule.
- C: no automatic task archive; `archive.ts run` on demand. Cost: not the automatic archive you asked for.

## Recommendation
A: your rule is automatic archiving by the latest active month, and A gets it without loosening the server's single-writer rule; a session start is when the board is read anyway.

## How to answer

**Complete** picks the recommended option. Any other pick: comment it on this card (its name, or your own answer), then **Move to pickup**.
