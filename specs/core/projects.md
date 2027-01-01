# Projects: plans grouped under one main session

A **project** groups related root plans and has one main session that directs the sessions of its plans.
Before projects, related work was grouped with an umbrella plan and sub plans; a project is the level above a plan.
Sub plans stay: they break one task into a plan, and a project groups root plans.

## Where a project lives

```
projects/<id>/
  project.json      { id, title, status: active|done, created, session, trace }
  docs/             the docs of every plan in the project (with <doc>.history/, archive/ and images)
  pending/ pickup/ done/   the review inbox for project-wide items
  history.jsonl, trace.jsonl
  brainstorm/temp/  the Brainstorm session's workspace: local, gitignored, never merged ([`../addons/chat-engine.md`](../addons/chat-engine.md), "The Brainstorm workspace")
```

Plans stay at `plans/<id>/`, so plan ids, URLs, hooks and registries keep working.
Project ids and plan ids share one id space.
`packages/core/src/storage/projects.ts` is the store; `apps/cli/projects.ts` is the one writer of a plan's `project` field.

## Membership

- A plan is in **one project or none**. The link is one optional field, `project: <id>`, in the plan's `plan-meta.json`.
- A **sub plan never carries one**: it follows its root plan.
- A project's plan list is read by scanning `plan-meta.json`. `plan.ts drift` flags a `project` that names no project, and the page shows that plan as having no project.
- No forced migration: existing plans stay outside any project until someone adds them.

```
bun "$AGENT_PLANNER_HOME/apps/cli/projects.ts" list | show <id>
projects.ts create <id> "<title>" --trace new
projects.ts add <project> <plan>... --trace new       # root plans only; a plan in another project needs move
projects.ts move <plan> <project> --trace new
projects.ts remove <project> <plan>... --trace new    # the plans then have no project
projects.ts status <id> active|done --trace new
projects.ts title <id> "<new title>" --trace new    # renames it; the id stays
projects.ts delete <id> --yes --trace new             # MOVES projects/<id>/ to projects/_deleted/, takes its plans out, deletes none
projects.ts deleted | restore <folder name> --trace new
projects.ts adopt <umbrella plan> [--id <project id>] [--dry-run] --trace new
```

`delete` is refused while the project's main session is alive, items are in pickup, or comments are open; it moves each plan's docs back out first, and `restore` moves them in again.
Every change records a `project.*` trace event (`create`, `add`, `move`, `remove`, `status`, `delete`, `restore`, `adopt`, and `docs-move` for each doc that moves); see "Session id and trace id" in [`plans-and-sessions.md`](plans-and-sessions.md).
`plans.ts list` shows each plan's project.

## Two session levels

| Session | Registered with | Does |
| --- | --- | --- |
| The project's main session | `remind.ts --register-main --project <id>` | Coordinates the project; directs the plan sessions; the user talks to it |
| A plan session | `remind.ts --register-main --plan <id>` | The plan's own main session, as for a plan with no project |

- **One session, one role.** A session is the main session of one project or the plan session of one plan, never both; `--register-main` refuses the second (`--force` moves it).
- **Who handles a plan's items.** One helper, `mainSessionFor(plan)` in `storage/sessions.ts`, decides who gets a plan's nudges, Complete notices, Send to agent now, reminders and chat:
  1. a sub plan resolves to its root plan first;
  2. the plan's own plan session, while it is alive;
  3. otherwise the project's main session;
  4. otherwise the plan's own session even when stale (a plan in no project keeps today's single entry);
  5. otherwise none.

  A plan session that ends hands its plan back to the project's main session with no step by hand; a plan session peer is closed by the project's main session with `peers.ts close <key>` once its branch is merged, which ends its registration at once ([`terminal-and-chat.md`](terminal-and-chat.md), "Peer sessions").
