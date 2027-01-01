---
name: status-update
description: Use when the user says "update status", "status", "where are we", "what's running", "progress" or asks how the work stands. It gives the shape of the status reply. While autopilot is on it also writes the session summary card.
---

# Status update

The user's "update status" (often from the chat's Update status button) is a request for one short reply in this shape.
Read the `agent-planner` skill first for ids and the board. It adds no card of its own and sets no task to suit the reply. Its writes are the fix of a drift line (below) and the summary card, only while autopilot is on.

## Check the board first

Run `bun "$AGENT_PLANNER_HOME/apps/cli/plan.ts" --project <project id> drift` (the project of this session; with no project, `--plan <id> drift`) before gathering anything. It checks the project's own tasks and every plan in it, and exits 1 when a task does not match the real work.
- Each drift line comes with its fix command. Run the fix when the evidence is clear (a waiting task whose question the user already answered: `plan.ts finish|set <task> ...`; one that still waits: `pending.ts add question ... --task <task>`), or name the line in the reply, under **Drift**, when you cannot tell.
- A task `waiting-user` with no live card is a drift line, never a wait: it does not go under **Waiting on you**.

## Gather (read only)

- `bun "$AGENT_PLANNER_HOME/apps/cli/plan.ts" status` and `tasks`: what runs and what is next.
- `bun "$AGENT_PLANNER_HOME/apps/cli/plan.ts" show <task>` for each running task: who (`agent`), since when (`agent_since`), the last board note (`outcome`); `status` and `tasks` do not print these.
- `bun "$AGENT_PLANNER_HOME/apps/cli/pending.ts" list` (with `--project <id>` for the project's own cards): the Review cards that wait.
- `git log --oneline` since your previous status reply in this session: merges and commits.
- The lesson log: lessons added since that reply.

## Summary card (only while the hooks say AUTOPILOT IS ON)

After gathering, with no question:
- If the user's message says not to touch it ("don't touch the summary", "no summary"): write nothing; the line is `Summary card: left as is (you asked)`.
- Else if `pending.ts list` shows an unread card of kind `summary` for this session: run `remind.ts --resummarize <card id>`; the line is `Summary card updated: <title>`.
- Else run `remind.ts --summarize "status update"` (it does not pause); the line is `Summary card created: <title>`.
With autopilot off: no write, no line.

## Reply shape (under about 25 lines, plain words)

**Now:** one line. What is running and what waits on the user, or "nothing waits on you".
**Running:** each running task as `id, short title, who (subagent, peer, main), since when, last board note`; or "nothing running".
**Done since your last status:** merges (commit, task, one line) and tasks finished since the previous status reply in this session.
**Waiting on you:** built only from live cards (pending or pickup), each as `title, kind, what answering it unblocks`; never from a task's `waiting-user` status alone.
**Drift:** only if the drift check printed a line you did not fix: the task, what does not match, and the fix command. Left out when none.
**Next:** the next step for each open task, in order.
**Lessons:** only if any: the count and the one most worth knowing.

End with one concrete next action for the user, doable in under two minutes.
While the hooks say AUTOPILOT IS ON, put the summary card's line (from "Summary card" above) just before that action.

## Rules

- Lead with **Now**, nothing before it.
- A waiting count taken from the board's `waiting-user` tasks and not from live cards is wrong: run the drift check, fix or name each mismatch, then list the cards.
- Never invent: a part with nothing to say says "none" or is left out, and every id, commit and card comes from the commands above.
- Keep it short: one line per item, no history, no tool output pasted.
- A first status in a session counts everything finished since the session started.
