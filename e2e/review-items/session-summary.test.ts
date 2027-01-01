// The session summary through the real entry points (imp-32): `pending.ts add summary` files a `summary` item that autopilot never takes, `plans.ts status
// <plan> done` and `remind.ts --pause "<why>"` write the "Session summary" card while autopilot is on, and the pause keeps the resume note even with it off.
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import type { AutopilotSwitchFile } from '@agent-planner/core/storage/autopilot-switch.ts';
import { createPendingStore } from '@agent-planner/core/storage/pending-store.ts';
import { repoWorld } from '@agent-planner/test-support/repo-world.ts';
import { writeTestRegistry } from '@agent-planner/test-support/registry.ts';
import { defined } from '@agent-planner/test-support/values.ts';

const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-session-summary-e2e-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const NONCE = 'd'.repeat(32);

/** Project `terra` with plan `alpha` (one running task) and the user's autopilot switch on or off, with the click's trace event when on. */
function world(name: string, { on = true }: { on?: boolean } = {}) {
	const w = repoWorld(tmp, name);
	const planRoot = path.join(w.data, 'plans', 'alpha');
	writeFileSync(path.join(planRoot, 'plan.json'), JSON.stringify({ tasks: [{ id: 't1', title: 'Only task', status: 'running' }] }));
	const switchPath = path.join(w.data, '.runtime', 'autopilot', 'terra.json');
	mkdirSync(path.dirname(switchPath), { recursive: true });
	const switchFile: AutopilotSwitchFile = { v: 1, on, since: new Date().toISOString(), nonce: NONCE, plan: 'alpha', takes: [] };
	writeFileSync(switchPath, JSON.stringify(switchFile));
	appendFileSync(path.join(w.data, 'projects', 'terra', 'trace.jsonl'), `${JSON.stringify({ at: new Date().toISOString(), trace: 'tr_abcdefgh1', plan: null, actor: 'user', session: null, action: 'autopilot.on', target: 'project:terra', detail: `nonce ${NONCE} plan alpha` })}\n`);
	writeTestRegistry(path.join(w.data, '.runtime'), { plans: { alpha: { sessionId: 'sess-1', terminal: null, registeredAt: '' } }, workers: [] });
	const summaries = () => createPendingStore({ root: planRoot, dbPath: '', useDb: false }).scanWithArchive().filter((item) => item.kind === 'summary');
	const notes = () => readFileSync(path.join(w.data, '.runtime', 'resume-notes.json'), 'utf8');
	return { ...w, planRoot, summaries, notes };
}

describe('pending.ts add summary', () => {
	test('files a pending summary item with autopilot on, and autopilot neither takes nor mentions it', () => {
		const w = world('add');
		const run = w.cli('pending', ['--plan', 'alpha', 'add', 'summary', 'Session summary: alpha (paused)', '--body', '## Key decisions and why\n\nNone.', '--kind', 'design', '--trace', 'new', '--root']);
		assert.equal(run.status, 0, run.stderr);
		assert.doesNotMatch(run.stdout, /autopilot/);
		const item = defined(w.summaries()[0], 'the summary');
		assert.deepEqual([item.status, item.title, item.outcome], ['pending', 'Session summary: alpha (paused)', '']);
		assert.equal(JSON.parse(readFileSync(path.join(w.data, '.runtime', 'autopilot', 'terra.json'), 'utf8')).takes.length, 0);
	});
});

describe('plans.ts status done', () => {
	test('writes the done summary while autopilot is on, and none with it off and no take in the plan', () => {
		const on = world('done-on');
		const done = on.cli('plans', ['status', 'alpha', 'done', '--trace', 'new']);
		assert.equal(done.status, 0, done.stderr);
		assert.match(done.stdout, /session summary \S+ written to the inbox of alpha/);
		assert.equal(defined(on.summaries()[0], 'the summary').title, 'Session summary: alpha (done)');
		const off = world('done-off', { on: false });
		assert.equal(off.cli('plans', ['status', 'alpha', 'done', '--trace', 'new']).status, 0);
		assert.equal(off.summaries().length, 0);
	});
});

describe('remind.ts --pause', () => {
	test('files the paused summary and keeps the resume note naming it', () => {
		const w = world('pause');
		const run = w.run('hooks/remind.ts', ['--pause', 'lunch break']);
		assert.equal(run.status, 0, run.stderr);
		const card = defined(w.summaries()[0], 'the summary');
		assert.equal(card.title, 'Session summary: alpha (paused)');
		assert.match(card.body, /you asked to pause: lunch break/);
		assert.match(run.stdout, /session summary \S+ written to the inbox of plan alpha; kept: the resume note of plan alpha/);
		assert.match(w.notes(), new RegExp(`PAUSED by the user \\(lunch break\\)\\. When they say \\\\"resume\\\\": read the Session summary card ${card.id}`));
	});

	test('keeps the resume note and writes no card while autopilot is off', () => {
		const w = world('pause-off', { on: false });
		const run = w.run('hooks/remind.ts', ['--pause', 'lunch break']);
		assert.equal(run.status, 0, run.stderr);
		assert.equal(w.summaries().length, 0);
		assert.match(run.stdout, /^kept: the resume note of plan alpha/);
		assert.match(w.notes(), /PAUSED by the user \(lunch break\)\. When they say \\"resume\\": read the board/);
	});

	test('refuses a session that is no registered main session, and a missing reason', () => {
		const w = world('pause-refused');
		assert.equal(w.run('hooks/remind.ts', ['--pause', 'x'], 'fe', { extra: { CLAUDE_CODE_SESSION_ID: 'someone-else' } }).status, 1);
		assert.equal(w.run('hooks/remind.ts', ['--pause']).status, 2);
		assert.equal(w.summaries().length, 0);
	});
});
