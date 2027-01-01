# Agent Planner Dashboard

A local-only dashboard for a main Claude session and a user to work through plans, tasks, a review inbox and comments.
It shows the task board, reviews and docs for one or more plans and lets the user and the main session talk through one inbox, served on `127.0.0.1` only.
What the page can write, and what it can start, is in [`specs/core/routes-and-security.md`](specs/core/routes-and-security.md).
It runs on Bun >= 1.4 and is written in TypeScript; the server, the CLIs and the hooks start with no install, and `bun install && bun run build` builds the pages ([`specs/core/overview.md`](specs/core/overview.md), "Run it (details)").

- **Agents working on this code:** [`AGENTS.md`](AGENTS.md) (the layout, where each feature lives, the rules that cross apps).
- **Roles, channels between sessions and the workflow** from a session's start to its end: [`specs/core/workflow.md`](specs/core/workflow.md).
- **Setting it up in a project** (for an agent): [`specs/setup/install.md`](specs/setup/install.md); all of setup is indexed in [`specs/setup/README.md`](specs/setup/README.md).
- **Agents in a project that uses the dashboard** follow the [`agent-planner` skill](skills/agent-planner/SKILL.md), which setup links into the project.

## Quick start

```
cd agent-planner-dashboard && bun install && bun run build                       # 1. install
bun "$AGENT_PLANNER_HOME/apps/cli/init.ts" /path/to/your-project --write-settings    # 2. point a project at this code
# start a Claude session in that project (the SessionStart hook brings the dashboard up), or by hand:
bun "$AGENT_PLANNER_HOME/apps/cli/daemon.ts" up                                      # 3. start
bun "$AGENT_PLANNER_HOME/apps/cli/plans.ts" create launch "Launch the thing" --trace new   # 4. first plan (from an agent session)
open http://127.0.0.1:4173/plan/launch                                           # 5. open the page
```

- **What `init.ts` sets up** (the three locations, the hooks, the project's port on the machine's list of dashboards): [`specs/setup/settings-and-hooks.md`](specs/setup/settings-and-hooks.md); the locations and the data folder's layout: [`specs/core/overview.md`](specs/core/overview.md), "Locations".
- **The hooks and the daemon** (what starts and stops the dashboard, what each hook prints): [`specs/core/daemon-and-hooks.md`](specs/core/daemon-and-hooks.md).
- **The chat engine** (the page runs the main session itself, off by default, `DASHBOARD_HEADLESS=on`): [`specs/addons/chat-engine.md`](specs/addons/chat-engine.md), "Chat engine". Anyone who can reach `127.0.0.1:<port>` can read the conversation and answer its permission cards, so do not share the dashboard ([`specs/core/routes-and-security.md`](specs/core/routes-and-security.md)).
- **Every switch** (environment variables of the dashboard's process): [`specs/core/overview.md`](specs/core/overview.md), "Switches".

## Documentation

The full behaviour is in [`specs/`](specs/README.md), the source of truth for every other doc: start with [`specs/core/workflow.md`](specs/core/workflow.md), the workflow from a session's start to its end.
The reference pages, one area each:
[`overview.md`](specs/core/overview.md) (the page, locations, switches),
[`plans-and-sessions.md`](specs/core/plans-and-sessions.md) (plans, tasks, sessions),
[`data-and-inbox.md`](specs/core/data-and-inbox.md) (the data, the inbox, docs),
[`projects.md`](specs/core/projects.md),
[`terminal-and-chat.md`](specs/core/terminal-and-chat.md) (reaching the main session, peers),
[`daemon-and-hooks.md`](specs/core/daemon-and-hooks.md),
[`routes-and-security.md`](specs/core/routes-and-security.md) (routes, security, processes and network),
[`addons/library.md`](specs/addons/library.md),
[`testing.md`](specs/core/testing.md),
[`setup/install.md`](specs/setup/install.md) (setting it up in a project),
[`decisions.md`](specs/decisions.md) (the user's decisions, newest first, with why and the commit).
What each page holds is in [`specs/README.md`](specs/README.md); ideas not built yet are Brainstorm asks (the wishlist ones carry the status `idea`).
The tests, and which command to run when: [`specs/core/testing.md`](specs/core/testing.md).
