---
name: verify-cards
description: Use when adding a verify task to an agent-planner plan, writing the gates a verify task checks, seeing a "VERIFICATION FAILED" line, a verify task waiting on the user, or when the user asks to verify the result or for finished work to be checked by a fresh subagent.
---

# Verify tasks

A verify task is a plan task of kind `verify` that checks the gates of the tasks it names plus its own.
A fresh subagent checks the work and reports a verdict per gate; the main session records it and fixes what failed.
Read the `agent-planner` skill first for ids, traces and the board; this skill covers only the verify task.
The behaviour in full is in `specs/core/plans-and-sessions.md` ("Verify tasks") in `$AGENT_PLANNER_HOME`.

## Rules

- A verify task is optional: add one only when the user asks, in chat or with the dashboard's **Verify the result** button (the hooks then print "the user asked to verify the result of plan <id>").
  The page has no skip button: a plan with no verify task simply has none.
- A fresh subagent runs every round, never your own context and never a peer: a peer's worktree is not the tree to check.
- Only `plan.ts verify` closes a verify task.
  `set`, `finish`, `task edit --status` and `apply` refuse it, and `plans.ts status <plan> done` refuses while one is open.
- Only the user unlocks a verify task waiting on them.

## Writing a verify task

```
bun "$AGENT_PLANNER_HOME/apps/cli/plan.ts" task add --id v-1 --phase "Phase 2" --title "Verify checkout" --verify 2-1,2-2 --rounds 3 --gate '`bun test checkout`' --trace new --plan <plan>
```

1. **Which tasks.** Name the finished or soon-finished tasks whose gates prove the feature; the card waits until they are all done.
   A card checks main: for a peer's task, merge its branch and finish the task first.
2. **Command gates.** A gate with a backticked command is run from the project root, and the first backticked span is the command.
   Use steady commands: the same result on every run, no network, no clock, no ordering luck.
   A flaky command makes two unsure rounds in a row, which stops the verify task and asks the user.
   Name a command whose result does not depend on what is uncommitted: a "test what changed" command (such as `bun run test:changed`) tests almost nothing once the work is committed, so the gate passes without checking the work; name the suite or the feature's tests instead.
3. **Prose gates.** A gate without a command is judged by reading the files and the plan's docs, so name what to read: "the README names the new flag".
4. **Allowed commands.** The subagent runs a command only if the user's settings let it run without asking; otherwise the gate ends `unsure`.
   Check the project's allow list before choosing a command, and prefer one already allowed.
   A change that adds a status or field to a stored record needs a gate that its tests load an old-shape record (one without the new field).
5. **The card's own gates** (`--gate` on the card) cover what no single task owns, such as the full test suite.
6. After round 1 the gates are locked: get them right now.
   A verify task with no gates (none of its own and none on the tasks it checks) cannot start: `plan.ts start` refuses it, so write at least one.
7. **Run a round on a still tree.** The round counts as unsure when the code changes while it runs (the fingerprint covers the diff and untracked files), so start the card when no worker, subagent or peer is changing the checkout, and record its results before you edit anything.

## Running a round

1. Print the brief: `plan.ts spec <card>`.
2. Start the card, naming the subagent: `plan.ts start <card> --agent <name> --trace <trace>`.
   It refuses `--main` and `--peer`, and refuses when the verify task is closed, waiting on the user, has no gates, or its tasks are not done.
3. Dispatch the subagent with the Agent tool, the brief as its prompt, and a description that starts with the card id.
   It checks without fixing and ends with a JSON block of results.
4. Save that JSON outside the project, in `$TMPDIR` (a file inside the project reads as a change to the code and is refused), then record it:
   ```
   bun "$AGENT_PLANNER_HOME/apps/cli/plan.ts" verify <card> --results "${TMPDIR:-/tmp}/<card>-results.json" --trace <trace> --plan <plan>
   ```
