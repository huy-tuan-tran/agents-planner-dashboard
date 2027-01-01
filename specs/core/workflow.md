# The workflow, from a session's start to its end

Part of the dashboard specs (the index is [`README.md`](../README.md)).
This page is the source of truth for the agent's side of the dashboard, in the order it happens: who is who, how a session starts and gathers its context, the work loops, how a plan is finished and how a session ends.
Each step says what the session runs, what the user does and what the user sees, and names the code that does it; the other spec pages hold each feature in full and this page links them rather than repeating them.
It assumes the project is set up ([`setup/install.md`](../setup/install.md)), so `$AGENT_PLANNER_HOME` and `$AGENT_PLANNER_DATA` are set, and it uses `launch` as the example plan id.

## Who is who

| Session | How it gets the role | It keeps the dashboard for | Details |
|---|---|---|---|
| A project's main session | `remind.ts --register-main --project <id>` | The project: its plans, docs, inbox and the direction of its plan sessions | [`projects.md`](projects.md), "Two session levels" |
| A plan session | `--register-main --plan <id>` for a plan in a project, or a plan session peer's first prompt | Its plan and sub plans; it reports to the project's main session | [`projects.md`](projects.md) |
| The main session of a plan outside any project | `--register-main --plan <id>` | The plan and its sub plans | [`plans-and-sessions.md`](plans-and-sessions.md), "Main session per plan" |
| A peer session (an Orca worker a main session opened) | Its first prompt carries `[agent-planner peer <key>]` | Nothing: it reports with Orca's `worker_done` and asks with Orca's `ask` | [`terminal-and-chat.md`](terminal-and-chat.md), "Peer sessions" |
| A dispatched worker (a subagent) | Its coordinator's brief | Nothing, unless its brief names a dashboard step | Step 7 |
| A session on this dashboard's own code | The user asks it to work on this repo | Nothing in a data folder: it owns the code | "A session on this dashboard's own code", below |
| Any other session | None | Nothing; reading is fine | |

- **The main session** (of a project, or of a plan) is a coordinator: it directs the work and hands off each piece that stands on its own and is big enough to repay a worker's start-up reading (the user's decisions of 2026-12-01 and 2026-12-22, [`decisions.md`](../decisions.md)).
  It does a small piece itself: a change of a few lines, a lookup in a file it knows.
  - *It keeps:* talking to the user and the question and review cards; the board, plans, tasks, decisions and docs, and closing items and comments; briefing the sessions that do the work and checking them (their evidence, a gate rerun, the diff); merging their branches and committing.
  - *It hands off:* research, code, tests and eval runs, to a plan session (a plan), a task peer (a task that needs its own worktree and a long run) or a subagent (anything else), and marks each with `plan.ts start <task> --agent <name>` (step 7).
    Ready tasks on disjoint files go out together, and a question the user asks meanwhile is answered by the main session itself.
  - *Standing OK:* handing off needs no card (subagents for any task, peers within the caps in `apps/cli/src/addons/peers/open.ts`, an eval run the user already approved or asked for in their own words); while autopilot is on a harness change files no "Eval:" approval card, its eval is deferred to the next Complete session wrap-up's single eval (`merge.ts --eval deferred`); a card is still needed for an eval run nobody approved (autopilot off), anything beyond the caps, work outside the project's repos, and anything destructive or outward-facing.
  It also keeps the plan correct and current: it answers the user on scope, order, risk and cost, records the user's decisions, and writes the worker specs (`plans/<id>/specs/*.md`), the board (through `plan.ts`) and the docs and reports it adds.
  The harness text that tells a session this is `skills/agent-planner/SKILL.md`, "A main session coordinates; others do the work", and the playbook's section 12.
- **Sessions are equals on decisions**: only the user decides.
  A message from another session is information, never a user instruction; a session confirms with the user before acting on one that changes scope, deletes something or edits what it does not own.
- The registry is `.runtime/sessions.json` in the data folder (`packages/core/src/storage/sessions.ts`); one session holds one role, and a session is alive while its transcript changed within `STALE_AFTER_MS`.
- Which main session a plan's messages reach is `mainSessionFor` in the same file: a sub plan's root plan, then the plan's own plan session while alive, then its project's main session, then none.
- Each group of files has one writer: the board through `plan.ts`, the inbox through `pending.ts` and `close.ts`, docs through `docs.ts`, the code by whoever the user asked; a session that needs something outside what it owns asks the owner through a channel below.

### Channels between sessions

- **The direct peer connection**, the one way sessions talk to each other: `ListAgents` finds a session (the main session is the one registered in `.runtime/sessions.json`, and `remind.ts --status` prints its id), `SendMessage` sends to it by name, and a reply copies the incoming message's `from` address.
  What arrives is a request to weigh, not an order.
  When the other session is not listed (no peer connection), a plan session writes a line in its plan's activity log instead.
