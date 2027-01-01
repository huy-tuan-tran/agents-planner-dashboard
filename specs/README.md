# Specs

The whole-app docs: what the dashboard does and why, each behaviour cited to the code that does it.
They are the source of truth: the skills and the agent guides (`AGENTS.md`) follow them, and the specs point only at the code and at each other.

## Start here

[`workflow.md`](core/workflow.md) is the agent's side from a session's start to its end: who is who, starting a session and gathering its context, the work loops, finishing a plan and ending a session.
Every other page is a reference for one area, linked from the workflow step that uses it.

## The pages

### Core: `core/`

The pages for what every dashboard has: plans and the board, the inbox, handoff cards, docs, the daemon and hooks, routes and security.
Each add-on's behaviour is on its own page under `addons/`; the core pages keep a one-line pointer where a section moved.

| Page | What it holds |
|---|---|
| [`workflow.md`](core/workflow.md) | The workflow, in order: roles and channels (a session on this dashboard's own code included), session start and context, plan and tasks, working and the board, asking the user, handling pickup items, docs, sub plans, peers and subagents, verify tasks, `/loop`, improvements, finishing a plan, ending a session, session and trace ids, the rules |
| [`overview.md`](core/overview.md) | The page: what it shows and where the data comes from, locations and the data folder's layout, realtime, alerts, tabs, the review sidebar, what the user does on the page, the task board pills, the attention banner, running it, every switch, Refresh and handoff, the detail page and deep links |
| [`plans-and-sessions.md`](core/plans-and-sessions.md) | Plans and tasks: editing them with `plan.ts`, strict and wildcard tasks, verify tasks, the look back, session and trace ids, several plans and the page map, plan status and drafts, sub plans, the registry, the main session per plan, crash recovery |
| [`data-and-inbox.md`](core/data-and-inbox.md) | The data and the inbox: `state.json`, comments and Send to agent now, handoff cards, docs (`docs.ts`, the Docs tab, global docs, images and HTML pages), pending review (Complete, archived tags, the decision table, the standard, storage), screenshots, comment batches, images in items, the plan and the Plan document; also autopilot (which question cards it takes, the summary card, a reopened choice) |
| [`data-lifecycle.md`](core/data-lifecycle.md) | The data lifecycle: what a refresh reads (live cards and an archived count), the archive (month folders, the index, the paged Archived list and its search, the migration), monthly logs, the board archive, resume doc folding, what expires on its own, and Prune on the user's click or words |
| [`archive.md`](core/archive.md) | The archive: the one rule (everything in the latest active month stays live, no count), what is archivable (done tasks, done plans, archived cards), the month of each item, when it runs (server start and daily), `archive.ts status\|run\|list\|restore` |
| [`projects.md`](core/projects.md) | Projects: where one lives, membership, the two session levels, plan sessions and task peers through Orca, docs in the project, tasks on a project, improvement tasks, a project across repos (git views and peers per repo), adopting an umbrella plan, the project page and its Map |
| [`terminal-and-chat.md`](core/terminal-and-chat.md) | Reaching the main session: the pick-up button, terminal transports, the Main session chat (the `/` menu, menus answered from the screen view, `/clear` and `/resume`), the chat engine and its sandbox, project chat sessions, the Brainstorm session, Handoff, peer sessions, rich content in replies |
| [`daemon-and-hooks.md`](core/daemon-and-hooks.md) | The Claude hooks and what each prints, the daemon and its commands, every dashboard on the machine, the Agent SDK, the sync reminder, the finish check, the tool guard |
| [`routes-and-security.md`](core/routes-and-security.md) | Every route, the security notes (what can send input or start a process), the processes and the network, concurrency and atomic writes, the peer routes |
| [`code-diff.md`](core/code-diff.md) | The git viewer: a review item's, a commit's and the chat's code changes (the `code-diff/` folders) |
| [`testing.md`](core/testing.md) | The tests: which command when, kinds and features, what each file covers, the throwaway dashboard, the harness eval |
| [`agent-setup.md`](core/agent-setup.md) | A pointer to the setup pages below, kept for the skill's references |

### Setup: `setup/`

Everything about setting the dashboard environment up ([`setup/README.md`](setup/README.md) has the order).

| Page | What it holds |
|---|---|
| [`setup/install.md`](setup/install.md) | Setting the dashboard up in a project, for an agent: prerequisites, the steps, the first run, the checklist, troubleshooting |
| [`setup/settings-and-hooks.md`](setup/settings-and-hooks.md) | The settings block, the eight hooks and the linked skills `init.ts` writes |
| [`setup/projects-and-repos.md`](setup/projects-and-repos.md) | Several projects at once, a project across repos |
| [`setup/worktrees.md`](setup/worktrees.md) | Peer and subagent worktree setup |
| [`setup/dev-environment.md`](setup/dev-environment.md) | Working on this repo: build, typecheck, tests, restart, the throwaway dashboard |

### Add-ons: `addons/`

The add-ons, each with one on/off switch.

| Page | What it holds |
|---|---|
| [`addons/README.md`](addons/README.md) | The list and the switch, the page's registry, the server's and the CLI's gateways |
| [`addons/library.md`](addons/library.md) | The context library (the `library` add-on, and what off means): items, chunking, search and the verifier, the embedder, the worker, the eval, the page, the switches |
| [`addons/math.md`](addons/math.md) | Math in replies, docs and review items |
| [`addons/map.md`](addons/map.md) | The project Map |
| [`addons/chat-visuals.md`](addons/chat-visuals.md) | Diagrams, charts and mockups in the chat |
| [`addons/harness-eval.md`](addons/harness-eval.md) | The harness eval |
| [`addons/chat-engine.md`](addons/chat-engine.md) | The chat engine and the Brainstorm session (the `chat-engine` add-on, and what off means) |
| [`addons/autopilot.md`](addons/autopilot.md) | Autopilot: the project switch that takes question cards, keeps merges and writes the summary card, and what off means |
| [`addons/improvement.md`](addons/improvement.md) | Improvement tasks and their tickets (the `improvement` add-on, and what off means) |
| [`addons/peers.md`](addons/peers.md) | Peer sessions: Orca workers, delegated sessions, the Sub chats tab and their hook lines (the `peers` add-on, and what off means) |
| [`addons/network-view.md`](addons/network-view.md) | The dashboard on the LAN (the network view) |

### Beside them

| Page | What it holds |
|---|---|
| [`decisions.md`](decisions.md) | The user's decisions, newest first: what was decided, why, the trade-off, where it is specified and the commit |
| [`templates/`](templates/) | The files setup copies into a project |


Ideas not built yet are Brainstorm asks, not a file: an agreed idea is an `open` ask, a wishlist idea (still to discuss) has the status `idea` ([`core/data-and-inbox.md`](core/data-and-inbox.md), "Brainstorm").
They describe what is not built yet, so they cite no code, and no other page points at them as the way things work.

## Writing a spec

- Cite the code for a behaviour (a path, a function or a constant by name), and name a constant rather than quoting its value.
- One home per topic: link the page that holds it rather than repeating it.
- Never defer to a skill or an agent guide: they follow the specs, and when one disagrees with a spec, the spec or the code is right and the other is fixed.
- A decision the user makes gets an entry in [`decisions.md`](decisions.md) (the date, what, why, any trade-off they accepted, the page and the commit); the page states the behaviour and may name the date.
  A decision that changes an earlier one adds a new entry naming it, and the old entry stays.
- One sentence per line.