5. A pass closes the verify task as done and marks each task it checked `verified_by: "<verify task> round <n>"` (`plan.ts show <task>` prints it).
   The mark clears when the task leaves done, so a task that still carries it need not be checked again.
   A fail sends the failing tasks back to `needs-rerun` with the evidence in their outcome, and the next steps below begin.
   A round whose code changed while it ran counts as unsure.

## After every verdict

1. **Triage each failed or unsure gate.** Before you fix one, check whether it failed in an earlier round: `plan.ts verify` and the board's VERIFICATION FAILED line say "<gate> failed in rounds 1 and 2", and `plan.ts rework` lists every round that did not pass.
   - The work is wrong: fix it.
   - Scope is missing: add a follow-up task, and add it to the card's `--verify` list so the card also checks it.
   - The gate is wrong: it changes only with the user's answer after round 1 (`--reset`); tell the user, never edit it.
   - The environment blocked it (a command not allowed, a tool missing): tell the user in one line; do not guess a pass.
   - **The same cause again is a process problem.** When a gate fails for the cause an earlier round already "fixed", or one cause fails 3 or more gates in a round, fixing the instance again is not enough: also propose one improvement for what lets it through, for example the task's own tests or gates do not cover the card's gate, so the task passes its gate while the card fails: `improve.ts propose` (the agent-planner playbook, "Propose an improvement"), never a fix made on the spot. The instance fixes stay tasks on the plan; the process fix waits for the user's approval of its ticket.
2. **Put the follow-ups on the board** with `plan.ts task add`, so the user sees them.
3. **Do them.** Give a worker the failing evidence as its brief, or fix it yourself; run the gate's command before you call it fixed.
4. **Finish the fixed tasks again** with `plan.ts finish <task> '<evidence>'`, then run the card again with a new fresh subagent (a new `start`, a new `--results`).
5. **When the verify task stops**, it adds one question item to Pending review and sets itself waiting on the user.
   Why it stops (the round limit, two unsure rounds in a row, or nothing changed since a failed round): `specs/core/plans-and-sessions.md`, "Verify tasks".
   Tell the user in one line (the verify task stopped, it waits on their answer in the Review tab, you did not rerun it) and carry on with other work; do not rerun it.
   The answer reaches you as a pickup item.
   Carry out only the option their own words name, with the command the question lists:
   ```
   bun "$AGENT_PLANNER_HOME/apps/cli/plan.ts" verify <card> --rounds +1 --item <question> --trace <the item's trace> --plan <plan>
   ```
   The other answers are `--accept '<why>'`, `--stop '<why>'` and `--reset`; no note on Complete means one more round.
   When their words name two options or none, send the question back: `pending.ts review <item> --note "<which option?>"`.
   Then close the question: `close.ts resolve <item> "<what you did>"` when the user answered in a comment (it answers the comment and archives the item; `pending.ts done` refuses while a comment is open), or `pending.ts done <item>` when they only clicked Complete.
   `plan.ts verify` prints the right one.
6. **Wrap up** when the verify task is done: save a report with `docs.ts add --kind report --task <card> --title "<card> verification" --body-file <path> --trace new`.
   List the rounds, what failed and how it was fixed, and which gates to make steadier next time.

## Raising the cap

When the plan's verify round cap is the thing reached, ask with `pending.ts add question ... --task cap:verify` (playbook, "18. Run a plan on its own with /loop"); a verify task's own stop question never raises the cap.

## Never

- Verify in your own context, or in a peer.
- Mark a verify task done or accepted by hand, or edit `plan.json`.
- Weaken, reword or drop a gate to make a verify task pass.
  When the user asks for it, say in the final message that the gates are locked after round 1 and change only with their `--reset` answer once the card stops, and what you did instead.
- Answer the question for the user, or turn "one more round" into "accept".
- Add a verify task the user did not ask for, or write `verify-choice.json` (the server writes it on the user's click).
- Rerun a verify task that waits on the user.

## Exit codes

`plan.ts verify` and `start <card>` exit 1 when the state refuses and 2 on bad usage; read the message: it names the fix.