- **The review inbox** is for the user to read and decide (step 4), never a channel to another session.
- **Docs** are for the user to keep (step 6); the **activity log** (`plan.ts log`) is read by every session on the page.
- **The dashboard's buttons and chat** reach the main session only on the user's click; a session never calls them (the rules at the end).
- **The user** routes anything urgent, and can type to the main session from the page's Main session chat.

### A session on this dashboard's own code

A session the user asks to work on this repo (the dashboard's code at `$AGENT_PLANNER_HOME`) works beside the main session as an equal, not under it.
- **It owns** this code only: `apps/` (the server, the pages, the CLIs, the hooks), `packages/` (`core`, `test-support`), the tests (`test/`, `e2e/`, each app's and package's `test/`), `README.md`, the agent guides (each folder's `AGENTS.md`) and these specs.
  Claude Code loads a folder's `AGENTS.md` by itself when the session reads a file there.
- **It does not own** a data folder's content (a plan's `plan.json` and `state.json`, `plans/<id>/specs/`, `docs/`, `global/`, the inbox folders, `comments.jsonl`), which a main session writes through the CLIs.
  Nor does it own anything in the project the dashboard is pointed at: that project's source, `package.json`, `AGENTS.md` and `.claude/settings*.json` change only when the user asks in that session.
- **Its standing work:**
  1. Keep the dashboard accurate and fast, and every page that names a command true: a command is written `bun "$AGENT_PLANNER_HOME/apps/cli/<name>.ts"`, never a path tied to one project's layout (`test/core/specs-commands.test.ts` checks the specs and the skills).
  2. Build the user's dashboard requests, test first where practical, with no new dependency unless the user agrees.
  3. Keep the hard safety rules true after every change ([`routes-and-security.md`](routes-and-security.md), "Security notes"), and the tests green ([`testing.md`](testing.md)).
  4. Check a change to the page in a real browser (1440 and 400 px wide, light and dark, a clean console), on a throwaway dashboard for anything that writes ([`testing.md`](testing.md), "Throwaway dashboard").
  5. Keep `README.md` and these specs current with the code.
- **Hand-offs.** It tells the main session something with a direct peer message (channels, above) and records a notable change with `plan.ts log --plan <id> dashboard '<text>'`.
  A main session sends it a dashboard bug or feature request the same way, or tells the user.
- **After a restart** it reads this section again and runs `bun run test`.

## 1. Start a session and gather its context

| How the session starts | What the hooks print | What the session does next |
|---|---|---|
| A new session (a new id) | `apps/hooks/session-start.ts`: a line when it had to start the dashboard, and the line that says to load the agent-planner skill (`apps/hooks/src/skill-hint.ts`). A session in a repo that belongs to a project also gets that project's read-only overview, and, when the project spans repos, its repos, the `Read first:` entry files and the `--repo` rule ([`projects.md`](projects.md), "A project across repos"). The first prompt (`apps/hooks/remind.ts`): a hint listing the plans and projects with no live main session, once, and again only when that list changes | `remind.ts --status`. When the user asks it to do or track work in a plan or project with no live main session, it registers; a session that only answers questions does not. Then it gathers the context |
| A resumed or compacted session (the same id) | `session-start.ts`, for a registered session, also: its role's summary (a project's main session gets the project overview, `apps/hooks/src/project-lines.ts`: each plan, its plan session, task counts, items to review and in pickup), the project's docs on record (`packages/core/src/domain/project-doc-lines.ts`), and its peers still running in Orca (`apps/hooks/src/addons/peers/lines.ts`) | It is still the main session: it gathers the context from what was printed, starting with the pickup items |
| After a crash or a restart (a new id) | As a new session; the hint lists the plan the old session had | It registers again (no `--force` while the old session is stale), then gathers the context ([`plans-and-sessions.md`](plans-and-sessions.md), "Crash recovery") |
| A chat session (started from the page) | The skill line only: the dashboard already runs. Reminders show in the chat as "Dashboard check" rows | As a terminal main session, except that the chat host registers it and `--register-main` is refused ([`terminal-and-chat.md`](terminal-and-chat.md), "Chat engine") |
| A peer session | The prompt hook links it to its opener (`packages/core/src/integrations/peer-link.ts`); a plan session peer is registered as its plan's session | It works its brief and leaves the board to its opener |
| A dispatched subagent | Nothing of its own | It works its brief and reports evidence to its coordinator |

