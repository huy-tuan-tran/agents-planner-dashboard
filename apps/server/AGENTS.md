# Dashboard server - Agent Guide

The server (`server.ts`, `src/router.ts`, `src/routes/`) serves the pages and the API on loopback, polls the data folder and Orca, and runs the chat engine (the `chat-engine` add-on, `src/addons/chat-engine/`; its own guide: `src/addons/chat-engine/chat-host/AGENTS.md`).
Every route, its guard and what each write may do are in `specs/core/routes-and-security.md`; the rules that cross apps are in the root `AGENTS.md`.

## Dashboards and their context

- One process serves one dashboard (a server of one data folder) or every listed one (`server.ts --machine`, `src/machine.ts`); a request names its dashboard with `/d/<name>/` (`src/dashboard-path.ts`, `src/http-server.ts`), and every route, poller and push takes that dashboard's context.
- **Per-dashboard state lives on the context** (`src/context.ts`), started and disposed whole by `src/registry.ts`: never a module-level Map, Set, `let` or activity log in `src/`, and folders are read from the context, never the environment (`test/core/server-state.test.ts` enforces both).
- A process the server starts for a dashboard gets that dashboard's folders and switches (`src/switches.ts`, `dashboardEnv` and `switchEnv`), never the environment of the project that started the server (`specs/core/overview.md`, "Switches").

## Requests

- Every write goes through a guarded route (`src/http.ts`), and a request names a plan, a project, `global` or an id, never a path, a command or a terminal handle (`specs/core/routes-and-security.md`, "Security notes").
- The archive is read through `GET /api/archive` (`src/routes/archive.ts`, a page and an item id, never a path) and the snapshot carries only `archived`, a count; a route that needs an item by id uses `pendingStore.readItem`, which finds an archived card, not `runtime.pending`. `POST /api/data/prune` (`src/routes/data.ts`) is the user's click: loopback only, a preview unless `dryRun: false` with `confirm: true`; never call it for the user. The server's start and a daily timer (`registry.ts` `runArchive`) run the archive for cards only (`specs/core/archive.md`; the board is the CLIs'). The server's start migrates a flat `done/` and a multi-month `trace.jsonl` / `history.jsonl` (`migrateArchive`, `migrateLogs` in `plan-runtime.ts`).
- The server is the one writer of a plan's `verify-choice.json` (`POST /api/plans/verify-choice`); the CLIs and the hooks only read it.
- The server is the one turner-on of a project's autopilot switch (`POST /api/autopilot`, `src/addons/autopilot/autopilot.ts`, the `autopilot` add-on: `specs/addons/autopilot.md`); the CLIs only append takes (`specs/core/routes-and-security.md`, "Security notes").
- Another repo's folder is read only through the capped no-follow readers (`storage/fs-safe.ts`, `domain/dashboard-summary.ts`), summaries only, with no action on that repo (a project's own repos are this dashboard's: its home repo is its context's `repoRoot`, `src/context.ts`, and `specs/core/projects.md`, "A project across repos", says how the others are read); the machine's list of dashboards is written by the CLI, never here.

## The routes that reach a main session (the user's only)

Agents never call these (root `AGENTS.md`); what each one sends, to whom and how often is in `specs/core/routes-and-security.md`, "What can send input or start a process", and `specs/core/terminal-and-chat.md`.

- `/api/pickup/nudge`, `/api/chat/send`, `/api/chat/key`, `/api/chat/start`, `/api/chat/prompt`, `/api/chat/control`, `/api/chat/attach`, `/api/chat/clear`, `/api/chat/resume-conversation`, `/api/comments/direct`, `/api/pending/move`, `/api/handoff/start` (refresh and handoff: its messages go to the session being replaced and the fresh one, `src/handoff/`), `/api/brainstorm/transform` (the Turn into a task notice), `/api/peers/show`, `/api/session/start` and `/api/session/stop`, and the project forms of each (`project` in place of `plan`, `specs/core/projects.md`).
  `GET /api/chat` (with or without `session`), `GET /api/chat-agent`, `GET /api/chat/commands` and `GET /api/chat/conversations` are read-only and fine.
