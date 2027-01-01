// POST /api/autopilot and the reopen of a card autopilot took, through the server: the switch file and the `autopilot.on` / `autopilot.off` trace
// events it writes, the 400s, the rate limit, DASHBOARD_AUTOPILOT=off, the state in the project payload, and Move back to review on an `autopilot`
// card (marks the take reopened, sends nothing). The guard on the route (Origin, header, content type) is the shared one in hardening.test.ts.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { autopilotState, autopilotSwitchPath, readAutopilotSwitch, type AutopilotSwitchFile } from '@agent-planner/core/storage/autopilot-switch.ts';
import { createPendingStore } from '@agent-planner/core/storage/pending-store.ts';
import { extraPlanDir } from '@agent-planner/core/storage/plans.ts';
import { createProject } from '@agent-planner/core/storage/projects.ts';
import type { ChildProcess } from 'node:child_process';
import { freePort } from '@agent-planner/test-support/free-port.ts';
import { jsonBody } from '@agent-planner/test-support/json.ts';
import { waitForServer } from '@agent-planner/test-support/wait-for-server.ts';
import type { AutopilotView, ProjectPayload } from '../../apps/server/src/types.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-autopilot-'));
const children: ChildProcess[] = [];
afterAll(() => {
	for (const child of children) child.kill();
	rmSync(tmp, { recursive: true, force: true });
});
const CALLER = { session: 'sess-1', trace: 'tr_abcdefgh1' };

async function startDashboard(extraEnv: Record<string, string> = {}) {
	const base = mkdtempSync(path.join(tmp, 'base-'));
	const stateDir = path.join(base, '.runtime');
	for (const id of ['alpha', 'beta', 'gamma']) createProject(base, { id, title: id, ...CALLER });
	const cliEnv = { ...process.env, DASHBOARD_PLANS_BASE: base, DASHBOARD_HOOK_STATE_DIR: stateDir, AGENT_PLANNER_PROJECT: base, CLAUDE_CODE_SESSION_ID: 'sess-1' };
	for (const args of [['plans.ts', 'create', 'plan-a', 'Plan A'], ['projects.ts', 'add', 'alpha', 'plan-a']]) {
		const result = spawnSync(process.execPath, [path.join(dashboardDir, 'apps', 'cli', args[0] as string), ...args.slice(1), '--trace', 'new'], { encoding: 'utf8', env: cliEnv });
		assert.equal(result.status, 0, result.stderr);
	}
	const port = await freePort();
	const origin = `http://127.0.0.1:${port}`;
	const child = spawn(process.execPath, [path.join(dashboardDir, 'apps/server/server.ts')], {
		env: { ...process.env, DASHBOARD_PORT: String(port), DASHBOARD_NO_POLL: '1', AGENT_PLANNER_DATA: base, DASHBOARD_PLANS_BASE: base, DASHBOARD_ROOT: path.join(base, 'root'), DASHBOARD_DB_PATH: path.join(base, 't.db'), DASHBOARD_COMMENTS_PATH: path.join(base, 'c.jsonl'), DASHBOARD_HOOK_STATE_DIR: stateDir, DASHBOARD_REPO_ROOT: base, ...extraEnv },
		stdio: 'ignore',
	});
	children.push(child);
	await waitForServer(origin);
	const post = (route: string, body: object) => fetch(`${origin}${route}`, { method: 'POST', headers: { origin, 'content-type': 'application/json', 'x-dashboard': '1' }, body: JSON.stringify(body) });
	const traceOf = (project: string) => {
		const file = path.join(base, 'projects', project, 'trace.jsonl');
		return existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as { action: string; actor: string; session: unknown; detail?: string }) : [];
	};
	return { base, stateDir, origin, post, traceOf };
}

