# Dashboard overview

Part of the dashboard specs (the index is [`README.md`](../README.md)).

## What it shows and where the data comes from

- **state.json** (inside a plan's folder, `plans/<id>/state.json`) -- `meta`, `tasks`, `findings`, `log`. The
  main session edits this file directly; the server watches it with
  `fs.watch` (debounced ~300ms) and pushes the new content over SSE.
- **Live activity** -- a recursive `fs.watch` on the project root, and one on each other
  repo the dashboard's projects list (read-only; ignores
  `node_modules`, `.git`, `dist`/`build`, caches, `*.db*`, editor temp files).
  When the projects list repos, each file entry carries its repo's name and the page tags
  the row with it; a repo inside another's tree is published by its own watch only
  (`apps/server/src/repo-watch.ts`; [`projects.md`](projects.md), "Git views follow the repo").
  Changes are coalesced for 150 ms and pushed over SSE as `event: activity`, so
  the feed updates in roughly 0.2-0.3 s. Bursts in one folder collapse into one
  expandable row ("7 files in src/ui"). Semantic entries join the same feed: a
  new pending item, a main session reply to a comment, a chat message you sent. Each file event also triggers a debounced (0.8 s) refresh of the
  working-tree panel.
- **Working tree (live)** -- `git diff --stat` as a table, plus the files it cannot show (untracked ones) from `git status --short`,
  run in the project root every 5s. The section is closed until opened; its summary line gives the file count.
There is no Orca workers panel, and the dashboard's server runs only read-only `orca orchestration` commands (`worker-list`, `worker-show`, `task-list`, to show the Sub chats tab's peer states) and, on the user's click, `orca terminal switch` for Show in Orca; see "Peer sessions" in `terminal-and-chat.md`. Only a main session's `peers.ts open` starts a worker. The dashboard talks to the main session directly: the Main session chat and the pick-up button type into a terminal session through Orca, tmux or herdr (see "Terminal transports"), or, for a **chat session** the dashboard itself runs when `DASHBOARD_HEADLESS=on` (the optional chat engine), they deliver the message to `claude` through the Agent SDK with no terminal at all (see "Chat engine" in `terminal-and-chat.md`).

## Locations

Three env vars, normally set in the project's `.claude/settings.local.json` (`apps/cli/init.ts` writes them):
`AGENT_PLANNER_HOME` (this code), `AGENT_PLANNER_DATA` (the project's data folder, holding `plans/<id>/` and
`.runtime/`; conventionally `<project>/.agents/dashboard/`) and `AGENT_PLANNER_PROJECT` (the project root:
git panel, file watcher, plan markdown, cwd of a dashboard-started session; falls back to
`CLAUDE_PROJECT_DIR`). See `packages/core/src/storage/locations.ts` and, for setting it up from scratch,
[`specs/setup/install.md`](../setup/install.md).
Unset, `AGENT_PLANNER_DATA` is the nearest `.agents/dashboard` (or `.agents/planner`) folder walking up from the project, and `AGENT_PLANNER_PROJECT` is `CLAUDE_PROJECT_DIR`, else the folder that holds the data folder's `.agents`.
There is no default plan: every command names one with `--plan <id>` (or the optional `AGENT_PLANNER_PLAN`).

The data folder holds:

```
plans/<id>/     one folder per plan: state.json, plan.json, plan-meta.json, comments.jsonl, trace.jsonl, history.jsonl,
                docs/, pending/, pickup/, done/, attachments/, specs/, dashboard.db
projects/<id>/  one folder per project: project.json, its docs, inbox, tasks, history and trace (projects.md)
global/         docs and review items that belong to no single plan (data-and-inbox.md)
library/        the context library, personal to this machine (addons/library.md)
.runtime/       local runtime state: sessions.json (the registry), the daemon's files, settings, the hooks' markers
```

One server process can serve many data folders: the machine server (`apps/server/server.ts --machine`) holds one context per listed data folder (`apps/server/src/context.ts`: its plans, clients, caches, rate limits, chat hosts and processes), each under `/d/<name>/`, so two dashboards with a plan of the same id share nothing ([`daemon-and-hooks.md`](daemon-and-hooks.md), "The daemon").

`init.ts` adds `.runtime/`, each plan's `dashboard.db` and `library/` to the project's `.gitignore` (`GITIGNORE_LINES` in `apps/cli/init.ts`); everything else is meant to be committed in the project's own repo.

## Realtime transport

