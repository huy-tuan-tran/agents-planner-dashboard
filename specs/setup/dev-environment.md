# Working on this repo

Part of the dashboard specs (the index is [`README.md`](../README.md); the setup section is [`README.md`](README.md) here).
Setting up this repo itself for a change, as opposed to setting it up in a project ([`install.md`](install.md)).
The rules each command keeps are on the pages named; this page is the order and the pointers.

1. **Install and build.** `bun install` at the repo root (a Bun workspace, `package.json` `workspaces`; `engines.bun` is `>=1.4`), then `bun run build` (`apps/web`'s build into `apps/web/public/dist/`).
   The `prepare` script runs the build after an install.
   The whole page is built output: run `bun run build` again after changing `apps/web/ui/` (`apps/web/AGENTS.md`).
   The server, the CLIs and the hooks start with no install ([`install.md`](install.md), "Prerequisites").
   A new worktree of this repo gets both from the `WorktreeCreate` hook ([`worktrees.md`](worktrees.md)).
2. **Typecheck.** `bun run typecheck` stays clean for what you touched (`package.json` `typecheck`).
3. **Test by what changed.** `bun run test:changed` after a task, `bun run test:e2e` after a major change; the six levels, the selection rules and where a new test goes are in [`testing.md`](../core/testing.md), "Running them", and `test/AGENTS.md`.
4. **Restart a live dashboard after server changes.** `bun "$AGENT_PLANNER_HOME/apps/cli/daemon.ts" restart` (in a listed repo it restarts the machine server, so every dashboard's pages reconnect; `apps/server/AGENTS.md`; the daemon is in [`daemon-and-hooks.md`](../core/daemon-and-hooks.md)).
5. **Check a UI change on a throwaway dashboard.** A separate port and a scratch data folder with the fakes, never the live dashboard and never the user's buttons ([`testing.md`](../core/testing.md), "Throwaway dashboard"; the browser check is in `apps/web/AGENTS.md`, "Working here").
