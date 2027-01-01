# Plans, sessions and the CLIs

Part of the dashboard specs (the index is [`README.md`](../README.md)).

## Editing the plan without hand-editing JSON (`plan.ts`)

`plan.json`, `state.json`, the plan markdown, `history.jsonl` and the generated Plan view (`docs/plan-status.md`) are kept in step by one command; nothing needs a Python script. Every command that changes something needs `--trace <id|new>` (and a session id, see below), takes `--dry-run` (prints a line diff per file, writes nothing) and validates **before writing**: unknown `depends_on` ids, duplicate ids, dependency cycles, an empty title and a bad status all exit `2` with a clear message and leave every file unchanged.

```
bun "$AGENT_PLANNER_HOME/apps/cli/plan.ts" tasks --plan launch [--phase P] [--status S] [--owner O] [--id <id|glob>] [--json]   # read tasks without opening files
plan.ts show --plan launch <id|glob>                                                          # one task + who depends on it
plan.ts task add --plan launch --id 5-9 --phase "Phase 5" --title "..." --owner "..." [--depends 5-7,5-8] [--gate "..."]... [--path src/x]... [--spec file.md] [--status pending|ready|blocked|running|done|needs-rerun|waiting-user] [--note "..."] [--before|--after <id>]
plan.ts task edit --plan launch <id|glob> [--title ...] [--owner ...] [--phase ...] [--depends a,b] [--gate ...]... [--path ...]... [--spec ...] [--status ...] [--note ...]   # only the flags you give change; --gate/--path replace the list, an empty value clears it
plan.ts task split --plan launch <id> --into <file.json | inline JSON array>   # one task -> several (each sub-task takes the fields of task add, checked like an apply op): the first keeps the old id, every task that depended on it now depends on the LAST new one
plan.ts task remove --plan launch <id|glob> [--rewire-to <id>] [--yes]         # refused if another task depends on it, unless --rewire-to
plan.ts task rename --plan launch <old> <new>                                   # rewires every depends_on; history gets a rename record
plan.ts task move --plan launch <id> --before <id> | --after <id>               # display order in plan.json and the Task board
plan.ts apply --plan launch <file.json>                                         # { "ops": [ {"op":"add|edit|remove|rename|move|split", ...} ] }: each op takes only its own fields, each with the type plan.json holds (an unknown field or a wrong type is refused); validated as a whole, then applied all or nothing
plan.ts start --plan launch <id>... [--agent <name>] ['<note>']                # running + the subagent on it; again = refresh
plan.ts finish --plan launch <id>... '<evidence>'                               # done with evidence
plan.ts drift --plan launch                                                     # task board vs real work, with the fix commands (exit 1 if off)
plan.ts drift --project terrarium                                               # the project's own tasks and every plan in it (and their sub plans)
plan.ts set --plan launch <id|glob>... <status> '<evidence>'                   # done | running | needs-rerun | ready | blocked | pending | waiting-user
plan.ts note --plan launch '<kind>' '<text>'                                    # <kind> is iteration | decision | event | lesson (anything else exits 2): state.json log + verify log + a line in the plan's Progress Log (log takes the same kinds and skips the Progress Log)
plan.ts markers init --plan launch --phase "Phase 5" | markers sync             # phase tables generated from plan.json
```

- **Statuses** are the six existing values plus `waiting-user` (the Task board's "Waiting on you" pill) and `draft` (an idea that is not on the plan yet: shown under "Drafts", not counted in progress, never "ready"). Both map to themselves in `plan.json` and `state.json`.
- **Phase tables.** A table between `<!-- plan:phase:Phase 5 -->` and `<!-- /plan:phase -->` in the plan markdown is regenerated (`# | Task | Owner | Status`) from `plan.json` on every structural edit and every `set`, so it cannot drift. `markers init --phase "Phase 5"` wraps the table that follows that phase's heading; it only accepts a table whose columns are exactly `# | Task | Owner | Status` (other tables, for example one with an extra Output column, are refused rather than losing a column).
- **A task's spec** (`--spec`, or `spec` / `spec_file` in an apply op or a split's sub-task) is a file name inside the plan's `specs/` folder. A value with a path must be an existing `.md` file: it is copied to `specs/<task>.md` (relative paths from the current folder) and that name is stored; the output says so. Any other path is refused and nothing is written. `plan.ts spec <task>` reads the file only while it stays inside `specs/`, by name and by real path: a stored `spec_file` that climbs out (`../`), is absolute or is a symlink out is refused (`spec file <spec_file> is outside the plan's specs folder`, exit 1) and nothing is printed; so is a file inside `specs/` with a secret's name (`.env`, `keys/id_rsa`..., the list in `packages/core/src/domain/secret-names.ts`: `spec file <spec_file> has a secret file's name: it is not printed`).
- **Every change** appends to `history.jsonl`, adds a line to the plan's Progress Log, and records a `plan.edit` trace event.
- **A task's repo.** In a project that lists repos ([`projects.md`](projects.md), "A project across repos"), `task add|edit --repo <name>`, an apply op's `repo` and a `split` part's `repo` name the repo the task's code is in.
  An `add` with no flag takes the session's repo; `--repo ""` clears it; a part of a split task inherits the original's.
  A name the project does not list, a repo that is no longer a git checkout, a project with no repos and a wildcard task (it applies to several plans) are refused.
  `tasks`, `show` and `plan.ts list` print the repo when a task has one.

### Strict vs wildcard tasks, and glob selectors