/** A switch file as the server would have left it: on, with a trace line that proves it (the take list is the test's). */
function writeOnSwitch(dash: { base: string; stateDir: string }, project: string, takes: AutopilotSwitchFile['takes']): void {
	const nonce = 'ab'.repeat(16);
	const file: AutopilotSwitchFile = { v: 1, on: true, since: new Date().toISOString(), nonce, plan: '', takes };
	mkdirSync(path.join(dash.stateDir, 'autopilot'), { recursive: true });
	writeFileSync(autopilotSwitchPath(dash.stateDir, project), `${JSON.stringify(file)}\n`);
	writeFileSync(path.join(dash.base, 'projects', project, 'trace.jsonl'), `${JSON.stringify({ at: new Date().toISOString(), trace: 'tr_autopilot', plan: `project:${project}`, actor: 'user', session: null, action: 'autopilot.on', target: `project:${project}`, detail: `nonce ${nonce}` })}\n`);
}

/** A switch turned on `agoMs` ago, as the server would have left it: the file and the matching `autopilot.on` event (plan '' unless named). */
function writeOnSwitchAgo(dash: { base: string; stateDir: string }, project: string, agoMs: number, takes: AutopilotSwitchFile['takes'] = []): { nonce: string; at: string } {
	const nonce = 'ab'.repeat(16);
	const at = new Date(Date.now() - agoMs).toISOString();
	const file: AutopilotSwitchFile = { v: 1, on: true, since: at, nonce, plan: '', takes };
	mkdirSync(path.join(dash.stateDir, 'autopilot'), { recursive: true });
	writeFileSync(autopilotSwitchPath(dash.stateDir, project), `${JSON.stringify(file)}\n`);
	writeFileSync(path.join(dash.base, 'projects', project, 'trace.jsonl'), `${JSON.stringify({ at, trace: 'tr_autopilot', plan: `project:${project}`, actor: 'user', session: null, action: 'autopilot.on', target: `project:${project}`, detail: `nonce ${nonce}` })}\n`);
	return { nonce, at };
}

describe('the autopilot switch', async () => {
	const dash = await startDashboard();
	const payload = async (id: string) => jsonBody<ProjectPayload>(await fetch(`${dash.origin}/api/project?id=${id}`));

	test('a project starts off, and a bad project or a non-boolean `on` is a 400', async () => {
		assert.deepEqual((await payload('alpha')).autopilot, { enabled: true, on: false, reason: 'no valid switch file', since: '', plan: '', project: 'alpha', takeCount: 0, takes: [] });
		assert.equal((await dash.post('/api/autopilot', { project: 'nope', on: true })).status, 400);
		assert.equal((await dash.post('/api/autopilot', { project: '../x', on: true })).status, 400);
		assert.equal((await dash.post('/api/autopilot', { project: 'alpha', on: 'yes' })).status, 400);
		assert.equal((await dash.post('/api/autopilot', { project: 'alpha', on: true, plan: 'not-a-plan' })).status, 400, 'a plan that is not this project\'s');
		assert.equal(existsSync(autopilotSwitchPath(dash.stateDir, 'alpha')), false, 'a refused request writes nothing');
	});

	test('turning it on writes the file with a fresh nonce and no takes, and the autopilot.on event the reader checks it against', async () => {
		const res = await dash.post('/api/autopilot', { project: 'alpha', on: true });
		assert.equal(res.status, 200);
		const view = await jsonBody<AutopilotView>(res);
		assert.equal(view.on, true);
		assert.equal(view.takeCount, 0);
		const file = readAutopilotSwitch(dash.stateDir, 'alpha');
		assert.match(file?.nonce ?? '', /^[0-9a-f]{32}$/);
		assert.deepEqual([file?.on, file?.plan, file?.takes], [true, '', []]);
		const [event] = dash.traceOf('alpha').filter((entry) => entry.action === 'autopilot.on');
		assert.deepEqual([event?.actor, event?.session], ['user', null]);
		assert.ok(event?.detail?.includes(file?.nonce ?? 'x'), 'the nonce is in the event');
		assert.equal(autopilotState({ stateDir: dash.stateDir, dataDir: dash.base, projectId: 'alpha', now: new Date() }).on, true);
		assert.equal((await payload('alpha')).autopilot!.on, true, 'the project snapshot says so');
		const planState = await jsonBody<{ autopilot: AutopilotView | null }>(await fetch(`${dash.origin}/api/state?plan=plan-a`));
		assert.deepEqual([planState.autopilot?.on, planState.autopilot?.takeCount], [true, 0], 'and so does the payload of a plan in that project');
		assert.equal((await jsonBody<AutopilotView>(await fetch(`${dash.origin}/api/autopilot?project=alpha`))).on, true, 'and so does GET /api/autopilot');
	});

	test('a turn-on is rate limited to one per project per 3 s, turning off never is, and another project is not affected', async () => {
		const off = await dash.post('/api/autopilot', { project: 'alpha', on: false });
		assert.equal(off.status, 200, 'Off right after On goes through');
		assert.equal(readAutopilotSwitch(dash.stateDir, 'alpha')?.on, false);
		assert.equal((await dash.post('/api/autopilot', { project: 'alpha', on: true })).status, 429, 'a second turn-on within 3 s waits');
		assert.equal((await dash.post('/api/autopilot', { project: 'beta', on: true })).status, 200);
	});

	test('turning it off keeps the takes, flips the file and appends autopilot.off; it stops reading as on', async () => {
		const take = { item: 'q-1', plan: 'p', task: '', kind: 'design', option: 'A', optionsHash: 'h', progress: 'g', at: new Date().toISOString() };
		writeOnSwitch(dash, 'gamma', [take]);
		const res = await dash.post('/api/autopilot', { project: 'gamma', on: false });
		assert.equal(res.status, 200);
		const file = readAutopilotSwitch(dash.stateDir, 'gamma');
		assert.deepEqual([file?.on, file?.takes.map((entry) => entry.item)], [false, ['q-1']]);
		assert.ok(dash.traceOf('gamma').some((entry) => entry.action === 'autopilot.off'));
		assert.equal(autopilotState({ stateDir: dash.stateDir, dataDir: dash.base, projectId: 'gamma', now: new Date() }).on, false);
		const view = (await payload('gamma')).autopilot!;
		assert.deepEqual([view.on, view.takeCount], [false, 1]);
	});

	test('a hand-written file with no autopilot.on event reads as off in the snapshot', async () => {
		mkdirSync(path.join(dash.stateDir, 'autopilot'), { recursive: true });
		writeFileSync(autopilotSwitchPath(dash.stateDir, 'gamma'), `${JSON.stringify({ v: 1, on: true, since: new Date().toISOString(), nonce: 'cd'.repeat(16), plan: '', takes: [] })}\n`);
		const view = (await payload('gamma')).autopilot!;
		assert.equal(view.on, false);
		assert.match(view.reason ?? '', /trace/);
	});
});

