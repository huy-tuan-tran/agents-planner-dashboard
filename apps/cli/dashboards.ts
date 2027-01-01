#!/usr/bin/env bun
// The machine's list of dashboards (packages/core/src/storage/dashboard-list.ts): every repo that uses the dashboard, so each dashboard's plans
// page and `--all` on plans.ts list and pending.ts list can find the others. init.ts adds a repo when it sets one up; this CLI covers the rest.
//   bun $AGENT_PLANNER_HOME/apps/cli/dashboards.ts list [--json]      (read only: the machine server's state, then each dashboard's URL on it
//                                                  and the review items waiting on you)
//   bun $AGENT_PLANNER_HOME/apps/cli/dashboards.ts add [<dir>] [--port <n>] [--name <name>] [--data <dir>] --trace new
//                                                  (<dir>: the project folder, default the current one; its .agents/dashboard or .agents/planner
//                                                  is registered, or the data folder --data names; the machine server serves every listed one on
//                                                  its one port (plan j-one-port), so --port is only for a server of one data folder)
//   bun $AGENT_PLANNER_HOME/apps/cli/dashboards.ts remove <name> --trace new
//   bun $AGENT_PLANNER_HOME/apps/cli/dashboards.ts open [<project>] [--run]
//                                                  (the entry point: prints the `! bun .../dashboards.ts open <project> --run` line to paste in a
//                                                  Claude Code prompt, `cd '<home repo>' && claude` and the project's dashboard URL; no project
//                                                  lists every project with its home repo and that line; a near-miss name suggests the closest; --run
//                                                  starts claude there, in a new Orca terminal inside Orca, else in this terminal; read only
//                                                  otherwise, no session or trace id; an unknown project lists the known ones)
//   bun $AGENT_PLANNER_HOME/apps/cli/dashboards.ts prune --trace new  (drops the entries that no longer pass their checks: a data folder gone)
// add, remove and prune need a session id and a trace id, and record a dashboards.<verb> event in this repo's <data folder>/global/trace.jsonl
// (the added repo's when this folder has none). AGENT_PLANNER_REGISTRY names another list file (the tests set it). This CLI makes no network
// request: `list` reads the machine server's state from its record (server.json beside the list) only.

import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { flagValue } from '@agent-planner/core/domain/cli-args.ts';
import { reviewItemsWaiting, summarizeDashboard } from '@agent-planner/core/domain/dashboard-summary.ts';
import { delegateRefusal } from '@agent-planner/core/domain/delegate-guard.ts';
import { appendTraceEvent, parseCaller } from '@agent-planner/core/domain/trace.ts';
import { DEFAULT_PORT, processAlive } from '@agent-planner/core/integrations/daemon.ts';
import { machineDashboardUrl, machinePort, readMachineInfo } from '@agent-planner/core/integrations/machine-server.ts';
import { addDashboard, pruneDashboards, readDashboards, removeDashboard } from '@agent-planner/core/storage/dashboard-list.ts';
import { errorMessage } from '@agent-planner/core/storage/fs-safe.ts';
import { dataDir } from '@agent-planner/core/storage/locations.ts';
import { globalPaths } from '@agent-planner/core/storage/plans.ts';
import type { DashboardEntry } from '@agent-planner/core/types/dashboards.ts';
import { requireCaller } from './src/cli-caller.ts';
import { bunSpawn, handoffLine, launch, openListing, planOpen } from './src/dashboard-open.ts';
import { parsePort } from './src/dashboard-port.ts';

const USAGE = 'usage: dashboards.ts list [--json] | add [<dir>] [--port <n>] [--name <name>] [--data <dir>] | remove <name> | prune | open [<project>] [--run]   (add, remove and prune need --trace <id|new>; session: $CLAUDE_CODE_SESSION_ID or --session <id>)';
const VALUE_FLAGS = ['--port', '--name', '--data'];

function fail(message: string, code = 1): never {
	console.error(message);
	process.exit(code);
}

const [command, ...rawArgs] = process.argv.slice(2);
const caller = parseCaller(rawArgs);
const args = caller.args;
/** The arguments that are not a flag or a flag's value. */
const positionals = args.filter((arg, index) => !arg.startsWith('--') && !VALUE_FLAGS.includes(args[index - 1] ?? ''));

/** An entry from before the machine server still names a port of its own: the machine server serves it all the same. */
const legacyPortNote = (entry: DashboardEntry, port: number): string => `note: ${entry.name}'s entry still names port ${entry.port}, from before the machine server; it is served at ${machineDashboardUrl(port, entry.name)}`;

/** Records the change in this repo's global/trace.jsonl, or in `fallbackDataDir`'s when no data folder is found from here. */
function recordEvent(ids: { session: string; trace: string }, action: string, target: string, detail: string, fallbackDataDir: string | null): void {
	let base = fallbackDataDir;
	try {
		base = dataDir();
	} catch {
		// run outside any repo with a data folder: the changed repo's own folder, when there is one
	}
	if (!base) return;
	const folder = globalPaths(base).root;
	mkdirSync(folder, { recursive: true });
	appendTraceEvent(folder, { trace: ids.trace, plan: null, actor: 'agent', session: ids.session, action, target, detail });
}

