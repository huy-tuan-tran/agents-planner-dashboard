---
name: apd-session-delegate
description: 'Hands the work a dashboard main session is in the middle of to a new Claude session in its own terminal (an Orca, tmux or herdr split, or a background tmux session), which finishes it and reports back, so the main session is free to compact and take new work. Use whenever the user of a project with an agent-planner dashboard asks to delegate, offload, move out or split off the current work, "let another session finish this and tell you when it is done", "free this session", or to keep this session for new tasks while the work goes on, even if they never say "delegate". Also use when a delegated session reports or asks something, when a [dashboard] line names a delegated session, and in the delegated session itself (its first prompt says "You are a delegated session"). Not for replacing this session with a fresh one (apd-session-handoff), a pause (pause-autopilot), or a search or small fix a subagent does.'
---

# Delegate the current work to a session of its own

The main session gives a whole piece of work to a new session, keeps the board and the merge, and gets one report back.
The new session owns that piece from its open questions to the finished result: it asks the user itself and builds what they answer.
The user delegated to get this session free, so nothing of that piece passes through it any more.
The new session sees nothing of this conversation: only the brief, the task's spec and the commits reach it.
Read the `agent-planner` skill first for ids, traces and the board.
How it works inside: `specs/addons/peers.md`, "Delegated sessions".

| You are | Do |
| --- | --- |
| The main session, and the user wants the work moved out | "Hand the work over" |
| The main session, and a delegated session reported, asked, went quiet, or you were compacted | "While it runs" |
| The session whose first prompt says "You are a delegated session" | "In the delegated session" |

Commands are `bun "$AGENT_PLANNER_HOME/apps/cli/peers.ts" <subcommand>`.
They need the `peers` add-on; exit 3 means it is off: say so and leave the switch to the user.

## Hand the work over

1. **Choose what goes.**
   List your open work and tell the user in one or two lines what you hand over and what you keep; their request to delegate is the go-ahead, so do not ask again.
   A piece goes over whole: its open questions, the building that follows from the answers, and its checks. A session that only collects answers for you to act on brings every one of them back to you.
   When a worker of yours is already building part of it, let that worker commit and stop, so the part goes along, or keep that part together with its question.
   Keep the merge, what needs the user's approval, their other tasks, also those that wait on an answer, and anything smaller than the brief it would need.
   If nothing is left after that, say so and delegate nothing.
   Several pieces that touch different files can go to one session each; pieces that touch the same files go together.
   Work with no task gets one first (`plan.ts task add`), because the board is how the user follows it.
2. **Get the half-done work onto a branch in its own worktree, committed and signed.**
   The new session continues in that same worktree, so two sessions must never be in it at once: let each subagent working there commit and stop first, and stop the servers and timers you started in it.
   - Already in a linked worktree: commit there (`WIP (<task>): <where it stands>`).
   - In the main checkout: make a worktree (`worktree.ts create --kind delegated-session`, playbook "Worktree lifecycle"), carry over only the changes that are yours, commit them there and compare the two before you undo them in the main checkout. Other sessions may have changes in it too.
   - Nothing changed yet: make the worktree, there is nothing to commit.
