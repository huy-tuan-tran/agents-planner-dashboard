// The end-of-autopilot summary card: one review card per plan with takes not yet listed, one row per take, the takes marked summarized.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach, describe, test } from 'bun:test';
import { buildAutopilotSummary } from '@agent-planner/core/domain/autopilot-summary.ts';
import { readTraceEvents } from '@agent-planner/core/domain/trace.ts';
import { writeAutopilotSummaries } from '@agent-planner/core/integrations/autopilot-summary-write.ts';
import { createPendingStore } from '@agent-planner/core/storage/pending-store.ts';
import { createPlan, extraPlanDir } from '@agent-planner/core/storage/plans.ts';
import { projectDir } from '@agent-planner/core/storage/locations.ts';
import { addPlans, createProject } from '@agent-planner/core/storage/projects.ts';
import type { AutopilotSwitchFile, AutopilotTake } from '@agent-planner/core/storage/autopilot-switch.ts';
import { parseJson } from '@agent-planner/test-support/json.ts';
import { defined } from '@agent-planner/test-support/values.ts';

const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-autopilot-summary-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const git = (cwd: string, ...args: string[]) => spawnSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' });

const take = (item: string, extra: Partial<AutopilotTake> = {}): AutopilotTake => ({ item, plan: 'alpha', task: '1-1', kind: 'routine', option: 'Keep it', optionsHash: 'h', progress: 'none', at: '2026-12-01T10:00:00.000Z', ...extra });

