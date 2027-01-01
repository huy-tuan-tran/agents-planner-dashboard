// `dashboards.ts open` (apps/cli/src/dashboard-open.ts): the lookup, the shell quoting, the refusals, and the argv `--run` starts (spawn is a fake: no claude starts).
import assert from 'node:assert/strict';
import { describe, test } from 'bun:test';
import type { DashboardEntry } from '@agent-planner/core/types/dashboards.ts';
import { closestName, handoffLine, insideOrca, launch, launchArgv, openListing, planOpen, shellQuote } from '../../src/dashboard-open.ts';

const entry = (name: string, projectRoot: string): DashboardEntry => ({ name, projectRoot, dataDir: `${projectRoot}/.agents/dashboard`, port: 4173, addedAt: '2026-12-09T00:00:00.000Z' });
const entries = [entry('terrarium', '/work/terrarium'), entry('odd', "/work/it's a repo")];
const exists = () => true;

describe('planOpen', () => {
	test('finds the home repo and prints the command and the URL', () => {
		const plan = planOpen('terrarium', entries, 4173, {}, exists);
		assert.equal(plan.kind, 'ready');
		if (plan.kind !== 'ready') return;
		assert.equal(plan.command, "cd '/work/terrarium' && claude");
		assert.match(plan.url, /\/d\/terrarium\/?$/);
	});

	test('quotes a path with spaces and single quotes as one shell word', () => {
		assert.equal(shellQuote('/a b/c'), "'/a b/c'");
		assert.equal(shellQuote("it's"), `'it'\\''s'`);
		const plan = planOpen('odd', entries, 4173, {}, exists);
		assert.equal(plan.kind === 'ready' && plan.command, `cd '/work/it'\\''s a repo' && claude`);
	});

	test('an unknown project lists the known ones', () => {
		assert.deepEqual(planOpen('nope', entries, 4173, {}, exists), { kind: 'unknown', known: ['terrarium', 'odd'] });
	});

	test('a home repo missing on disk is named', () => {
		assert.deepEqual(planOpen('terrarium', entries, 4173, {}, () => false), { kind: 'missing-repo', name: 'terrarium', repo: '/work/terrarium' });
	});
});

describe('the hand-off', () => {
	const script = '/home/apd/apps/cli/dashboards.ts';

	test('the line to paste is one `!` line that runs open --run', () => {
		assert.equal(handoffLine('terrarium', script), '! bun /home/apd/apps/cli/dashboards.ts open terrarium --run');
		assert.equal(handoffLine('my project', '/a b/dashboards.ts'), "! bun '/a b/dashboards.ts' open 'my project' --run");
	});

	test('open with no project lists each project, its home repo and its line', () => {
		assert.deepEqual(openListing(entries, script), [
			'terrarium  /work/terrarium',
			'  ! bun /home/apd/apps/cli/dashboards.ts open terrarium --run',
			"odd  /work/it's a repo",
			'  ! bun /home/apd/apps/cli/dashboards.ts open odd --run',
		]);
		assert.match(openListing([], script)[0] ?? '', /No dashboards on the list/);
	});

	test('a near-miss name suggests the closest project, and a tie suggests none', () => {
		assert.equal(closestName('Terrarium', ['terrarium', 'odd']), 'terrarium');
		assert.equal(closestName('terra', ['terrarium', 'odd']), 'terrarium');
		assert.equal(closestName('terrarium-fe', ['terrarium', 'odd']), 'terrarium');
		assert.equal(closestName('rar', ['terrarium', 'odd']), 'terrarium');
		assert.equal(closestName('te', ['terrarium', 'terra-fe']), null);
		assert.equal(closestName('zzz', ['terrarium']), null);
		assert.deepEqual(planOpen('Terra', entries, 4173, {}, exists), { kind: 'unknown', known: ['terrarium', 'odd'], suggestion: 'terrarium' });
	});
});

describe('--run', () => {
	test('outside Orca it runs claude in the repo, with the claude-env environment', async () => {
		const calls: { argv: string[]; cwd: string; env: Record<string, string> }[] = [];
		const env = { PATH: '/bin', TMUX: 't', CLAUDECODE: '1', ORCA_ROOT_PATH: '/x' };
		const code = await launch('/work/terrarium', env, {
			spawn: async (argv, options) => {
				calls.push({ argv, ...options });
				return 7;
			},
		});
		assert.equal(code, 7);
		assert.deepEqual(calls[0]?.argv, ['claude']);
		assert.equal(calls[0]?.cwd, '/work/terrarium');
		assert.equal(calls[0]?.env.PATH, '/bin');
		assert.equal('TMUX' in (calls[0]?.env ?? {}), false);
		assert.equal('CLAUDECODE' in (calls[0]?.env ?? {}), false);
	});

	test('inside Orca it opens a new Orca terminal in the repo running claude', () => {
		const env = { ORCA_TERMINAL_HANDLE: 'term_1' };
		assert.equal(insideOrca(env), true);
		assert.deepEqual(launchArgv('/work/my repo', env), ['orca', 'terminal', 'create', '--worktree', 'path:/work/my repo', '--title', 'claude', '--command', 'claude', '--focus']);
	});

	test('DASHBOARD_CLAUDE_BIN names the binary and nothing adds --bare', () => {
		const argv = launchArgv('/r', { DASHBOARD_CLAUDE_BIN: '/fake/claude' });
		assert.deepEqual(argv, ['/fake/claude']);
	});
});