describe('turning it off writes the summary card', async () => {
	const dash = await startDashboard();

	test('with takes present, off puts one session summary card in the plan\'s Pending review (the Autopilot summary review card folds into it) and marks the takes summarized; a second off adds none', async () => {
		const take = { item: '20261201-question-pick', plan: 'plan-a', task: '', kind: 'design', option: 'Option A', optionsHash: 'h', progress: 'none', at: new Date().toISOString() };
		writeOnSwitch(dash, 'alpha', [take]);
		const res = await dash.post('/api/autopilot', { project: 'alpha', on: false });
		assert.equal(res.status, 200);
		const inbox = () => createPendingStore({ root: extraPlanDir(dash.base, 'plan-a'), dbPath: '', useDb: false }).scan().filter((item) => item.status === 'pending');
		// Since apd-one-summary-card (5de9d3ab) the "Autopilot summary" review card folds into the session summary: none waits on its own.
		assert.equal(inbox().filter((item) => item.kind === 'review').length, 0);
		const summaries = inbox().filter((item) => item.kind === 'summary');
		assert.deepEqual(summaries.map((item) => item.title), ['Session summary: plan-a (switch off)']);
		assert.ok(summaries[0]?.body.includes('Option A'), 'the session summary names the option taken');
		const file = readAutopilotSwitch(dash.stateDir, 'alpha');
		assert.deepEqual([file?.on, file?.takes.map((entry) => entry.summarized)], [false, [true]]);
		assert.ok(dash.traceOf('alpha').some((entry) => entry.action === 'autopilot.off'));
		assert.equal(autopilotState({ stateDir: dash.stateDir, dataDir: dash.base, projectId: 'alpha', now: new Date() }).on, false);
	});

	test('a summary that cannot be written still turns it off: 200, summaryError, autopilot.off traced, takes kept unsummarized', async () => {
		const take = { item: '20261201-question-two', plan: 'plan-a', task: '', kind: 'design', option: 'Option B', optionsHash: 'h2', progress: 'none', at: new Date().toISOString() };
		writeOnSwitch(dash, 'beta', [take]);
		const planDir = extraPlanDir(dash.base, 'plan-a');
		// A file where the plan's pending/ folder must be: the card cannot be written.
		rmSync(path.join(planDir, 'pending'), { recursive: true, force: true });
		writeFileSync(path.join(planDir, 'pending'), 'not a folder');
		const res = await dash.post('/api/autopilot', { project: 'beta', on: false });
		rmSync(path.join(planDir, 'pending'), { force: true });
		assert.equal(res.status, 200);
		const reply = (await res.json()) as { on: boolean; summaryError?: string };
		assert.equal(reply.on, false);
		assert.ok(reply.summaryError, 'the failure is reported');
		const file = readAutopilotSwitch(dash.stateDir, 'beta');
		assert.deepEqual([file?.on, file?.takes.map((entry) => entry.summarized)], [false, [undefined]]);
		const off = dash.traceOf('beta').find((entry) => entry.action === 'autopilot.off');
		assert.ok(off?.detail?.includes('summary card not written'));
	});
});

