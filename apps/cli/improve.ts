#!/usr/bin/env bun
// Improvement tasks and their tickets: any session proposes one here, and nothing starts until the user approves the ticket
// (specs/core/projects.md, "Improvement tasks").
//   bun $AGENT_PLANNER_HOME/apps/cli/improve.ts propose --ticket-file <md> --cause "<one line>" --source "<plan id | eval run id | plan:card>" [--rule <tag>] --task "<title>" [--task "<title>" ...] [--project <id>] [--new-evidence "<what is new>"] --trace <id|new>
//   bun $AGENT_PLANNER_HOME/apps/cli/improve.ts list [--project <id>]
//   bun $AGENT_PLANNER_HOME/apps/cli/improve.ts approve|reject <task id | ticket id> [--user-msg <id>] [--project <id>] --trace <id|new>
//   bun $AGENT_PLANNER_HOME/apps/cli/improve.ts autopilot-check <task id | ticket id> [--project <id>]   (re-runs autopilot's decision on a waiting ticket, takes nothing, records why it waits)
// Where a proposal lands, what it needs and refuses, and how `--user-msg` is checked: specs/core/projects.md, "Improvement tasks". `approve` and
// `reject` run only from the project's registered main session; without `--user-msg` they only record a decision the user already made by click,
// except that while the user's autopilot switch is on for the project, `approve` takes a ticket still waiting when it passes autopilot's checks.
// `propose` itself runs that same decision on the ticket it just wrote while the switch is on: a take is approved as `approve` would, a wait is recorded as `autopilot-check` does.
// The body is the improvement add-on's (src/addons/improvement/main.ts, specs/addons/improvement.md): with the add-on off, improve.ts exits 3 before
// it loads any of it, so nothing is proposed, listed or decided. The gate that holds an improvement task until its ticket is approved stays
// enforced by plan.ts whatever the switch says.

import { offRefusal, runImprovementCli } from './src/addons/installed.ts';

const refusal = offRefusal('improvement', 'improve.ts');
if (refusal) {
	console.error(refusal);
	process.exit(3);
}
await runImprovementCli();
