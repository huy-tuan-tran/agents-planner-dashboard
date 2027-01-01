---
kind: question
title: Eval run for the Brainstorm skill text and the no-passive-waiting rules
task: apd-wait-bound
questionKind: process
autopilotWaited: the word "security" is on the stop list
---

## Question

May I run the harness eval, before and after, on the cases the new skill text reaches?

## Context

Two skill changes are ready to write in one commit: the Brainstorm text for the agent-planner skill, playbook and hook lines (ask.ts add, answer, transform; the read-only rule), and task apd-wait-bound (no passive waiting with a watchdog timer; at most 2 review rounds). A skill or hook-line change needs an eval before and after. Only the affected cases run, 3 runs each, 6 jobs.

## Options

- **Run the affected cases before and after (recommended)**: about 150k tokens, gives the compare line for the commit.
- Write the text without an eval: no cost now, but the commit breaks the repo rule and cannot land.
- Run every case: about 600k tokens, slower, more than the change reaches.

## Recommendation

Run the affected cases before and after: it is the rule for skill text and the cheapest run that proves nothing regressed.

## How to answer

**Complete** picks the recommended option. Any other pick: comment it on this card (its name, or your own answer), then **Move to pickup**.