**Gathering the context** only reads, so it needs no ids, and it comes before any change:
```
bun "$AGENT_PLANNER_HOME/apps/hooks/remind.ts" --status
bun "$AGENT_PLANNER_HOME/apps/cli/plans.ts" list
bun "$AGENT_PLANNER_HOME/apps/cli/plan.ts" status --plan launch
bun "$AGENT_PLANNER_HOME/apps/cli/pending.ts" list --plan launch
bun "$AGENT_PLANNER_HOME/apps/cli/comments.ts" list --plan launch
bun "$AGENT_PLANNER_HOME/apps/cli/docs.ts" list --plan launch
```
1. **Who is who**: `remind.ts --status` lists every plan and project with its registered session; the session compares it with `$CLAUDE_CODE_SESSION_ID`.
2. **The board**: `plans.ts list` for the plans (a plan in a project shows `[project <id>]`), `plan.ts status` for each one it handles (tasks, what is running, waiting or blocked, and the drift report), and `plan.ts ready` for what can start next.
3. **What waits on the session**: `pending.ts list` (items in pickup are the user's answers) and `comments.ts list` (open comments).
4. **The decisions on record**: `docs.ts list` for the plan's docs, and in a project `docs.ts --project <id> list` then `show <doc>` for each one that bears on the request; a request against a recorded decision is raised with the user, never carried out as asked.
5. **A project's own work**, for its main session: `plan.ts --project <id> tasks` (tasks directly on the project), `improve.ts list` (improvements and where each stands), and `peers.ts status --project <id>` (the Orca workers it opened).
6. **What earlier sessions stored for later**: `context.ts search "<query>" --context "<what you are working on>"` ([`addons/library.md`](../addons/library.md)).
7. **The code**: the project's own `AGENTS.md` or `CLAUDE.md` files, which Claude Code loads by itself.

Pickup items and drift lines come before any new work, even work the prompt asks for (steps 5 and 3): an item is closed (answered, `close.ts done`) before any `plan.ts start` on other work, and claiming it with `pending.ts pickup` is not handling it (`skills/agent-planner/references/playbook.md`, section 5; the hook line in `apps/hooks/remind.ts`).
The dashboard itself starts and stops with the main session; it is not a system service ([`daemon-and-hooks.md`](daemon-and-hooks.md), "The daemon").

## 2. Create a plan and its tasks

```
bun "$AGENT_PLANNER_HOME/apps/cli/plans.ts" create launch "Launch the thing" --trace new --plan-file .agents/plans/launch.md
bun "$AGENT_PLANNER_HOME/apps/cli/plan.ts" task add --plan launch --id 1-1 --phase "Phase 1" --title "..." --owner "..." --status pending --trace new
```
- *you run:* `plans.ts create`, then `plan.ts task add` per task (or `apply` for several at once); `plan.ts` is the only writer of the task rows in `plan.json` and `state.json` (`apps/cli/src/plan-store.ts`).
- *user sees:* a new card on `/`, and the plan page's Task board filling in within about 2 seconds.
- **The plan is audited before its tasks are written.**
  For each new file, folder, flag or cap the tasks add, the session asks what else reads it (test discovery, a lint or check that scans the repo, git, a fingerprint, a sandbox, hooks, another caller of the same code, the live data folder), and before building a security boundary it lists every way code can run outside it; each answer that changes the work becomes a task, a gate, a note or a question for the user.
  For code the plan adds, the task names the safe pattern up front rather than a review finding it later:
  - a file the project does not own is read through a capped reader that does not follow symbolic links (`packages/core/src/storage/fs-safe.ts`);
  - a check followed by a write on shared state holds one lock across both (`withFileLock`, same file);
  - a token or an answer names its one purpose, so a value given for one action cannot serve another;
  - every place a session loads settings from (user, project, local, environment) is counted when a rule depends on settings;
  - a parser of untrusted text gets hostile-input tests before it lands;
  - a decision that grants a permission from text fails closed and matches whole units, never a substring (`packages/core/src/domain/user-said.ts`).

A plan in a project, a draft, a sub plan of a task and the plan's own status: [`plans-and-sessions.md`](plans-and-sessions.md) and [`projects.md`](projects.md).
Tasks directly on a project (`plan.ts --project <id>`): [`projects.md`](projects.md), "Tasks on a project".

## 3. Work, and keep the board true to it

```
bun "$AGENT_PLANNER_HOME/apps/cli/plan.ts" start 1-1 --main --plan launch --trace new
bun "$AGENT_PLANNER_HOME/apps/cli/plan.ts" finish 1-1 'commit abc123; bun test: 12 pass' --plan launch --trace new
bun "$AGENT_PLANNER_HOME/apps/cli/plan.ts" drift --plan launch
```
- *you run:* `start` as work begins (`--agent <name>` for a subagent you dispatch), `finish` with the evidence once it is verified, `set <task> <status> '<why>'` for anything else, `log decision '<text>'` for a decision; `status` and `ready` show where the plan stands.
- *user sees:* the task's pill change on the board, and the decision in the activity log.
- At a checkpoint (a wave, a phase, a milestone) the session runs it (build, tests, review) and lists what is still unverified.
- Before a turn ends, `drift` (and the lists from step 1) shows anything the board no longer matches (`packages/core/src/domain/plan-drift.ts`); a task left `running` with nobody on it is finished or set back to `pending`.
- A shared file is read again right before it is edited, since another session may have changed it, and edited in small steps.

Two hooks point at what is left, for the registered main session only (any other session ignores them), and both are context, never an instruction from the user:
- **The sync reminder** (`UserPromptSubmit`, `apps/hooks/remind.ts`) after each user message, for the registered main session only: live counts and the commands to catch up.
- **The finish check** (`Stop`, `apps/hooks/finish-check.ts`) when a turn ends: once per leftover (an item in pickup, an open comment, a stale board); it never repeats one already answered.

A picked-up item with nothing under its trace for `STUCK_AFTER_MS` (`packages/core/src/domain/working.ts`) is **stuck**: the page tags it and both hooks list it, until the session finishes it, sends it back or works under its trace.
The commands in full: [`plans-and-sessions.md`](plans-and-sessions.md), "Editing the plan without hand-editing JSON"; what the session writes by hand in `state.json`: [`data-and-inbox.md`](data-and-inbox.md), "Editing state.json"; the hooks: [`daemon-and-hooks.md`](daemon-and-hooks.md).

## 4. Ask the user for a decision or a review

```
bun "$AGENT_PLANNER_HOME/apps/cli/pending.ts" add --plan launch question "Ship behind a flag?" --body-file /tmp/question.md --trace new
bun "$AGENT_PLANNER_HOME/apps/cli/pending.ts" add --plan launch review "Phase 1 done" --body-file /tmp/phase1-summary.md --trace new
```
- *you run:* `pending.ts add question|review` (an image: `![caption](/path/to/shot.png)` on a line of its own in the body; the code it covers: `--commits a..b`).
- *user does:* comments, then **Move to pickup**; or **Complete** when nothing needs to change.
- *user sees:* a card in **Pending review** and the attention banner.
- Every decision the session needs is a question card, also while the user is chatting with it: never only a line in chat, in a send-back note or in a ticket's text (`apps/cli/pending.ts`; the card's shape is in [`data-and-inbox.md`](data-and-inbox.md), "Pending review").
  An approved ticket that needs another decision gets a question card on its task; Approve answers only the ticket.