- **Every notice goes to `mainSessionFor`** (`storage/sessions.ts`), never to a session a route picked itself: a change to any of these routes keeps that, keeps its message built from ids or the user's own words, and keeps its rate limit.
- **Nothing is typed into a terminal before its screen is looked at** (`specs/core/terminal-and-chat.md`, "Tell main session to pick up"): a route that types asks `inputBlocker` and sends through `sendToMainSession` (`src/routes/terminal.ts`), with `userBlocker` only for the chat box, the pick-up button and Send to agent now, and `noticeBlocker` for the rest (`src/main-session-io.ts`); a handoff has its own checks (`src/handoff/terminal-driver.ts`).
- **`POST /api/ask/main` is the project's main session's, not the user's** (`brainstorm.ts`; `src/addons/chat-engine/routes/ask.ts`, `handleAskMain`): it serves only the session the registry holds as that project's main session, loopback only (`NETWORK_LOCAL_ONLY`), and what it sends the Brainstorm session is marked as not the user's and is never recorded in the ledger of the user's words (`packages/core/src/storage/user-messages.ts`); only `/api/ask/chat`, `/api/chat/send`, the comment routes and the UserPromptSubmit hook write it, each with the guarded user's own text, and every text the server types into a terminal is registered first (`registerSend`) so the hook never takes it for the user's; it reaches only the Brainstorm session, never a main session.
- **Peer windows are watch-only**: a request that names a peer session to send, press a key or read the screen is refused (`specs/core/terminal-and-chat.md`, "Peer sessions").

## Orca, peers, other dashboards, the library

- The server's Orca poll runs only read-only `orca orchestration` commands through `integrations/orca-orchestration.ts`, which refuses any other; the one other `orca` call is `orca terminal switch` on the user's **Show in Orca** click (`specs/addons/peers.md`). The server never starts a worker.
- Other dashboards of the machine server are read from their folders by `src/dashboards.ts` through the capped read-only summarizer, with same-origin links; nothing probes a port (`specs/core/daemon-and-hooks.md`, "Every dashboard on the machine").
- `GET /api/commit-diff` (`src/code-diff/commit-diff.ts`) serves a commit only when the item the request names names it; keep that binding and the rev-parse check (`specs/core/code-diff.md`, "Links from a summary card"; `specs/core/routes-and-security.md`, "Routes").
- An add-on's routes live in `src/addons/<id>/` and reach `src/route-table.ts` only through `src/addons/installed.ts`; each route names its owner, and a route of an add-on that is off is skipped, so it answers `404` (`specs/addons/README.md`). The library's are `src/addons/library/routes.ts`, with its `/library` page.
- The network view is the `network-view` add-on (`src/addons/network-view/`, `specs/addons/network-view.md`): `src/listener.ts` stays in the core with the listener kinds, `NETWORK_LOCAL_ONLY` and the stored verdict `networkViewAllowed` (refreshed by the listener poll), which `http-server.ts`, `router.ts` and the WebSocket upgrade read before anything is served on the network listener, so the add-on being off closes the LAN and never skips a guard.
- The context library is opened read-only; the server never writes it and never starts the embedder or Claude, it only connects to an embedder already running (`specs/addons/library.md`).

## The project Map's times

`src/addons/map/map-times.ts` (the `map` add-on) reads each history file through the capped reader and caches it by the file's mtime and size; which record gives a task its time is in `specs/addons/map.md`.

## Working here

- Restart a live dashboard after server changes: `bun "$AGENT_PLANNER_HOME/apps/cli/daemon.ts" restart` (in a listed repo it restarts the machine server, so every dashboard's pages reconnect).
- A test of a route that reaches a main session runs against a throwaway dashboard with the fake `orca` (`DASHBOARD_ORCA_BIN`, `packages/test-support/fake-orca.ts`), never a live one (`specs/core/testing.md`, "Throwaway dashboard").
- The POST guard is tested once, in one place (`test/AGENTS.md`).