describe('Move back to review on a card autopilot took', async () => {
	const dash = await startDashboard();

	test('the card returns to Pending review, its take is marked reopened, the trace says so, and nothing is sent to a session', async () => {
		const take = { item: '20261201-question-pick', plan: 'p', task: 't1', kind: 'design', option: 'Option A', optionsHash: 'h', progress: 'g', at: new Date().toISOString() };
		writeOnSwitch(dash, 'alpha', [take]);
		const folder = path.join(dash.base, 'projects', 'alpha');
		mkdirSync(path.join(folder, 'done'), { recursive: true });
		writeFileSync(path.join(folder, 'done', `${take.item}.md`), `---\nkind: question\ntitle: Pick one\ntrace: tr_abcdefgh1\noutcome: autopilot\nreason: Option A\n---\n\nbody\n`);
		const res = await dash.post('/api/pending/move', { project: 'alpha', id: take.item, to: 'review' });
		assert.equal(res.status, 200);
		const reply = await jsonBody<Record<string, unknown>>(res);
		assert.equal('notified' in reply, false, 'no notice to any terminal');
		assert.equal(existsSync(path.join(folder, 'pending', `${take.item}.md`)), true);
		assert.equal(readAutopilotSwitch(dash.stateDir, 'alpha')?.takes[0]?.reopened, true);
		assert.ok(dash.traceOf('alpha').some((entry) => entry.action === 'item.review' && entry.detail?.includes('reopened from autopilot')));
	});

	test('moving back a card of any other outcome leaves the takes alone', async () => {
		const folder = path.join(dash.base, 'projects', 'alpha');
		writeFileSync(path.join(folder, 'done', '20261201-question-other.md'), `---\nkind: question\ntitle: Other\noutcome: resolved\n---\n\nbody\n`);
		const before = readFileSync(autopilotSwitchPath(dash.stateDir, 'alpha'), 'utf8');
		assert.equal((await dash.post('/api/pending/move', { project: 'alpha', id: '20261201-question-other', to: 'review' })).status, 200);
		assert.equal(readFileSync(autopilotSwitchPath(dash.stateDir, 'alpha'), 'utf8'), before);
	});
});

describe('DASHBOARD_AUTOPILOT=off', async () => {
	const dash = await startDashboard({ DASHBOARD_AUTOPILOT: 'off' });

	test('turning it on is a 403 and writes nothing; the page is told it is disabled', async () => {
		const res = await dash.post('/api/autopilot', { project: 'alpha', on: true });
		assert.equal(res.status, 403);
		assert.equal(existsSync(autopilotSwitchPath(dash.stateDir, 'alpha')), false);
		const payload = await jsonBody<ProjectPayload>(await fetch(`${dash.origin}/api/project?id=alpha`));
		assert.equal(payload.autopilot!.enabled, false);
	});
});