- **How the project's main session directs plan sessions.** It starts them (the plan page's session buttons, or a terminal that runs `--register-main --plan <id>`), assigns work through the plan's tasks, specs and review items, and talks to them through the direct peer connection (`ListAgents`, then `SendMessage`). Plan sessions report back the same way. Never through the dashboard's chat or nudge routes ([`workflow.md`](workflow.md), "Rules").
- **Hooks.** `session-start.ts` shows a project's main session its plans with their plan sessions and states and what waits across them, and a plan session in a project its plan plus a line naming the project's main session. `remind.ts` covers every plan whose `mainSessionFor` is the session, and gives the project's main session one line per plan session. The Stop check follows the same rule.

## Plan sessions and task peers through Orca

- **A plan session through Orca.** The project's main session, running in an Orca terminal, opens a plan's session as an Orca worker: `peers.ts open --project <id> --plan <plan> --trace new`. The plan must be a root plan of the project with no live plan session. The worker runs in a child worktree and, on its first prompt, registers as that plan's plan session (`plans[<plan>]`, with the plan's `project`), so `mainSessionFor` hands the plan to it while it is alive. It is the same role as a plan session the user starts, so one session, one role still holds.
- **Task peers.** `peers.ts open --plan <id> --task <ids>` opens a worker for some tasks of a plan. The session `mainSessionFor(plan)` names opens them: the plan's own session, or the project's main session for a plan that has none. A task peer is not a main session and appears in no `plans` or `projects` entry; it is a `peers` entry.
- **Task peers for the project's own tasks.** `peers.ts open --project <id> --task <ids>` opens a worker for tasks on the project itself ("Tasks on a project" below). Only the project's main session opens them, from its registered Orca terminal, always in a child worktree of its checkout (`<project>-<first task>-<4 hex>`; `--own-worktree` is no option). The peer's `plan` and `taskPlan` are the project's `project:<id>` scope, so no reader takes it for a plan: its tasks are read from `projects/<id>/plan.json`, its trace goes to the project's `trace.jsonl`, its first link marks them `running` with `plan.ts --project <id> start --peer`, and the Sub chats tab links each task to the project's Tasks tab. On top of a plan's refusals, an improvement task whose ticket is not approved is refused (`improvementGateRefusal`, the gate `plan.ts start` applies), and a task in another repo than the opener's (the home for a task with no repo). The project's own tasks have a cap bucket of 4 of their own, beside each root plan's, inside the 8 in total.
- **The owner holds the Orca state.** `orcaRun`, `peers` and `peerLinks` hang off the owner of the main session that opened them: `projects[<id>]` for a project's main session, `plans[<id>]` for a plan's session. A peer's `owner` says which. A project's Run is created on its first open with the objective `<project id>: <title>` and covers its plan sessions and the task peers it opens. The cap counts per root plan (4), per project's own tasks (4) and in total (8).
- **After a shutdown.** The line the project's main session gets names its Orca run and its plan sessions and task peers: run `orca orchestration run-use --id <run>`, then `worker-list --run <run>`, and follow each `next`. `peers.ts status --project <id>` lists the peers of the project's plans.
- **Continue in chat** (resuming the main session as a chat session) is refused (`409`, `code: 'peers'`) while the owner's peers have unfinished tasks.
- **The dashboard opens nothing.** Only `peers.ts open`, run by a main session, starts a worker; the project page's buttons still start a plan's own session the way they did before. Peer windows show in the **Chats** tab of the project page and of each plan page.
- Full behaviour is in "Peer sessions" in [`terminal-and-chat.md`](terminal-and-chat.md).

## Docs live in the project