async function list(asJson: boolean): Promise<void> {
	const read = readDashboards();
	const port = machinePort();
	const record = readMachineInfo();
	const machine = { port, running: record !== null && processAlive(record.pid), pid: record?.pid ?? null };
	const rows = read.entries.map((entry: DashboardEntry) => ({ name: entry.name, url: machineDashboardUrl(port, entry.name), toReview: reviewItemsWaiting(summarizeDashboard(entry)), projectRoot: entry.projectRoot, dataDir: entry.dataDir }));
	if (asJson) {
		console.log(JSON.stringify({ file: read.file, machine, dashboards: rows, skipped: read.skipped, problem: read.problem }, null, 2));
		return;
	}
	if (read.problem) console.error(`warning: ${read.file}: ${read.problem}`);
	if (rows.length === 0 && !read.problem) console.log(`No dashboards on the list yet (${read.file}): init.ts adds a repo when it sets one up, or run  dashboards.ts add <dir> --trace new`);
	if (rows.length) console.log(`machine server: ${machine.running ? `running (pid ${machine.pid})` : 'not running'} on port ${port}`);
	for (const row of rows) console.log(`${row.name}  ${row.url}  | ${row.toReview} to review  | ${row.projectRoot}`);
	for (const skipped of read.skipped) console.error(`skipped entry ${skipped.index}${skipped.name ? ` (${skipped.name})` : ''}: ${skipped.reason}`);
	for (const entry of read.entries) if (entry.port !== DEFAULT_PORT) console.error(legacyPortNote(entry, port));
}

try {
	if (command === 'list') {
		await list(args.includes('--json'));
	} else if (command === 'add') {
		if (positionals.length > 1) fail(USAGE, 2);
		const projectDir = path.resolve(positionals[0] ?? '.');
		const portText = flagValue(args, '--port');
		const parsed = portText === undefined ? null : parsePort(portText);
		if (parsed && 'problem' in parsed) fail(parsed.problem, 2);
		const ids = requireCaller(caller);
		const port = parsed?.port ?? DEFAULT_PORT;
		const data = flagValue(args, '--data');
		const { entry, created } = addDashboard({ projectDir, port, name: flagValue(args, '--name'), ...(data === undefined ? {} : { dataDir: path.resolve(data) }) });
		recordEvent(ids, 'dashboards.add', `dashboard:${entry.name}`, `${entry.dataDir}${created ? '' : ' (updated)'}`, entry.dataDir);
		console.log(`${created ? 'added' : 'updated'} ${entry.name}  ${machineDashboardUrl(machinePort(), entry.name)}  ${entry.dataDir}  (trace ${ids.trace})`);
	} else if (command === 'open') {
		const [name] = positionals;
		if (positionals.length > 1) fail(USAGE, 2);
		const script = path.resolve(import.meta.dir, 'dashboards.ts');
		if (!name) {
			for (const line of openListing(readDashboards().entries, script)) console.log(line);
			process.exit(0);
		}
		// The new session would run without a delegated session's limits.
		const delegated = args.includes('--run') ? delegateRefusal('starts another session') : null;
		if (delegated) fail(delegated);
		const plan = planOpen(name, readDashboards().entries, machinePort(), process.env);
		if (plan.kind === 'unknown') fail(`no dashboard named "${name}" on the list${plan.suggestion ? `; did you mean ${plan.suggestion}? (${handoffLine(plan.suggestion, script)})` : plan.known.length ? `; known: ${plan.known.join(', ')}` : ' (it is empty: init.ts adds a repo when it sets one up)'}`);
		if (plan.kind === 'missing-repo') fail(`${plan.name}'s home repo is missing on disk: ${plan.repo} (dashboards.ts prune drops the entries that no longer pass their checks)`);
		if (args.includes('--run')) {
			console.log(`starting claude in ${plan.repo}  (dashboard ${plan.url})`);
			process.exit(await launch(plan.repo, process.env, { spawn: bunSpawn }));
		}
		console.log(handoffLine(plan.name, script));
		console.log(plan.command);
		console.log(plan.url);
	} else if (command === 'remove') {
		const [name] = positionals;
		if (!name || positionals.length > 1) fail(USAGE, 2);
		const ids = requireCaller(caller);
		if (!removeDashboard(name)) fail(`no dashboard named "${name}" on the list (dashboards.ts list shows them)`);
		recordEvent(ids, 'dashboards.remove', `dashboard:${name}`, 'removed from the list', null);
		console.log(`removed ${name}  (trace ${ids.trace})`);
	} else if (command === 'prune') {
		if (positionals.length) fail(USAGE, 2);
		const ids = requireCaller(caller);
		const dropped = pruneDashboards();
		if (dropped.length === 0) console.log('Nothing to prune: every entry passes its checks.');
		for (const item of dropped) console.log(`dropped ${item.name || `entry ${item.index}`}: ${item.reason}`);
		if (dropped.length) recordEvent(ids, 'dashboards.prune', 'dashboards', dropped.map((item) => `${item.name || `entry ${item.index}`}: ${item.reason}`).join('; ').slice(0, 500), null);
	} else {
		fail(USAGE, 2);
	}
} catch (err) {
	fail(errorMessage(err));
}