describe('autopilot summary card', () => {
	let base: string;
	let stateDir: string;
	let repo: string;
	let head: string;
	const switchPath = () => path.join(stateDir, 'autopilot', 'proj.json');
	const readSwitch = () => parseJson<AutopilotSwitchFile>(readFileSync(switchPath(), 'utf8'));
	const writeSwitch = (takes: AutopilotTake[]) => {
		mkdirSync(path.dirname(switchPath()), { recursive: true });
		const file: AutopilotSwitchFile = { v: 1, on: true, since: '2026-12-01T09:00:00.000Z', nonce: 'a'.repeat(32), plan: 'alpha', takes };
		writeFileSync(switchPath(), JSON.stringify(file));
	};
	const cards = (plan: string) => createPendingStore({ root: extraPlanDir(base, plan), dbPath: '', useDb: false }).scanWithArchive().filter((item) => item.status === 'pending');

	beforeEach(() => {
		base = mkdtempSync(path.join(tmp, 'base-'));
		stateDir = mkdtempSync(path.join(tmp, 'state-'));
		repo = mkdtempSync(path.join(tmp, 'repo-'));
		git(repo, 'init', '-q');
		git(repo, 'commit', '--allow-empty', '-q', '-m', 'first');
		head = git(repo, 'rev-parse', 'HEAD').stdout.trim();
		git(repo, 'commit', '--allow-empty', '-q', '-m', 'after the take');
		for (const id of ['alpha', 'beta']) {
			const dir = createPlan(base, { id, title: id });
			writeFileSync(path.join(dir, 'plan.json'), JSON.stringify({ tasks: [{ id: '1-1', status: 'running' }, { id: '1-2', status: 'done' }] }));
		}
	});

	test('three takes become one review card with three rows, all marked summarized; a second call writes nothing', () => {
		writeSwitch([take('q-one', { progress: `${head} x` }), take('q-two', { task: '1-2' }), take('q-three', { task: '' })]);
		const written = writeAutopilotSummaries({ dataDir: base, stateDir, projectId: 'proj', reason: 'switch turned off', repoRoot: repo });
		assert.deepEqual(written.map((card) => [card.plan, card.takes]), [['alpha', 3]]);
		const [card, ...others] = cards('alpha');
		assert.equal(others.length, 0);
		assert.equal(defined(card, 'the summary card').kind, 'review');
		const body = defined(card, 'the summary card').body;
		const rows = body.split('\n').filter((line) => line.startsWith('| `q-'));
		assert.equal(rows.length, 3);
		assert.match(body, /## Summary/);
		assert.match(body, /## Needs from you/);
		assert.match(body, /Move back to review/);
		assert.match(defined(rows[0], 'row one'), /task running; 1 commit since: [0-9a-f]+ after the take/);
		assert.match(defined(rows[1], 'row two'), /task done/);
		assert.match(defined(rows[2], 'row three'), /no task/);
		const saved = readSwitch();
		assert.deepEqual(saved.takes.map((entry) => entry.summarized), [true, true, true]);
		assert.deepEqual([saved.on, saved.since, saved.nonce, saved.plan], [true, '2026-12-01T09:00:00.000Z', 'a'.repeat(32), 'alpha']);
		assert.ok(readTraceEvents(extraPlanDir(base, 'alpha')).some((event) => event.action === 'item.add' && event.target === `pending:${defined(card, 'the summary card').id}`));

		assert.deepEqual(writeAutopilotSummaries({ dataDir: base, stateDir, projectId: 'proj', reason: 'plan done', repoRoot: repo }), []);
		assert.equal(cards('alpha').length, 1);
	});

	test('while a session summary card is unread no second card is written: the takes are marked listed and the choices go into that card', () => {
		const caller = { session: 'test-session', trace: 'tr_testtrace01' };
		createProject(base, { id: 'proj', title: 'Proj', ...caller });
		addPlans(base, 'proj', ['alpha'], caller);
		createPendingStore({ root: extraPlanDir(base, 'alpha'), dbPath: '', useDb: false }).addItem({ kind: 'summary', title: 'Session summary: alpha (paused)', body: 'x', trace: 'tr_summarysumm1' });
		writeSwitch([take('q-one')]);
		assert.deepEqual(writeAutopilotSummaries({ dataDir: base, stateDir, projectId: 'proj', reason: 'switch turned off', repoRoot: repo }), []);
		assert.deepEqual(cards('alpha').map((card) => card.kind), ['summary']);
		assert.deepEqual(readSwitch().takes.map((entry) => entry.summarized), [true]);
	});

	test('takes in two plans give two cards; the plans option limits it to one', () => {
		writeSwitch([take('q-a'), take('q-b', { plan: 'beta' })]);
		const only = writeAutopilotSummaries({ dataDir: base, stateDir, projectId: 'proj', plans: ['beta'], reason: 'plan done', repoRoot: repo });
		assert.deepEqual(only.map((card) => card.plan), ['beta']);
		assert.deepEqual(readSwitch().takes.map((entry) => entry.summarized), [undefined, true]);
		const rest = writeAutopilotSummaries({ dataDir: base, stateDir, projectId: 'proj', reason: 'switch turned off', repoRoot: repo });
		assert.deepEqual(rest.map((card) => card.plan), ['alpha']);
		assert.equal(cards('alpha').length, 1);
		assert.equal(cards('beta').length, 1);
	});

	test("the project's own takes (a ticket, a review of a project task) get a card in the project's own inbox, with how Reopen undoes each kind", () => {
		createProject(base, { id: 'proj', title: 'Proj', session: 's', trace: 'tr_abcdefgh1' });
		writeSwitch([take('t-imp', { plan: 'proj', kind: 'ticket', task: 'imp-1', option: 'approve' }), take('r-done', { plan: 'proj', kind: 'review', task: '', option: 'kept as a record' })]);
		const written = writeAutopilotSummaries({ dataDir: base, stateDir, projectId: 'proj', reason: 'switch turned off', repoRoot: repo });
		assert.deepEqual(written.map((card) => [card.plan, card.takes]), [['proj', 2]]);
		const [card] = createPendingStore({ root: projectDir(base, 'proj'), dbPath: '', useDb: false }).scanWithArchive().filter((item) => item.status === 'pending');
		const body = defined(card, 'the project card').body;
		assert.match(body, /`t-imp` \| ticket \| approve/);
		assert.match(body, /a ticket withdraws its approval/);
		assert.match(body, /a review goes back to Pending review/);
		assert.deepEqual(readSwitch().takes.map((entry) => entry.summarized), [true, true]);
	});

	test('a take whose plan is not a plan id is skipped and left unsummarized; a good plan still gets its card', () => {
		writeSwitch([take('q-bad', { plan: '../escape' }), take('q-dots', { plan: 'A/b' }), take('q-good')]);
		const written = writeAutopilotSummaries({ dataDir: base, stateDir, projectId: 'proj', reason: 'switch turned off', repoRoot: repo });
		assert.deepEqual(written.map((card) => card.plan), ['alpha']);
		assert.equal(cards('alpha').length, 1);
		assert.deepEqual(readSwitch().takes.map((entry) => entry.summarized), [undefined, undefined, true]);
	});

	test('no switch file, or no unsummarized takes, writes nothing', () => {
		assert.deepEqual(writeAutopilotSummaries({ dataDir: base, stateDir, projectId: 'proj', reason: 'x', repoRoot: repo }), []);
		writeSwitch([take('q-a', { summarized: true })]);
		assert.deepEqual(writeAutopilotSummaries({ dataDir: base, stateDir, projectId: 'proj', reason: 'x', repoRoot: repo }), []);
		assert.equal(cards('alpha').length, 0);
		assert.equal(buildAutopilotSummary([take('q-a', { summarized: true })], { plan: 'alpha', reason: 'x', followed: () => ({ taskStatus: null, commits: null }) }), null);
	});

	test('a hostile option label stays inside one table row as text', () => {
		const hostile = 'A | B\n| fake | row |\n<script>alert(1)</script> `code` [x](javascript:y)';
		writeSwitch([take('q-evil', { option: hostile, kind: 'a|b\nc' })]);
		writeAutopilotSummaries({ dataDir: base, stateDir, projectId: 'proj', reason: 'switch turned off', repoRoot: repo });
		const body = defined(cards('alpha')[0], 'the summary card').body;
		const tableLines = body.split('\n').filter((line) => line.startsWith('|'));
		assert.equal(tableLines.length, 3, 'header, separator and one row');
		assert.ok(!body.includes('<script>'));
		assert.ok(!body.includes('\n| fake'));
		const row = defined(tableLines[2], 'the row');
		assert.equal(row.split(/(?<!\\)\|/).length, 8, 'six cells, no pipe of the text splits one');
	});

	test('a merge autopilot kept is listed under Merges with its commit and how to revert it', () => {
		const sha = 'd'.repeat(40);
		writeSwitch([take('q-a'), take('r-merged', { kind: 'merge', option: `merge ${sha}`, commit: sha })]);
		writeAutopilotSummaries({ dataDir: base, stateDir, projectId: 'proj', reason: 'switch turned off', repoRoot: repo });
		const card = defined(cards('alpha')[0], 'the summary card');
		assert.match(card.body, /## Merges/);
		assert.match(card.body, new RegExp(`\\| \`r-merged\` \\| merge`));
		assert.match(card.body, new RegExp(`- \`r-merged\`: merge commit ${sha} \\(task 1-1\\)`));
		assert.match(card.body, /1 merge kept/);
		assert.equal(readSwitch().takes[1]?.commit, sha);
	});

	test('a plan whose folder is gone is skipped and its takes stay unsummarized', () => {
		writeSwitch([take('q-a', { plan: 'ghost' })]);
		assert.deepEqual(writeAutopilotSummaries({ dataDir: base, stateDir, projectId: 'proj', reason: 'x', repoRoot: repo }), []);
		assert.equal(readSwitch().takes[0]?.summarized, undefined);
	});
});
