---
kind: question
title: Autopilot's 24-hour limit: keep it with a countdown, make it longer, or drop it?
task: apd-autopilot-countdown
questionKind: security
autopilotWaited: kind security is on the stop list
---

## Question
Autopilot turns itself off 24 h after you switch it on. Keep that limit and show a countdown, make it longer, or drop it?

## Context
Today's merges all waited for your Complete because autopilot had silently expired. You switched it on on 2026-12-07 at 05:45 UTC, and the merge gate (`autopilotState`, `packages/core/src/storage/autopilot-switch.ts:178`) answered "switched on more than 24 h ago" from about 05:45 today. The switch file still said `on: true`, and nothing on the page counted down or said it had expired. You switched it on again at 06:56 today, so it now lasts until 2026-12-09 06:56 UTC.

The limit comes from the autopilot design you approved on 2026-12-02 (specs/decisions.md: "lifetime: per project, auto-off when the plan active at turn-on is done or after 24 h, with a banner on every page"). Its purpose: a switch you forget can't keep taking choices and merging for days. The banner was built, but no countdown and no "expired" state.

Whichever option you pick, I'll fix the display: the bar and the banner show the time left, a clear "Autopilot expired" state, and a warning in the last hour. The hooks then stop saying it is on once it has expired.

## Options
- **Keep 24 h, add the countdown, the expired state and a heads-up (recommended)**: the bar shows "on · 17 h left". In the last hour it turns amber, and the Main session chat gets one line saying it ends soon. After expiry the bar shows "expired at 06:56" with the toggle off, so turning it on again is one click. Cost: one click a day while you work with autopilot; about 30k tokens.
- **A longer limit you pick at switch-on (8 h, 24 h, 3 days, 7 days), plus the countdown**: same display, with the length chosen in the toggle. Cost: a forgotten switch can run for days; a small change to the switch file and its proof; about 45k tokens.
- **No time limit: off only by your click, or when the plan active at switch-on is done**: same display, minus the countdown. Cost: the main guard against a forgotten switch is gone. Autopilot then acts until you notice, and the security review approved it with this limit.

## Recommendation
Keep 24 h and make it visible. What went wrong today wasn't the limit itself but that you couldn't see it. With a countdown, the amber last hour and a one-click renew, the limit no longer surprises you, and the guard against a forgotten switch stays in place.

## How to answer

**Complete** picks the recommended option. Any other pick: comment it on this card (its name, or your own answer), then **Move to pickup**.
