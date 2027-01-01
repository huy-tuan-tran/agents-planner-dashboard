// Plan folders and the session registry (packages/core/src/storage/plans.ts, sessions.ts): the layout, ids, liveness and who is main.
// The hooks, the --plan CLIs and plan routing on the server run in e2e/plans/plans.test.ts.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { createPlan, discoverExtraPlanIds, readPlanMeta } from '@agent-planner/core/storage/plans.ts';
import { spawnSync } from 'node:child_process';
import { STALE_AFTER_MS, isWorkerPrompt, mainSessionLiveness, planRegistration, processRunning, sessionState, transcriptMtime } from '@agent-planner/core/storage/sessions.ts';
import { defined } from '@agent-planner/test-support/values.ts';
import { failed, succeeded } from '@agent-planner/test-support/values.ts';

const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-plans-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const S1 = '11111111-aaaa-bbbb-cccc-000000000001';
const S2 = '22222222-aaaa-bbbb-cccc-000000000002';

describe('plan folders', () => {
	test('createPlan builds the layout, refuses duplicates and bad ids; "tera" is a plan id like any other', () => {
		const base = mkdtempSync(path.join(tmp, 'base-'));
		const dir = createPlan(base, { id: 'alpha', title: '  Alpha   plan ' });
		for (const sub of ['docs', 'pending', 'pickup', 'done']) assert.ok(existsSync(path.join(dir, sub)));
		assert.deepEqual(readPlanMeta(dir), { title: 'Alpha plan', planFile: '', status: 'active', historyFile: '', verifyLogFile: '', parent: '', parentTask: '', closedBy: null, keptBy: null, project: '', cap: { evalRounds: 3, verifyRounds: 3, evalRoundsUsed: 0, answeredItems: [] } });
		assert.deepEqual(discoverExtraPlanIds(base), ['alpha']);
		assert.throws(() => createPlan(base, { id: 'alpha', title: 'x' }), /already exists/);
		for (const bad of ['../x', 'A', 'a', 'a/b', '-x', 'x'.repeat(41)]) assert.throws(() => createPlan(base, { id: bad, title: 'x' }), /plan id/, bad);
		assert.throws(() => createPlan(base, { id: 'beta', title: '' }), /title/);
		createPlan(base, { id: 'tera', title: 'Tera' });
		assert.deepEqual(discoverExtraPlanIds(base), ['alpha', 'tera']);
	});
});

