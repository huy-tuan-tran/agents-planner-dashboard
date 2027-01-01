---
name: pause-autopilot
description: Use when the user asks to pause, stop for now, take a break, says they will come back later or tomorrow, asks to wrap up for today, to pause autopilot, or asks for a resume plan or a summary to come back to. Not for "turn autopilot off": the switch is the user's, and this skill never touches it.
---

# Pause and resume

Pausing leaves the work safe and files one card the user reads before coming back.
Read the `agent-planner` skill first for ids, traces and the board.
The behaviour in full is in `specs/addons/autopilot.md` ("The session summary") in `$AGENT_PLANNER_HOME`.

## Steps

Pause means every subagent and peer stops, with its work saved (the user's decision of 2026-12-08).
Do the steps in order; the card is filed last, so it never describes workers that still run.

1. **Stop starting new work.** No new dispatch, no new peer, no `plan.ts start`.
2. **Message every running subagent and peer** (`SendMessage`, or `peers.ts` for a peer): commit a signed WIP on its branch (`WIP (<task>): <where it stands>`), report branch, sha, what is done and what is left, then stop.
3. **Arm a background timer of about 3 minutes.** When it fires, stop any worker still running (`TaskStop`, or `peers.ts close`, which keeps the worktree; a delegated session that has not reported needs `close <key> --stop`) and close the helper processes it started (headless Chrome, throwaway servers).
   Never discard work: a stopped worker's worktree and branch stay.
4. **List the running workers** (subagents and peers: the board's `running` tasks, `peers.ts status`) and write each one's name, branch and state in the note: stopped, or still running and why.
5. **Set each in-progress task to pending** with branch, sha, what is done and the exact next step:
   `bun "$AGENT_PLANNER_HOME/apps/cli/plan.ts" set <task> pending '<branch, sha, done, next step>' --trace new`
6. **Only then file the summary** and the resume note, with the ordered resume steps, the last one a single concrete command to run first:
   `bun "$AGENT_PLANNER_HOME/apps/hooks/remind.ts" --pause "<the user's reason in a few words>"`
   While the autopilot add-on and the user's switch are on it files the `Session summary: <plans> (paused)` card: decisions and why, what is done and what is not, lessons and the resume plan.
7. **Tell the user in chat** the card's title and that saying "resume" brings you back.

**On "resume"**: read the card's `## Pause and resume plan` and the board, restart each task from its WIP commit (rebase onto main first), re-dispatch in parallel where the files are disjoint, and arm the watchdog.

## Rules

- Pausing is not the switch: never turn autopilot on or off, never write `autopilot/*.json`, never press the page's toggle.
- Never write a summary by hand; `remind.ts --pause` is the only writer here.
- An irreversible step still needs its destructive card, paused or not.