- **Where they are stored.** For a plan in a project (a sub plan follows its root plan), all its docs live in `projects/<id>/docs/` (with `<doc>.history/`, `<doc>.assets/` and `archive/`). `plans/<id>/docs/` holds docs only while the plan has no project; the one file that stays there is `plan-status.md`, the generated Plan view that `plan.ts` writes. Global docs stay as they are. `docsHomeOf(base, plan)` in `storage/doc-store.ts` is the one resolver; every CLI and `context.ts` use it.
- **The project's decisions reach its sessions.** The project-wide docs (target `project`, decisions first, at most 8 named, titles only) are listed to the project's main session and to each plan session in the project: when it registers (`remind.ts --register-main` prints them at once), at session start, and in the reminder once until they change.
- **What a doc is about** (its target) is metadata: `project` (the default for `docs.ts add --project <id>`), one plan (`plan: <id>`), or one task (`<plan>:<task>`, with `--task`). `docs.ts retarget --to-project` points a doc at the project. The plan page's Docs tab shows the project docs about that plan, its sub plans and its tasks, the project-wide docs, and the plan's Plan view; the project page shows all of them.
- **When a plan joins a project** (`add`, `move`, `adopt`), its whole docs folder and `archive/` move into the project folder, each doc with its images and history, except the Plan view. When it leaves (`remove`, `move` to another project, or `delete` of the project), the docs about the plan and its sub plans move back; on `restore` they move in again. Project-wide docs stay.
- **A name already taken** in the project gets `-<plan>` as a suffix, and the doc records `movedFrom: <plan>/<old name>`, so an old deep link (`/plan/<id>#docs/<old name>`) still opens it. Moving back out restores the old name when it is free. Names are reserved across plans joining in one change, and a move never overwrites a file.
- **All or nothing.** A doc with an open comment refuses the whole membership change. Every moved doc is traced as `project.docs-move` in the plan's trace and in each project involved. A doc with no metadata (a legacy file) gets some as the plan's doc when it moves.
- **Comments** become a review item in the inbox of the doc's target: the plan's `pending/` for a plan or task doc (handled through `mainSessionFor(plan)`), the project's `pending/` for a project doc (handled by the project's main session). From a plan page a project-wide doc's comment goes to the project; from the project page a plan or task doc's goes to its plan.
- **Complete and Send to agent now.** Complete on a project's item notifies the project's main session only; on a plan's item, `mainSessionFor`. Send to agent now on a project doc, or from a plan page on a project-wide doc or item, goes to the project's main session.
- **Requests** name a plan id or `project:<id>` (the scope id used wherever a plan id goes), each matched against its pattern. A doc image of a plan in a project is read from the project folder, never from the old `docs/` folder (that returns `404`).
- **CLIs.** `docs.ts`, `pending.ts`, `comments.ts` and `close.ts` take `--project <id>` in place of `--plan <id>`; `plan.ts` takes it for the project's own tasks only ("Tasks on a project"); `session.ts` for plans and `chat-visual.ts` refuse it (exit 2). `session.ts start --project <id>` starts a project's main session in tmux (`dashboard-project-<id>`).
- `apps/cli/migrate-docs.ts` (the one-time move from the old layout) moves into `docsHomeOf`: `projects/<id>/docs/` for a plan in a project.

## Tasks on a project

