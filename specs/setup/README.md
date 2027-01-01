# Setup

Part of the dashboard specs (the index is [`README.md`](../README.md)).
Everything about setting the dashboard environment up, in one place: a project that uses the dashboard, the settings and hooks that connect it, projects across repos, worktrees, and this repo's own development environment.
The behaviour a setup gives (what the hooks do, what a project is) stays on the core pages these link.

## The order

1. Install the dashboard in a project: [`install.md`](install.md).
2. The settings, hooks and skills that install writes: [`settings-and-hooks.md`](settings-and-hooks.md).
3. Several projects on one machine, or one project across repos: [`projects-and-repos.md`](projects-and-repos.md).
4. Worktrees of a set-up project (a peer's, a subagent's): [`worktrees.md`](worktrees.md).
5. Working on this repo: [`dev-environment.md`](dev-environment.md).

| Page | What it holds |
|---|---|
| [`install.md`](install.md) | Prerequisites, `init.ts` and the steps in order, the first run, the verification checklist, troubleshooting |
| [`settings-and-hooks.md`](settings-and-hooks.md) | The `.claude/settings.local.json` block, the merge rules and reruns, the eight hooks, the linked skills |
| [`projects-and-repos.md`](projects-and-repos.md) | Several projects on one machine server; `init.ts --project`, `--check`, `--discover` |
| [`worktrees.md`](worktrees.md) | Peer worktrees (`orca.yaml`, `worktree-setup.ts`), subagent worktrees (the `WorktreeCreate` and `WorktreeRemove` hooks), what is linked, installed and built |
| [`dev-environment.md`](dev-environment.md) | Install, build, typecheck, tests, restart and the throwaway dashboard for a change to this repo |

[`core/agent-setup.md`](../core/agent-setup.md) is a pointer to these pages, kept because the agent-planner skill's references cite that path.