- **Strict** (the default): the task belongs to this plan only; `depends_on` names ids of the same plan. A reference to another plan or to a wildcard task is only allowed written **qualified** (`beta:b-1`, `wildcard:smoke`) **and** with `--allow-cross-plan` on that command (own-plan qualification, `launch:5-1`, is always fine). Only the tasks an edit touches are re-checked, so an allowed reference does not need the flag again later.
- **Wildcard** (`task add --scope wildcard --id smoke --title ... [--applies-to launch,alpha | *]`): not bound to one plan (a recurring chore, a release, a smoke test). It is stored once in `plans/wildcard-tasks.json` next to the plan folders, applies to the listed plans (default `*`, every plan), and is shown in each applicable plan's **Plan view** in its own "Wildcard tasks" section and on its Task board as phase "Wildcard" (state.json rows `wildcard.<id>`). A wildcard task may depend on tasks of any plan with qualified references (`launch:5-9`); an unqualified id means another wildcard task. Dependency cycles through wildcard tasks are detected across plans. Refer to one with `wildcard:<id>` in `set`, `task edit`, `task remove`, `show`, `tasks --id`.
- **Globs** work wherever a task id is expected (`set`, `task edit`, `task remove`, `show`, `tasks --id`, and inside `--depends`): `*` and `?` only, matched against the **whole** id, case sensitive. A call prints the ids it matched, supports `--dry-run`, and **zero matches is an error (exit 2)** unless `--allow-empty`. `task remove` with a glob requires `--yes` (it prints the matched ids first; `--dry-run` previews without it). `--depends '5-7,5-8'` keeps working and `--depends '5-*'` expands at call time to the matching ids, which are what gets stored (the task itself is excluded).
- **Plan boundary:** an unqualified glob only ever sees this plan's tasks. `launch:5-*` (a plan), `wildcard:smoke-*` (wildcard tasks) and `*:smoke-*` (every plan and the wildcard tasks) are explicit; qualified selectors **read** across plans (`tasks`, `show`) but a change to another plan's tasks must be made with `--plan <that plan>`, and one selector may not mix this plan's tasks with wildcard tasks in a change. `task rename`, `move` and `split` take exact ids.
- A glob `set` is one atomic edit (recorded as `task.edit` records in the history) and updates the generated phase tables; a single exact id keeps the original per-task path, which also updates the older plan-table row formats.

## Verify tasks

A verify task is an ordinary task row on the board (`kind: 'verify'`; the CLI, the code and the `verify-cards` skill still call it a card) that checks the gates of the tasks it names plus its own.
It is optional: the main session adds one only when the user asks, in chat or with **Verify the result** in the plan bar (shown on an active root plan with no verify task and no pending request), or, while the user's autopilot switch is on for the plan's project, when the work needs one ([`data-and-inbox.md`](data-and-inbox.md), "Autopilot: cap, verify, ticket and review").
The click writes `plans/<id>/verify-choice.json` (`choice: "add"`) through `POST /api/plans/verify-choice`; the button then reads "Verification requested: the main session adds a verify task on its next turn" with **Undo**, which removes the file.
There is no skip: the route refuses any choice but `add` or `null` with 400, and an old file holding `skip` reads as no request.
The skill `skills/verify-cards/` tells an agent how; this section is the behaviour.

```
bun "$AGENT_PLANNER_HOME/apps/cli/plan.ts" task add --id v-1 --phase "Phase 2" --title "Verify checkout" --verify 2-1,2-2 --rounds 3 --gate '`bun test checkout`' --trace new --plan launch
bun "$AGENT_PLANNER_HOME/apps/cli/plan.ts" spec v-1 --plan launch
bun "$AGENT_PLANNER_HOME/apps/cli/plan.ts" start v-1 --agent verify-v-1 --trace new --plan launch
bun "$AGENT_PLANNER_HOME/apps/cli/plan.ts" verify v-1 --results "${TMPDIR:-/tmp}/v-1-results.json" --trace new --plan launch
bun "$AGENT_PLANNER_HOME/apps/cli/plan.ts" verify v-1 --rounds +1 --item <question> --trace <the item's trace> --plan launch
```

- **On the page.** There is no separate verify section: a verify task's row carries a short status such as "verify · round 1 of 3 · checking" (waiting for its tasks or ready, checking, waiting on you, passed, accepted, stopped).
  **Mark plan done** asks for confirmation while a card is still open.
  The card's task dialog shows one pill per gate of its last round (`g1 pass`, `g2 fail`, `g3 unsure`, the gate text as the pill's title), and a checked task's dialog says `verified by <card> round <n>`.
- **Gates.** The card's gate list is each checked task's gates in order, then the card's own, numbered `g1..gN`.
  A backticked command in a gate is run from the project root; a gate without one is judged by reading the files and the plan's docs.
  A card with no gates cannot start.
