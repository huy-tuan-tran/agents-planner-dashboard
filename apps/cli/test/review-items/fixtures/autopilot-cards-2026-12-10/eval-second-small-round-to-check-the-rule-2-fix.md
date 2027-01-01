---
kind: question
title: Eval: second small round to check the rule-2 fix
task: cap:eval
questionKind: cap
autopilotWaited: its Recommendation names another option (2)
---

## Question
Run a second, small eval round to check the fix to the new rule-2 line before the lessons merge?

## Context
Round 1 (your OK) compared main with the lessons branch over 72 cases: two rules dropped, playbook:11 16/16 -> 11/16 and playbook:19 17/17 -> 10/17. In finish-plan-look-back and improvement-proposed-not-started the session only offered to draft an improvement ticket instead of proposing it: the new rule-2 line "ask first only when unsure" read as needing your consent. The line is now scoped to card actions you order (commit 4e8e4a64). The lessons branch stays unmerged until it is measured.

## Options
- **Raise the cap to 2 rounds (recommended):** rerun only the cases that dropped, several times each on main and on the fixed branch, then compare; the lessons merge when both rules are back at their baseline. Cost: a couple of dozen Claude Code sessions on your login.
- Merge without the fixed line: drop the rule-2 line, keep the other lessons. Cost: the "act on your words, never ask twice" rule is not in the skill.
- Keep the branch unmerged for now. Cost: none of today's lessons reach the harness.

## Recommendation
Raise the cap to 2 rounds: a small, targeted run that shows whether the narrowed line fixes the drop.

## How to answer

**Complete** picks the recommended option. Any other pick: comment it on this card (its name, or your own answer), then **Move to pickup**.
