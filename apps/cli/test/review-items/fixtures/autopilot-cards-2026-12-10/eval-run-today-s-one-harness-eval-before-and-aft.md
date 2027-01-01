---
kind: question
title: Eval: run today's one harness eval (before and after)
task: cap:eval
questionKind: cap
autopilotWaited: the word "merged" is on the stop list
---

## Question
Run today's one harness eval (before and after) for the skill, CLI and hook text changed on 2026-12-09 and 2026-12-10?

## Context
The root AGENTS.md needs an eval before and after any change to the agent-planner skill, a hook line or a CLI message, and a run needs the plan's eval round cap or your OK. Today's changes: the compact reminder's counts line (hook), the words-gate refusals and `ask.ts` texts (CLI), `plan.ts archive` without `--weeks` (CLI), and the skill's rule 2 bullet plus playbook 4a/4b (branch lessons-docs, not merged yet). Project apd has no eval cap set.

## Options
- **Raise the cap to 1 round (recommended):** run the full case set on main before lessons-docs (the baseline) and on lessons-docs (after), each case once, then compare; the compare line goes into the lessons-docs merge. Cost: Claude Code sessions on your login for both runs.
- B: run only the cases tagged rule:2 and the CLI-message cases. Cost: cheaper, but the hook and archive text go unmeasured.
- C: skip the eval and merge lessons-docs with "not needed". Cost: breaks the repo's rule for skill text.

## Recommendation
Raise the cap to 1 round: it measures every string changed today in one go, as planned since yesterday.

## How to answer

**Complete** picks the recommended option. Any other pick: comment it on this card (its name, or your own answer), then **Move to pickup**.