A project can hold tasks of its own, with no plan: `plan.json` and `state.json` sit in `projects/<id>/` next to `project.json`, in the same format as a plan's.
`plan.ts --project <id>` runs exactly these commands on them: `task add|edit|remove`, `start`, `finish`, `set`, `status`, `tasks`, `show` and `log`.
Every other command (verify cards, sub plans, `cap`, `rework`, `drift`, `markers`, `spec`, `apply`, `task split|rename|move`) stops with one line: `plan.ts --project <id> runs task add|edit|remove, start, finish, set, status, tasks, show and log; <command> works on a plan only`.
The flags of wildcard tasks, verify cards, specs and sub plans are refused the same way, and `--plan` with `--project` is refused.
A selector that names a plan finds no task: a project's tasks never depend on, or change, a plan's.
The session id and trace id rules are a plan's.
History lines go to the project's `history.jsonl` and trace events to its `trace.jsonl`; the project's own history reader skips the task lines.
No `docs/plan-status.md` is written for a project.
A task of kind `improvement` is made only by `improve.ts` ("Improvement tasks" below): no flag, apply file or `task edit` field can create one, change its kind or write its `improvement` block.
Every status change or removal that reaches one goes through `improvementGateRefusal` in `apps/cli/src/addons/improvement/gate.ts`, the single place for the start and finish rule.
When autopilot is on for a project, it also writes one summary card per plan into that plan's Pending review (when the user turns the switch off and when a plan is marked done), and `plan.ts start|finish|set` refuses a plan's task whose autopilot choice the user reopened until they answer its card (`apps/cli/src/addons/autopilot/reopened-gate.ts`); both are described in [`data-and-inbox.md`](data-and-inbox.md), "Autopilot: the summary card and a reopened choice".
**Autopilot on the pages:** the project page has the toggle (`apps/web/ui/addons/autopilot/AutopilotBar.svelte`; turning it on goes through a confirm step that prints the stop list, and `DASHBOARD_AUTOPILOT=off` disables it), and every page of a project, the plan pages included, shows a banner while the switch is on, inside a slowly turning RGB ring that stops under reduced motion; what it lists and how is in [`data-and-inbox.md`](data-and-inbox.md), the section on the banner's "What it took".
  A card taken by autopilot is marked in Pending review and Archived (`apps/web/ui/review/Pending.svelte`, `ITEM_OUTCOME_LABEL` in `apps/web/ui/lib/outcome.ts`).
  The state is `ProjectPayload.autopilot` (`apps/server/src/addons/autopilot/autopilot.ts`, `autopilotView`); the route is in [`routes-and-security.md`](routes-and-security.md).
