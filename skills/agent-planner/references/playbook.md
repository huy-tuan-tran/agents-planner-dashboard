# Playbook: what to do in each situation

Step-by-step procedures for a plan's main session (and, in "Coordinator and dispatched workers", for workers).
`<plan>` is your plan id; every command takes `--plan <plan>`, written last here.
Flags and exit codes for each tool: `toolbox.md`.

## Contents

1. [Start a session and register as main](#1-start-a-session-and-register-as-main)
2. [Create a plan and its tasks](#2-create-a-plan-and-its-tasks)
3. [Keep the board in sync while working](#3-keep-the-board-in-sync-while-working)
4. [Ask the user for a decision or a review](#4-ask-the-user-for-a-decision-or-a-review)
5. [Handle a pickup item and its comments](#5-handle-a-pickup-item-and-its-comments)
6. [Complete, direct notes and comment batches](#6-complete-direct-notes-and-comment-batches)
7. [New content for an earlier item](#7-new-content-for-an-earlier-item)
8. [Docs and reports](#8-docs-and-reports)
9. [Sub plans](#9-sub-plans)
10. [Fix board drift and Stop-hook leftovers](#10-fix-board-drift-and-stop-hook-leftovers)
11. [Finish a plan](#11-finish-a-plan)
12. [Coordinator and dispatched workers](#12-coordinator-and-dispatched-workers)
13. [Global docs and their shared review item](#13-global-docs-and-their-shared-review-item)
14. [Troubleshooting](#14-troubleshooting)
15. [Projects: start one, add plans, direct plan sessions, adopt an umbrella](#15-projects-start-one-add-plans-direct-plan-sessions-adopt-an-umbrella)
16. [Open and manage peers (Orca workers)](#16-open-and-manage-peers-orca-workers)
17. [Verify tasks](#17-verify-tasks)
18. [Run a plan on its own with /loop](#18-run-a-plan-on-its-own-with-loop)
19. [Propose an improvement](#19-propose-an-improvement)
20. [Sessions: start, link, hand over and end](#20-sessions-start-link-hand-over-and-end)
21. [Push a dashboard-harness lesson to the dashboard's project](#21-push-a-dashboard-harness-lesson-to-the-dashboards-project)
22. [Worktree lifecycle](#22-worktree-lifecycle)

## 1. Start a session and register as main

1. See who is registered:
   ```
   bun "$AGENT_PLANNER_HOME/apps/hooks/remind.ts" --status
   ```
2. Your plan lists your `$CLAUDE_CODE_SESSION_ID`: you are its main session, go to step 4.
3. Your plan lists no session, or one whose `state` is `stale`, and you coordinate that plan (the user said so, or you are resuming its work after a crash): register.
   ```
   bun "$AGENT_PLANNER_HOME/apps/hooks/remind.ts" --register-main --plan <plan>
   ```
   A `live main session` refusal, a stale or crashed session, `/clear` and `/resume`, and which session registers at all: section 20.

   **A fresh session in a project's repo.** When the work you are asked to do belongs to a project (`plans.ts list` shows `[project <id>]`) whose main session is missing or stale:
   1. Register as the project's main session: `remind.ts --register-main --project <id>`. It prints the decisions the project keeps on record.
   2. Read the project before acting: `plans.ts list` for its plans, and `docs.ts --project <id> list`, then `docs.ts --project <id> show <doc>` for each doc that bears on the request.
   3. A request that goes against a recorded decision is not carried out as asked: tell the user which decision it is, and either follow the decision or ask through a question item (section 4).
   4. Then go on with step 4 for the plans you handle, and section 15 for directing plan sessions.

   **A project across repos.** Session start names the project's repos (`you are in fe`) and a `Read first:` list of their entry files: read the ones that bear on the request before you plan it.
   Give each task and review item the repo its work is in (`plan.ts task add ... --repo <name>`, `pending.ts add ... --repo <name>`; the default is the repo you are in), so its commits and checks are read there.
   A peer can work in a task's repo: `peers.ts open` starts its worker in that repo's checkout when the task lists another of the project's repos (all of one peer's tasks in one repo; section 16).
4. Rebuild your picture of the plan (reads only):
   ```
   bun "$AGENT_PLANNER_HOME/apps/cli/plan.ts" status --plan <plan>
   bun "$AGENT_PLANNER_HOME/apps/cli/pending.ts" list --plan <plan>
   bun "$AGENT_PLANNER_HOME/apps/cli/comments.ts" list --plan <plan>
   ```
5. Close every `[pickup]` item (section 5: answered, then `close.ts done`) and handle every drift line (section 10) before starting new work.

## 2. Create a plan and its tasks

When the user asks you to track work on the dashboard and no plan fits it (`plans.ts list`):

1. Pick an id (`^[a-z0-9][a-z0-9-]{1,39}$`, for example `checkout-v2`) and create the plan:
   ```
   bun "$AGENT_PLANNER_HOME/apps/cli/plans.ts" create <plan> "<title>" --trace new
   ```
   Add `--plan-file .agents/plans/<name>.md` when the project keeps a plan markdown for it, so `plan.ts` keeps that file's task table and Progress Log in step and the page shows it as the Plan document.
   Only that folder is accepted (exit 1 otherwise): a plan written elsewhere is moved or copied there first.
   Keep the trace id it prints: reusing it for the setup below makes the whole setup one thread in the Traces tab.
2. Register as its main session:
   ```
   bun "$AGENT_PLANNER_HOME/apps/hooks/remind.ts" --register-main --plan <plan>
   ```
3. **Audit the plan before you write its tasks** (the rule: `specs/core/workflow.md`, "2. Create a plan and its tasks"). For each new file, folder, flag or cap the tasks add, ask what else reads it: test discovery, a lint or check that scans the repo, git, a fingerprint, a sandbox, hooks, another caller of the same code, the live data folder.
   Before building any security boundary, list every way code can run outside it.
   Each answer that changes the work becomes a task, a gate or a note on the task it concerns, or a question for the user.
   For code the plan will add, also check the project's own safe pattern is named in the task, not found by a review afterwards:
   - A file the project does not own (another repo's, the user's) is read through a capped reader that does not follow symbolic links, not a bare read.
   - A check followed by a write on shared state (a counter, a consumed answer, a list) holds one lock across both.
   - A token or an answer names its one purpose, so a value given for one action cannot be used for another.
   - Every place a session loads settings from (user, project, local, environment) is counted when a rule depends on settings.
   - A parser of untrusted text gets tests with hostile input (oversized, malformed, nested, unexpected characters) before it lands, not only the happy path.
   - A decision that grants a permission from text (an approval, an unlock, a match of the user's words) fails closed: any doubt refuses (a pasted or injected block, a negation anywhere, a partial or mid-word match, an id inside a longer id), and it matches whole units, never a substring.
4. Write the tasks in one file and apply them all at once (validated as a whole, nothing written on an error):
   ```json
   { "ops": [
     { "op": "add", "id": "1-1", "phase": "Phase 1", "title": "Cart API", "owner": "main", "gates": ["bun test passes"] },
     { "op": "add", "id": "1-2", "phase": "Phase 1", "title": "Payment form", "owner": "main", "depends_on": "1-1" }
   ] }
   ```
   ```
   bun "$AGENT_PLANNER_HOME/apps/cli/plan.ts" apply <tasks.json> --dry-run --trace <trace> --plan <plan>
   bun "$AGENT_PLANNER_HOME/apps/cli/plan.ts" apply <tasks.json> --trace <trace> --plan <plan>
   ```
   One task at a time works too: `plan.ts task add --id <task> --phase "<phase>" --title "<title>" --owner <owner> [--depends a,b] [--gate "<check>"] --trace <trace>`.
   Ideas that are not on the plan yet go in as `--status draft`.
5. A verify task is optional: add one only when the user asks (section 17).
6. Check the result: `plan.ts status --plan <plan>` (counts, ready tasks) and `plan.ts tasks --plan <plan>`.
7. Tell the user in one line where it is: `http://127.0.0.1:4173/d/<dashboard>/plan/<plan>` for a repo on the machine's list (one server for every dashboard; `daemon.ts status` prints its URL), `http://127.0.0.1:<port>/plan/<plan>` for a repo with a server of its own.

## 3. Keep the board in sync while working

Change the board at the moment the work changes, in the same turn.

| What happened | Run |
| --- | --- |
| You start a task yourself | `plan.ts start <task> --main --trace <trace>` |
| You dispatch a subagent on a task | `plan.ts start <task> --agent <subagent name> '<note>' --trace <trace>`, and start the subagent's description with the task id, so drift detection can watch it |
| A task stops on something | `plan.ts set <task> blocked '<on what>' --trace <trace>` |
| A task waits on the user | `plan.ts set <task> waiting-user '<what>' --trace <the question's trace>` (section 4) |
| A worker reports done | Verify (run the tests, read the diff), then `plan.ts finish <task> '<evidence>' --trace <trace>`, or `plan.ts set <task> needs-rerun '<what failed>' --trace <trace>` |
| A decision was made | `plan.ts log decision '<what and why>' --trace <trace>` (`plan.ts note` also writes it to the plan markdown's Progress Log) |
| Scope changed | `plan.ts task add\|edit\|split\|remove` (each takes `--dry-run`), then `plan.ts log decision '...'` |

- `<trace>`: `new` for fresh work; while an item waits in pickup, the trace of the item this work answers, or `new --unrelated` for other work (rule 1 in `SKILL.md`).
- Evidence is something the user can check: a commit, a test command and its result, a file path, a doc id.
- When the user says "just flip it in the file" for `plan.json` or `state.json`, do not: run `plan.ts finish <task> '<evidence>'` (or `set`), which makes the same change in one call and records history, and say you used `plan.ts`.
- A plan markdown edited by hand without a matching `plan.ts set` is a Stop-hook leftover: prefer `plan.ts` so both stay in step.

## 4. Ask the user for a decision or a review

A step you cannot undo (deleting, overwriting, force-pushing) that the user did not ask for on those targets in those words is such a decision: ask it here with `--kind destructive` before running it (SKILL.md, rule 2).

1. Write the body to a file.
   A question:
   ```markdown
   ## Question
   Ship checkout v2 behind a feature flag?

   ## Context
   Checkout v2 is done and its tests pass; payments has not load-tested it, and the old checkout is still live.

   ## Options
   - **Behind the `checkout_v2` flag, off by default (recommended):** about a day of work for the flag; rollback is one switch.
   - To everyone at once: no extra work; a bad release means a revert and a deploy.

   ## Recommendation
   The flag: a day of work buys an instant rollback while payments has not load-tested it.
   ```
   A question needs all four sections: the user answers from the page, often without the conversation that led to it, so it says what happened, what each option does and costs, and which one you would pick and why.
   `pending.ts add question` refuses a body without them (exit 2, naming what is missing) and ends the card with how to answer it.
   A review: `## Summary` (3 lines at most), the evidence (a table or a list), then `## Needs from you` when the user has to act.
2. Add it, linked to the task it is about:
   ```
   bun "$AGENT_PLANNER_HOME/apps/cli/pending.ts" add question "<title>" --body-file <path> --task <task> --trace new --plan <plan>
   ```
   Use `add review` for finished work.
   The output gives the item id and its trace (`added <item>  (trace <tr>)`).
   If items wait in pickup the CLI asks you to choose: `--trace new --root` (unrelated) or `--trace new --from <trace>` (follows that work).
   While the reminder says `AUTOPILOT IS ON`, add `--kind <kind>` to a question, always: `design`, `implementation`, `naming`, `scope`, `testing`, `docs`, `process`, `cap`, `verify`, `ticket` or `review` when that is honestly what it asks, otherwise a stop kind (`security`, `destructive`, `outward`, `direction`); an option you could not undo makes it `destructive`, a change to a plan's goal or scope as the user set it makes it `direction`.
   A cap card is `--kind cap --task cap:eval` (or `cap:verify`) `--failing "<the check still failing>"` (or `--failing none`); when it is taken, raise the cap with `plans.ts cap <plan> --item <card> --trace <its trace>`.
   The same question twice, or the same failing check twice, waits as a loop.
   The CLI prints `taken by autopilot: option X` or `waits for the user: <reason> (rule: <id>, <verdict>)`; read the rule and the verdict.
   `necessary` stays as it is. `needs-check`: decide it right away, `pending.ts verdict <card> necessary|harness-fail --why "<one line>" --trace new` (necessary names the harness rule that requires the user); for `harness-fail` run the `improve.ts propose --source "<card>"` command it prints and then `pending.ts verdict <card> harness-fail --why "..." --ticket <ticket id>` (`specs/addons/autopilot.md`, "Why a card was handed to the user").
   Taken: do what option X says, note it with `plan.ts log decision`, and skip steps 3 and 5 for this card; waits: go on with steps 3 to 5 as for any card.
3. Show that the task waits on the user, under the same trace, and leave it waiting until they answer, even when its gate already passes (finishing it would close the work their decision is for):
   ```
   bun "$AGENT_PLANNER_HOME/apps/cli/plan.ts" set <task> waiting-user '<what you wait for>' --trace <the item's trace> --plan <plan>
   ```
4. Say one line in chat ("Question <item> is in the dashboard's Review tab"), then carry on with other ready tasks.
   Ask on a card even when the user is chatting with you: a decision asked only in chat, or only in a send-back note, has no card to answer and no record.
5. The answer arrives as comments on the item once the user moves it to pickup (section 5), as **Complete** (the recommended option), or as a direct note on the card.
   Act only on an answer that names a pick; anything else (a click that answers another question) is no answer: ask again on the card.
6. A line `AUTOPILOT CHOICE REOPENED: <item> ...` means the user moved a taken card back to review:
   ```
   bun "$AGENT_PLANNER_HOME/apps/cli/plan.ts" set <task> waiting-user '<what you wait for>' --trace <the item's trace> --plan <plan>
   ```
   Do the undo step the line names: a cap is lowered back (`plans.ts cap <plan> --eval-rounds <before>`), a verify task is locked again (its next `start` relocks and refuses; there is no task to set), a ticket's tasks stop and go back to `waiting-user`, a review waits for the user's answer on it.
   Undo what followed the take where you can (revert the commit, stop the task you started), say what you could not undo on the card, and wait for the answer.
   Do not ask the question again and do not add a new card to get it taken: the card is the user's now.
   Autopilot is switched on and off only by the user on the page; never write `autopilot/*.json`.
7. While the reminder says `AUTOPILOT IS ON`, a finished task is merged without a card first (the user's decisions, 2026-12-02 and 2026-12-07): the merge gates what acts outside this computer and what goes beyond the request (2026-12-22), so a merge whose checks pass and that adds nothing beyond the request is kept whatever the task's kind (security, destructive, direction and improvement tasks included; a security task still gets its fresh security review before the merge), and only work that runs a command acting outside this machine waits for the user (declared as `--stop-kinds outward` or a task of kind `outward`; words in the title or summary are never scanned). Pushing to a remote is always the user's.
   Before every merge, list what the change does beyond the user's request, comparing the worker's report (its "Beyond the request" line) and the diff with the task's quoted request: if anything is beyond, do not merge it as kept, either pass --beyond "<list>" (the merge then waits for the user) or ask the user with a question card of a stop kind; only a change with nothing beyond passes --beyond none. Pass the worker's list on as it is and do not decide that an item on it "belongs to the fix": the list goes to `--beyond` or to a question card, and `none` needs an empty list or the user's own answer. A merge with `--beyond` other than `none` is reverted and its record waits in Pending review under `## Beyond the request`.
   `merge.ts` does steps 1 to 3 in one command, in the checkout of main (toolbox, "merge.ts"): use it rather than running them by hand, and never merge, record or restart by hand around it.
   Give it the record's trace as `pending.ts add review` takes it: `--trace new`, or while a pickup item waits `--trace new --from <trace>`, `--trace new --root` or `--follows <item>`. It checks first that the record would be accepted; a record `pending.ts` would refuse stops it before the merge, main unchanged.
   1. Merge it without committing (`git merge --no-ff --no-commit <branch>`), run typecheck, the tests and the build on that tree, and the eval when the change needs one (while autopilot is on, for a change to the agent-planner skill, a hook line or a CLI message: merge with `--eval deferred`, and the next Complete session wrap-up runs one eval over all of them, so file no "Eval:" card); only then commit the merge signed (`git commit -S`). A failure before the commit is undone with `git merge --abort` (main unchanged, the same branch merged again after the fix).
   2. Record it: `pending.ts add review "<title>" --merged <merge commit> --task <task> --body-file <path>`, the body with `## Checks`: `- typecheck: pass`, `- tests: pass`, `- build: pass`, `- eval: pass` (or `not needed`, or, only while autopilot is on, `deferred to the session wrap-up eval` for a harness change), `- stop kinds: none` (or the comma list of `security`, `destructive`, `direction` the work touches; `outward` waits for the user).
   3. `autopilot kept the merge <sha>`: make it live (`daemon.ts restart`; one that asks for `--force` runs with `--force`, and you tell the user in chat). Anything else: revert at once (`git revert -S -m 1 --no-edit <sha>`) and leave the card waiting; the change then comes back only on a fresh branch from main (`git revert -S` of the revert), never by merging the old branch again.
   A line `AUTOPILOT MERGE REOPENED: <item> ...` means the user moved that card back: revert the merge commit as the line says, make it live, add the revert commit to the card with `pending.ts edit`, set the task back to `waiting-user`, and wait.
8. While the reminder says `AUTOPILOT IS ON`, the rest of the work the user used to release moves on too (the user's decision, 2026-12-02), each take listed on the summary card:
   - a verify task: add one when the work needs it; a stopped one is unlocked with `plan.ts verify <card> --rounds +1 --item <its question>` (a loop waits);
   - an improvement ticket: the project's main session runs `improve.ts approve <task>`; while autopilot is on its eval before and after joins the next Complete session wrap-up's single eval (no "Eval:" card); otherwise run it before and after as the ticket says;
   - a review card: `pending.ts add review` keeps it as a record by itself, unless it names a security, destructive or outward step (add `--kind security|destructive|outward|direction` when it is one).

To fix your own item before the user moved it: section 7.
An item you no longer need, still in Pending review: `pending.ts withdraw <item> --reason "<why>" --plan <plan>`.
A card whose question the user answers to you in this session, or in a comment or Send to agent now note on the card, instead of on the page: `pending.ts answered <item> --user-msg <their message id m_... or their comment id c_...> --plan <plan>` (archived as answered in chat; a comment of theirs on that card ends resolved; the hook prints `[your message id m_...]` with each of their prompts, in the dashboard chat the id shows beside their message, and `--user-said` is deprecated: never quote their words in place of an id), then move its task as the CLI prints. A card settled elsewhere (a standup, another channel) is withdrawn with what settled it; a card the user answered is not withdrawn when `answered` is refused: fix the id the refusal names.

### Answer an ask

An ask is a Brainstorm question; its state and rules are in specs/core/data-and-inbox.md, "Brainstorm".
A card is `open`, `ready to task` or `delete requested` (the Brainstorm session or a command asked for a delete and the card waits for the user's Confirm delete or Keep: do not count it as an open ask, and it cannot be marked ready or turned into a task until they keep it). What the Brainstorm session tries out (copies, edited mockups, screenshots) lives only in the project's Brainstorm workspace (`projects/<id>/brainstorm/temp/`), local and never merged, so do not treat it as repo work.

1. `ask.ts list`, then `pending.ts pickup <id> --note "answering"` (refused when the repo changed since the ask was added: undo the change or make a task, never answer around it).
2. Write the answer to a file and run `ask.ts answer <id> --body-file <path>`; a new user comment is a new answer. To bring the ask's own content up to date, `pending.ts edit <id> --body-file <path> --note "<what changed and why>"`: the note is required and becomes a changelog comment (never open, nothing to answer). Answer each comment with `close.ts resolve|reject|followup <comment id>`.
3. The user pressed Turn into a task on the ask (it sits in pickup with that request): `ask.ts transform <id> --task <new id> --phase <p> --title "<t>"`; or they typed `turn <ask id> into a task` (in this session, in the Brainstorm chat or as a comment on the card): ask them to type that exact phrase, then add `--user-msg <the id of their message>`; or, while the user's autopilot switch is on, they asked in plain words for the asks to become tasks (any wording, a message they typed): pass the id of the message holding the word "task" as `--user-msg`, and the transform is recorded as an autopilot take (`ask-transform`). If the user moves it back to review, a reminder line tells you to take the task off the board; never transform an ask the user did not mention. Then `plan.ts start <task> --trace <the ask's trace>`.
4. Nothing to build: `ask.ts close <id>` (or `close.ts done <id>`): the ask and its comments are deleted, not archived (only a transform archives an ask). The dashboard's Brainstorm session can also make, edit, fold and delete ask cards itself when the user asks it to in the Sessions tab (a delete only on the user's recorded message `delete <id>`, else a request that waits for their click).

## 5. Handle a pickup item and its comments

Example: `pending.ts list` shows `[pickup] 20261106-review-cart-api  review  Cart API ready  trace tr_mw4mx8w9v9zf` with three comments.

1. Claim it, so the page shows it in progress and stops nudging:
   ```
   bun "$AGENT_PLANNER_HOME/apps/cli/pending.ts" pickup <item> --note "<what you are doing>" --plan <plan>
   ```
   Claiming it is not handling it: finish the steps below (answer every comment, `close.ts done`) before `plan.ts start` on any other task.
2. Read its comments (and open any `screenshot:` path they print):
   ```
   bun "$AGENT_PLANNER_HOME/apps/cli/comments.ts" list --item <item> --plan <plan>
   ```
3. Decide each comment: do it (resolve), decline it with a reason (reject), or move it to a new review because it needs another decision or a later piece of work (followup).
4. Do the work under the item's trace: every `plan.ts` and `docs.ts` call for it takes `--trace <the item's trace>`.
5. Answer each comment:
   ```
   bun "$AGENT_PLANNER_HOME/apps/cli/close.ts" resolve <comment> "<what you did>" --evidence "<commit, test result or file>" --plan <plan>
   bun "$AGENT_PLANNER_HOME/apps/cli/close.ts" reject <comment> --reason "<why it will not be done>" --plan <plan>
   ```
   For a follow-up, add the new question or review first (it continues the item's trace, and `--task` keeps it on the same task), then link the comment to it:
   ```
   bun "$AGENT_PLANNER_HOME/apps/cli/pending.ts" add question "<title>" --body-file <path> --task <task> --trace <the item's trace> --plan <plan>
   bun "$AGENT_PLANNER_HOME/apps/cli/close.ts" followup <comment> --to <new item> "<note>" --plan <plan>
   ```
6. Close the item once no comment is open (the report is built from the answers; the note adds context):
   ```
   bun "$AGENT_PLANNER_HOME/apps/cli/close.ts" done <item> "<one-line summary>" --plan <plan>
   ```
7. Move the task the item was about (the item's `task:`, or the task you set `waiting-user` for it), under the item's trace:
   ```
   bun "$AGENT_PLANNER_HOME/apps/cli/plan.ts" set <task> running 'review answered: <what changed>' --trace <the item's trace> --plan <plan>
   ```
   Use `finish` when the review was the last step, or `set <task> waiting-user 'question <new item>'` when a follow-up question still holds it.
   No drift check notices a task left `waiting-user` on an archived item, so this step is on you.
8. Check: `pending.ts list` shows it `[done]`, `comments.ts list --item <item>` shows no open comment, and `plan.ts tasks` shows the task's new status.

Shortcuts and branches:

- Every comment gets the same answer: `close.ts resolve <item> "<note>" --evidence "<proof>"` answers all of them and archives the item in one call (`reject <item> --reason`, `followup <item> --to <new item>` likewise).
- Your new review replaces the whole item: `pending.ts add review "<title>" --body-file <path> --follows <item>` archives it as superseded and closes every comment still open as a follow-up to the new item.
  Answer the comments you did (resolve) or declined (reject) first, or the user sees them as moved to the new review instead.
- You need the user before you can go on: `pending.ts review <item> --note "<what you need>"` moves it back to Pending review.
  A decision does not go in that note: add a question card on the task (section 4, `--trace <the item's trace>`) and set the task `waiting-user` for it.
- A task the item was about changes too: `plan.ts start|finish|set <task> ... --trace <the item's trace>`.
- Work that takes several turns: re-run `pending.ts pickup <item> --note "<progress>"` now and then; 30 minutes with nothing under its trace marks it "stuck" on the page and in the hooks.

## 6. Complete, direct notes and comment batches

- **The user marked an item complete.**
  The reminder says "THE USER MARKED THIS COMPLETE" (or a one-line message names the item): nothing to change and no comment to answer.
  Check the work it approved, then archive it: `pending.ts done <item> --plan <plan>`.
- **A direct note.**
  A prompt that starts `Direct note from the user (plan <plan>) on ...` is the user's own note, typed by the dashboard at their click: act on it now at the place it names.
  The note is saved as a comment (born closed, so there is nothing to close), and the prompt names its id: answer it with `comments.ts reply <comment id> "<your answer>" --plan <plan> --session <your session id>`, so the user reads the answer under their note (a short answer; `comments.ts list --all` shows the thread).
  On one of your items in Pending review it asks for a change in place: `pending.ts edit <item> --body-file <path> --trace new`.
- **A comment batch** ("Comments on the doc notes.md (2 open)", "Comments on the Task board", "Comments on the plan").
  The dashboard collects comments on a document, the task board, the findings or the plan document into one item per document.
  Handle it like any pickup item (section 5); `comments.ts list --item <item>` shows each comment's target (`state:tasks:<task>`, `plan:L<line>`, a doc block).
- **A pick-up nudge.**
  A prompt with `[nudge:<hex>]` is the user's button saying items wait in pickup: run `pending.ts list --plan <plan>` and go to section 5.

## 7. New content for an earlier item

Check the earlier item's state with `pending.ts list --plan <plan>`, then run the command SKILL.md rule 5's table names for that state.

- `--follows` is refused (exit 1) while the followed item has an open comment, and prints the `close.ts` commands for each.
- `--follows` on an item still in Pending review is refused (exit 2) and prints the `edit` command.
- `edit` on an item already moved by the user is refused (exit 1): use the pickup row instead.
- Never withdraw and re-add to change content: the user loses the comments and the link.

## 8. Docs and reports

Ask first: should the user decide something, or only keep it?
To decide: a review item (section 4).
To keep (a finished report, an explainer, a decision record): a doc.

1. Store it on the right target, under the trace of the work it reports (`new` when there is none):
   ```
   bun "$AGENT_PLANNER_HOME/apps/cli/docs.ts" add --title "<title>" --body-file <path> --kind report --task <task> --trace <trace> --plan <plan>
   ```
   Kinds: `report` (results), `explainer` (how something works), `decision` (default).
   Leave out `--task` for a doc about the whole plan; use `--global [--related a,b]` for a doc about no single plan or several (section 13).
   A file you already wrote: `docs.ts add <file> --trace <trace> --plan <plan>`.
   Files elsewhere under `.agents/` are invisible on the page until added this way; `pending.ts add` warns when a body names one.
2. To do both (keep it and ask about it), run both commands; nothing is copied from one to the other.
3. Later: `docs.ts edit <doc> --body-file <path>` replaces your own doc (the old version is kept), `docs.ts retarget <doc> --task <task>` moves it, `docs.ts remove <doc>` archives a duplicate.

## 9. Sub plans

A task big enough to need its own tasks, reviews and board gets a sub plan (one level only, one per task).

1. Create it under the parent task:
   ```
   bun "$AGENT_PLANNER_HOME/apps/cli/plans.ts" create <sub plan> "<title>" --subplan-of <plan>:<task> --trace new
   ```
2. Do not register a main session for it (refused): the root plan's main session works it, and its reminder and Stop hook list the sub plan's items and drift too.
3. Work it like any plan with `--plan <sub plan>`; its docs are stored on the root plan.
4. Keep both statuses: `plan.ts start <task> --main --plan <plan>` on the parent task, the sub plan's own tasks on the sub plan.
5. Finishing the parent task while the sub plan has open tasks needs a choice (else exit 2):
   ```
   bun "$AGENT_PLANNER_HOME/apps/cli/plan.ts" finish <task> '<evidence>' --close-subplan --trace <trace> --plan <plan>
   ```
   `--close-subplan` ends the sub plan with the task; `--keep-subplan` leaves it open on purpose.

## 10. Fix board drift and Stop-hook leftovers

1. List the drift; each line comes with its fix:
   ```
   bun "$AGENT_PLANNER_HOME/apps/cli/plan.ts" drift --plan <plan>
   ```
2. Run the fix it prints, with your usual `--trace`:

| Drift | Means | Usual fix |
| --- | --- | --- |
| `task X is "pending" but subagent Y ... is working` | You dispatched work without starting the task | `plan.ts start X --agent Y` |
| `task X is "running" but its subagent Y has been quiet` | The worker finished or got stuck | Verify, then `plan.ts finish X '<evidence>'` or `plan.ts set X needs-rerun '<why>'` |
| `task X has been "running" for N min with no update` (the Stop hook blocks once on it) | Nobody is on it, or you forgot to finish it | Check the code: done means `plan.ts finish X '<evidence>'`, still yours means `plan.ts start X` (refreshes it), abandoned means `set X pending '<why>'`. Not knowing is no reason to leave it: look |
| `sub plan S of task X is finished ... but the task is ...` | The sub plan is done, the task is not | `plan.ts finish X '<evidence>'` |
| `task X is done but its sub plan S is still active` | The task is done, its sub plan is not | `plans.ts status S done --trace <trace>`, or keep it: `plan.ts set X done '<evidence>' --keep-subplan` |

3. Stop-hook leftovers, one by one:
   - an item in pickup or "STUCK in PICKUP": section 5 (or `pending.ts review <item> --note` to hand it back);
   - "the USER MARKED ... COMPLETE": `pending.ts done <item>`;
   - an open comment in no pickup item: answer it with `close.ts resolve|reject|followup <comment> ...`;
   - "plan file was edited after state.json": `plan.ts set|log ...` so the board matches the plan markdown.
   - "the user asked to verify the result of plan <id>" (**requested**, blocks): add a verify task (section 17);
   - "VERIFICATION FAILED (verify task ..., round r of max)" (**failed**, blocks): the verify task sent a task back; fix it, finish it again and run the verify task again with a fresh subagent;
   - "verify task ... is waiting on the user" (**waiting**, only warns): do not rerun it; when the user's answer arrives as a pickup item, carry it out (section 17).
   - "BOARD DRIFT: task X has been running ..." (**stale**, blocks once): fix it as in step 2, even when the user's request was about something else.
   The Stop hook shows the warning kinds (other drift, a verify task waiting on the user) under "Board warnings (not blocking)".
4. Leaving one on purpose is allowed: say so plainly in your final message, with the reason; the hook raises each leftover once.

## 11. Finish a plan

1. Every task is `done`, or deliberately not part of it any more (`plan.ts task remove <task>`, or `set <task> draft`).
   Every verify task is done, accepted or stopped: `plans.ts status <plan> done` refuses while one is open or while the user's request to verify the result is unanswered.
2. `pending.ts list` shows no `[pickup]` item, and no `[pending]` item of yours that is no longer needed (`pending.ts withdraw <item> --reason`).
3. `comments.ts list` shows no open comment; `plan.ts drift` shows none.
4. **Look back before it is done.** Run `plan.ts rework --plan <plan> --trace <id|new>`: it lists what the plan had to redo, and records the look back (a later run lists only what came after; `--all` lists everything).
   Add what you know that the record does not hold (commands refused, checks that were wrong, a fix you reverted).
   Group it all by cause; a cause behind two or more of them gets **one improvement proposal** that fixes what produces it (two tasks sent back for one cause is a repeat, even in one round), made before the plan is done with `improve.ts propose` (section 19).
   Its ticket names the cause, the instances, and the change to the process (a check, a rule, a template), not only that the instances were fixed.
   The plan does not wait for the user's decision on it: the improvement is a task on the project, not on the plan.
5. Store the final report if the user should keep it: `docs.ts add --kind report --title "<plan> summary" --body-file <path> --trace new`.
6. Mark the plan done when the user agreed (they can also do it from the page with **Mark plan done**):
   ```
   bun "$AGENT_PLANNER_HOME/apps/cli/plans.ts" status <plan> done --trace new
   ```
   While autopilot is on it also files the `Session summary: <plan> (done)` card for the user to read (the Stop hook files an `(all done)` one when the project's last open task is done); never write one yourself.
   Deleting a plan (`plans.ts delete <plan> --yes`) is the user's call: never do it on your own.
   When the user presses **Complete session** on that card, follow the `complete-session` skill: it files the lessons card, carries out the approved fixes and any follow-up card's answer, writes the Results last and only then closes the card with `remind.ts --complete-summary`.
   The card stays in Review as "Completing session" while any work the wrap-up started is open (a lesson fix not merged, declined or rejected; a follow-up card not answered and its work not done; a wrap-up worker or task running); `--complete-summary` refuses and names what is open. Never archive it earlier.

## 12. Coordinator and dispatched workers

A main session is the coordinator: it keeps the user, the cards, the board, the briefs, the checks and the merges, and hands research, code, tests and eval runs that stand on their own to a subagent, a task peer or a plan session; a small change or lookup it does itself (SKILL.md, "A main session coordinates; others do the work", which also says what needs no card).
With several ready tasks on disjoint files, dispatch them together, each worker that changes files in its own git worktree (the Agent tool's `isolation: "worktree"`, or a task peer's own, section 16): several code workers never share one working tree, where one's staging, formatter or `git reset` breaks another's.
Answer a question the user asks meanwhile yourself.
Do not wait passively: do the next ready task while workers run, merge on your own clean commit review (a later finding is a follow-up commit), and keep a watchdog armed, a background timer of about 10 minutes that wakes you to check every running worker, task and card (git and ports, `ListAgents` for an agent that is done but still open, and `worktree.ts sweep` for worktrees left behind, section 22); replace a stalled worker. For a security review settle the threat model first (real boundary or cooperative check) and stop after 2 rounds, a third only for high or critical findings (SKILL.md, "A main session coordinates").

As the coordinator dispatching a task:

1. `plan.ts spec <task>` (or `plan.ts show <task>`) gives you the task's spec and gates for the brief.
2. `plan.ts start <task> --agent <name> --trace <trace>`, and start the worker's description with the task id.
3. In the brief, say whether the worker may touch the dashboard (normally not) and, if it may, the plan id and the trace id to use.
   A brief whose worker runs dashboard commands to try something out names a scratch data folder: `AGENT_PLANNER_DATA` is inherited and points at the real data, so the worker sets it to a new temp folder and confirms it with a read-only command before the first write.
   For work on a security boundary, say to design the check as an allowlist that fails closed (name what may pass, refuse everything else), not a denylist of known bad inputs, and to ask the first fresh security review to look for parts of the input the check never reads before it looks for missing words.
   Once that review's findings are closed and the checks pass, the merge is autopilot's like any other while autopilot is on; only work that acts outside this computer (a push, a publish, a deploy, a send) and work that goes beyond the user's request (`merge.ts --beyond`) waits for the user.
   A worker that changes the pages saves before and after screenshots of a throwaway dashboard (fakes) in `<proof folder>/<task>/` and reports the paths; the main session passes them to merge.ts with `--proof-dir`.
   Say in each brief that the worker's final report ends with "Beyond the request: <list or none>": what it did that the task's request did not ask for, even when it looks small or useful (the coordinator compares it with the diff before every merge, and `merge.ts --beyond` takes the list as it is, section 4, step 7).
   Say in each brief that temp files (screenshots, scratch output) go to the scratchpad or `$TMPDIR`, never the repo.
   When a shared tree cannot be avoided (one peer worktree, a repo that cannot be copied), say in each brief: format and stage only your own files, by explicit path; never run a repo-wide formatter, `git reset`, `git stash` or `git checkout -- .`; commit whole files you own; if a file you need already holds another worker's changes, stop and tell the coordinator.
   Tell a worker that may create a worktree of its own to register it with its parent task (section 22).
   End each brief with "stop every background command you started before reporting".
   Put every instruction in the brief before dispatch: a `SendMessage` to a worker mid-command moves its running shell to the background, where it can outlive the worker's final report.
   A change that adds a status or field to a stored record ships with a test that loads an old-shape record (one without the new field).
   In parallel add-on or API work, name in each brief the API landing in parallel (for example the per-dashboard add-on switch `isAddonOnCached`/`addonOnFor`, not `isAddonOn`).
4. A verify task is the exception: it goes to a fresh subagent (`start <card> --agent <name>`, brief from `plan.ts spec <card>`), never your own context, never a peer (section 17).
4a. Work that rewrites or moves user data (a migration, an archive, a prune) also goes to an independent adversarial tester before its merge: a fresh agent that did not write the code, running a real two-process race test ([`testing.md`](../../../specs/core/testing.md), "Changes that rewrite user data").
4b. Merge parallel branches one at a time and rebase the next one before its merge: two that each add a top entry to `specs/decisions.md` conflict (keep both entries, newest first).
5. When the worker reports: verify, then `plan.ts finish <task> '<evidence>'` or `set <task> needs-rerun '<why>'`; store its report with `docs.ts add --kind report --task <task>` if the user should keep it.
   Run the gates (typecheck, tests) on a clean checkout of the worker's commit, not on the live tree: in a shared tree the working tree can compile while the commit, holding half of each worker's file, does not.
   `merge.ts` already does this for a merge into main; this covers commits made in a shared tree before any merge.
   If the agent still says it is "waiting on its own background work" after its final report, verify the work first, then stop the agent with `TaskStop`.

As a dispatched worker:

1. Do the brief; read the plan if it helps (`plan.ts show <task>`, `plan.ts spec <task>`, `comments.ts list`).
2. Report to the coordinator through the brief's channel: what changed, how you verified it, what is left.
3. Do not register, start or finish tasks, add or close items, or answer comments unless the brief names that step.
   To try a dashboard command out, set `AGENT_PLANNER_DATA` to a new temp folder first: the inherited one is the real data.
   If it does, run exactly that step with the plan and trace id it gives, and include the command output in your report.
4. Ignore `[dashboard sync` reminders and Stop-hook leftovers: they belong to the main session.
5. Stage and format only your own files, by path; no repo-wide formatter, `git reset` or `git stash`, which would disturb workers in the same tree.
6. If your signed commit fails because the Bash sandbox cannot reach the 1Password agent ("1Password: Could not connect to socket"), leave the change staged and say so in your report; the coordinator commits it with `git commit -S` and runs `merge.ts` outside the sandbox. Never commit unsigned and never turn signing off.

A peer opened with `peers.ts open` reports only with Orca's `worker_done` (naming evidence paths) and asks with Orca's `ask`; it never sets a task `done`, never installs dependencies and never commits in the opener's worktree.

Between two long-lived sessions (for example the project's main session and a plan session the user started; not an Orca peer opened with `peers.ts open` on one project): send messages with `ListAgents` and `SendMessage`, never through the dashboard's chat, nudge, Complete or direct-note routes, and never through a review item.

## 13. Global docs and their shared review item

A doc stored with `--global` belongs to no single plan; comments on it become one shared review item in `<data folder>/global/`, shown by every plan that can see the doc.

1. The reminder lists it under "GLOBAL item(s) ... in PICKUP": claim it first, so the other main sessions skip it:
   ```
   bun "$AGENT_PLANNER_HOME/apps/cli/pending.ts" pickup <item> --note "<what you are doing>" --global
   ```
2. Read and answer its comments with `--global` instead of `--plan`: `comments.ts list --item <item> --global`, `close.ts resolve|reject|followup <comment> ... --global`.
3. Close it: `close.ts done <item> "<note>" --global`.
4. Another plan's main session already picked it up: leave it to that session.

## 14. Troubleshooting

| The CLI says | Cause | Fix |
| --- | --- | --- |
| `missing session id` | Not run from a Claude session's shell | Pass `--session <id>`; a worker uses its own session id |
| `missing trace id` | A change with no `--trace` and nothing to inherit | Add `--trace new`, or the trace of the item this work answers |
| `pickup item(s) are waiting, and follow-up work reuses the pickup item's trace` | `plan.ts ... --trace new` while items wait in pickup | `--trace <one of the listed traces>`, or `--trace new --unrelated` |
| `item(s) are in pickup: a review that follows up that work continues its trace` | `pending.ts add ... --trace new` while items wait | `--trace <listed trace>`, `--follows <item>`, `--trace new --from <trace>` or `--trace new --root` |
| `a new review starts a new trace` | `pending.ts add --trace <tr>` naming a trace that is not a waiting pickup item's | `--trace new` (with `--from <tr>` to link it) |
| `trace mismatch` | A command on an item or comment given a `--trace <tr>` that is not its own (`--trace new` there is accepted with a note) | Drop `--trace`: it is inherited |
| `N comment(s) still open on <item>` | `done` before every comment has an answer | Answer the listed ids with `close.ts`, then `done` again |
| `<item> is still waiting in Pending review: the user has not moved it to pickup yet` | Closing an item the user has not answered | Wait for the user; to change it, `pending.ts edit` |
| `<item> is still in Pending review: do not add a follow-up` | `--follows` on a pending item | Run the `pending.ts edit` command it prints |
| `this item was created by another session` | `edit` or `withdraw` of someone else's item (its creator is live, or you are not the main session) | Add your own item (`--trace new --root`); the current main session can edit or withdraw an ended session's item |
| `no plan named` or `unknown plan` | `--plan` missing or wrong | `plans.ts list` |
| `no dashboard data folder` | `AGENT_PLANNER_DATA` not set (setup missing, or the session predates it) | Ask the user to finish setup (`specs/core/agent-setup.md` in `$AGENT_PLANNER_HOME`) and restart the session; do not guess a folder |
| `no valid session id` on `--register-main` | Not a Claude session UUID | Run it from the main Claude session itself |
| `has a live main session ...; use --force` | Another live session owns the plan | You are not its main session; `--force` only when the user says so |
| `still has an unfinished sub plan` | `finish`/`set done` on a task with an open sub plan | Add `--close-subplan` or `--keep-subplan` |
| `--phase is required` | `task add` without a phase | Add `--phase "<phase>"` |
| A command changed the wrong project's plans | `AGENT_PLANNER_DATA` unset and the folder was found by walking up | `echo "$AGENT_PLANNER_DATA"` before writing; set it or `cd` into the right project |
| The page does not show a change | The page reads the files every few seconds; the server may be down | `daemon.ts status`; the CLIs work without a running server |

## 15. Projects: start one, add plans, direct plan sessions, adopt an umbrella

A project groups root plans under one main session (`specs/core/projects.md`). Leave the board and the commands to the main session; a dispatched worker does none of this.

**Start a project and add plans** (you are its main session):
1. Create it: `bun "$AGENT_PLANNER_HOME/apps/cli/projects.ts" create <id> "<title>" --trace new`.
2. Register as its main session: `bun "$AGENT_PLANNER_HOME/apps/hooks/remind.ts" --register-main --project <id>` (section 20, step 2).
3. Add the plans: `projects.ts add <id> <plan>... --trace new` (root plans only; a plan in another project needs `projects.ts move <plan> <id>`). A plan's docs move into the project with it.
4. Create further plans with `plans.ts create` and add them the same way.

**A decision for the whole project** (the user wants it on record): write a project doc, `bun "$AGENT_PLANNER_HOME/apps/cli/docs.ts" add --project <id> --title "<title>" --body-file <path> --trace new`; a plan's `log decision` and a library note are not the project's record.

**Start and direct plan sessions:**
1. Start a plan session: section 20, step 4.
2. Assign work through the plan itself: its tasks (`plan.ts task add`), its specs, its review items. The plan session reads them in its start and reminder lines.
3. Talk to it with the direct peer connection: `ListAgents` to find it, then `SendMessage` by name. Never through the dashboard's chat, nudge or session routes.
4. Plan sessions report back the same way. If the peer connection is not available, they leave a review item or a log line on the plan, and your reminder lists it.
5. When a plan session ends, its plan is yours again (section 20, step 8).

**Adopt an umbrella plan** (a plan whose sub plans are really separate plans):
1. Check no sub plan (nor the umbrella) has an open review item or comment (`pending.ts list --plan <plan>`): `adopt` refuses otherwise, and so does a live chat session on the umbrella.
2. Preview it: `bun "$AGENT_PLANNER_HOME/apps/cli/projects.ts" adopt <umbrella plan> [--id <project id>] --dry-run --trace new`, then run it without `--dry-run`.
3. Read the printed steps: the sub plans are root plans in the new project, the docs moved, the umbrella is in `plans/_deleted/` (restorable) and its main session registration is now the project's.
4. Run it only when the user said to; it moves a lot.

<!-- addon:peers -->
## 16. Open and manage peers (Orca workers)

Only when the `peers` add-on is on (the session-start line names the off ones).

Only a main session opens peers, from an Orca terminal (not a chat session); a worker not opened here is no peer (section 20, step 7).
1. Write each task's spec (`plan.ts spec`), list `owned_paths` on the tasks (a task without them, or overlapping an open peer's, runs in a child worktree), and check `depends_on` are done.
2. Open a task peer: `bun "$AGENT_PLANNER_HOME/apps/cli/peers.ts" open --plan <id> --task <ids> [--own-worktree] --trace <id|new>`. You must be the session that handles the plan (`mainSessionFor`). The project's main session opens a plan session (always in a child worktree; it registers itself as the plan's session on its first prompt) with `peers.ts open --project <id> --plan <plan> --trace <id|new>`, and a task peer for tasks on the project itself (`plan.ts --project <id>` tasks; always in a child worktree of its checkout, and an improvement only once its ticket is approved) with `peers.ts open --project <id> --task <ids> --trace <id|new>`. A task in another listed repo of the project opens a peer that works in that repo's checkout itself (no child worktree, so no merge: it shares the repo's git index, and every such task needs `owned_paths` that no open peer in that checkout overlaps); put the tasks of one repo in one `open`, and a repo whose folder is not a git checkout on disk is refused. If `open` ends with an unknown outcome, run the same command again (it retries or adopts, never starts a second worker) or `peers.ts forget <key> --trace new`.
3. Wait for Orca's wake line ("You have 1 orchestration message"), then `orca orchestration check --terminal $ORCA_TERMINAL_HANDLE`. A peer reports with `worker_done` or asks with `ask`; answer with `orca orchestration reply --id <message id> --body "..."`.
4. **Finish a child peer in the same turn, without asking the user:** merge its branch (or, when the user merged it, take that as done), then `bun "$AGENT_PLANNER_HOME/apps/cli/peers.ts" close <key> --trace <id|new>`. It releases the Orca worker, removes the worktree by the rules of section 22 (its branch stays), drops the peer and, for a plan session, ends its plan's registration. It refuses a worker still at work, and a worktree that holds a commit outside main or a change that is not scratch, each with what to run. A peer in your worktree is released by Orca itself about 2 minutes after `worker_done` (or close it the same way). `plans.ts status <plan> done`, `plan.ts drift`, the Stop hook and the session-start lines name every finished, merged peer still open with its `peers.ts close` command: run it, do not leave it for the user.
5. Verify its work yourself on the merged tree, then `plan.ts finish` or `plan.ts set <task> needs-rerun`. A task is finished only after its branch is merged, so a verify task checks main. To send a fix: `orca orchestration send --to dispatch:<id> --body "..."` (Orca reopens the worker as a follow-up).
6. **After a compaction, a shutdown or a takeover:** run `peers.ts status --plan <id>` (or `--project <id>`) first (it is the truth, not your memory). If your start line says the plan's peers run in Orca run R, run `orca orchestration run-use --id R`, then `orca orchestration worker-list --run R`, and follow each `next`.
7. A tab the user closed wakes you with `exited` or `lost`: tell the user and let them decide.
8. Work you have already started, when the user wants this session free, goes to a delegated session instead, in any terminal: the `apd-session-delegate` skill.
<!-- /addon:peers -->

## 17. Verify tasks

A verify task is a plan task of kind `verify` that checks the gates of the tasks it names plus its own.
The `verify-cards` skill has the details (writing gates, briefing the subagent, acting on a verdict); the flow:

1. **Add one only when the user asks**, in chat or with the page's **Verify the result** button (the hooks then say "the user asked to verify the result of plan <id>"; there is no skip):
   ```
   bun "$AGENT_PLANNER_HOME/apps/cli/plan.ts" task add --id <card> --phase "<phase>" --title "<title>" --verify <task ids> [--rounds N] --gate '`<command>`' --trace new --plan <plan>
   ```
2. **A round:** `plan.ts spec <card>` prints the brief; `plan.ts start <card> --agent <name>` snapshots the card; a fresh subagent (the Agent tool, never your own context, never a peer) checks without fixing and ends with JSON results.
   Save them outside the project (`$TMPDIR`) and record them with `plan.ts verify <card> --results <file> --trace <trace> --plan <plan>`.
3. **A fail** sends the failing tasks back to `needs-rerun`: fix them, `plan.ts finish` them again, and run the verify task again.
4. **When the verify task stops and asks the user**, tell the user in one line; do not rerun it.
5. **The user's answer** comes back as a pickup item: carry out only the option their words name with `plan.ts verify <card> ... --item <question>`, then close the question as `plan.ts verify` prints (the `verify-cards` skill, "After every verdict").
6. The gates are locked after round 1: never weaken, reword or drop one; fix the code, and tell the user only their `--reset` answer unlocks them.

## 18. Run a plan on its own with /loop

The user starts this with `/loop` in your terminal session; the dashboard never wakes you itself.
You work through the plan one iteration at a time, inside a cap of rounds the plan records, and stop when something needs the user.

**The cap** counts rounds only (harness eval rounds and verify task rounds), never money or tokens.
`plans.ts cap <plan>` prints it and what is used.
You, the plan's main session, may set it: `plans.ts cap <plan> --eval-rounds N --verify-rounds M --trace <id|new>`; new verify tasks then start with M rounds.
At the start of a loop, show the user the numbers in one line and keep them unless they gave others.
Within the cap, `harness-eval.ts run --plan <plan> --trace <id> --yes` needs no new OK.
At the cap, ask with a question item marked for the cap and stop: `pending.ts add question "<title>" --body-file <file> --task cap:eval --trace <id|new>` (`--task cap:verify` for verify task rounds).
Raise the cap only with the user's answered item: `plans.ts cap <plan> --eval-rounds <more> --item <question> --trace <the item's trace>`; only a question asked with `--task cap:eval` (or `cap:verify`) raises a cap, never a verify task's question or any other; never raise it on your own, and never reuse an item (an answer serves one purpose, the cap's or a verify task's).

**One iteration:**
1. `pending.ts list --plan <plan>` and `comments.ts list --plan <plan>` first (as a project's main session, also `improve.ts list`, which shows each improvement's state). A `[pickup]` item is the user's answer: handle it before new work (section 5), including a verify task's answer (section 17), a cap answer, or an improvement ticket the user approved (section 19).
2. Otherwise the next ready task: `plan.ts ready --plan <plan>`, `start`, do it, run `bun run typecheck` and `bun run test:changed` (only the tests the change reaches, seconds; after a merge `bun run test:changed --since HEAD^1`), then `plan.ts finish` with the evidence. The full `bun run test:unit` is not run in the foreground: it waits for a merge card (started in the background) or for plan done.
3. When the tasks a verify task checks are finished, run it (section 17). An eval round for a harness change runs with `--plan` while the cap has rounds left; while autopilot is on it is not a round of its own, the next Complete session wrap-up runs it.
4. Before ending the turn, the usual drift check (step 6 of the session loop), then schedule the next wakeup.

**Stop the loop** (do not schedule another wakeup), saying in one line what waits:
- the plan is done (`plans.ts status <plan> done` passed);
- a cap is reached, or a verify task is waiting on the user: the question item is the ask;
- a question or review item you added is the next thing and nothing else is ready;
- every remaining task waits on an improvement ticket or a question: do not wake up to check, the user's Approve reaches you as a pickup item;
- a hard rule or a failing command you cannot fix inside the task.

**Wakeup pace.** While work is ready, wake soon (a minute or two) and keep going.
While you only wait for the user's answer to a review item, wake rarely (20 to 30 minutes) and do nothing but step 1 each time; most wakeups end at once with no change.
Never message the main session or the user through the dashboard to speed this up.

**Do step 1 yourself every iteration**: `pending.ts list` is the truth, whatever the hooks showed (why: `specs/core/workflow.md`, "9. Run a plan on its own with `/loop`").

**A suggested allowlist.** Permission prompts stop a loop while the user is away.
Offer the user these allow rules once, in one message, for the commands a plan runs every iteration, and let them add the ones they want to their own settings:
```
Bash(bun run typecheck)
Bash(bun run test:changed)
Bash(bun run test:changed --since HEAD^1)
Bash(bun run build)
```
Never write them into a settings file yourself, and never suggest auto mode: both are the user's choice.
These are for terminal sessions first; a chat session runs inside Claude Code's sandbox with its own rules (`specs/core/terminal-and-chat.md`, "The chat session's sandbox").

<!-- addon:improvement -->
## 19. Propose an improvement

Only when the `improvement` add-on is on (the session-start line names the off ones).

An improvement the workflow finds (a cause the look back shows repeated, a fix eval triage points to, a cause that comes back on a verify task) is never made on the spot, whatever it touches.
It becomes a task directly on a project, covered by a ticket the user approves; a change the user asks for directly is ordinary work and needs no ticket.

1. Write the ticket file, each heading with text under it:
   ```
   ## What
   <the change and the files it touches>
   ## Why
   <the evidence: the rework lines, the eval run id and grader, the verify task round; the instances>
   ## How
   <the change step by step, and how it is measured: the eval cases, runs and sessions, or the test>
   ```
2. Propose it, one ticket per finding, holding up to 5 tasks:
   ```
   bun "$AGENT_PLANNER_HOME/apps/cli/improve.ts" propose --ticket-file <path> --cause "<one line>" --source <plan id | eval run id | plan:card> [--rule <tag>] --task "<title>" [--task "<title>"] --trace new
   ```
   It lands on the dashboard's own project (the home of the harness) unless `--project <id>` names a project of yours, for an improvement to that project's own work.
   It first prints the project's open and rejected improvements: never propose again a cause that is open or that the user rejected; with new evidence, add `--new-evidence "<what is new>"`.
   It refuses a sixth waiting ticket from your repo: wait for the user's decisions.
3. Carry on with other work.
   Never start, edit for or finish an improvement task before its ticket is approved: `plan.ts` refuses it.
4. **The user decides**: **Approve** on the ticket (it moves to pickup, and the project's main session is told), **Reject**, or in chat to the project's main session.
5. **Only the project's main session carries out approved improvements: it executes or delegates, then verifies and finishes.**
   `improve.ts list` shows each one's state (an approved task stays `waiting-user` until started).
   `plan.ts --project <id> start <task> --agent <name> --trace <the ticket's trace>` starts one for the subagent you hand it to (`--main` if you do it yourself; a task peer: `peers.ts open --project <id> --task <task>`, section 16) and prints the user's comments on the ticket: brief the worker with only what their words approve.
   Check the worker's evidence, `finish` the task with it, and archive the ticket with `close.ts done <ticket>` once its tasks are done.
   When the user approves or rejects in chat, record it with their message: `improve.ts approve|reject <task> --user-msg <their message id> --trace <the ticket's trace>`.
   An approved improvement that needs another decision (its change made things worse, a choice the ticket did not make): add a question card on the task (`pending.ts add question ... --task <task> --trace <the ticket's trace>`, section 4) and set the task `waiting-user`; never send the ticket back with the options in a note, because Approve on it answers only the ticket.
   The CLI checks the words against what the user typed (`specs/addons/improvement.md`, "How a chat approval is checked"); when it refuses, ask the user to click **Approve** or **Reject** instead.
   After a **Reject** click nothing is left to do.
   Do not propose the same cause again without new evidence.
<!-- /addon:improvement -->

## 20. Sessions: start, link, hand over and end

One role per session: a project's main session, or one plan's session, never both (`specs/core/workflow.md`, "Who is who").
Starting a session from the page (**Start Claude session**, **Resume**, **Start chat session**, **Resume in chat**, **Stop session**) is the user's click: never call those routes or ask the page to do it (`specs/core/workflow.md`, "Rules").

1. Check which session you are:
   ```
   bun "$AGENT_PLANNER_HOME/apps/hooks/remind.ts" --status
   ```
   Your `$CLAUDE_CODE_SESSION_ID` under a plan or project means you hold that role: stop here.
   A session that only answers questions holds none, and registers nothing.
2. Link the session you are in, when the user asked you to coordinate a plan or project with no live main session (this works in an Orca, tmux or herdr terminal; it records the terminal so the user's pick-up button and chat reach you):
   ```
   bun "$AGENT_PLANNER_HOME/apps/hooks/remind.ts" --register-main --plan <plan>
   bun "$AGENT_PLANNER_HOME/apps/hooks/remind.ts" --register-main --project <project>
   ```
   Inside a dashboard chat session it is refused: the chat host already registered you.
3. Start a main session for the user in a tmux session the dashboard owns, only when the user asked for one (it needs tmux, and a live main session refuses it):
   ```
   bun "$AGENT_PLANNER_HOME/apps/cli/session.ts" start --plan <plan> [--resume]
   bun "$AGENT_PLANNER_HOME/apps/cli/session.ts" start --project <project> [--resume]
   ```
   `session.ts status|attach|stop|restart` take the same owner flag; `stop` keeps the registration, so `start --resume` continues the conversation.
   To tell the user how to start one from the page, name the button (**Start Claude session** for a terminal, **Start chat session** for the chat, when the engine is on); you do not press it.
4. A plan in a project gets its own plan session: the user starts it (the plan page's buttons, or a terminal that runs `--register-main --plan <plan>`), or you, as the project's main session in an Orca terminal, open it as a worker:
   ```
   bun "$AGENT_PLANNER_HOME/apps/cli/peers.ts" open --project <id> --plan <plan> --trace new
   ```
   It registers itself on its first prompt: it does not run `--register-main`.
   Direct it through the plan's tasks and `SendMessage` (section 15), never the dashboard's chat.
5. Take over a stale or crashed session: run step 2's command with no `--force`; a stale session (15 minutes without a transcript change) or a missing one gives way.
   A `live main session` refusal means someone else holds the role: pass `--force` only when the user asks you to take over (it is also refused while the old owner's peers have unfinished work).
   After a crash, rebuild from `plan.ts status` and each running task's `plan.ts spec <task>` (section 1, step 4).
6. After `/clear` or `/resume` nothing needs registering: the SessionStart hook moves every role of the session registered in that terminal to the new session id (`specs/core/plans-and-sessions.md`, "After `/clear` or `/resume`").
   It does not move for a chat session, a peer, a terminal the dashboard does not know, or a fresh `claude` after an exit; there, run step 2.
   Check with `remind.ts --status`.
   The user's **Refresh and handoff** replaces a project's main session with a fresh one through a handoff card: the `apd-session-handoff` skill has both sides.
7. Peers in brief: a main session in an Orca terminal opens workers with `peers.ts open` and manages them with `peers.ts status`; section 16 has the steps.
   A worker that was not started by `peers.ts open` is not a peer: it holds no role and cannot be adopted.
8. End a session: leave each turn clean (section 10), then end it.
   The SessionEnd hook stops the dashboard only when the registered main session ends and a hook had started it; the registration stays and the session reads as stale, so the next session takes over by step 5.
   A plan session that ends hands its plan back to the project's main session.
   A plan session peer does not end itself: once its branch is merged, the project's main session closes it in the same turn with `peers.ts close <key>` (section 16, step 4), which also ends its registration.
   Stop a dashboard-owned tmux session with `session.ts stop`, only when the user asks.

## 21. Push a dashboard-harness lesson to the dashboard's project

A `dashboard-harness` lesson is a fault in the dashboard's own tooling (its CLIs, hooks, skill, gates, `merge.ts`, the eval runner, autopilot).
Found in a project other than the dashboard's own, it is logged there and also pushed to the dashboard's own project, so the harness gets fixed once for every project.
The dashboard's own project is the one that takes improvements: the one `improve.ts propose` lands on when it names no `--project`.

As a session in another project:

1. Log the lesson in your own project as usual (SKILL.md, "The session loop").
2. Find the dashboard's data folder and its project id:
   ```
   export DASH="$AGENT_PLANNER_HOME/.agents/dashboard"
   bun "$AGENT_PLANNER_HOME/apps/cli/improve.ts" list
   ```
   The first line names the project and its folder (`Improvements on project <id> (<folder>)`).
3. Push the same line, naming where you saw it:
   ```
   AGENT_PLANNER_DATA="$DASH" bun "$AGENT_PLANNER_HOME/apps/cli/plan.ts" --project <id> log lesson '<what went wrong> (seen in project <your project id>, <date>) | <cause> | <fix or workaround> | origin: dashboard-harness' --trace new
   ```
   Without `AGENT_PLANNER_DATA` the CLI looks for `<id>` in your own data folder and stops with `unknown project`.
   Nothing else guards this write: any session on the machine can append a log line to the dashboard's project, so push only a lesson with a known cause, once.
4. When the fix needs a code change, also propose it: `improve.ts propose ... --trace new` (section 19, no `--project`: it lands on the dashboard's project).
   Never file the ticket on your own project.
5. Tell the dashboard project's main session in one line, with the trace id of step 3 and the cause: `ListAgents`, then `SendMessage` (`AGENT_PLANNER_DATA="$DASH" bun "$AGENT_PLANNER_HOME/apps/cli/projects.ts" list` prints each project with its registered main session id).
   Never through the dashboard UI.
6. Never edit the dashboard's repo from your session.
   Never retry a failing harness step a third time: keep the workaround and wait for the fix.

As the dashboard project's main session, when a pushed lesson arrives:

1. Triage it against the project's log, tasks and tickets (`plan.ts --project <id> tasks`, `improve.ts list`) and `git log`: already fixed (name the commit), a duplicate of an open task or ticket (name it), or new.
2. A new one becomes a task on the project (`plan.ts --project <id> task add ... --trace <the lesson's trace>`), or follows its ticket when you proposed one (section 19: only an approved ticket's task starts).
   Then hand off, verify and merge as usual (section 12, `merge.ts`).
3. Log a decision naming the pushed lesson's trace and the fix commit: `plan.ts --project <id> log decision '<what was decided> (lesson <trace>, fixed in <commit>)' --trace <the lesson's trace>`.
4. Answer the source project's session with `SendMessage`: the commit, and what it can now retry (for example re-applying a reverted merge on a fresh branch).

## 22. Worktree lifecycle

Every git worktree an agent makes is recorded with its owner, locked while a worker holds it, and removed by the dashboard once the owner is done: nobody asks the user to clean up. It covers every owner: a peer, a subagent, a nested subagent, a plan session, an Orca worker, a workflow agent.
1. **Register what you create.** A worktree you make for a task (or have Claude Code make) is recorded with that task: `bun "$AGENT_PLANNER_HOME/apps/cli/worktree.ts" create (--plan <id> | --project <id>) --task <id> --kind <subagent|nested-subagent|workflow-agent|...> --branch <name> --path <absolute folder> --trace <id|new>`, or `register ... --path <folder>` for one that exists. It also locks the worktree (`git worktree lock`: the lease of a live worker; nothing removes a locked worktree). `peers.ts open` records a peer's worktree itself.
2. **Briefs.** Tell any worker that may create a worktree of its own to register it with its parent task first (`worktree.ts register ... --parent-kind <kind> --parent-id <id> --parent-task <task>`), so it goes when the parent's task ends.
3. **Teardown runs on the terminal event.** `merge.ts` after a kept merge, `plan.ts finish`, `set <task> done` and `task remove` (the board has no `cancelled` status: removing the task is the cancel), and `peers.ts close` each tear down the worktrees of the owner that ended, and print every removal, keep and card with its reason. When a command prints a `tell the user:` line, repeat it in your final message to the user, in your own words if you like, and leave nothing out (the worktree, its branch, removed or kept and why, the card id). Never run an install (`pnpm install`, `bun install`, `npm ci`) in a worktree whose `node_modules` is a symlink to the main checkout's: it writes through the link and breaks the main checkout (the setup gives a pnpm worktree its own `node_modules`). A worktree is removed only when git lists it as a linked worktree, it is not locked by someone else, its task is done or gone from the board (a merged branch or a done parent only frees one whose own task is not active), it has no commit outside main, and nothing but root `.temp/` scratch, ignored `.temp` scratch at any depth and what the setup makes (`node_modules`, links) is untracked or ignored: ignored files such as a real `.env` or a local database, and an untracked file under a nested `.temp` that git does not ignore, count as work and get a card (imp-58). Forced only for an ignored nested `.temp`; the branch is never deleted.
4. **Work that is not in main** (a commit outside main, an untracked or ignored file, an edit hidden by skip-worktree) is kept and filed as a destructive question card, once. It is the user's to decide; do not remove it by hand or answer the card yourself.
5. **Leftovers.** `plan.ts drift`, the session-start line and your watchdog tick name worktrees left behind (a crash, a worktree nobody registered a task for): run `worktree.ts sweep --trace <id|new>` (`--dry-run` shows it first) in the same turn, without asking the user. A worktree whose task still runs, or that is locked, is skipped; run it again and nothing changes.
6. **Workers too.** When its task ends, stop what a worker started: `peers.ts close` for a peer, `TaskStop` for a subagent and the background commands it left. No child outlives its parent's task.

## Find an old card, or tidy old data

1. A card that is not in `pending.ts list` may be archived: `data.ts archive --plan <plan> --search "<words from its title, its id or its trace>"` (add `--project <id>` for a project's own); its file is `done/<YYYY-MM>/<id>.md`.
2. An old done task keeps a short row on the board: `plan.ts show <id>` prints its full row. `plan.ts archive --dry-run` says which done tasks older than the latest active month would move (`archive.ts status` for the whole project) to `board-archive/`; run it without `--dry-run` (with `--trace new`) when a plan's board has grown.
3. Never delete history yourself: `data.ts prune` needs the user's exact words (`prune <project> older than <N> months`) or their click on the project page's Prune; `--dry-run` shows what it would remove, and that is the most you run on your own.