The page opens `ws://127.0.0.1:<port>/ws` (under its dashboard's `/d/<name>/` on the machine server: every URL the page builds goes through `apps/web/ui/lib/base.ts` url()) first and falls back to `/events` (SSE) if the socket is refused or drops, retrying WebSocket every 5 s; the header shows which one is live ("updated just now (websocket)").
When a connection comes back after a drop (a server restart), the page fetches the state again once (`ResyncWatch` in `apps/web/ui/lib/connection-view.ts`, `refetchAfterDrop` in `connection.ts`), because a restarted server's first snapshot can be built before its scans finish and the next push comes only on a change; the lists, the sidebar's Pending review among them, then need no reload. An event stream the server refused (it never reconnects by itself) is closed and replaced by the next retry.
The socket is push-only: the handshake needs the allowlisted `Host` and a same-origin `Origin` (stops cross-site WebSocket hijacking), at most 20 clients, 256-byte frames, a 15 s ping drops dead sockets, and the server ignores everything a client sends except the text `ping` (answered `pong`).
`ws` is optional at runtime: without `node_modules` the server still starts and the page stays on SSE.

## Alerts

The Live activity header has a status chip (active if a change landed in the last 30 s, otherwise "quiet for N") and an **Enable desktop alerts** button (needs one click for the browser permission; remembered in `localStorage`).
While the tab is hidden: the tab title shows one `(N)` count, of the unseen events plus the prompts a chat session waits on you for; a new pending item, main-session reply or worker change raises a desktop notification at once; file edits raise one summary notification ("Main session is editing files: 12 files in src/ui, ...") at most every 45 s.
The dashboard can only see file changes, not what the main session is thinking, so a quiet feed means no files changing, not necessarily idle.

## Tabs

This section is about one plan's page, `/plan/<id>`; the index `/` is the plan list (see `plans-and-sessions.md`, "The page map"). The main column has six tabs, shown one at a time: **Sessions** (the main session chat, and under it, while the `chat-engine` add-on is on, the Brainstorm session's chat; see `terminal-and-chat.md`; the tab was called Main session, and `#main` and `#chat` still open it, `#sessions` is its hash), **Overview** (plan status, working tree, findings, activity log), **Docs** (every decision doc, report and explainer the plan can see, filterable by what it follows: the plan, a task, global; commentable by block), **Plan document**, **Traces** (workflow traces, see above) and **Sub chats** (the plan's peer sessions, watch-only). The left column (the **Sessions** sidebar above the Task board, see "Sessions sidebar" below) and the right sidebar stay visible: **Review** (the inbox as four sections: "Pending review", "Ready for pickup" (still waiting for the main session), "Picked up (in progress)", then a quiet "Archived") above Live activity. Docs and Plan document show a count badge (open doc comments, open plan comments) and Sub chats the number of peers; the items to review are counted on the header's Review chip (narrow screens) and in Review itself. The last tab is remembered per browser (first visit: Sessions), arrow keys / Home / End move between tabs, and the header "Open comments" badge switches to the tab holding the first open comment (a review item's comment is in the sidebar, so the tab stays).

## Review in the right sidebar

The right sidebar of a plan page and a project page holds **Review** above Live activity, beside every tab (`ui/pages/RightSidebar.svelte`, `ui/review/ReviewSection.svelte`).
Review starts with **Brainstorm** (`ui/review/`, `brainstorm-state.svelte.ts`): an input, "Ask a question (no work starts)", in a panel of its own above Pending review (its own heading and count, a fold button remembered per dashboard, `dashboard.brainstormFolded`, and, with the `chat-engine` add-on on, the Brainstorm session's compact control: status, Open the conversation, Save as card, Start, Restart, Stop; with the add-on on the box is the Sessions tab's chat box: **Send** is a chat message to that session and makes no card, **Save as card** makes one, and a card's own Ask shows **answering...** until its reply is saved as the answer; with it off the box has an **Ask** button that adds a card, `POST /api/brainstorm/add`), then the live asks (cards of kind `ask`) as compact rows: kind badge, state badge (**open**, **answered**), title, date and **Open**, five at a time with **Show all**. Open is the item's own page, with the question, the answers as body, the same comments and actions, and the note "Read only: answers only. To start work, type the phrase on its own line" with its Copy button and the folded command; turning an ask into a task is CLI only, there is no button. A live ask is in Brainstorm and in no other list, and does not count as waiting for review (the Review chip, the banner, the Now strip); an archived ask is in Archived with its reason (**transformed -> <task id>**, **answered, no task**), and one that became a task has no Move back. A question or review card in Pending review has **Move to Brainstorm** (the user's click, with a confirm line, `POST /api/brainstorm/move`; no session is told). The ask rules are in `data-and-inbox.md`, "Brainstorm".
Below it: **Pending review** (always shown with its true count; while the open detail panel is a question or review card this section lists, that card is one line, "Open in the panel: <title>", which focuses the panel or reopens it when minimized, so the card is not drawn twice and the other waiting cards show as usual; closing the panel brings the card back), **Ready for pickup** with **Tell main session to pick up**, **Picked up (in progress)** and **Archived**, each item's card with its comment actions, and the counts.
On a project page each list also shows its plans' cards, sub plans included, under each plan's name, every action going to that plan (see `projects.md`, "Pages").
- **Width.** On a wide screen (1360px and up) the sidebar is a column of its own, 380px at first, as tall as the window; Review scrolls inside it.
  Drag the strip on its left edge to resize it from 260px to the smaller of 720px and 45% of the window; the arrow keys move it 16px (Home and End go to the limits), and a double-click resets it.
  The width is remembered per browser (`dashboard.sidebarWidth`; a width an older page kept under `dashboard.chatWidth` is moved there) and held inside the window when it is smaller.
- **Narrow screens.** Below 1360px the sidebar sits under the main column, and the header has a **Review** chip, **Review (N)** with N items to review, that scrolls to it.
- **Deep links.** `#review` scrolls to Review and focuses it (below the main column on a narrow screen).
  `#review/<id>` opens the item's own page in the main column, as before, and opens its card in the sidebar (scrolled to beside the main column; a stacked sidebar stays where it is, so the item's page stays in view).
- **The attention banner** ("2 questions waiting for your review") shows on every tab while items wait; **Open review** (or **Open it**) opens the first item's card and scrolls to it.

## Sessions sidebar

The left column of a plan page starts with **Sessions**, and a project page's with the Now strip and then **Sessions** ([`projects.md`](projects.md), "Pages"): every active session the dashboard knows, each one click from the page (`ui/sessions/SessionNav.svelte`, its decisions in `ui/sessions/session-nav-view.ts`; the user's request, "a quick nav session list at left sidebar for quick nav between active session").
It only navigates: every row is a link, and nothing in it sends a key, a message or a start to a session.

- **What it lists**, in groups: the page's project (its title) with the project's main session, each plan session that is alive and each open peer of the page (a project page shows every plan's peers, a plan page its root plan's); a plan in no project lists the live plan sessions of the dashboard's other root plans in no project instead, under **Plans**.
  On the machine server one group per other listed dashboard follows, under its name, with each of its projects' live main sessions (`GET /api/dashboards`, read again every 15 s; read only, as the plans page reads it).
  A chat session (the chat engine) is listed with **(chat)** after its name, a chat peer as **Chat peer**.
- **Ended sessions are not listed**: no session, a stale or unknown one, a chat host that stopped, crashed or was taken over, and a peer that closed, exited or failed. A peer that reported done stays until the main session closes it, since its worker still runs.
  A plan session opened as a peer is one row, its plan's; a prompt waiting in that peer makes the row wait.
- **State**, a dot and a word: **waiting on you** (amber) when a prompt card waits in a chat session or a peer, or when an idle session has cards in Pending review that need you (a question, a review, a ticket: not a Brainstorm ask and not a summary to mark read, `needsYou` in the project payload's waiting counts; the project's main session counts only the project's own cards, a plan session its plan's), so an idle session with nothing for you shows the grey **idle**, and the header says "1 active" with no amber; **working** (blue) for a chat session at work or starting, a peer working or launching, and a terminal session whose transcript changed in the last 2 minutes; **idle** (grey) otherwise.
  Another dashboard's summary carries no transcript time, so its session is working when that dashboard wrote a trace in the last 2 minutes.
  The header of the list counts them: "4 active, 1 waiting on you".
- **One click opens it**: the project's main session opens the project page on its Sessions tab (`#sessions`), the project's running Brainstorm session (the `chat-engine` add-on is on) the same tab scrolled to its Brainstorm session chat, which takes the focus (`#sessions/ask`), a plan session its plan page on the Sessions tab, a peer its window on the Sub chats tab (`#chats/<short>`), another dashboard's session that dashboard's project page. The page's own session is marked (`aria-current`).
- **Width.** From 1360px the left column sticks beside the main column, as tall as the window: on a project page the column (200px to 330px, the main column up to 880px) holds the Now strip at its own height (a running task's title is cut to 2 lines, the full title in its tooltip) and Sessions below it, taking the height left, on a plan page it sits above the Task board, at most 45% of the window's height (the list scrolls inside), and the board takes the height left.
  Below 1360px the page stacks and Sessions comes first (on a project page right after the Now strip), folded into one line ("Sessions", the count) that opens and closes the list, so it never pushes the page sideways.
  Tests: `apps/web/test/projects/session-nav-view.test.ts` (what is listed, the states, the links) and `session-nav-layout.test.ts` (the layout rules).


## Phone

At 700 px or less the project page is shorter (the user's pick P8a, 2026-12-21): the Now strip, Sessions and Storage fold into **one summary line** at the top ("Nothing runs now · 1 session active · 73 MB", `ui/project/PhoneSummary.svelte`, words in `phone-summary-view.ts`) and a tap opens the three under it; the tabs scroll sideways in one row, the selected one kept in view; the detail is a bottom drawer (see "Detail page and deep links").
From 701 px the three rows and the wrapping tabs are as before.

## Projects and storage card

The left column of a plan page and of a project page ends with **Projects & storage** (`ui/storage/StorageCard.svelte`; the user, 2026-12-09: "put in the left column a card that show all project attach to the Agent planner dashboard, show storage consumtion of the dashboard and attached project in compact view and detail view").
It is read only: it shows sizes, deletes nothing and has no write route; pruning old data is the data lifecycle's ("Data lifecycle" in `projects.md` when it lands), and the card's "Prune old data..." link stays hidden until the server says that feature exists (`canPrune`, false today).

- **Compact view.** A total line ("Dashboard 29 MB · 3 projects"), then one row per project of this dashboard: a dot (green active, grey done), its title (a link to `/project/<id>`), its size and a thin bar of its share of the data folder; active projects first, then done ones, each biggest first. "Other dashboards (n)" folds the other listed dashboards of the machine server, each a name and a size. A foot line says when it was measured ("Measured 3 min ago", "Measuring...", "Updating...", "Out of date, updating...") beside **Refresh**. A size from a walk that hit its cap reads "≥ 12 MB".
- **Detail view** (the **Details** link opens a dialog; a picker chooses the dashboard or one project): the total and file count, the parts biggest first with sizes, file counts and bars (attachments, docs, done and archive, library and databases, logs, board files, the Brainstorm workspace, plans, global, `.runtime`, deleted projects, other), for a project each repo's checkout and `.git` sizes, and the growth by month of its attachments and archive (from file mtimes, the last 12 months), then the measured time and Refresh. A project's parts include the folders of its plans (`plans/<id>/`); plans in no project and the dashboard's own folders show only on the dashboard's view.
- **Width.** From 1360px the card sits at the foot of the left column (at most 40% of the window, scrolling inside); below it the card is a fold of one line (title and total) that opens like Sessions.
- **How it is measured** (`apps/server/src/storage-usage.ts`, `GET /api/storage`, [`routes-and-security.md`](routes-and-security.md), "Routes"): the server walks with `lstat` only (a symlink counts as itself and is never entered, a repo's `.git` file is one file), stops each walk at an entry and a time cap (200 000 entries and 10 s for the data folder, 300 000 and 20 s for a repo, 20 000 and 2 s for another dashboard's folder, which is a name and a size with no deeper reading), and caches the result on the dashboard's context for 5 minutes. A request never waits for a walk: it gets the cached numbers (`state` `fresh`, `stale` while an old one is being replaced, `measuring` while a walk runs or before the first one ends, when no row is drawn yet) and a missing or old cache starts one in the background; a repo's size reads "measuring..." until its own walk ends, and a repo shared by two projects is walked once. `?refresh=1` asks for a new walk, no sooner than 5 s after the last start. The page asks again every 2 s while measuring and every 30 s otherwise.
- **No path leaves the server**: parts are keys, a repo is its name, another dashboard its listed name; the network view serves the route like any read (`gate.ts`, `NETWORK_ROUTES`), with the same reply.
- A project with no `repos` list is measured as this dashboard's home repo alone (the data folder inside the checkout is left out of the checkout's size, since the data folder is counted on its own).

Tests: `apps/server/test/projects/storage-usage.test.ts` (walk, caps, symlinks, parts, repos, cache states, no absolute path), `e2e/projects/storage-route.test.ts` (the route and the network view), `apps/web/test/projects/storage-view.test.ts` (rows, order, totals, detail).

## Refresh and handoff

The button **Refresh and handoff** hands a long-running session over to a fresh one, on the Main session chat and on the Brainstorm session (its heading bar and its chat in the Sessions tab).
The card it files, its steps and what picks it up are in [`data-and-inbox.md`](data-and-inbox.md), "Handoff cards".
It never starts by itself.

**The button.**

- From `HINT_PERCENT` of the context limit it reads "Refresh and handoff: 85% full" and is marked; below that, or when the size is unknown, it is quiet.
- A click opens a confirm on the spot that says what happens and, for the main session, lists the running workers that will save and stop (task title and agent, those after `WORKERS_SHOWN` behind "and N more"; a delegated session runs on, so it is not among them), or says none are running.
  Cancel does nothing.
- It is off and dimmed, with the reason beside it, while a handoff is under way or has failed and when the session cannot be handed over; it goes off on the confirmed click itself.
- While a handoff is under way the step stands beside the button in words, with a link to the card.
- A refusal is the server's sentence; a server without the start route gets a plain one.

**The card** (Review list and detail page) lists the steps with the current or failed one, the failure's reason and the new session's note, above the body.
The part of the body under "Added by the dashboard" is set apart from the session's own text.
A failed card has **Complete**, which after a confirm runs the handoff again as the text beside it says (an old session that is still there is asked to bring its text up to date first), and **Discard**, which after a confirm drops the handoff and leaves the running session as it is (the way out when Complete can never work).
The note beside the button names both; a card that has not failed has neither.

**What the page reads** is `GET /api/handoff` (`apps/server/src/routes/handoff-status.ts`, types `packages/core/src/types/handoff-status.ts`): for the main session and the Brainstorm session whether it can be handed over and why not, the running workers (tasks running on the board with an agent other than the main session, without those a delegated session holds), the context size and the handoff under way.
It reads files and server state and runs no terminal command; its one write is the learned context size below.
The page polls it only while a button is drawn, faster while a handoff is under way (`handoff-state.svelte.ts`).

**Context size** (`apps/server/src/context-size.ts`).

- The size is the input, cache read and cache creation tokens of the newest assistant reply of the main conversation in the session's transcript; a subagent's reply is not counted.
- The limit is the size at that session's last automatic compaction, else the size learned for the reply's model, else the context window of that model when it is listed in `MODEL_WINDOWS`; otherwise the size is unknown.
  `HandoffContext.basis` says which, and the button's title says it in words.
- A learned size is what a session of the same model was last compacted at automatically, read from a transcript the page asked about; a fresh session after a handoff is measured against it.
  It is the one value the GET keeps: `LEARNED_SIZES_FILE` in the dashboard's runtime folder, one per model, the newest compaction winning; a missing or broken file is nothing learned.
- With nothing learned, the window can be larger than the point where Claude Code would compact, so the hint may come late.
- A compaction or a `/clear` drops the old size until the new conversation answers.
- The transcript is read from its end backwards, only as far as both are found (at most `CONTEXT_MAX_BYTES`), then only what was appended.

Tests: `apps/server/test/main-session/context-size.test.ts`, `apps/web/test/main-session/handoff-view.test.ts`, `e2e/main-session/handoff-status.test.ts`.

## What the user does on the page

- **Plan list** (`/`): every plan as a card (title, tasks done/total, what needs the user, the main session's state), split into Active, Drafts and a collapsed Done section.
  There is no "New plan" form: a plan is only ever created by an agent session.
- **Task board**: one row per task with a status pill, by phase, open work first: the phases with a running or waiting task (waiting on you, blocked, needs rerun), then the phases with other open tasks, then the phases whose tasks are all done, each folded to one line with its count ("Docs (6/6 done)") that opens on a click; inside each of these, the phases in their order. A phase with open work lists its open tasks and folds its done tasks into one line, "42 done", that opens on a click (the user's pick P9a, 2026-12-21; `doneRows` and `doneFold` of `phaseGroups`). In a phase, the running and waiting tasks come first, then the rest by their order (`phaseGroups` in `apps/web/ui/task-board/task-board-view.ts`; test: `apps/web/test/board/task-board-view.test.ts`, "open work first", "folded"). A project's Tasks tab is the same board. A row (or its **Comment (n)** button) opens the **task detail dialog**: status, phase, owner, note, outcome and evidence, acceptance gates, what it depends on and what needs it, and the comment thread.
- **Comments** on a doc block, the Plan document, a Task board row or a Key finding each become (or join) one comment batch per document in Pending review, so the user sends everything with one **Move to pickup** ([`data-and-inbox.md`](data-and-inbox.md), "Comments on documents become review items").
- **Move to pickup** is the user's two-step confirm that moves a reviewed item from `pending/` to `pickup/`: the signal the main session acts on.
- **Complete** approves an item that needs no change: it lands in Ready for pickup marked complete and the main session gets one fixed message to archive it ([`data-and-inbox.md`](data-and-inbox.md), "Complete").
- **Tell main session to pick up** types one fixed sentence into the main session's terminal, and **Send to agent now** types the user's note beside Add comment ([`terminal-and-chat.md`](terminal-and-chat.md)).
- **Main session chat** (the Sessions tab) is the user's direct line to the main session: it types into the real terminal and reads the replies from the session's own transcript; a session never uses it itself.
- **Refresh and handoff** hands the main session or the Brainstorm session over to a fresh one, after a confirm ("Refresh and handoff" above).
- **Start Claude session**, **Resume** and **Stop session** run a plan's main session in a tmux session the dashboard owns (`apps/cli/session.ts`), and **Start chat session** runs it as a chat session ([`terminal-and-chat.md`](terminal-and-chat.md)).
- **Danger zone** (the bottom of a plan page): **Mark plan done** or **Reopen plan**, and **Delete plan**, which asks for the id and moves `plans/<id>/` to `plans/_deleted/`, refused while the main session is alive, items are in pickup or comments are open.

## Task board pills and section looks

- **Task detail dialog.** Click a task row (or press Enter on it) to open the task's **dialog**, the same dialog that holds the task's comments: its status, id, phase, owner and update time, the note, the outcome and evidence, the acceptance gates, what it **depends on** and what it is **required by** (each a link that opens that task in the same dialog), the owned paths and the spec file, then **Comments (n)** with the composer (the row's Comment button still opens it, straight into the composer when there are none). The details come from `plan.json` (merged into each task in the snapshot as `dependsOn`, `gates`, `paths`, `outcome`, `evidence`, `spec`, `verified`), so a plan without a `plan.json` shows just the board fields.
- **Status pills.** In the header of the Task board (left sidebar, above the list so they do not scroll away) one pill per status that still has tasks shows how many are not done: **Running**, **Waiting on you**, **Blocked**, **Pending** (a "ready" task counts as pending; done and draft tasks are not counted). **Click a pill to jump to a task of that status**: the board scrolls to it and it flashes; click again for the next one (it wraps round, and the pill's tooltip says "2 of 4 Pending: click for the next"). Drafts keep their own list above the board.
- **Review sections.** **Ready for pickup** has a blue left edge (waiting on the main session). **Picked up (in progress)** has an **animated border** (a slow pulse between blue and green with a soft glow) while at least one item is picked up, so you can see the main session is working; it stops when nothing is in progress, and with "reduce motion" set in the system it is a plain green border.

## Attention banner

Above the tabs, an amber banner says "2 questions waiting for your review" (with an **Open review** button, or **Open it** for a single item) and shows on every tab. It is derived, not written: it counts every item still in `pending/`, opens the first item's card in the sidebar's Review and scrolls to it when clicked, disappears the moment items are moved to pickup, and is hidden at zero. `meta.waitingOnUser` in `state.json` is not read.

## Run it (details)

```
cd agent-planner-dashboard && bun install && bun run build   # what `daemon.ts up` does for you when they are missing
bun "$AGENT_PLANNER_HOME/apps/cli/daemon.ts" start
```

`bun run build` builds the whole page (Svelte 5 via Vite, from `apps/web/ui/`) into `apps/web/public/dist/app.js` and `app.css`.
Without the build the pages show a notice that says the page app is not built; the API, the CLIs and the hooks work without it.
The server also starts without `node_modules`: the SQLite index is Bun's built-in `bun:sqlite`, so only `ws` is missing and the page stays on SSE (see "Realtime transport").

Then open <http://127.0.0.1:4173>: for a repo on the machine's list it is the machine server's home, every dashboard on the machine with a link to each; one dashboard's plan list is <http://127.0.0.1:4173/d/<name>/> and one plan <http://127.0.0.1:4173/d/<name>/plan/launch>, and every page header has a switcher between the dashboards. A server of one data folder serves its pages unprefixed (<http://127.0.0.1:4173/plan/launch>). The server binds `127.0.0.1` only; it is
never reachable from another machine.
When it cannot bind its port (another process holds it), it prints `cannot listen on 127.0.0.1:<port>` and exits 1, so no process with no port is left behind (`apps/server/server.ts`; `e2e/core/hardening.test.ts`).

## Switches

Environment variables of the dashboard's process: set them where it starts (your shell for `daemon.ts up`, or the project's `.claude/settings.local.json` `env` block for the hooks that start it).
On the machine server `DASHBOARD_HEADLESS`, `_CHAT`, `_NUDGE`, `_SESSION_START`, `_TRANSPORT`, `_CLAUDE_BIN` and `_PEER_POLL_MS` are each dashboard's own, set with `daemon.ts set <switch> --trace new` in its `.runtime/daemon-settings.json`; the server's environment counts only for a server of one data folder (decision D7; [`daemon-and-hooks.md`](daemon-and-hooks.md), "The daemon").

| Switch | Default | Effect | Details |
|---|---|---|---|
| `AGENT_PLANNER_SERVER_PORT` | `4173`, or the port the machine server's record names | The machine server's one port, for every listed dashboard | [`daemon-and-hooks.md`](daemon-and-hooks.md), "The daemon" |
| `DASHBOARD_PORT` | `4173` | The port of a server of one data folder (a repo off the list, a test); ignored for a listed repo | [`daemon-and-hooks.md`](daemon-and-hooks.md), "The daemon" |
| `DASHBOARD_HEADLESS` | off | `on` turns the chat engine on and lets `daemon.ts up` install the pinned Agent SDK (the variable, or the dashboard's own `daemon.ts set headless on`; the server notices a flip of that setting, or the SDK appearing, within a second, with no restart); with it off the chat start buttons do not appear | [`terminal-and-chat.md`](terminal-and-chat.md), [`daemon-and-hooks.md`](daemon-and-hooks.md) |
| `DASHBOARD_CHAT` | on | `off` removes chat sending, keys, the terminal screen view **and** the chat engine; reading the conversation stays | [`terminal-and-chat.md`](terminal-and-chat.md) |
| `DASHBOARD_NUDGE` | on | `off` removes the "Tell main session to pick up" route | [`terminal-and-chat.md`](terminal-and-chat.md) |
| `DASHBOARD_SESSION_START` | on | `off` removes `POST /api/session/start` and `/api/session/stop` and the **Start Claude session**, **Resume** and **Stop session** buttons; it also refuses `POST /api/chat/start` (`403`) and hides **Start chat session** and **Resume in chat**, while a chat session that already runs keeps running | [`terminal-and-chat.md`](terminal-and-chat.md) |
| `DASHBOARD_AUTOPILOT` | on | `off` makes `POST /api/autopilot` refuse turning autopilot on (`403`) and shows the project page's toggle as disabled; turning it off stays possible; in the CLIs and the hooks it is an alias of the `autopilot` add-on being off, so every card and merge waits ([`../addons/autopilot.md`](../addons/autopilot.md), "What off means"). A server of one data folder reads it from its environment; on the machine server it is not yet a `daemon.ts set` switch, so it comes from the server's own environment | [`routes-and-security.md`](routes-and-security.md), "Security notes" |
| `DASHBOARD_CLAUDE_BIN` | `claude` on `PATH` | The `claude` that `session.ts` and the chat host run; tests point it at `packages/test-support/fake-claude-cli.mjs` | [`daemon-and-hooks.md`](daemon-and-hooks.md) |
| `DASHBOARD_PEER_POLL_MS` | `10000` | How often the server asks Orca about one owner's peers (read-only `orca orchestration` commands) while a page that shows them is open | [`terminal-and-chat.md`](terminal-and-chat.md) |
| `DASHBOARD_WORKTREE_POINTERS_DIR` | `~/.cache/agent-planner/worktrees` | Where `peers.ts open` writes the pointer files that let a child worktree find the main checkout's data folder (tests set it) | [`terminal-and-chat.md`](terminal-and-chat.md) |
| `DASHBOARD_EVAL_JUDGE_MODEL` | `haiku` | The model the harness eval's judge asks about wording; not a switch of the server | [`testing.md`](testing.md) |
| `DASHBOARD_EMBEDDER` | `transformers` when installed, else off | `transformers`, `ollama` or `off`: the context library's embedder | [`addons/library.md`](../addons/library.md), "The switches" |
| `DASHBOARD_LIBRARY_WORKER` | on | `off` turns off the library's worker and verifier together | [`addons/library.md`](../addons/library.md), "The switches" |

Mostly for tests: `DASHBOARD_ROOT`, `DASHBOARD_DB_PATH`, `DASHBOARD_COMMENTS_PATH` and `DASHBOARD_PLAN_TITLE` (per-plan overrides, `apps/server/src/plans.ts`), `DASHBOARD_PLANS_BASE` (`packages/core/src/storage/locations.ts`), `DASHBOARD_HOOK_STATE_DIR` (`packages/core/src/storage/runtime-dir.ts`), `CLAUDE_PROJECTS_DIR` (where transcripts are read, `packages/core/src/storage/sessions.ts`), `DASHBOARD_NO_POLL=1` (no git polling and no repo watcher) and `DASHBOARD_WATCH_ROOT` (watch this folder instead of the project root; the projects' other repos are still watched; both `apps/server/server.ts`).

## Detail page and deep links

A review item (pending, picked up, archived, a comment batch) and a doc each have a **detail page**:
`#review/<id>`, `#docs/<name>` (`#docs/global:<name>` for a global doc; the old `#reports/<id>` still opens the doc; open the dashboard with that hash, or copy the address, which on the machine server carries the dashboard's `/d/<name>/`). Every long
item is **collapsed to a preview** in its list (the summary line; click the title to show or hide the body), and
**Open** goes to the page, which shows the full body (markdown with images and a contents list, or an HTML page
in its locked frame), the comments, the trace and status, **Back to list**, and **Previous / Next**
(within the same list: the same Review section, or the docs order). It works for Picked up and Archived items
too: an archived item shows its comments read-only (move it back to review to comment). Comments work the same on all of them: on a
block, on a **table row or list item** (a small Comment button appears on the row, on hover; its comments sit right under it,
stored with `block` and `row`), or on the whole thing (**Comment on this item** / **Comment on the whole document**); an
archived item shows its existing comments without buttons. The header's
"Open comments" badge jumps to the detail page holding the first open comment. Clicking a tab leaves the detail page.

**A detail page never takes the Main session chat away** (`ui/detail/detail-layout.ts`, `ui/tabs/route.svelte.ts`; the body gets `detail-open`).
The detail is a **floating panel on the left, like Gmail's compose window** (the user, 2026-12-17: "move the open detail into a sidebar in the left, instead of open it in middle with the chat window", "a sidebar render front of the left column", "you know a sider dialog like a gmail float button open a writing email prompt sidebar ?", "full height for me", "full from the left too").
It is fixed flush against the left edge of the window at full height (520 px wide, a shadow on its right side only, no rounded corners on the attached sides), drawn in front of the left column, which stays mounted under it; it is not modal (no backdrop, no focus trap), so the page behind stays usable and the middle column, the active tab's panel and the chat neither move nor change width.
Its title bar (`DetailPanel.svelte`) shows the item's or doc's title and three buttons: **minimize** (folds the panel to its title bar, 320 px, flush left at the bottom; a click on the bar opens it again), **expand** (a larger, centered 1000 px panel; again shrinks it) and **close** (also Escape, not inside a field or a dialog).
Opening another detail replaces the content (one panel, never stacked) and opens a minimized panel; closing gives the focus back to where it was.
From 701 px to 1359 px the panel takes the full width and height, minimize and close still work (`ui/detail/detail-layout.ts`, `public/style.css`).
On a phone (700 px or less) the detail is a **drawer from the bottom** (the user, 2026-12-21: "panel should be a drawer from bottom to top", picks P11b with P11a's folded Contents and sticky actions): it slides up over the page, which is dimmed but stays in sight, with a grabber on top (a tap folds or opens it, a drag of 48 px moves it a step), the title bar, minimize and close (no expand), and a tap on the dimmed page closes it.
Inside it Contents is one folded line (a tap opens the list) and the card's actions are one row stuck to the bottom, always on screen (a long set wraps to a second row).
Folded, the drawer is a bar at the bottom and the page gets 56 px of room under its end, so it never covers the chat composer (`DetailPanel.svelte`, `DocBody.svelte`, `public/style.css`, `@media (max-width: 700px)`).
Panels are hidden, never unmounted, so the chat's draft, scroll and focus survive opening and closing a detail; opening a detail never switches tabs.
**Back to list**, the browser's Back and **Escape** (not inside a field or a dialog) close it; a deep link still opens it.

**Every image enlarges on click** (Esc, a click outside or Close closes it; **Actual size** toggles between fit-to-window
and the image's own size, scrolling inside the dialog): review item attachments and inline images, markdown images in
docs, and the images of an HTML page, which sit in a locked frame whose clicks cannot reach the page, so they
are also listed in a gallery under the frame (in document order, with their alt text) and enlarge from there.

**One footer on every card** (the session summary card's is the model; `review/CardFooter.svelte`, places in `detail/detail-actions.ts`): on the left one quiet link (the review list: To pickup, Open to decide, Open for a ticket with the improvement add-on off, Move back to review; the detail page's bar: the Comment on this item button), on the right, grouped with one gap and never spread across the row, Delete (quiet red text, first, confirmed), then the secondary buttons, then the one primary, rightmost.
The primary is Approve (a ticket, after Reject), Mark complete or Complete (a question or review, after Discard), Turn into a task (an ask, after Mark ready or Reopen and Mark complete), Confirm delete (a requested delete, after Keep) and Complete session (a summary, after Status).
A list row is always one line in the 312 px sidebar, so the buttons that do not fit stay on the detail page's bar only: Move to Brainstorm (a question or review) and Mark ready or Reopen (an ask) are secondary buttons there, before the primary; a confirm question takes a full line above the row.
All of them stay the user's own clicks with their confirm steps ([`data-and-inbox.md`](data-and-inbox.md)).

A review item linked to code shows an **Item** / **Changes** switch under its title ([`code-diff.md`](code-diff.md)).
`#changes` opens the Main session's Changes view, and `#changes/<sha>` scrolls it to that commit (the git viewer's).
A commit sha, or the id of a review item on the page, in a chat reply is a link: to that view, or to the item's detail page.

Every tab of a page has a hash, so a link opens it: `#main`, `#overview`, `#docs`, `#plan`, `#traces` and `#chats` on a plan page, and `#main`, `#plans`, `#map` (the `map` add-on's), `#tasks`, `#docs`, `#traces` and `#chats` on a project page.
A hash for a tab the page does not have is ignored; `#docs/<name>` is still a doc's detail page and `#review/<id>` an item's.
Choosing a tab by click or key sets its hash with `replaceState`, so the address links to the tab without adding history entries.
On a plan in a project the back link reads "← <project title>" and opens the project page; a plan in no project keeps "← All plans", and a sub plan keeps its parent-task link.
The plan bar's other-plans list shows the plans of the same project first, under "In this project:", then the rest under "Other plans:".
