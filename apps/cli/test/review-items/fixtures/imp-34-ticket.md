---
kind: ticket
title: Autopilot's take check misses gate decisions it should read
created: 2026-12-10T09:00:00.000Z
improves: imp-34
---

A stand-in for the waiting improvement ticket imp-34 (card 20261210-ticket-improvement-autopilot-s-take-check-misses-gate-d), written for this test: the real card lives in the user's data folder and is never copied from there. Its shape is the shape of any ticket: a title, a short account and the tasks it asks for.

## What

The take check reads a card's words but not the gate decisions around it, so it hands a plain ticket to the user when the work is only an edit to a check.

## Why

The same card waited twice in one session although nothing in it was dangerous.

## How

1. Read the gate's decision before the words.
2. Never force a restart: leave that to the user.
3. Run the eval before and after.