describe('session registry', () => {
	const now = Date.parse('2026-01-01T12:00:00Z');
	const fresh = () => now - 60 * 1000;
	const old = () => now - STALE_AFTER_MS - 1000;
	const empty = () => ({ plans: {}, projects: {}, workers: [] });

	test('liveness is read from transcript activity', () => {
		assert.equal(sessionState(null, now), 'unknown');
		assert.equal(sessionState(fresh(), now), 'alive');
		assert.equal(sessionState(old(), now), 'stale');
	});

	test('first registration works; one session cannot be main of two plans', () => {
		const first = planRegistration({ registry: empty(), planId: 'tera', sessionId: S1, now, lastActivityOf: fresh });
		assert.ok(first.ok);
		const second = planRegistration({ registry: first.registry, planId: 'alpha', sessionId: S1, now, lastActivityOf: fresh });
		assert.equal(failed(second).code, 'already-main');
		const forced = planRegistration({ registry: first.registry, planId: 'alpha', sessionId: S1, force: true, now, lastActivityOf: fresh });
		assert.ok(forced.ok && !forced.registry.plans.tera && forced.registry.plans.alpha?.sessionId === S1);
	});

	test('a live main session blocks takeover; a stale or unknown one allows it; --force overrides', () => {
		const registry = succeeded(planRegistration({ registry: empty(), planId: 'tera', sessionId: S1, now, lastActivityOf: fresh })).registry;
		assert.equal(failed(planRegistration({ registry, planId: 'tera', sessionId: S2, now, lastActivityOf: fresh })).code, 'alive');
		const stale = planRegistration({ registry, planId: 'tera', sessionId: S2, now, lastActivityOf: old });
		assert.ok(stale.ok && stale.takeover && stale.registry.plans.tera?.sessionId === S2 && stale.registry.plans.tera.tookOverFrom === S1);
		assert.ok(succeeded(planRegistration({ registry, planId: 'tera', sessionId: S2, now, lastActivityOf: () => null })).takeover, 'transcript not found counts as gone');
		assert.ok(planRegistration({ registry, planId: 'tera', sessionId: S2, force: true, now, lastActivityOf: fresh }).ok);
		assert.equal(failed(planRegistration({ registry, planId: 'tera', sessionId: '', now, lastActivityOf: fresh })).code, 'no-session');
	});

	test('while a chat host runs a session, only that host may register its id again; a terminal needs --force, a stopped host frees it', () => {
		const running = (pid: number) => pid === 4242;
		const registry = succeeded(planRegistration({ registry: empty(), planId: 'tera', sessionId: S1, engine: 'chat', hostPid: 4242, now, lastActivityOf: old, hostRunning: running })).registry;
		const terminal = planRegistration({ registry, planId: 'tera', sessionId: S1, tmux: { target: 'dashboard-tera' }, now, lastActivityOf: old, hostRunning: running });
		assert.equal(failed(terminal).code, 'alive', 'a terminal resume of the chat session id');
		assert.equal(failed(planRegistration({ registry, planId: 'tera', sessionId: S1, engine: 'chat', hostPid: 5151, now, lastActivityOf: old, hostRunning: (pid) => pid === 4242 || pid === 5151 })).code, 'alive', 'a second host');
		const forced = succeeded(planRegistration({ registry, planId: 'tera', sessionId: S1, force: true, now, lastActivityOf: old, hostRunning: running }));
		assert.equal(forced.registry.plans.tera?.engine, undefined, '--force makes it a terminal entry');
		const again = succeeded(planRegistration({ registry, planId: 'tera', sessionId: S1, engine: 'chat', hostPid: 4242, now, lastActivityOf: old, hostRunning: running }));
		assert.deepEqual([again.takeover, again.registry.plans.tera?.engine, again.registry.plans.tera?.hostPid], [false, 'chat', 4242], 'the host re-registering itself');
		const stopped = succeeded(planRegistration({ registry, planId: 'tera', sessionId: S1, tmux: { target: 'dashboard-tera' }, now, lastActivityOf: old, hostRunning: () => false }));
		assert.deepEqual([stopped.takeover, stopped.registry.plans.tera?.engine], [false, undefined], 'a stopped chat session resumes in a terminal');
	});

	test('mainSessionLiveness: a chat session is alive while its host runs, whatever the transcript; a terminal one by its transcript', () => {
		const running = (pid: number) => pid === 4242;
		const chat = { sessionId: S1, terminal: null, registeredAt: '', engine: 'chat' as const, hostPid: 4242 };
		assert.equal(mainSessionLiveness(chat, { now, lastActivityOf: old, hostRunning: running }), 'alive', 'a prompt may wait an hour');
		assert.equal(mainSessionLiveness(chat, { now, lastActivityOf: () => null, hostRunning: running }), 'alive');
		assert.equal(mainSessionLiveness({ ...chat, hostPid: 4243 }, { now, lastActivityOf: fresh, hostRunning: running }), 'stale', 'host gone: a fresh transcript does not count');
		assert.equal(mainSessionLiveness({ sessionId: S1, terminal: null, registeredAt: '', engine: 'chat' }, { now, lastActivityOf: fresh, hostRunning: () => true }), 'stale', 'no host pid');
		const terminal = { sessionId: S1, terminal: null, registeredAt: '', hostPid: 4242 };
		assert.equal(mainSessionLiveness(terminal, { now, lastActivityOf: old, hostRunning: running }), 'stale', 'a terminal session ignores a host pid');
		assert.equal(mainSessionLiveness(terminal, { now, lastActivityOf: fresh, hostRunning: () => false }), 'alive');
		assert.equal(mainSessionLiveness(terminal, { now, lastActivityOf: () => null }), 'unknown');
	});

	test('mainSessionLiveness: an idle terminal session whose claude still holds its id in its registered terminal reads alive; displaced, placeless or unheld it does not', () => {
		const held = (sessionId: string) => sessionId === S1;
		const waiting = { sessionId: S1, terminal: null, tmux: { target: 'dashboard-tera' }, registeredAt: '' };
		assert.equal(mainSessionLiveness(waiting, { now, lastActivityOf: old, sessionHeld: held }), 'alive', 'idle past 15 minutes, waiting for the user');
		assert.equal(mainSessionLiveness(waiting, { now, lastActivityOf: () => null, sessionHeld: held }), 'alive', 'no transcript found, but its claude runs');
		assert.equal(mainSessionLiveness(waiting, { now, lastActivityOf: old, sessionHeld: () => false }), 'stale', 'no process holds the id');
		assert.equal(mainSessionLiveness({ ...waiting, displacedBy: S2, displacedAt: '' }, { now, lastActivityOf: old, sessionHeld: held }), 'stale', 'another session took its terminal over (imp-29)');
		assert.equal(mainSessionLiveness({ ...waiting, tmux: undefined }, { now, lastActivityOf: old, sessionHeld: held }), 'stale', 'it names no terminal any more');
		assert.equal(mainSessionLiveness({ ...waiting, engine: 'chat' as const }, { now, lastActivityOf: old, sessionHeld: held, hostRunning: () => false }), 'stale', 'a chat session goes by its host');
	});

	test('mainSessionLiveness: a terminal session whose terminal another session started in reads stale, however fresh its transcript', () => {
		const registered = { sessionId: S1, terminal: 'term_a', pane: 'tab1:leaf1', registeredAt: '' };
		assert.equal(mainSessionLiveness(registered, { now, lastActivityOf: fresh }), 'alive', 'its own session still runs there: unchanged');
		assert.equal(mainSessionLiveness({ ...registered, displacedBy: S2, displacedAt: '' }, { now, lastActivityOf: fresh }), 'stale');
		const takenOver = succeeded(planRegistration({ registry: { plans: { tera: { ...registered, displacedBy: S2 } }, projects: {}, workers: [] }, planId: 'tera', sessionId: S2, terminal: 'term_a', now, lastActivityOf: fresh }));
		assert.deepEqual([takenOver.takeover, takenOver.registry.plans.tera?.displacedBy], [true, undefined], 'taken over with no --force, and the new entry carries no mark');
	});

	test('processRunning: this process runs, an exited one and a process group id do not', () => {
		assert.ok(processRunning(process.pid));
		const exited = defined(spawnSync('true').pid, 'the exited child pid');
		assert.equal(processRunning(exited), false);
		for (const pid of [0, -1, 1.5, Number.NaN]) assert.equal(processRunning(pid), false, String(pid));
	});

	test('engine: a chat registration records engine and host pid; a terminal one clears both', () => {
		const chat = succeeded(planRegistration({ registry: empty(), planId: 'tera', sessionId: S1, engine: 'chat', hostPid: 4242, now, lastActivityOf: fresh })).registry;
		assert.deepEqual({ engine: chat.plans.tera?.engine, hostPid: chat.plans.tera?.hostPid }, { engine: 'chat', hostPid: 4242 });
		const terminal = succeeded(planRegistration({ registry: chat, planId: 'tera', sessionId: S1, now, lastActivityOf: fresh, hostRunning: () => false })).registry;
		assert.ok(terminal.plans.tera && !('engine' in terminal.plans.tera) && !('hostPid' in terminal.plans.tera), 'continue in terminal: same session, engine cleared');
	});

	test('takeover of a chat session: blocked while its host runs, even with an old transcript; allowed once the host is gone', () => {
		const registry = succeeded(planRegistration({ registry: empty(), planId: 'tera', sessionId: S1, engine: 'chat', hostPid: 4242, now, lastActivityOf: fresh })).registry;
		assert.equal(failed(planRegistration({ registry, planId: 'tera', sessionId: S2, now, lastActivityOf: old, hostRunning: () => true })).code, 'alive');
		const after = succeeded(planRegistration({ registry, planId: 'tera', sessionId: S2, now, lastActivityOf: fresh, hostRunning: () => false }));
		assert.ok(after.takeover && after.registry.plans.tera?.tookOverFrom === S1 && !after.registry.plans.tera.engine);
	});

	test('re-registering the same session is a no-op success', () => {
		const registry = succeeded(planRegistration({ registry: empty(), planId: 'tera', sessionId: S1, now, lastActivityOf: fresh })).registry;
		const again = planRegistration({ registry, planId: 'tera', sessionId: S1, now, lastActivityOf: fresh });
		assert.ok(again.ok && !again.takeover);
	});

	test('transcriptMtime finds a session file in any project folder and rejects non-uuid ids', () => {
		const projects = mkdtempSync(path.join(tmp, 'proj-'));
		mkdirSync(path.join(projects, 'p1'));
		writeFileSync(path.join(projects, 'p1', `${S1}.jsonl`), '{}');
		assert.ok((transcriptMtime(S1, { projectsDir: projects }) ?? 0) > 0);
		assert.equal(transcriptMtime(S2, { projectsDir: projects }), null);
		assert.equal(transcriptMtime('../../etc/passwd', { projectsDir: projects }), null);
	});

	test('dispatched-worker prompts are recognised', () => {
		assert.ok(isWorkerPrompt('You are working inside Orca... You are a dispatched worker. orca orchestration send ...'));
		assert.ok(!isWorkerPrompt('please add a sidebar'));
		assert.ok(!isWorkerPrompt(undefined));
	});
});
