<!--
Paste this block into the project's AGENTS.md / CLAUDE.md after running:
  bun "$AGENT_PLANNER_HOME/apps/cli/init.ts" <project dir> [--port <n>] [--write-settings]
Replace the two paths below with the absolute paths init.ts printed.
-->

## Agent planner dashboard

This project tracks agent work (plans, pending review, pickup, docs, comments) with the
agent-planner-dashboard. Load the **agent-planner** skill at the start of a session that drives a plan.

- `AGENT_PLANNER_HOME` = `<absolute path to the agent-planner-dashboard code repo>` (server, cli, hooks)
- `AGENT_PLANNER_DATA` = `<absolute path to this project>/.agents/dashboard` (plans/ and .runtime/, this project's own data)
- `DASHBOARD_PORT` = `4173` (only set this if the project pinned a non-default port)

Every dashboard command is `bun "$AGENT_PLANNER_HOME/apps/cli/<name>.ts" ...` and needs `--plan <id>` (plans are
created with `plans.ts create`, not by hand) plus a session id and trace id on anything that changes state
(see the skill for the exact rules).
