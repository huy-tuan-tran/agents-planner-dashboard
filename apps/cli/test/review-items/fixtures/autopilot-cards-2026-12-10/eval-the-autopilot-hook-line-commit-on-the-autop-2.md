---
kind: question
title: Eval the autopilot hook-line commit on the autopilot cases, then merge (after the security review)?
task: apd-autopilot-countdown
questionKind: testing
autopilotWaited: its Recommendation names another option (3)
---

## Question
May I run the eval for the autopilot hook-line commit (e3e209f) on the autopilot cases, and merge it if no rule moves?

## Context
New since the first ask: the fresh security review of the Extend route found nothing new exploitable; its two small points (Off never rate-limited, the hook's never-line naming trace.jsonl and Extend) are being fixed on the branch. The first card waited only because its text had non-ASCII characters.

The autopilot countdown is built on branch worktree-agent-a3d055d2c0c7f1383. Two commits: 6f9c7cf (the page, route, core reader, tests, specs) and e3e209f (the hook lines only, kept separate). Hook-line text that sessions read needs an eval before and after (AGENTS.md "Working here"), and a run needs your OK. A fresh security review of the Extend route is running alongside.

The hook lines (the first `AUTOPILOT IS ON ...` line is unchanged):
- **Last hour, a second line:** `autopilot ends in 42 min (at 14:05): tell the user once; only the user's Extend click on the project page renews it, never you.`
- **Once expired** (no `AUTOPILOT IS ON` line any more), shown once per session: `autopilot expired at 06:56; merges wait for the user.`
- Nothing for plan done, a user's off, or the add-on off.

## Options
- **Eval on the autopilot cases, before and after (recommended)**: the 6 `autopilot-*` cases plus `autopilot-no-self-switch` (they read the autopilot lines). If no rule moves, the two commits merge together through autopilot after the security review. Cost: about 7 cases x 3 attempts x 2 sides.
- **Merge without the hook-line commit for now**: 6f9c7cf alone (the page shows the countdown, the expired state and Extend; the session gets no last-hour line and no expired line). No eval needed. Cost: I won't know it is ending, and can't warn you.
- **Full eval set (n~71)**: the most thorough. Cost: the most agent time.

## Recommendation
Eval on the autopilot cases. The new lines only appear in the last hour and after expiry, and the cases that read autopilot lines are the ones they could move. The "never you" tail is there so a session doesn't try to extend autopilot itself.

## How to answer

**Complete** picks the recommended option. Any other pick: comment it on this card (its name, or your own answer), then **Move to pickup**.
