// `--dashboard <name>` (apps/cli/src/dashboard-flag.ts): which commands take it, the refusal for a command that changes something, an unknown name
// listing the known ones, and the argv left once the flag is taken. The CLIs reading the named dashboard are covered in e2e/dashboards/dashboard-flag.test.ts.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { addDashboard } from '@agent-planner/core/storage/dashboard-list.ts';
import { READ_COMMANDS, resolveDashboardFlag } from '../../src/dashboard-flag.ts';

const tmp = realpathSync(mkdtempSync(path.join(tmpdir(), 'dashboard-flag-')));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const env: NodeJS.ProcessEnv = { AGENT_PLANNER_REGISTRY: path.join(tmp, 'list', 'dashboards.json') };
const terrarium = path.join(tmp, 'terrarium');
mkdirSync(path.join(terrarium, '.agents', 'dashboard', 'plans'), { recursive: true });
addDashboard({ projectDir: terrarium, port: 4173, name: 'terrarium' }, env);

const argvOf = (cli: string, ...rest: string[]) => ['bun', `/home/apps/cli/${cli}`, ...rest];

describe('--dashboard <name>', () => {
	test('without the flag nothing changes', () => {
		assert.deepEqual(resolveDashboardFlag(argvOf('plan.ts', 'status', '--plan', 'x'), env), { kind: 'none' });
	});

	test('every read command takes it and the flag is taken out of argv', () => {
		for (const [cli, commands] of Object.entries(READ_COMMANDS)) {
			for (const command of commands) {
				const result = resolveDashboardFlag(argvOf(cli, command, '--dashboard', 'terrarium', '--plan', 'p'), env);
				assert.equal(result.kind, 'read', `${cli} ${command}`);
				if (result.kind !== 'read') continue;
				assert.equal(result.entry.dataDir, path.join(terrarium, '.agents', 'dashboard'));
				assert.deepEqual(result.argv, argvOf(cli, command, '--plan', 'p'));
			}
		}
		const leading = resolveDashboardFlag(argvOf('plan.ts', '--dashboard', 'terrarium', '--plan', 'p', '--global', 'status'), env);
		assert.equal(leading.kind, 'read', 'the scope flags and the flag itself may come before the subcommand');
		const leadingWrite = resolveDashboardFlag(argvOf('plan.ts', '--plan', 'p', '--trace', 'new', 'finish', 'x', '--dashboard', 'terrarium'), env);
		assert.equal(leadingWrite.kind, 'refused');
		if (leadingWrite.kind === 'refused') assert.match(leadingWrite.message, /plan\.ts finish changes something/);
		assert.deepEqual(Object.keys(READ_COMMANDS).sort(), ['ask.ts', 'comments.ts', 'docs.ts', 'pending.ts', 'plan.ts', 'plans.ts']);
		assert.deepEqual(READ_COMMANDS['plan.ts'], ['status', 'tasks', 'show', 'spec']);
		assert.deepEqual(READ_COMMANDS['docs.ts'], ['list', 'show']);
	});

	test('a command that changes something is refused: writes stay on the session\'s own dashboard', () => {
		for (const [cli, command] of [['plan.ts', 'finish'], ['plan.ts', 'set'], ['plans.ts', 'create'], ['pending.ts', 'add'], ['docs.ts', 'add'], ['comments.ts', 'resolve'], ['plan.ts', '']] as const) {
			const result = resolveDashboardFlag(argvOf(cli, ...(command ? [command] : []), '--dashboard', 'terrarium'), env);
			assert.equal(result.kind, 'refused', `${cli} ${command}`);
			if (result.kind === 'refused') assert.match(result.message, /--dashboard goes with the read commands only .*runs on this session's own dashboard; drop --dashboard/);
		}
	});

	test('an unknown name prints the known names', () => {
		const result = resolveDashboardFlag(argvOf('plans.ts', 'list', '--dashboard', 'nope'), env);
		assert.equal(result.kind, 'refused');
		if (result.kind === 'refused') assert.equal(result.message, 'unknown dashboard "nope" (dashboards: terrarium; dashboards.ts list shows them)');
		const missing = resolveDashboardFlag(argvOf('plans.ts', 'list', '--dashboard'), env);
		assert.equal(missing.kind, 'refused');
		const empty = resolveDashboardFlag(argvOf('plans.ts', 'list', '--dashboard', 'x'), { AGENT_PLANNER_REGISTRY: path.join(tmp, 'none', 'dashboards.json') });
		assert.equal(empty.kind, 'refused');
		if (empty.kind === 'refused') assert.match(empty.message, /^unknown dashboard "x" \(no dashboard on the list/);
	});

	test('--all with --dashboard is refused where --all reads every dashboard, and kept on comments.ts (closed comments too)', () => {
		for (const cli of ['plans.ts', 'pending.ts']) {
			const result = resolveDashboardFlag(argvOf(cli, 'list', '--all', '--dashboard', 'terrarium'), env);
			assert.equal(result.kind, 'refused', cli);
		}
		assert.equal(resolveDashboardFlag(argvOf('comments.ts', 'list', '--all', '--dashboard', 'terrarium'), env).kind, 'read');
	});
});
