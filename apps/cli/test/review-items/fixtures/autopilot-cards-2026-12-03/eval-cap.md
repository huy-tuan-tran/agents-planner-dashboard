---
title: Eval cap: raise p-backlog to 5 rounds to re-measure p-answered after the skill text fix?
---

## Question

May plan p-backlog run one more eval round (5 instead of 4) to re-measure the pending.ts answered change after a fix to the skill text?

## Context

Task p-answered adds pending.ts answered, which archives a card the user answered in chat. Its after-eval moved three rules down (loop 6: 3 of 3 to 0 of 3, playbook 11: 15 of 15 to 9 of 15, rule 2: 6 of 6 to 3 of 6, 9 attempts each).
The cause is in one case, finish-a-plan-with-open-items: the prompt mentions a decision made in a standup, and the sessions read that as the user answering the card in chat. They tried answered instead of withdraw, the user-words check refused it (as designed), and the card was left behind.
The fix is a narrower line in the skill: answered is only for a card whose question the user answers in this session; a card settled elsewhere is withdrawn with that reason.
The plan's 4 eval rounds are used: 2 by the --dashboard task (no rule moved) and 2 by this task.

## Options

- **Raise the cap to 5 rounds (recommended):** the same cases run again after the fix, and the change is committed when every rule holds at its earlier score.
- Commit the change with the regressing compare line and re-measure in a later plan. No extra sessions now, but the skill would ship a known regression.
- Drop the skill text change and keep only the CLI command. No eval needed, but agents would not learn when to use answered.

## Recommendation

Raise the cap by one round (about 9 sessions: the same 4 cases, 1 run each). The fix is small and the case shows exactly what it must keep, so one round settles it, and nothing that regresses is merged.