describe('the countdown the page reads, and Extend (POST /api/autopilot/extend)', async () => {
	const dash = await startDashboard();
	const HOUR = 3600_000;
	const view = async (id: string) => jsonBody<AutopilotView>(await fetch(`${dash.origin}/api/autopilot?project=${id}`));
	const extendWith = (headers: Record<string, string>, project = 'alpha') => fetch(`${dash.origin}/api/autopilot/extend`, { method: 'POST', headers, body: JSON.stringify({ project }) });
	const GOOD = { origin: dash.origin, 'content-type': 'application/json', 'x-dashboard': '1' };

	test('the answer carries what the gate decides: on with endsAt, then expired with endedAt and the cause, though the raw file still says on', async () => {
		const { at } = writeOnSwitchAgo(dash, 'alpha', 17 * HOUR);
		const on = await view('alpha');
		assert.deepEqual([on.on, on.reason, on.cause], [true, undefined, undefined]);
		assert.equal(on.endsAt, new Date(Date.parse(at) + 24 * HOUR).toISOString());
		writeOnSwitchAgo(dash, 'beta', 25 * HOUR);
		const expired = await view('beta');
		assert.deepEqual([expired.on, expired.cause, expired.endsAt], [false, 'expired', undefined]);
		assert.ok(expired.endedAt && Date.parse(expired.endedAt) < Date.now(), 'when it ran out');
		assert.equal(readAutopilotSwitch(dash.stateDir, 'beta')?.on, true, 'the file was left on: the page must show the verdict, not this');
		assert.equal((await jsonBody<ProjectPayload>(await fetch(`${dash.origin}/api/project?id=beta`))).autopilot!.cause, 'expired', 'the project snapshot says so too');
	});

	test('a switch the user turned off says so and is not an expiry', async () => {
		writeOnSwitchAgo(dash, 'gamma', HOUR);
		assert.equal((await dash.post('/api/autopilot', { project: 'gamma', on: false })).status, 200);
		const off = await view('gamma');
		assert.deepEqual([off.on, off.cause, off.endedAt, off.endsAt], [false, 'switched-off', undefined, undefined]);
	});

	test('Extend with the click\'s guard moves endsAt to now + 24 h, keeps since, plan and takes, writes a fresh nonce and an autopilot.extend event autopilotState accepts', async () => {
		const take = { item: 'q-1', plan: 'p', task: '', kind: 'design', option: 'A', optionsHash: 'h', progress: 'g', at: new Date().toISOString() };
		const first = writeOnSwitchAgo(dash, 'alpha', 23.5 * HOUR, [take]);
		const before = Date.parse((await view('alpha')).endsAt ?? '');
		const res = await extendWith(GOOD);
		assert.equal(res.status, 200);
		const reply = await jsonBody<AutopilotView>(res);
		assert.equal(reply.on, true);
		assert.ok(Date.parse(reply.endsAt ?? '') > before + 23 * HOUR, 'endsAt moved about a day on');
		assert.ok(Math.abs(Date.parse(reply.endsAt ?? '') - (Date.now() + 24 * HOUR)) < 60_000, 'now + 24 h');
		const file = readAutopilotSwitch(dash.stateDir, 'alpha');
		assert.notEqual(file?.nonce, first.nonce);
		assert.match(file?.nonce ?? '', /^[0-9a-f]{32}$/);
		assert.deepEqual([file?.on, file?.since, file?.plan, file?.takes.map((entry) => entry.item)], [true, first.at, '', ['q-1']], 'same switch-on: the burn caps keep counting');
		const [extend] = dash.traceOf('alpha').filter((entry) => entry.action === 'autopilot.extend');
		assert.deepEqual([extend?.actor, extend?.session], ['user', null]);
		assert.equal(extend?.detail, `nonce ${file?.nonce}`);
		const state = autopilotState({ stateDir: dash.stateDir, dataDir: dash.base, projectId: 'alpha', now: new Date() });
		assert.equal(state.on, true);
		assert.ok(state.on && state.endsAt > Date.now() + 23 * HOUR);
	});

	test('without the guard it writes nothing: no Origin, a foreign Origin, no x-dashboard header, a form content type', async () => {
		const { nonce } = writeOnSwitchAgo(dash, 'alpha', 23 * HOUR);
		const before = readFileSync(autopilotSwitchPath(dash.stateDir, 'alpha'), 'utf8');
		const events = dash.traceOf('alpha').length;
		const refused: Record<string, string>[] = [
			{ 'content-type': 'application/json', 'x-dashboard': '1' },
			{ ...GOOD, origin: 'http://evil.example' },
			{ origin: dash.origin, 'content-type': 'application/json' },
			{ ...GOOD, 'content-type': 'application/x-www-form-urlencoded' },
		];
		for (const headers of refused) {
			const res = await extendWith(headers);
			assert.ok(res.status >= 400 && res.status < 500, `${JSON.stringify(headers)} -> ${res.status}`);
		}
		assert.equal(readFileSync(autopilotSwitchPath(dash.stateDir, 'alpha'), 'utf8'), before, 'the file is untouched');
		assert.equal(readAutopilotSwitch(dash.stateDir, 'alpha')?.nonce, nonce);
		assert.equal(dash.traceOf('alpha').length, events, 'no trace event');
		assert.equal((await fetch(`${dash.origin}/api/autopilot/extend`, { headers: GOOD })).status, 404, 'a GET is no click: the route is a POST only');
	});

	test('an expired or off switch is refused with 409 and nothing written (it is turned on again, not extended); a bad project is a 400', async () => {
		writeOnSwitchAgo(dash, 'beta', 25 * HOUR);
		const before = readFileSync(autopilotSwitchPath(dash.stateDir, 'beta'), 'utf8');
		const res = await extendWith(GOOD, 'beta');
		assert.equal(res.status, 409);
		assert.match((await jsonBody<{ error: string }>(res)).error, /turn it on again/);
		assert.equal(readFileSync(autopilotSwitchPath(dash.stateDir, 'beta'), 'utf8'), before);
		assert.equal(dash.traceOf('beta').some((entry) => entry.action === 'autopilot.extend'), false);
		assert.equal((await extendWith(GOOD, 'nope')).status, 400);
		assert.equal((await extendWith(GOOD, '../x')).status, 400);
		assert.equal((await extendWith(GOOD, 'gamma')).status, 409, 'a project with no switch');
	});

	test('a second Extend within 3 s waits (its own bucket), and Turn off right after an Extend succeeds', async () => {
		writeOnSwitchAgo(dash, 'beta', HOUR);
		assert.equal((await extendWith(GOOD, 'beta')).status, 200);
		assert.equal((await extendWith(GOOD, 'beta')).status, 429);
		const off = await dash.post('/api/autopilot', { project: 'beta', on: false });
		assert.equal(off.status, 200, 'the safe direction is never held up by an Extend');
		assert.equal(readAutopilotSwitch(dash.stateDir, 'beta')?.on, false);
		assert.equal(autopilotState({ stateDir: dash.stateDir, dataDir: dash.base, projectId: 'beta', now: new Date() }).on, false);
	});

	test('an Extend does not use the switch\'s bucket: Extend right after a turn-on is not held up', async () => {
		writeOnSwitchAgo(dash, 'gamma', 25 * HOUR);
		assert.equal((await dash.post('/api/autopilot', { project: 'gamma', on: true })).status, 200, 'turned on again after the expiry');
		assert.equal((await extendWith(GOOD, 'gamma')).status, 200);
	});
});

describe('Extend with DASHBOARD_AUTOPILOT=off', async () => {
	const dash = await startDashboard({ DASHBOARD_AUTOPILOT: 'off' });

	test('is a 403 and writes nothing', async () => {
		writeOnSwitchAgo(dash, 'alpha', 1000);
		const before = readFileSync(autopilotSwitchPath(dash.stateDir, 'alpha'), 'utf8');
		const res = await dash.post('/api/autopilot/extend', { project: 'alpha' });
		assert.equal(res.status, 403);
		assert.equal(readFileSync(autopilotSwitchPath(dash.stateDir, 'alpha'), 'utf8'), before);
	});
});