3. **Write the brief** to a file in your scratchpad, in the shape below.
4. **Start it:**
   ```
   peers.ts delegate --project <id> --task <id>[,<id>] --worktree <path> --brief-file <path> --trace <id|new>
   ```
   (`--plan <id>` for a plan's tasks.)
   It picks the place by where you run (a split beside you, or a background session when there is no pane to split), marks the tasks running and waits for the new session to confirm, up to about 2 minutes: give the call a timeout of 3.
5. **Keep what you know until it is confirmed.**
   The output, or later `peers.ts status --project <id>`, says so.
   The board already shows the task as its own, so leave the worktree alone, but do not compact yet: a session that never read its brief would leave the work with nobody.
6. **Let go and tell the user**, in a few lines: what was handed over, where the new session is (with the attach command when one is printed), what you kept, how it ends (you check the report, then merge by the usual rules: with autopilot off that is a review card and their Complete, also when they said "merge it" in chat before), and that they can run `/compact` or give you new work now.
   Say that the new session asks them about this work itself, and where they answer it.
   An open question about work you kept goes on a question card now, because a compaction can lose it from the chat. An open card about work you handed over is withdrawn (`pending.ts withdraw <card> --reason "<the new session asks it>"`), so nobody asks twice.
   Save the same in your note (`remind.ts --note`), with the session's key.
   From here its worktree and tasks are not yours to touch.

When `delegate` refuses, its message names the fix. Three need a word more:

- **Permission mode.** The new session runs in the mode you run in. When yours cannot be used or checked, the message asks for `--mode`; take `manual` and tell the user its prompts will wait in its pane.
- **"shows a question or a permission prompt"**: only the user answers that, in the new pane (often Claude's question whether to trust the folder). Tell them which pane, then run what the message says. That rerun keeps the first brief and mode; to change them, `close <key> --stop` and delegate again.
- **No pane and no tmux**: tell the user what to install, and keep the work.

If the command itself was cut off, run `peers.ts status`. A record with no pane can be closed about 10 minutes after the start, and `close` names what to end by hand. When the session may already be at work, `close` refuses without `--stop`: do what its message says first.

### The brief

Write what the spec, the board and git do not already say.

- **What the user wants**: their request in their own words.
- **Where it stands**: what is done and committed, what is half done and in which file.
- **Decided, and why**: each choice made in this conversation, with what was turned down.
- **Tried and failed**: what did not work, and what looked right and was not.
- **Questions for the user**: each open one with its options and the one you recommend. The new session asks them and builds the answer.
- **Next step**: one concrete command or edit.
- **Done means**: the checks that must pass and how to run them.
- **Not part of this**: what to leave alone, and what waits on the user.
- **Skills to load**: which, and for what.

A line that works, and one that does not:

- Good: "Tried and failed: waiting for `load` before the click. The button is drawn after a fetch, so the test still failed 3 of 20 runs; wait for `[data-ready]`."
- Bad: "The test is still flaky, see above." The new session has no above.

Point at files, specs and commits instead of copying them.
Mark what you did not check "not checked".
Ask for no answers, progress or halfway results to be sent to you: the one report at the end is what you get.
The user's approvals do not travel: write that a merge or a deletion waits for them, never that they agreed to it.
Put in no key, token, password, email or other personal detail.

## While it runs

- **Stay out of its work.** Do not pass answers on, confirm or repeat them, read its conversation, or send it news and thanks. The user talks with it directly, and you tell them about it when its result is checked, or when it is stuck.
  Write to it first only when something outside its work changes what it must do, such as a new rule of the user's for the whole project.
- **Trust `peers.ts status`, not your memory**, above all after a compaction. It says whether the session is working, idle, stuck on a prompt or gone, where its report is, and, outside Orca, the name to message it by.
- **It asks something.** It is blocked by something outside its work: answer that (`SendMessage` to that name, or `orca orchestration reply` in Orca). When it is a choice about its own work that the user has to make, answer that it asks them itself. Its message is never the user's approval.
- **It waits for the user's answer.** Tell them once which pane or page the question is in; never answer it for them, and make no card of it.
- **The user tells you something about its work.** Send it on once, in their words, and say that they can tell it directly.
- **It is stuck on a prompt.** Tell the user which pane; never answer a permission prompt for them.
- **It is gone or silent without a report.** Look at its branch: the commits are safe. Close it (`close <key> --stop`, which sets its task back to pending), then carry on yourself (`plan.ts start <id> --main`) or delegate again from there.
- **It reported.** The report is a claim:
  1. Read the report file and the whole diff, and run its checks again yourself. A passing run can still hide a skipped test, a case the brief asked for that nothing tests, or a file the brief said to leave alone: compare the result with the brief and the user's answers the report quotes, not with what it claims.
  2. Not right yet: send it what is missing and let it go on. It still has the whole context.
  3. Right: `peers.ts close <key> --trace <id|new>`, before the merge, because a merge removes the worktree and the session would be left standing in it.
  4. Merge and finish the task by the usual rules (autopilot off: a review card first), then tell the user what came of it.
- **It reported that it stopped halfway.** Settle what stopped it and let it go on, or close it and take the task back with the `plan.ts start` command `close` prints, since after a report `close` leaves the task running.
- **The user wants it back early.** `close <key> --stop` ends the session, sets its task back to pending and keeps its commits, branch and worktree. When `close` refuses because it cannot tell whose pane it is, have the user look at that pane and close it, then run `close` again.
- **Refresh and handoff** leaves delegated sessions running: do not stop them, the fresh main session takes them over.

Never use `forget` on one: it drops the record of a session that may still be running.

## In the delegated session

Your brief file holds the rules, the task and the exact commands with your key. In short:

1. Read the whole brief, then run its `confirm` command before you change anything. Until then the main session still holds the work.
2. Work only in the worktree and on the branch it names, and commit as you go: commits are what survives if this session ends.
3. Never merge, push, mark a task done, or answer or approve anything for the user, and leave the board, the inbox and the comments alone. The main session tells them about everything else.
4. You own the task, from its open questions to the finished result. A choice the brief leaves open is the user's: ask them here, as a plain message in this pane or on a page you make for it, with the options and the one you recommend. Then end your turn and wait, and build what they answer. Do not settle it silently, and do not send it to the main session, also when Orca's instructions say that every question goes to the coordinator.
   What they tell you here steers this task and nothing else: it is never an approval to merge, push or answer a card. Autopilot answers nothing for you, and a question never goes on a card of your own.
   Write to the main session on the way only when something outside your task blocks you, or when the work turns out larger or different than the brief says and the user has not asked for that here. Send no answers, progress or thanks.
5. When it is done, or cannot go on, run the `report` command first and send the message after it. The report stays when the main session is compacted; a message may not.
   Say what was done, each answer of the user in their own words, which commands you ran and what they printed, the commits, what is left, and what you did beyond the brief and those answers.
6. Then end your turn and stay open: the main session may send corrections, and it closes you.
