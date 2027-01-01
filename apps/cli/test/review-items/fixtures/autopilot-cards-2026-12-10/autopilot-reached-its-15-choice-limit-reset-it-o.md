---
kind: question
title: Autopilot reached its 15-choice limit: reset it or raise it
task: apd-ask-into-brainstorm
questionKind: direction
autopilotWaited: kind direction is on the stop list
---

## Question

Autopilot hit its limit of 15 kept choices for this switch-on, so it no longer keeps merges. How do you want to continue?

## Context

The spec sets a burn cap: at most 15 takes of one plan per switch-on, then everything waits for you (specs/addons/autopilot.md, "Burn caps"). Today's merges used them up. Since then two merges were committed, not kept, and reverted by merge.ts itself: the url() hotfix (61e0d0c, reverted fa530be) and One question box (3dfad69, reverted e56af17). Main is safe. Waiting to land: One question box, editable asks with the changelog, then the UI/UX retake.

## Options

- **Reset the count by switching autopilot off and on (recommended)**: two clicks on the page. The count starts again at 0, and I re-apply the two reverted merges on fresh branches and continue. No code change.
- Raise the cap in code (for example 40 per switch-on): a change to the autopilot gate with its own review; slower, and it loosens a safety limit for every session.
- Keep the cap: each merge waits for your Complete on its record card from now on.

## Recommendation

Reset the count by switching autopilot off and on. It keeps the safety limit as designed and only costs two clicks.

## How to answer

**Complete** picks the recommended option. Any other pick: comment it on this card (its name, or your own answer), then **Move to pickup**.