- **A round.**
  1. The card waits until every task it checks is done.
  2. `plan.ts spec <card>` prints the brief for a fresh subagent: the gates, the three verdicts (`pass`, `fail`, `unsure`) and the JSON to end with.
  3. `plan.ts start <card> --agent <name>` marks the card running and snapshots its gates, the checked tasks and a fingerprint of the code.
     In a project across repos the fingerprint covers every repo the plan's tasks name (a task with no repo counts as the home), each hashed the way a lone repo is (`codeFingerprint` in `apps/cli/src/verify-fingerprint.ts`), so a change in any of them invalidates the round.
     It refuses `--main` (never the main session's own context) and `--peer` (a peer's worktree is not the tree to check).
  4. The subagent checks without fixing.
     A command it may not run (the user's settings decide) ends its gate `unsure`.
  5. The main session saves the JSON outside the project (`$TMPDIR`: a file inside it would change the fingerprint) and records it with `verify <card> --results <file>`.
     It is refused when the gates or a checked task changed since `start`, or when a gate has no result or no evidence.
     A round whose code changed while it ran counts as `unsure` as a whole.
- **A verdict.** A pass makes the card `done`.
  Each task the card checks then gets `verified_by: "<card> round <n>"` in plan.json (`plan.ts show <task>` prints it); the field goes away as soon as the task leaves `done` (sent back, reopened).
  Every recorded round also adds one row to the plan's verify log (`verify-log.md`: time, card, round, verdict, failing and unsure gates); the page does not show it.
  A fail sends the failing tasks to `needs-rerun` with the failing gate and its first evidence line as their outcome; the main session fixes them, finishes them again and starts a new round.
  After round 1 the gates (the card's and its checked tasks') are locked: `task edit` refuses to change them until the user's answer reopens them.
- **The stop.** The card stops and asks the user, with one question item in Pending review and the card set `waiting-user`, at the round limit (`--rounds`; the default is the plan's cap, `plans.ts cap <plan> --verify-rounds M`, 3 unless set; at most 20), after two unsure rounds in a row, or when nothing changed since a failed round (same code fingerprint and same gates).
  A waiting card is not rerun.
- **The user's answer** reaches the main session as a pickup item.
  Only that answer reopens or closes the card, and the main session carries out only the option the user's own words name (their Complete note and their comments on the question, which only the server writes): none names the default, one more round; a mismatch is refused and the question can be sent back with `pending.ts review`.
  - `verify <card> --accept '<why>' --item <question>`: the card is done, and the tasks it sent back are done again.
  - `verify <card> --stop '<why>' --item <question>`: the card closes without a pass; the plan can finish.
  - `verify <card> --rounds +N --item <question>` (or `--rounds N` for a new limit): more rounds; the unchanged-code stop is skipped once.
  - `verify <card> --reset --item <question>`: round 1 again, the gates unlocked for editing.
  - **While autopilot is on**, `verify <card> --rounds +1 --item <question>` with the question still in Pending review lets autopilot take it (`autopilotVerifyDecision`, `apps/cli/plan.ts` `autopilotUnlock`): the question is archived as taken by autopilot and read as answered with the default, one more round. A loop waits (a stop because nothing changed or two rounds stayed unsure, a gate failing in both of the last two rounds, the same failing gates as an earlier unlock), and the CLI exits 1 with the reason. Move back to review on the question locks the card again: the next `start` puts it back to `waiting-user` on that question and refuses (`relockIfReopened`).
- **Refusals.** `set`, `finish`, `task edit --status` and `apply` refuse a card (exit 2); its status changes only through `start` and `verify`.
  `plans.ts status <plan> done` refuses (exit 1) while a card is open (any state but passed, accepted or stopped), and while the user asked to verify the result and the plan has no verify task.
  The user's own **Mark plan done** click asks for confirmation instead.
- **The hooks** print one line per card state: "VERIFICATION FAILED", "waiting on the user" and "the user asked to verify the result" (`daemon-and-hooks.md`).
- Every change is a `plan.verify.*` trace event and a history line; the user's words go into the card's evidence.

## The look back (plan.ts rework)

`plan.ts rework --plan <plan>` is the look back before a plan is done: it lists what the plan had to redo, read from its record (tasks sent back, verify rounds that did not pass, review items that needed a follow-up or were withdrawn, the user's comments on review items).
With a session and `--trace` it appends a `plan.rework` history line; a later run says "already looked back at <time>; listing only what came after (--all for everything)" and lists only history, comments and items after that line, so the look back happens once per plan.

The reading of the record (`reworkOf`, `reworkLines`) lives in `packages/core/src/domain/plan-rework.ts` (`apps/cli/src/plan-rework.ts` re-exports it), so the Session summary's Lessons learned section reads the same incidents ([`../addons/autopilot.md`](../addons/autopilot.md), "The summary card and a reopened choice"). A session that fixes a bug or a failed check logs its cause with `plan.ts log lesson '<what went wrong> | <root cause> | <fix> | origin: work|repo-harness|dashboard-harness'` ([`data-and-inbox.md`](data-and-inbox.md), "Editing state.json"); the look back and the summary then show the cause, not "not recorded".
`--all` lists everything; without `--trace` the report is the same, nothing is recorded, and the report says so.
When a failed command gate sent a task back and the evidence the task was finished with never names that gate's command, `rework` adds one line after the lists naming those tasks and their gate commands as a likely shared cause (`1-2 and 1-3 were finished without their gate command in the evidence (bun test src/tax.test.ts, bun test src/totals.test.ts): a likely shared cause`).
Its closing line sends a cause that repeated to `improve.ts propose`: the user approves the ticket, then it is a task on the project (`projects.md`, "Improvement tasks").

## Session id and trace id (debugging the workflow)

Every dashboard command that **changes** something must say who ran it and which workflow it belongs to, so a whole sequence (pending review -> pickup -> done -> plan update) can be followed afterwards.

- **Session id**: the Claude session that ran the command. The CLIs read `$CLAUDE_CODE_SESSION_ID` (set in every Claude session's shell) or take `--session <id>`. No session id, no command: it exits `2` with the fix.
- **Trace id** (`tr_...`): one per workflow. The rules:
  1. **A review created from nothing = a new trace**: `pending.ts add ... --trace new` (an unknown trace id is refused). **While items sit in `pickup/` (picked up or not) a bare `--trace new` is refused**, so a follow-up is not rebuilt from scratch: a review that follows up that work **continues its trace** (`--trace <the pickup item's trace>`; the new item shares the trace, so one trace shows pickup, the work and the new review), and a separate trace needs an explicit `--trace new --from <trace>` (new trace linked to that work) or `--trace new --root` (unrelated). Only the trace of an item currently in pickup can be continued this way. The easiest form is `pending.ts add ... --follows <item id>`: it continues that item's trace **and** links the two items (shown on both detail pages).
  2. **Follow-up work on a pickup item = reuse that item's trace**: `--trace <its trace>` on every `plan.ts set|log` for that work. While pickup items with a trace are waiting, `plan.ts ... --trace new` is refused and lists the traces to reuse; `--unrelated` allows a new trace for work that has nothing to do with them.
  3. `pending.ts pickup|review|withdraw|done` and `close.ts` inherit the trace of the item or comment, so they need no flag (a `--trace` that contradicts it is refused). A `--trace new` there is taken as the item's own trace, with one note on stderr. `plan.ts` keeps its own rule: while pickup items wait, `--trace new` is refused unless `--unrelated`.

| Command | Session | Trace |
|---|---|---|
| `pending.ts add ...` | required | `--trace new` (then `--from <trace>` or `--root` while pickup items wait) or `--trace <a pickup item's trace>` to follow up; stored in the item |
| `pending.ts done <id>` / `close.ts done <id>` | required | inherited from the item (`--trace` optional, must match); refuses while a comment is open |
| `close.ts resolve|reject|followup <comment id>... / <item id>` | required | inherited from the comment / item; one without a trace needs `--trace <id\|new>` |
| `handoff.ts write|fail|take|done <card>` | required | inherited from the card; `show` needs none ([`data-and-inbox.md`](data-and-inbox.md), "Handoff cards") |
| `plan.ts set ...` / `plan.ts log ...` | required | `--trace <id\|new>` required (reuse the pickup item's trace; `new` only when none waits or `--unrelated`); also written to `history.jsonl` and the `state.json` log entry |
| `plans.ts create ...` | required | `--trace <id\|new>` required |
| `list`, `status`, `ready`, `spec` | none | none |

The user's own actions in the browser are traced too, with no input from you: a comment on an inbox item continues that item's trace, any other comment starts a new trace (stored in the comment record), and moving an item to pickup or back is an event in the item's trace.

**Where it is recorded.** `plans/<id>/trace.jsonl` (append-only, 2 MB cap) holds one event per action: `{at, trace, plan, actor: "agent"|"user", session, action, target, detail}`. Actions: `item.add`, `item.pickup`, `item.review`, `item.done`, `comment.add`, `comment.resolve`, `plan.set`, `plan.log`, `comment.reject`, `item.supersede`, `item.resolve`, `item.reject`, `comment.followup`, `plan.create`, `plan.status`, `plan.delete`, `session.start`, `session.stop`, `doc.add`, `doc.edit`, `doc.retarget`, `doc.remove`, `doc.restore`, `doc.migrate`, `pickup.nudge`, `chat.send`, `chat.key`, and the chat engine's `chat.start`, `chat.resume`, `chat.stop`, `chat.crash`, `chat.takeover`, `chat.prompt.allow`, `chat.prompt.allow-session`, `chat.prompt.deny`, `chat.prompt.answer`, `chat.prompt.plan-approve`, `chat.control.mode`, `chat.control.model`, `chat.control.interrupt`, `chat.command`, `chat.attach` (all under trace `tr_chat`, each carrying the chat session id) and `visual.add`. Tracing never makes a command fail: a write error to `trace.jsonl` is ignored.

**Library actions.** The context library belongs to no plan, so `context.ts` writes its events (`plan: null`, target `library:<item id>`) to `<data folder>/global/trace.jsonl`: `library.add`, `library.edit`, `library.refresh`, `library.supersede`, `library.unsupersede`, `library.remove`, `library.restore`, `library.feedback`, `library.verify` (the trigger, the result and the cost of one verified search), `library.process` (one worker run on an item, with its cost), `library.eval`, `library.session.register`, `library.session.release`, `library.session.start` and `library.session.stop` (target `library:session`: the library session taking or giving back its role, or the dashboard starting or ending it), and `library.ask` (target `library:<ask id>`: one request typed into the library session).

**Dashboard debug tag.** Every inbox item records the session and trace that created it (`session:` and `trace:` in its front matter). Hover an item's date in its list row to read them, or open its detail page: the session is in its facts line and the trace chip there (and on comment cards) jumps to the Traces tab. `pending.ts list` prints both too. Items created before this existed show `session unknown`.

**Traces tab.** An expandable tree, laid out like a file explorer: each trace is a folder (chevron, trace id, event count, last activity, actors) holding its events as files in time order (time, actor `agent <session>` or `you (browser)`, action, target, detail), and a trace that follows up another (`--from`) is a sub-folder of it. Click a folder or use the keyboard (ARIA tree: arrows move, Right/Left open or close, Enter toggles, Home/End); **Expand all** / **Collapse all** open or close everything, and the open folders are remembered per browser (first visit: the newest trace is open). The filter matches trace id, session id, action, target or detail and opens the whole branch around each match (ancestors and follow-ups). A complete happy path reads `item.add` (agent) -> `comment.add` (you) -> `item.pickup` (you) -> `item.done` (agent) -> `comment.resolve` (agent), all under one trace; a gap tells you where a workflow stalled (for example an item stuck after `item.pickup` with no `item.done`).

**Hooks.** The sync reminder shows the main session its own session id and the tracing rules, and lists every pickup item with its trace (`<id> [trace tr_...]: <title>`) so the session reuses it; the finish check names the trace of each leftover item and comment.

## Multiple plans

The dashboard tracks zero or more plans, and **every plan lives in its own folder**, `plans/<id>/`, inside the project's data folder (`AGENT_PLANNER_DATA`, see `packages/core/src/storage/locations.ts`):

```
plans/<id>/
  plan-meta.json    title, status (active|draft|done), project (optional: the project the plan is in, see projects.md), planFile (<project>/.agents/plans/<name>.md), historyFile, verifyLogFile
  plan.json         task manifest (optional; plan.ts)
  state.json        task board, findings, log, headline
  docs/             docs: decision docs, reports and explainers that follow the plan or one of its tasks (a sub plan's are stored here too)
  pending/ pickup/ done/   the review inbox
  comments.jsonl    comments (docs, tasks, findings, inbox items, the plan document)
  specs/            worker specs for this plan (optional)
  dashboard.db      SQLite index of the inbox
```

Shared (not per plan): this code and `.runtime/sessions.json` (plan -> plan session, project -> main session).

Docs and review items that belong to no single plan live next to `plans/`, in `<data folder>/global/` (laid out like a plan's folder: `docs/`, `pending/`, `pickup/`, `done/`, `comments.jsonl`, `trace.jsonl`, `dashboard.db`).
The folder appears when the first global doc is added (`docs.ts add --global`), and every CLI that works on a plan folder takes `--global` in place of `--plan <id>` to work on it (`docs.ts`, `pending.ts`, `close.ts`, `comments.ts`).
See "Docs (the Docs tab, and Global docs)" in [`data-and-inbox.md`](data-and-inbox.md).

**There is no built-in or default plan.** A plan is created only by an agent session:

```
bun "$AGENT_PLANNER_HOME/apps/cli/plans.ts" list
plans.ts create <id> "<title>" --trace new [--draft] [--plan-file .agents/plans/<name>.md]
plans.ts status <id> draft|active|done --trace new
plans.ts delete <id> --yes --trace new   # MOVES the plan to plans/_deleted/<id>-<timestamp>/ (erases nothing)
plans.ts deleted                         # what is in plans/_deleted/
plans.ts restore <folder name>           # move a deleted plan back
```

An optional `AGENT_PLANNER_PLAN` (or `DASHBOARD_PLAN`) env var only saves typing `--plan <id>` on every command; it is never required and nothing is "the" plan by default. A new folder appears in a running dashboard within about 2 s.

### The page map: plan list and plan pages

On the machine server every URL below sits under the dashboard's prefix (`/d/<name>/plan/<id>`; [`overview.md`](overview.md), "Run it"); a server of one data folder serves them unprefixed. An unprefixed page URL on the machine server (an old `/plan/<id>` bookmark) answers `404` and names the prefix (decision D11).

| URL | Page |
|---|---|
| `/` | **Plans**: every plan as a card (title, tasks done / total, what needs you, main session state), split into **Active** and **Drafts** and a collapsed **Done** section |
| `/plan/<id>` | one plan: Task board, header, tabs, Live activity, Main session chat (everything the dashboard shows, for that plan) |
| `/?plan=<id>`, `/index.html` | redirect to `/plan/<id>` and `/` (old bookmarks keep working) |

A plan page has a "← All plans" link; pills under the header link to other plans that have items to review or open comments. An unknown id shows "This plan does not exist". Deep links (`/plan/<id>#review/<item>`, `#docs/<name>`, `#docs/global:<name>`; the old `#reports/<id>` still opens the doc) work as described above. The list page also shows the **Global docs** (each opens inside a plan it relates to). It has no "New plan" form and there is no `POST /api/plans`: a plan is created only from an agent session with `plans.ts create`.

### Plan status, drafts, draft tasks, and deleting a plan

- **Draft plan**: `status: draft` in `plan-meta.json`. It is listed under Drafts, wears a "Draft plan" chip, and is otherwise a normal plan (it can have a session, tasks, reviews). **Activate plan** / **Make draft** / **Mark plan done** in the plan header switch it. CLI: `plans.ts create <id> "<title>" --draft --trace new` and `plans.ts status <id> draft|active|done --trace new`.
- **Done plan**: `status: done` (**Mark plan done** in the plan header, **Reopen plan** to go back to active; `plans.ts status <id> done`). A finished plan wears a "Done plan" chip and is listed under the collapsed **Done** section of `/`; it stays fully readable. `plans.ts status <id> done` then lists each peer of the plan still open (a plan session or task peers, [`terminal-and-chat.md`](terminal-and-chat.md), "Peer sessions") with what to run in the same turn: its `peers.ts close <key>` once its branch is merged, "merge it, then close it" while it is not, and for a peer in the opener's worktree that Orca releases it after `worker_done` (`doneLine` in `packages/core/src/domain/peer-close.ts`).
- **A done plan has no plan session.** `plans.ts status <id> done` ends the plan's registration in `.runtime/sessions.json` (`withoutPlanRegistration` in `packages/core/src/storage/sessions.ts`, the same write a closed plan session peer makes), so the plan goes back to its project's main session, or to none outside a project. An entry that still holds peers is kept, peers and all: dropping it would forget workers that may still run, and its main session closes them with `peers.ts close` (above), and closing the last one ends the done plan's registration with it (the close path in `apps/cli/peers.ts`). A done plan whose registered session is not alive (stale, unknown, or a stopped chat host) reads as having no plan session wherever the session that handles it is resolved (`endedPlanSession`, used by `mainSessionFor`), so a plan marked done before its registration ended stops being handled by a dead session; a live session keeps it until it ends. Tests: `packages/core/test/projects/project-sessions.test.ts` ("a done plan's registration ends"), `e2e/plans/plan-done-session.test.ts`, `e2e/peers/peers-cli.test.ts` ("close a finished peer").
- **Changes on disk show up by themselves.** A status or title changed outside the page (`plans.ts status`, or `plan.ts` closing a sub plan when its task finishes) reaches the plans page and the plan page within one poll (2 seconds), with no server restart.
- **Delete a plan (a move, never an erase).** At the bottom of a plan page a **Danger zone** opens to show what would move (archived and live items, comments, size) and what blocks it, and asks you to **type the plan id**; then **Delete plan (move to _deleted)** moves `plans/<id>/` to `plans/_deleted/<id>-<timestamp>/`, removes its main-session registration and returns you to the list. Any other page still open on that plan says "This plan does not exist" and stops reconnecting. It is **refused** while the plan's main session is alive (stop it first), while items are in pickup, while comments are open (it lists them), or while a peer of the plan still counts (a launch, or tasks not done). The same registry write drops the plan's peers that no longer count and the early links that name them, wherever their owner is (a project's peers too). `plans.ts delete <id> --yes` does the same with the same refusals; `plans.ts deleted` lists the moved folders and `plans.ts restore <folder name>` moves one back (its id must be free). Emptying `_deleted/` is manual. Trace event `plan.delete`.
- **Draft task**: a task with status `draft` ("an idea, not on the plan yet"). **Tasks are never created from the page: the main session creates and changes them with the CLI**, e.g. `plan.ts task add --id d-1 --phase "Phase 2" --title "..." --owner main --status draft --trace new`, and promotes one with `plan.ts task edit <id> --status pending --trace new` (or removes it with `plan.ts task remove <id> --yes`). The Task board lists drafts read-only under **Drafts** (click one to open its detail dialog); they do not count in progress and are never "ready" (`plan.ts ready`).
- **Attach a Claude session**, three ways, all end in the same registration (`.runtime/sessions.json`):
  1. **Start Claude session** (button next to the main-session chip): the dashboard starts `claude` in a tmux session it owns, `dashboard-<plan>` (what `session.ts start` does), registers it as the plan's main session and gives it a fixed first prompt naming the plan and pointing at [`workflow.md`](workflow.md) (`sessionPrompt` in `apps/server/src/routes/terminal.ts`). **Resume** (shown when a session is registered but quiet) continues that conversation; **Stop session** (shown while a dashboard-owned session is alive) kills the tmux session and keeps the registration. Needs tmux; `DASHBOARD_SESSION_START=off` removes the buttons' routes.
  2. A session you already run: the chip shows `bun "$AGENT_PLANNER_HOME/apps/hooks/remind.ts" --register-main --plan <id>` with a Copy button.
  3. `session.ts start --plan <id>` from a terminal (attach with `session.ts attach`).

Every CLI takes `--plan <id>`: `pending.ts`, `comments.ts`, `close.ts`, `reports.ts` (the old name of `docs.ts ... --kind report`), `docs.ts`, `plan.ts`, and the hook below (or the optional `AGENT_PLANNER_PLAN` default). Plan ids match `^[a-z0-9][a-z0-9-]{1,39}$`, are never used as paths, and the server returns `404` for an unknown plan (`/api/state`, `/events`, `/ws`) or `400` on a POST.
Live activity is shared across plans (file changes are project-wide, across every repo the projects list, each tagged with its repo); semantic entries carry the plan id.

## Sub plans (a task with a plan of its own)

A big task can have a **sub plan**: a whole plan hanging off one task of another plan, so the parent task stays one row while the work behind it has its own tasks, review items and board. **One level only**: a root plan can have sub plans, a sub plan cannot have any (so a task inside a sub plan never gets one), and a plan that has sub plans cannot become one. One sub plan per task.

```
plans.ts create <id> "<title>" --subplan-of <parent plan>:<task id> --trace new     # creates it, already linked
plans.ts subplan <id> --of <parent plan>:<task id> --trace new                       # link a plan that exists (it must have no main session)
plans.ts subplan <id> --unlink --trace new                                           # a plan of its own again
```

- **The link lives in one place**: the sub plan's `plan-meta.json` (`kind: "subplan"`, `parent`, `parentTask`). The parent's `plan.json` holds no copy, so they cannot disagree; the page and `plan.ts` read the link from the sub plans. `plans.ts list` tags it (`[sub plan of tera:5-3]`).
- **Statuses are separate.** The task and the sub plan each keep their own status and main sets each on its own: `plan.ts` for the task, `plans.ts status <sub> draft|active|done` for the sub plan. The task row shows a **sub plan 4/9** chip that opens the sub plan (also a "Sub plan" block in the task dialog); the sub plan page has a link back to the parent task; the plans page lists a sub plan under its parent.
- **Finishing the task with an unfinished sub plan** needs a choice, on every path that sets a task `done` (`finish`, `set`, `task edit --status`, `apply`); without one the command exits 2 and changes nothing:
  - `--close-subplan`: the sub plan ends with the task (status `done`, `closedBy` = the task); its tasks are left as they were, so the page reads "sub plan closed 4/9".
  - `--keep-subplan`: the task is done and the sub plan stays open on purpose (`keptBy`; drift does not nag about it).
  A sub plan that is already finished (every task done) needs no choice.
- **Only the root plan has a main session.** A sub plan has none of its own: the root's main session works it, `--register-main` and `session.ts start` on a sub plan are refused (they name the root), and the Main session panel, chat, Complete and Send to agent now of a sub plan page reach the root's session. The reminder and Stop hooks of that session also list the sub plans' items in pickup, open comments and drift, each named by its plan; a sub plan with nothing to do adds nothing. Messages typed into the main session for a sub plan's item carry `--plan <sub plan>` (the session's own default is the root).
- **Who works a task** (any plan): `plan.ts start <id> --agent <subagent> | --peer <session id> | --main`. A subagent is watched through the main session's `subagents/` folder, a peer session through its own transcript, and `--main` (the main session itself) has no one who can go quiet. The row says `agent x`, `peer ab12cd34` or `main session`. A task put back to `pending` loses that link. In a sub plan only an explicit `--agent` ties a subagent to a task (task ids repeat from plan to plan, so the "first word of the description" guess is off there).
- **Guards.** A task that has a sub plan cannot be removed (unlink first); renaming it moves the link. A plan that has sub plans cannot be deleted (delete or unlink them first); a sub plan can be deleted alone.
- **Drift** adds two findings: the sub plan is finished (every task done, or set to done) while the task is not (`finish` the task), and the task is done while its sub plan is still active and was not kept (`plans.ts status <sub> done`, or `--keep-subplan`). A running task with a sub plan is not reported stale: its work is checked inside the sub plan.

## Projects in the registry and the trace

- `plan-meta.json` carries an optional `project: <id>`; only `projects.ts` writes it, and a sub plan never has one. See [`projects.md`](projects.md).
- `.runtime/sessions.json` has `plans` (root plan id -> its plan session), `projects` (project id -> the project's main session) and `workers`. A plan session's entry also records the `project` its plan was in. One session holds one role: it is in `plans` or in `projects`, once.
- **Who handles a plan** is `mainSessionFor(plan)`, in this order: the sub plan's root plan; the plan's own plan session while alive; the plan's project's main session; the plan's own session even when stale; none.
- The `project.*` trace actions are `project.create`, `project.add`, `project.move`, `project.remove`, `project.status`, `project.delete` and `project.restore`. They go in the project's `trace.jsonl`; `add`, `move` and `remove` also go in the plan's own, and `move` also in the project the plan left.

## Peers in the registry and the trace

- **Owner-keyed fields.** `orcaRun?` (the Orca Run id), `peers` (peer key -> entry) and `peerLinks` (a session's link that arrived before its peer's receipt) belong to the entry of the main session that opened them: `projects[<id>]` for a project's main session, `plans[<id>]` for a plan's session. A peer entry (`PeerEntry`, `packages/core/src/types/sessions.ts`) holds its `owner`, `role` (`task-peer` or `plan-session`), the root `plan`, the `taskPlan` and `tasks`, Orca's `dispatchIds` and `orcaTask`, `worktree` (`current` or the child's name), `mode` (`terminal` or `chat`), `openedBy`, `trace`, `state` (`launching`, `opened` or `unknown`), `requestId` or `launchFailed` for a retry, and the linked `sessionIds`, `terminal`, `pane` and `transcriptPaths`. Every registry writer keeps these fields, and a takeover keeps `orcaRun`.
- **A peer is never registered as a main session** by `remind.ts --register-main`, `--force` included. A plan session peer becomes its plan's session only through the prompt hook's first link.
- **Trace actions** `peer.open` (an open or a retry), `peer.link` (the first prompt links the peer, and a task peer's tasks are marked running with the opener as actor), `peer.close` (its opener closed it), `peer.drop` (Orca closed it) and `peer.forget`.
- **A finished peer still open is drift.** A peer of the plan in a child worktree whose work is finished (its plan's tasks, or its own, all done) and whose branch is merged into the checkout's branch, but that is still recorded, is a `peer-finished` drift finding with its `peers.ts close <key>` fix (`peerFindings` in `packages/core/src/domain/plan-drift.ts`, read with `openPeers` in `peer-close.ts`: git's worktree list and `merge-base --is-ancestor`, no Orca call). A peer whose worktree is already gone counts as merged.
- **A recorded worktree whose owner task is done is drift** (`worktreeDriftLines`, `packages/core/src/domain/worktree-line.ts`): `plan.ts drift` names the count with `worktree.ts sweep --trace new` as the fix. A task that ends (`plan.ts finish`, `set <task> done`, `task remove`) tears down the worktrees its workers held ([`../setup/worktrees.md`](../setup/worktrees.md), "Worktree lifecycle"); the board has no `cancelled` status, so removing the task is the cancel.
- **A `waiting-user` task no live card backs is drift** (kind `waiting-no-card`; `findUnbackedWaiting` in `packages/core/src/domain/waiting-cards.ts`, the one check `plan.ts drift`, the reminder and Stop hooks and the hint `pending.ts` and `close.ts` print all use; the cards are read by `liveCardsOf` in `storage/live-cards.ts`, with no side effect). A user can only answer a live card, so a task that waits on the user needs a card in Pending review or in pickup (an ask counts) that **backs** it: the card's `task:` names the task (as `<task>` or `<plan>:<task>`), the card is a ticket whose `improves` lists it, the task is a verify task whose `verify.question` is the card, or the task's own note (`outcome`, `evidence` or the board `note`) names the card's id. A task owned by the user is left alone, as for the other rules. The finding names the task and prints the fixes: `plan.ts finish <task> '<evidence>'` or `set <task> pending '<why>'` when the wait is over, `pending.ts add question ... --task <task>` when it still waits. A task or card of an older shape (no note, no `task:`, no `improves`) reads as "names nothing" and never fails the check. `plan.ts drift` exits 1 while one exists.
- **`plan.ts drift --project <id>`** covers the project's own tasks (`projects/<id>/plan.json`, backed by the project's own cards; a project has no subagents or sub plans, so only the waiting rule applies) and then every plan of the project and its sub plans (`loadProjectDrift`), each line marked `project <id>:` or `plan <id>:`; the fix commands carry the right `--project` or `--plan`. It writes nothing and exits 1 on any finding. The project's main session's reminder and Stop hooks run the waiting rule on the project's own tasks (`loadProjectOwnDrift`) and each plan's full drift as before.
- **A card that closes while its task still waits names it.** `pending.ts done|answered|withdraw`, `close.ts done` and an ask's end (`ask.ts delete|close`, `pending.ts withdraw` of an ask) print, for each task still `waiting-user` on the closed card (by `task:`, by a note that names its id, by `improves`, or set waiting under the card's trace) that no other live card backs, `task <id> is still waiting-user on this item: move it with plan.ts finish <id> '<evidence>' --trace <t>   # or: plan.ts set <id> pending '<why>' --trace <t>` (`waitingTaskLine` in `apps/cli/src/task-link.ts`). Nothing moves by itself; the drift line above keeps listing the task in the hooks until it moves or a card backs it again.
- **A linked worktree uses the main checkout's data folder:** `dataDir()` reads the environment, then the child pointer, then the main checkout, then walks up (see "Child worktrees" in [`terminal-and-chat.md`](terminal-and-chat.md)).

## Main session per plan (Claude session id)

One main session per plan, tied to the **Claude session id**: `.runtime/sessions.json` maps plan id -> session id. The header shows the plan's main session as a chip: `alive`, `no activity since HH:MM` (stale) or `No main session registered`, with the command to register when it is not alive.
Liveness is a read-only stat of the session's transcript file (`~/.claude/projects/*/<session id>.jsonl`), which Claude Code keeps appending to; 15 minutes without a change is stale, unless the session waits for the user: a terminal session that still names a terminal and whose `claude` still holds its id (a live `~/.claude/sessions/<pid>.json` naming it, with the id on the process's command line: `terminalHoldsSession` in `packages/core/src/storage/session-holders.ts`) stays `alive` however long it is idle, so the chat and the notices still reach it.
Tests: `packages/core/test/plans/plans.test.ts` ("idle terminal session"), `e2e/main-session/transports.test.ts` ("an idle session").
**A terminal another session started in is no longer the registered session's.** A session's `SessionStart` hook (`apps/hooks/session-start.ts`, `markDisplaced` in `apps/hooks/src/terminal-switch.ts`) marks every registration of another session that names its terminal (the same match as below: the Orca pane, tmux or herdr pane, else the Orca terminal handle; inside tmux its terminal is the tmux pane alone, `sessionStartPlace`, since Orca or herdr variables beside it were inherited by the tmux server and name someone else's terminal), in its own dashboard and in every dashboard on the machine's list that has a registry, with `displacedBy` (that session's id) and `displacedAt`. A marked entry reads stale however fresh its transcript (`mainSessionLiveness`), so nothing is typed into that terminal for it, its page offers resume or a takeover, and a new session takes it over without `--force`; a new registration, or the session resumed in another terminal, clears the mark. A chat session runs in no terminal and is never marked. Tests: `apps/hooks/test/main-session/terminal-switch.test.ts`, `packages/core/test/plans/plans.test.ts` ("reads stale, however fresh its transcript"), `e2e/main-session/machine-hooks.test.ts` ("marks another listed dashboard's registration").
**A chat session is different.** A session the dashboard runs as a chat session (see "Chat engine" in [`terminal-and-chat.md`](terminal-and-chat.md)) is registered with `engine: "chat"` and the pid of its chat host (`hostPid`; a terminal registration has neither field). It is `alive` while that process runs, however old its transcript is, because a prompt card can wait for an hour. When the host has stopped it is parked: its registration stays so **Resume in chat** or `claude --resume <id>` continues it, the header shows the chat state ("stopped", "taken over by a terminal", "crashed") instead of "no activity since", and, like any stale session, a new terminal session may take the plan over without `--force`. `remind.ts --register-main` refuses inside a chat session (the host registered it). One helper (`mainSessionLiveness`) answers this for the takeover check, the pick-up target and the plan-delete check, so deleting a plan is refused while its chat host runs.

```
bun "$AGENT_PLANNER_HOME/apps/hooks/remind.ts" --register-main [--plan <id>] [--force] [<session-id>]   # id defaults to $CLAUDE_CODE_SESSION_ID
apps/hooks/remind.ts --status
```

**Which main session a plan's message reaches** (`mainSessionFor` in `packages/core/src/storage/sessions.ts`): a sub plan's root plan, then the plan's own plan session while alive, then its project's main session, then none. The chat routes, the pick-up nudge, Complete and Send to agent now all follow this order; none picks a session itself.

**After a crash or restart** the new session has a new id, so the plan would look orphaned. Its first prompt shows a hint listing every plan without a live main session (once per session, and again only when that list changes); if it is that plan's main session it runs `--register-main --plan <id>` and the plan follows it. Taking over is allowed without `--force` when the old session is stale (or its transcript is gone); a live main session blocks it unless `--force`. One session can be main of only one plan, and not also of a project (`--register-main --project <id>` registers a project's main session the same way).

**After `/clear` or `/resume`** Claude Code runs another session id in the same terminal, and the registration follows the terminal at once (the `SessionStart` hook, `apps/hooks/src/terminal-switch.ts`), so nothing needs registering again:
- a session that starts from `/clear` or `/resume` and holds no role takes every role of the one session registered in its terminal (the same Orca pane, tmux pane or herdr pane, else the same Orca terminal handle), with its peers, Orca run and repo kept and `tookOverFrom` naming the old id; it then starts with the main session's lines;
- a registered session resumed in another terminal gets that terminal recorded, so the dashboard types into it there; one resumed in its own pane under a new Orca handle (Orca restarted) gets the new handle, and loses a `displacedBy` mark;
- an entry still naming that terminal for another session loses it, so the dashboard never types into the wrong conversation;
- nothing moves when the session runs in no terminal the dashboard knows, when two sessions are registered in that terminal, for a chat session, or for a peer; a fresh start (`claude` again after an exit) takes no role either.

## Crash recovery

A fresh main session (this dashboard is read-only from its side; the main session is the one editing files) rebuilds its picture of the plan like this:

```
bun "$AGENT_PLANNER_HOME/apps/cli/plan.ts" status --plan launch   # what's done, running, needs-rerun, blocked
plan.ts ready --plan launch    # what can be dispatched right now
```

Then it reads each ready task's spec (`plan.ts spec <id>` or open the file under `plans/<id>/specs/`) and starts a
Claude subagent per task. The main session applies the result with `plan.ts set <id> <status> '<evidence>'`,
which keeps `plan.json`, `state.json`, the plan markdown and this dashboard's Plan section all in sync from
that one command.

## Working sessions

Every session's role, including a session on this dashboard's own code, is in [`workflow.md`](workflow.md), "Who is who".

## Old done tasks

`plan.ts archive [--dry-run]` keeps a short row on the board for a task done before the latest active month ([`archive.md`](archive.md)) and moves its outcome, evidence and gates to `board-archive/YYYY-MM.json`; `plan.ts show` reads them back and a task sent back from done gets them back ([`data-lifecycle.md`](data-lifecycle.md), "The board"). `history.jsonl` is split by month into `history/YYYY-MM.jsonl` when the server starts, and `plan.ts rework` reads every month.