The project page has a **Tasks** tab (the same board as a plan's Task board, with the task dialog and comments), and the project's card on the plans page says "3 tasks, 1 waiting on you" only when the project has tasks.

`#tasks/<task id>` on a project page opens the Tasks tab and that task's dialog.
A ticket's task ids (in Review and on its detail page) link to it: on the project page by hash, on a plan of the project to `/project/<id>#tasks/<task id>`; on a plan in no project they are plain text.
A ticket on a plan page also links to its project's page, and the project card's "N tasks, M waiting on you" line links to the project's Tasks tab.

## A project across repos

A project's code can be in several git repos (a product or knowledge repo, a frontend, a backend, a design system).
One dashboard serves them all: its data folder lives in one of the repos, the **home**, and every other repo's sessions are pointed at that same data folder.
Setting it up is [`setup/projects-and-repos.md`](../setup/projects-and-repos.md), "A project across repos"; `apps/cli/init.ts` in project mode is the only writer of the fields below.

- **`repos` in `project.json`** lists `{ name, path, home }` for each repo.
  A name matches `REPO_NAME_RE` and is unique; a path is absolute, never the filesystem root or the home directory; at most `MAX_PROJECT_REPOS` repos.
  Exactly one repo is the home (`home: true`), and its path must be the folder that holds the data folder (`<repo>/.agents/dashboard`).
  A repo entry has no other key.
  `checkRepos` in `packages/core/src/storage/projects.ts` states the rules, and `validateReposOnDisk` in `repo-checkout.ts` adds that each path exists and is the root of a git checkout, at the places that trust a folder (when `init.ts` writes the list, and where a CLI runs git in a repo).
- **`context` in `project.json`** maps a repo name to the entry files a session reads first (paths relative to that repo, no `..`, at most `MAX_CONTEXT_PER_REPO` per repo; `checkContext`).
  Anything wrong in `repos` drops the whole list when the file is read, so the project is the home alone again; anything wrong in `context` drops only `context`.
- **A project with no `repos` is the home alone**, and nothing below changes what it does.
- **The home repo** is what every path stored relative to "the project" means: the plan markdown, the history files, the links in docs and the server's `REPO_ROOT`.
  `homeRepo()` in `packages/core/src/storage/project-repos.ts` resolves it from the data folder's own repo (`dataFolderHome` in `locations.ts`), so a session in a member repo reads and writes the home's files and not its own.
- **The session's repo** is the listed repo that holds the session's folder (`sessionRepo`; a linked worktree reads as its repo's main checkout).
  A session outside every listed repo has none, and its defaults are the home's.
- **`--repo <name>` on tasks and review items.**
  A task (`plan.ts task add|edit`, `apply`, a `split` part) and a review item (`pending.ts add|edit`) can name the repo its code is in.
  The name must be one of the project's listed repos that is still a git checkout on disk; with no flag, the session's repo is the default when the project lists repos; `--repo ""` clears it.
  A project with no repos refuses the flag, and a wildcard task has no repo.
  Behaviour: [`plans-and-sessions.md`](plans-and-sessions.md), "Editing the plan", and [`data-and-inbox.md`](data-and-inbox.md), "Pending review".
- **Where a main session starts.** A project's main session, a plan's main session and a chat session's new session start in the home.
  A resume goes back to the repo the session registered from (`cwd` in its registry entry, recorded by `remind.ts --register-main`) when that is still a listed repo, else the home (`resumeFolder` in `packages/core/src/storage/resume-folder.ts`).
  See [`terminal-and-chat.md`](terminal-and-chat.md), "Main session chat" and "Peer sessions".
- **Git views follow the repo.**
  A review item's diff reads the item's repo; the verify fingerprint covers every repo the plan's tasks name ([`plans-and-sessions.md`](plans-and-sessions.md), "Verify tasks").
  Git runs only in a project's own repos, found by name and never by a request path ([`routes-and-security.md`](routes-and-security.md), "Security notes").
  Live activity watches every listed repo, one watch each, and tags each file entry with its repo; a member inside the home's tree shows its files once, under its own name, since the deepest watched repo holding a file publishes it.
  The watches follow `project.json`: a repo added or dropped starts or stops its watch at the next projects poll, with no restart, and the listed folders are checked on disk only when a list changes (`apps/server/src/repo-watch.ts`).
  The main session chat's **Changes** view groups a project's files and commits by repo ([`code-diff.md`](code-diff.md)).
- **Peers.** A peer works in its task's repo: `peers.ts open` for a task whose repo is not the opener's (a task with no repo is in the home) starts the Orca worker with `--worktree path:<that repo's checkout>`, with no child worktree, and records `repo` beside `worktree: current`; the Sub chats window names that repo.
  It is refused when one `open` names tasks of different repos, when the repo's folder is no longer a git checkout on disk, and when the tasks have no `owned_paths` clear of the open peers in that checkout, since they share its git index ("Peer sessions" in [`terminal-and-chat.md`](terminal-and-chat.md); `peerRepo` in `apps/cli/src/addons/peers/open.ts`).
- **What a session sees.** At session start a session in a project with repos gets the repos, which one it is in, the `Read first:` entry files and the `--repo` rule ([`daemon-and-hooks.md`](daemon-and-hooks.md), "Claude hooks"); a session in no project yet gets the overview of each project its repo belongs to.
- **Another dashboard's repos** stay a summary: a project's own repos are this dashboard's, and no other dashboard's repo is acted on.

## Improvement tasks

Moved to the `improvement` add-on: [`../addons/improvement.md`](../addons/improvement.md) (the tickets, the proposal, the gate that holds a task until its ticket is approved, and what off means).

The session summary's Lessons learned suggests a ticket only for a **dashboard harness** issue (a cause in the dashboard's own CLIs, hooks, skill, gates, `merge.ts`, the eval runner or autopilot), as the exact `improve.ts propose ... --cause "<cause>" --source <plan>` command for the main session to run, aimed at the dashboard's own improvements project (the home data folder `improve.ts` resolves: the command names no `--project`), even when the summary is for another repo's project, or the link to the ticket that already exists for that cause. A **repo harness** issue (the repo's AGENTS.md, specs, decisions log, tests, build or lint) is fixed in that repo, as a task or backlog entry on the repo's own project or an AGENTS.md or spec change, and a **work** issue in the plan or brief: neither becomes an `improve.ts` ticket ([`../addons/autopilot.md`](../addons/autopilot.md), "The summary card and a reopened choice").

## Adopting an umbrella plan

`projects.ts adopt <umbrella plan> [--id <project id>] [--dry-run]` turns an umbrella plan (a plan with sub plans) into a project. `--dry-run` prints the steps and writes nothing; the default project id is the umbrella's own id.
1. It unlinks each sub plan into a root plan.
2. It moves the umbrella plan to `plans/_deleted/` (restore it with `plans.ts restore`), which frees its id.
3. It creates the project with the umbrella's title.
4. It moves the umbrella's docs, archive, images and history into `projects/<id>/docs/`. Its plan docs, its own task docs and legacy files become project docs; a sub plan's task doc stays that plan's. Each doc records `movedFrom: <umbrella>/<name>`; the Plan view stays with the deleted umbrella.
5. It adds the sub plans through the same code as `projects.ts add`, so a sub plan's own docs move too.
6. It moves the umbrella's main session registration from `plans` to `projects`, keeping the entry and dropping its `project` field.

Traces: `project.create`, `project.adopt` (in the project and in each sub plan), `plan.unlink` per sub plan, `project.add` per plan and `project.docs-move` per doc.
It is refused while the umbrella or a sub plan has items to review or in pickup or open comments, while the umbrella's main session runs in a live chat host, when the umbrella is a sub plan, is in a project already or is unknown, and when the project id is taken by a project or another plan.

## Moving a project to another dashboard

`projects.ts move <id> --to <data folder>` moves a project and all its plans (root plans and sub plans) to another dashboard's data folder (`packages/core/src/integrations/project-transfer.ts`). It is three steps, each its own call, so the one destructive step is a decision of its own.
1. No flag is a dry run: it lists the plans, files and bytes that would move, what stays in the source and every refusal, and writes nothing.
2. `--copy --trace new` copies `projects/<id>/` and each `plans/<plan>/` into the target, then verifies the file count and the sha256 of every file. The source is untouched. It can run again: a copy this tool made replaces the earlier one.
3. `--confirm --trace new` verifies the copy again, then removes from the source only the files it has just seen in that copy, and leaves one `project.move` line in the source's `global/trace.jsonl`.
   Files added to the target after `--copy` (the new main session files the removal card there before `--confirm`) are accepted, as long as every file of the verified copy (the marker's `rows`) is still in the target with the same sha256 and every source file still matches it; the output says how many were kept and accepted. A changed or missing copied file, or a changed source, still refuses. `--copy` stays strict.

The target is set up first with `init.ts --project <id> --home <name>=<dir>`; the empty project that makes is filled and keeps its own `project.json` (its repos and home). The source's `project.json` is kept in the target as `moved-from.json`.
The project's `trace.jsonl` and `history.jsonl` and the lines of the global logs that name the moved ids are appended to the target's logs.
Not moved: the SQLite indexes (the target's server rebuilds them), the user's-words ledger, the autopilot switch, session markers and library items (the dry run names them).

Refused: an id that is not a project id or not in this dashboard, a target that is this folder or lies inside it or the other way round, a target that is not set up or whose project holds anything but what init makes, a plan id that exists in the target, a symlink or a path that resolves outside its folder in the source or the target, a live main session or chat host of the project or one of its plans, a worktree recorded for them, a copy that was changed after `--copy` and a `--confirm` with no verified copy.
Pickup items move as they are; the dry run counts them.
A `--copy` is also refused over a target that holds more than the earlier copy wrote: a finished (confirmed) move is never redone onto its target, and an interrupted copy is not redone while the target holds files the source lacks; the refusal names the files.
The log appenders take no lock, so a line appended in the last instant of `--confirm`'s rewrite of a global log can be lost: run the move while the dashboard is quiet.

## Chat and routes

- A project's main session can run in the terminal or as a chat session; see "Project chat sessions" in [`terminal-and-chat.md`](terminal-and-chat.md).
- The routes (`/project/<id>`, `/api/projects`, `/api/project`, the project forms of the chat and session routes) are in [`routes-and-security.md`](routes-and-security.md).
- The realtime push carries project summaries (`projects`), and a project's page (`project`), so `/` and the project page update live.

## Pages

- **`/`.** One card per project: its title (a link to `/project/<id>`), a Done chip, what waits, the main session chip, "N of M plan sessions alive" over its open (not done) plans, and each unfinished plan with its progress, its own plan session chip ("No plan session: the project's main session handles it", or stale) and its sub plans. Below: "Plans without a project", Drafts, Done, global docs and the library. A plan in a project (and its sub plans) is listed only on its project's card.
  A done plan leaves the card, and the plan session count covers only the plans the card shows; the project page's Plans tab still lists every plan. A project whose plans are all done shows none and no "No plans yet" line.
  When the machine's list of dashboards holds other repos (`daemon-and-hooks.md`, "Every dashboard on the machine"), a filter bar (All dashboards, This dashboard, Needs me) comes first, this repo's sections sit under its name, and one section per other repo follows: its name and a chip saying whether the server has it loaded (in use, idle), its projects as cards linking to that dashboard's own page on the same server (`/d/<name>/project/<id>`), read-only here (no session buttons, no review actions: they are on its page), each with its joined numbers (review items and the oldest one's age, tasks waiting on you, blocked, tasks done, task peers running, last activity; its plan sessions alive are on the card's own line, counted over its open plans as this repo's cards are), and its plans in no project as one line linked to its dashboard. Needs me keeps what has a review item or a task waiting on the user.
  On the machine server the page header's dashboard switcher moves between the listed dashboards, and the machine home (`/`, unprefixed) shows **All dashboards**: the same sections for every listed dashboard, none of them this one.
- **`/project/<id>`.** Its left column holds the Now strip, then the Sessions sidebar ([`overview.md`](overview.md), "Sessions sidebar").
  **The Now strip** comes first in the left column, above Sessions (the main session's suggestion the user approved, since they kept asking "done?" and for each task's percent; first above the main column's header, moved to the left column at the user's request), and the main column starts with the header: on its left what runs now, each running task of the project's plans and of the project itself as a link to its card on the board, with the plan it is in (`project` for the project's own), who works it (`peer <short>`, `agent <name>`, `main session`, or nobody named), its plan's progress ("51/58 done": a root plan's every task, a sub plan's from the Map), how long ago it last changed (the latest of its last change, its move into running and its peer's last activity), and its note, the last step the board recorded, under it; then each working peer with no running task listed, opening its window. "5 tasks and 1 peer run now.", or "Nothing runs now.".
  What waits on you is not in the strip: it shows once, in Pending review (the user chose "shared changes only" for the project page, 2026-12-14: waiting news once).
  It reads the snapshot the Sessions sidebar and the tabs read (`GET /api/project`, its frames), with no poller of its own; for it the Map's running and waiting tasks carry who works them (`agent`, `agentKind`), their note (at most 200 characters) and their last change (`updatedAt`) (`apps/server/src/payload.ts`).
  The list fits the narrow column, scrolls past 12rem, and a long title, line or step wraps instead of scrolling sideways (the whole title is also in its tooltip). From 1360px it keeps its height in the sticky column and Sessions takes the height left; below 1360px, where the column folds into the stacked page, the strip still comes first, before the folded Sessions line (`ui/project/NowStrip.svelte`, `now-strip-view.ts`; tests: `apps/web/test/projects/now-strip-view.test.ts`, `now-strip-layout.test.ts`, `e2e/addons/project-map-times.test.ts`).
  The header is one row: the project's main session chip (while the session is not running just "Main session not running", `headerChipText`, the full text in its tooltip) and its session buttons, small and with short labels (Start, Resume, Start chat, Resume chat, Stop; the plan bar keeps the long ones), which act on the project's main session, and "N of M plan sessions alive" over the open (not done) plans, as the plans page's card counts them; with every plan done it says "all 17 plans done" ("the plan is done" for one) instead (`planSessionsText` in `apps/web/ui/project/project-view.ts`; test: `apps/web/test/projects/project-view.test.ts`, "plan sessions in the header"). Tabs: **Main session** (the project's main session chat; the first tab and the default); **Plans**; **Map** (while the `map` add-on is on); **Tasks**; **Docs** (Project docs, then each plan's, then Global docs); **Traces**; **Sub chats (N)** (the project's plan sessions and task peers, watch-only). The right sidebar holds **Review** above Live activity, as on a plan page: each of its lists shows the project's own cards, then each plan's (sub plans included, in the project's order, a sub plan after its root plan) as full cards under the plan's name and id, linked to the plan's page; a plan's card has its Complete, comments and Send to agent now, and each action names that plan, so it reaches the plan's item and its handler (`mainSessionFor`: a sub plan's is its root plan's session), as on the plan's own page (`ui/review/store.svelte.ts` planStoreOf, `planInboxes` in the project's snapshot).
  At the foot of the Plans tab, **Manage project** renames the project, attaches a found repo, detaches one of its repos (picked by name; the home is not offered) or removes it: each button first previews what every step would do and writes nothing, and only Confirm applies that preview (`POST /api/projects/manage`, [`routes-and-security.md`](routes-and-security.md)). A detached repo's own settings are left as they are, and the preview says so. The CLI does the same through the same core code (`projects.ts title|delete`; `init.ts --project` for the repos). The snapshot lists the repos by name, never their paths.
  **Found repos** (the user's option B): the form offers only the git repos up to two levels below the folders that hold the known repos (each listed dashboard's repo, this dashboard's and its projects' repos; `GET /api/projects/found`, core `integrations/found-repos.ts`), by name, and says where it looked (under `~`); a repo elsewhere is set up once with `init.ts --project ... --repo`, and its folder is searched from then on. Attach and create run `init.ts --project`'s own checks and steps (`POST /api/projects/setup`), with the same preview and Confirm; a preview folds the steps already done into one count line.
- **The plans page's New project form** (`ui/plans/NewProjectForm.svelte`) takes a project id, a title, the home (where the data folder goes) and the other repos, each a found repo; a home other than this dashboard's repo starts a dashboard of its own on the machine's list.
- **Map** (`#map`): the `map` add-on, specified in [`addons/map.md`](../addons/map.md).
- **Counts.** A project's own review items are counted once, on the project (its card and page), not on each of its plans: a plan's "to review" in the plans list and the plan switcher is its own items plus the global ones.
- **A plan's page.** On a plan in a project the back link reads "← <project title>"; the main session chip says "(project <id>'s main session)" while the project handles the plan, and its session buttons start or stop the plan's own plan session. The Docs tab adds a "Project docs" group and filter, and a doc about another plan shows a "plan <id>" chip. Its chat follows `mainSessionFor`.
- **Old deep links.** `#docs/<old name>` finds the doc whose `movedFrom` is `<plan>/<old name>`: on a plan page that doc wins over a project-wide doc with the same name; on the project page the name wins.

## Upgrading

- A chat session started before projects existed (its host listens on `.runtime/chat-hosts/<plan>.sock`) keeps running the old code, whose registry writes drop every project's main session: while one runs, `remind.ts --register-main --project`, a project's chat session and a project's tmux session are refused with the plan to stop first; stop it (and resume it) once after upgrading.