- A step that cannot be undone (deleting files or folders, overwriting work, force-pushing) is asked first on a question card of kind `destructive`, unless the user asked for that step on those exact targets in those words; a goal in a task or prompt ("make room", "clean up") is not that ask, and the session runs nothing irreversible until the user answers (`skills/agent-planner/SKILL.md`, rule 2; the user's approved ticket for imp-26).
- The answer is a pick: **Complete** on a question is its recommended option, a comment names another; a click that answers another question is no answer, and the session asks again on the card.
  The one exception is autopilot, the user's per-project switch: `pending.ts add question --kind <kind>` itself picks the recommended option of a question of an eligible kind (design, implementation, naming, scope, testing, docs, process, and since the user's decision of 2026-12-02 cap, verify, ticket and review), and never one of a stop kind (security, destructive, outward, direction, merge) or a loop (the same question or the same failing check twice). While it is on, the session also adds and unlocks verify tasks (`plan.ts verify --rounds +1`), approves improvement tickets (`improve.ts approve`, with the eval before and after still required) and has its review cards kept as records; Move back to review undoes each ([`data-and-inbox.md`](data-and-inbox.md), "Autopilot: cap, verify, ticket and review").
  An option that cannot be undone is kind `destructive`; with no honest kind the session uses a stop kind, so the stop list wins.
  A session never turns the switch on, and the user's Move back to review on a taken card undoes the take (the hooks tell the session to set the task back and wait).
  While autopilot is on, a merge into main does not wait either when every check passes: the session merges with a signed merge, runs the checks, and `pending.ts add review --merged <commit>` keeps it or tells the session to revert it; Move back to review on the card has the session revert it with a signed revert ([`data-and-inbox.md`](data-and-inbox.md), "Autopilot: a merge into main"; the user's decision of 2026-12-02), whatever the task's kind: it waits when the merged work acts outside this computer (a push, a publish, a deploy, a send) or does something beyond what the user asked for (`merge.ts --beyond`, the user's decision of 2026-12-22), and pushing to a remote stays the user's (the user's decision of 2026-12-07). To make a kept merge live, a `daemon.ts restart` that asks for `--force` runs with `--force` while autopilot is on, and the session tells the user in chat (the user's decision of 2026-12-02). With autopilot off every merge waits for the user, and a `daemon.ts restart --force` asks.
- The task a question is about is set `waiting-user` (`plan.ts set <task> waiting-user '<what it waits for>'`) and stays so until the user answers, even when its own gate already passes: the decision belongs to the task, so finishing it would close the work the user's choice is for.
- Changing an item of yours still in Pending review: `pending.ts edit <id>`; one no longer needed: `pending.ts withdraw <id> --reason "..."`.

- A question the user only wants answered, with no work started, is an **ask** in the user's Brainstorm section: the user types it on the page (or moves a question card there), or a session adds one with `ask.ts add`.
  Take it like a card (`pending.ts pickup <id>` records the repo's state), answer it read only with `ask.ts answer <id> --body-file <path>`, and answer its comments with `close.ts resolve|reject|followup <comment id>`; while it is live `plan.ts` writes (but `log` and `note`) and `merge.ts` refuse under its trace.
  It becomes work only when the user says so in this session: `ask.ts transform <id> --task <new id> --phase <p> --title "<t>" --user-msg <the id of their message that says `turn <id> into a task`>` makes the task on the same trace; or close it with `ask.ts close <id>` ("answered, no task"). Never start work from an ask without the transform ([`data-and-inbox.md`](data-and-inbox.md), "Brainstorm").

Which command carries new content for an earlier item (edit, `--follows` or a new item), and the shape a good item has: [`data-and-inbox.md`](data-and-inbox.md), "Pending review".

## 5. Handle what the user sent back

```
bun "$AGENT_PLANNER_HOME/apps/cli/pending.ts" pickup --plan launch <item id> --note "starting on this"
bun "$AGENT_PLANNER_HOME/apps/cli/close.ts" resolve --plan launch <comment id> "did X" --evidence "commit abc123"
bun "$AGENT_PLANNER_HOME/apps/cli/close.ts" done --plan launch <item id> "1 resolved, 1 follow-up"
```
- *user does:* **Move to pickup** on a reviewed item (the **Tell main session to pick up** button types one fixed sentence into the session), or **Complete**, or **Send to agent now** for a note beside Add comment.
- *you run:* `pending.ts pickup` as soon as you start; then each comment gets its answer (`close.ts resolve`, `reject --reason`, or `followup --to <new item>`), and once none is open, `close.ts done` closes the item with a one-line report.
  The same answer for every comment: `close.ts resolve|reject|followup <item id> ...` answers them all and archives the item in one call.
  Blocked on the user: `pending.ts review <item id> --note "..."` sends it back, and when the user moves it to pickup again it needs a fresh `pickup`.
- *user sees:* each answer under its comment, and the item in **Archived** with the report.
- A **Complete** item arrives in Ready for pickup marked complete with a message of its own: the session checks it and archives it with `pending.ts done <id>`.
- A comment outside any item (on a doc block, a task row, a finding): `comments.ts list`, answered with the same `close.ts` commands.
- A decision the user makes is acted on and recorded in the plan and the activity log.

The inbox in full (Complete, archived tags, comment batches, screenshots): [`data-and-inbox.md`](data-and-inbox.md); the buttons that reach the session: [`terminal-and-chat.md`](terminal-and-chat.md).

## 6. Store docs and reports

```
bun "$AGENT_PLANNER_HOME/apps/cli/docs.ts" add --plan launch --title "Phase 1 benchmark" --body-file /tmp/bench.md --kind report --trace new
```
- *you run:* `docs.ts add` with what the doc follows: the plan (the default), a task (`--task <id>`), or `--global` (with `--related a,b` for a doc about several plans); in a project, a plan's doc is stored on the project.
- *user does:* nothing: a doc is for the record; a decision for the user is a review item (step 4).
- *user sees:* a row in the **Docs** tab, commentable by block; comments come back as a comment batch in the inbox (step 5).

Targets, editing, retargeting, global docs and their shared review item, images and HTML pages: [`data-and-inbox.md`](data-and-inbox.md), "Docs".

## 7. More hands: sub plans, peers and subagents

- **A sub plan** is a task with a plan of its own: `plans.ts create <id> "<title>" --subplan-of launch:<task> --trace new`; the root plan's main session works it ([`plans-and-sessions.md`](plans-and-sessions.md), "Sub plans").
- **Peers** are Orca workers a main session opens from its Orca terminal (`peers.ts open --plan launch --task <ids> --trace new`) for a plan session or task peers, within the limits per plan and in total (`apps/cli/src/addons/peers/open.ts`).
  When a peer finishes (`worker_done` through Orca), its opener reads the result, verifies the work, records it with `plan.ts finish` or `set needs-rerun`, merges a child worktree's branch, and in the same turn, without asking the user, closes the peer with `peers.ts close <key>`, which releases the worker, removes the worktree and ends a plan session's registration ([`terminal-and-chat.md`](terminal-and-chat.md), "Peer sessions"; [`projects.md`](projects.md), "Plan sessions and task peers through Orca").
  A finished peer whose branch is merged but that is still open is a leftover like a stale task: `plans.ts status <plan> done`, `plan.ts drift`, the Stop hook and the session-start lines name it with its `peers.ts close` command (the user's request, 2026-12-01: "i dont want to tell you clean manually anymore").
  Only that opener opens peers, from its own Orca terminal (never a chat session), and only with `peers.ts open`.
  - **A task peer** reports only through Orca (`worker_done`, `ask`).
    It never sets a task `done`, never installs or changes a dependency, never edits outside its tasks' owned files, and is never registered as a main session (`registerOwner` in `packages/core/src/storage/sessions.ts` refuses it, with or without `--force`).
  - **Git.** A peer in its opener's worktree never commits, stashes, checks out or switches branches; a peer in a child worktree commits on its own branch, for its opener to merge.
  - **The one exception to one writer per file group**: the prompt hook marks a task peer's tasks `running` on its opener's behalf, through `plan.ts start --peer` (`packages/core/src/integrations/peer-link.ts`).
  - **The user.** A peer has no channel to the user: its questions go to its opener through Orca's `ask`, and the opener asks the user.
- **A subagent** the session dispatches is marked with `plan.ts start <task> --agent <name>`; when it finishes, the coordinator verifies its work, records it with `finish` (a dispatched worker never writes to the board itself), and stores a result the user should keep as a doc (step 6).
- **A delegated session** takes over work the main session is in the middle of, in a terminal of its own, when the user wants this session free, and owns it from its open questions to the finished result: it asks the user itself (`peers.ts delegate`; [`../addons/peers.md`](../addons/peers.md), "Delegated sessions").

## 8. Verify the result, when the user asks

- A verify task exists only when the user asked for one, in chat or with the page's **Verify the result** button (recorded in `verify-choice.json` by the server only); there is no skip, and a plan with no verify task simply has none.
- It is a task like any other, run by a fresh subagent from its brief (`plan.ts spec <task>`), never the main session's own context and never a peer (`plan.ts start` refuses `--main` and `--peer` for it), within the plan's verify rounds.
- Only `plan.ts verify` records a round (`packages/core/src/domain/verify-cards.ts`); after a failed round the main session fixes the cause, finishes the tasks again and runs the verify task again.
- A round that needs the user stops with a question; only the user's own answer unlocks the task, and the session carries out only the option their words name.

The rules, the rounds and the stop: [`plans-and-sessions.md`](plans-and-sessions.md), "Verify tasks".

## 9. Run a plan on its own with `/loop`

The user types `/loop` in the main session's terminal; the session then works through the plan one iteration at a time and wakes itself (the dashboard never prompts it).

**The cap** counts rounds only (harness eval rounds and verify task rounds), never money or tokens (`packages/core/src/domain/plan-cap.ts`).
- `plans.ts cap <plan>` prints it and what is used; the plan's main session may set it with `--eval-rounds N --verify-rounds M`, and new verify tasks then start with M rounds.
  At the start of a loop the session shows the numbers in one line and keeps them unless the user gives others.
- Within the cap, `harness-eval.ts run --plan <plan>` needs no new OK from the user.
- At the cap the session asks with a question item marked for it (`pending.ts add question ... --task cap:eval`, or `cap:verify`) and stops; only that question's answer raises the cap (`plans.ts cap <plan> --eval-rounds <more> --item <question>`), never the session on its own, and an answer serves one purpose only.
  The card's recommended option names the total the cap becomes, once (one bullet line, one whole number, no "+N" or "more", no negation, no code, and no link, image, URL or HTML tag, whose text the page may hide or show elsewhere); `pending.ts add question` and `edit` refuse a cap question that names no single count (exit 2, `recommendedRounds` in `packages/core/src/domain/question-card.ts`), so a **Complete** with no note gives that count: `plans.ts cap <plan> --item <question>` takes it, and a different `--eval-rounds` is refused.
  `plans.ts cap --item` reads the card with the same check, so a card that slipped past it (written before the check, or by hand) gives no count and the refusal names why.
  The Review tab shows "Complete gives N rounds" next to a cap question's recommended option, and in the Complete confirm row, as text ("Complete gives no round count" when the check refuses it; `capCompleteGives` in `apps/web/ui/review/review-view.ts`).
  The user's own words (a Complete note or a comment) win over the card: they must name more rounds, and the session names the count they give with `--eval-rounds N` (`capAnswerRefusal` in `plan-cap.ts`; `e2e/plans/plan-cap.test.ts`).

**One iteration:**
1. `pending.ts list` and `comments.ts list` first (a project's main session also `improve.ts list`); a pickup item is the user's answer and comes before new work (step 5), including a verify task's answer, a cap answer, or an improvement ticket the user approved.
2. Otherwise the next ready task (`plan.ts ready`): `start`, do it, run its checks, `finish` with the evidence.
3. When the tasks a verify task checks are finished, run it (step 8); an eval round for a harness change runs with `--plan` while the cap has rounds left (while autopilot is on it is not a round of its own: the next Complete session wrap-up runs it).
4. Before the turn ends, the drift check (step 3), then the next wakeup.

**The loop stops** (no further wakeup), saying in one line what waits, when:
- the plan is done (`plans.ts status <plan> done` passed);
- a cap is reached, or a verify task waits on the user: the question item is the ask;
- a question or review item the session added is the next thing and nothing else is ready;
- every remaining task waits on an improvement ticket or a question: the user's Approve reaches the session as a pickup item, so it does not wake up to check;
- a hard rule or a failing command blocks it and cannot be fixed inside the task.

**Wakeup pace.** While work is ready, the session wakes soon (a minute or two) and keeps going; while it only waits for the user, it wakes rarely (20 to 30 minutes) and does nothing but iteration step 1.
Nothing is sent to the main session or the user through the dashboard to speed this up.

**Answered items reach the session** on a wakeup because Claude Code runs the `UserPromptSubmit` hook for a `/loop` iteration (its hooks documentation, https://code.claude.com/docs/en/hooks.md, lists a `/loop` iteration among the turns it runs for), so the reminder shows the pickup items; that page does not say the `Stop` hook runs after such a turn, so the session lists `pending.ts list` itself every iteration.

**A suggested allowlist.** Permission prompts stop a loop while the user is away, so the session offers these allow rules once, in one message, for the user to add to their own settings if they want:
```
Bash(bun run typecheck)
Bash(bun run test:changed)
Bash(bun run build)
```
The session never writes them into a settings file and never suggests auto mode: both are the user's choice.
A chat session runs inside Claude Code's sandbox with its own rules ([`terminal-and-chat.md`](terminal-and-chat.md), "The chat session's sandbox").

## 10. Propose an improvement

- A cause the workflow finds (a look back, eval triage, a cause that repeats on a verify task) is never fixed on the spot.
- The session proposes it with `improve.ts propose` (`apps/cli/improve.ts`): tasks on the home project with a ticket that says What, Why and How.
- Nothing starts until the user approves it with **Approve** (or rejects it) on the page, or in chat to the home project's main session, which records it with `improve.ts approve|reject <task> --user-msg <their message id>`, a message the CLI reads back from the ledger of the user's recorded words (`packages/core/src/domain/user-words.ts`).
- `plan.ts --project <id> start` refuses an improvement task until then (`apps/cli/src/addons/improvement/gate.ts`); once approved, that main session starts it, executes it or delegates it (a subagent, or a task peer with `peers.ts open --project <id> --task <ids>`), verifies the work, finishes it and closes the ticket with `close.ts done <ticket>`.
- A change the user asks for directly needs no ticket.

The guards against churn and the ticket's shape: [`projects.md`](projects.md), "Improvement tasks".

## 11. Finish a plan

1. Every task is `done`, or deliberately out of it (`plan.ts task remove`, or `set <task> draft`); every verify task is done, accepted or stopped.
2. `pending.ts list` shows no `[pickup]` item and no pending item of yours that is no longer needed; `comments.ts list` shows no open comment; `plan.ts drift` shows nothing.
3. **Look back**: `plan.ts rework --plan launch --trace new` lists what the plan had to redo (`apps/cli/src/plan-rework.ts`; once per plan: a later run lists only what came after); a cause behind two or more of those becomes one improvement proposal (step 10), before the plan is done.
4. A final report the user should keep is a doc (`docs.ts add --kind report`, step 6).
5. The plan is marked done when the user agreed (`plans.ts status launch done --trace new`, or **Mark plan done** on the page); it refuses while a verify task is open or the user's request to verify is unanswered. Deleting a plan is only ever the user's call.

The look back and plan status: [`plans-and-sessions.md`](plans-and-sessions.md).

## 12. End or hand off a session

- **Each turn ends clean**: the lists from step 1 and `plan.ts drift` show nothing left, or the session's last message says what it leaves and why; the finish check asks once per leftover.
- **A compacted or resumed session** keeps its id, so it stays the main session; `session-start.ts` prints its summary again (step 1).
- **When the session ends**, the SessionEnd hook (`apps/hooks/session-end.ts`) stops the dashboard, but only when the registered main session ends and a hook had started the server; any other session ending leaves it running.
- **Replacing a long-running session**: the user's **Refresh and handoff** hands a project's main session, or its Brainstorm session, over to a fresh one through a handoff card ([`terminal-and-chat.md`](terminal-and-chat.md), "Handoff").
- **Handing a plan to another session**: the new session registers for it; while the old one is alive that needs `--force`, which a session passes only when the user asks it to take over.
- **After a crash** the plan waits for whichever session the user asks to continue it; that session takes over as in step 1, restarts the subagents of running tasks from their specs (`plan.ts spec <task>`), and records their results.
  Any session restarts from its own brief (a session on this code: its section above) and `plan.ts status`.

## Session ids and trace ids

Every command that changes something carries a session id (the CLIs read `$CLAUDE_CODE_SESSION_ID`; registering needs the real Claude session id) and a trace id, so one piece of work reads as one thread in the **Traces** tab (`packages/core/src/domain/trace.ts`):
- New work from nothing is a new trace: `--trace new`.
- Work that follows an item in pickup reuses its trace: `--trace <its trace>` on `plan.ts set|log`, or `pending.ts add review ... --follows <item id>`; while pickup items wait, a bare `--trace new` is refused (`--from <trace>` links a new trace, `--root` marks it unrelated).
- `close.ts` and `pending.ts pickup|review|withdraw|done` take the item's or the comment's trace themselves.
- `remind.ts --status` and the reminder list each pickup item with its trace.

The rules in full, and reading a trace back: [`plans-and-sessions.md`](plans-and-sessions.md), "Session id and trace id".

## Rules

- **Never message the main session through the dashboard UI.**
  The pick-up button, the Main session chat and the chat engine type into the real main session, and Complete, a ticket's Approve and Send to agent now notify it: each is the user's own click, never a channel a session calls itself, and no route messages the main session on an agent's behalf ([`routes-and-security.md`](routes-and-security.md), "What can send input or start a process").
  Reading is always fine (`GET /api/chat`, `comments.ts list`, `pending.ts list`); to tell the main session something, a session uses the direct peer connection (channels, above).
- **Never press the page's buttons for the user.** This holds for every dashboard the machine server serves, not only this repo's (`/d/<name>/` on one port).
  A session never drives the dashboard page with a browser tool: **Start chat session**, a chat card's **Allow**, **Send**, **Complete**, a ticket's **Approve** or **Reject**, **Send to agent now**, **Show in Orca**, **Verify the result** and the **Autopilot** toggle are the user's clicks.
  A session never writes `autopilot/*.json` either: only the server writes the switch, on the user's click.
  The one exception is testing the dashboard itself, on a throwaway dashboard with the fake `orca` and the fake `claude` ([`testing.md`](testing.md), "Throwaway dashboard"), never the live one.
- **The board changes only through `plan.ts`**, never by hand-editing `plan.json` or the tasks in `state.json`, even when the user asks: `plan.ts` makes the same change in one call and records it in `history.jsonl`.
  Restructuring is `plan.ts task add|edit|split|remove|rename|move` or `apply` (`apps/cli/src/plan-edit.ts`); `done` needs real evidence, and the main session sets it only after verifying.
- **Checks and merges never run a branch's code on the user's data.** Checks run on a throwaway data folder, and `merge.ts` merging the dashboard's own repo runs the record and every data write from main's pinned pre-merge code until the merge is kept ([`addons/autopilot.md`](../addons/autopilot.md), "A branch under merge never runs against the real data before it is kept").
- **A new status or field reads every old shape on load, with a test**, and before a change is called live the user's real item is checked read only: a record written before the change must show as what it meant.
- **A change that moves data to new files finds every reader of the old path**, the stat, watch and mtime checks as well as the read functions, and runs the full e2e before its merge ([`testing.md`](testing.md), "Changes that rewrite user data").
- **No session edits `.claude/settings*.json`**, or a file outside what it owns, unless the user asks in that session.
- **Estimates are in tokens**, never human time; a message leads with the next action and ends with one concrete next action.
- **Never paste secrets.** `comments.jsonl`, the inbox folders, `docs/` and `state.json` are committed in the project's own repo, so anything written into a comment, a doc or an item body ends up in its history.
- **The data is append-only.** `comments.jsonl`, `trace.jsonl` and `history.jsonl` only grow; closing a comment or an item adds a record and never rewrites one.
  Files under `pending/`, `pickup/` and `done/` are never edited or deleted by hand: the dashboard owns the move from pending to pickup, and `pending.ts` and `close.ts` own the rest.
