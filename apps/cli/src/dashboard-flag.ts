// Side-effect module, import it FIRST in a read CLI (before plan-arg.ts, which reads the data folder as it loads): `--dashboard <name>` points the
// command at another dashboard on the machine's list (dashboards.ts list), so a session reads terrarium's board from apd without curl. Only the read
// commands in READ_COMMANDS take it; every command that changes something is refused, so writes stay on the session's own dashboard
// (specs/core/daemon-and-hooks.md, "Every dashboard on the machine").

import path from 'node:path';
import { readDashboards } from '@agent-planner/core/storage/dashboard-list.ts';
import type { DashboardEntry } from '@agent-planner/core/types/dashboards.ts';

const FLAG = '--dashboard';

/** Each CLI's subcommands that only read, the ones `--dashboard` goes with. */
export const READ_COMMANDS: Readonly<Record<string, readonly string[]>> = {
	'plans.ts': ['list'],
	'plan.ts': ['status', 'tasks', 'show', 'spec'],
	'pending.ts': ['list'],
	'ask.ts': ['list'],
	'comments.ts': ['list'],
	'docs.ts': ['list', 'show'],
};

/** The CLIs where `--all` reads every dashboard on the list: it says the same thing as `--dashboard` another way. */
const EVERY_DASHBOARD_CLIS = ['plans.ts', 'pending.ts'];

/**
 * The env vars that would point the command back at this session's own dashboard (the per-process overrides win over AGENT_PLANNER_DATA in dataDir(),
 * and a default plan, runtime folder or project root belongs to the session's dashboard): dropped so the named dashboard's own values apply.
 */
const OWN_DASHBOARD_ENV = ['DASHBOARD_PLANS_BASE', 'DASHBOARD_DATA_DIR', 'DASHBOARD_ROOT', 'DASHBOARD_COMMENTS_PATH', 'DASHBOARD_REPO_ROOT', 'DASHBOARD_HOOK_STATE_DIR', 'AGENT_PLANNER_PLAN', 'DASHBOARD_PLAN', 'CLAUDE_PROJECT_DIR'];

/** The flags taken out before a CLI reads its subcommand (plan-arg.ts's scope flags, parseCaller's ids, this one), so they may come before it. */
const LEADING_VALUE_FLAGS = [FLAG, '--plan', '--project', '--session', '--trace'];
const LEADING_BARE_FLAGS = ['--global'];

/** The subcommand the CLI will see: the first argument after the script that is not one of the leading flags or a value of one. */
function subcommandOf(argv: readonly string[]): string {
	for (let i = 2; i < argv.length; i += 1) {
		if (LEADING_VALUE_FLAGS.includes(argv[i] ?? '')) i += 1;
		else if (!LEADING_BARE_FLAGS.includes(argv[i] ?? '')) return argv[i] ?? '';
	}
	return '';
}

export type DashboardFlag = { kind: 'none' } | { kind: 'refused'; message: string } | { kind: 'read'; entry: DashboardEntry; argv: string[] };

/** What `--dashboard` in `argv` (process.argv's shape: runtime, script, command, ...) asks for, given the machine's list in `env`. */
export function resolveDashboardFlag(argv: readonly string[], env: NodeJS.ProcessEnv = process.env): DashboardFlag {
	const at = argv.indexOf(FLAG);
	if (at === -1) return { kind: 'none' };
	const tool = path.basename(argv[1] ?? '');
	const command = subcommandOf(argv);
	const reads = READ_COMMANDS[tool] ?? [];
	const readList = reads.map((read) => `${tool} ${read}`).join(', ');
	if (!reads.includes(command)) {
		return { kind: 'refused', message: `--dashboard goes with the read commands only (${readList || 'none here'}): ${tool} ${command || '(no command)'} changes something, so it runs on this session's own dashboard; drop --dashboard` };
	}
	if (EVERY_DASHBOARD_CLIS.includes(tool) && argv.includes('--all')) return { kind: 'refused', message: `--dashboard and --all cannot be used together: --all reads every dashboard on the list, --dashboard <name> one of them` };
	const name = argv[at + 1] ?? '';
	const list = readDashboards(env);
	const names = list.entries.map((entry) => entry.name);
	const entry = list.entries.find((candidate) => candidate.name === name);
	if (!entry) {
		const known = names.length ? `dashboards: ${names.join(', ')}` : `no dashboard on the list${list.problem ? ` (${list.problem})` : ''}`;
		return { kind: 'refused', message: `unknown dashboard "${name}" (${known}; dashboards.ts list shows them)` };
	}
	return { kind: 'read', entry, argv: [...argv.slice(0, at), ...argv.slice(at + 2)] };
}

const flag = resolveDashboardFlag(process.argv);
if (flag.kind === 'refused') {
	console.error(flag.message);
	process.exit(2);
}
if (flag.kind === 'read') {
	process.argv.splice(0, process.argv.length, ...flag.argv);
	for (const name of OWN_DASHBOARD_ENV) delete process.env[name];
	process.env.AGENT_PLANNER_DATA = flag.entry.dataDir;
	process.env.AGENT_PLANNER_PROJECT = flag.entry.projectRoot;
}
