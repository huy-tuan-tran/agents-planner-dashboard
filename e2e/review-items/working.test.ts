// "Picked up (in progress)": the main session says `pending.ts pickup <id> --note ...`, the item stays in
// pickup/ but is shown separately, is not counted as waiting, and is not nudged or reminded about again.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { createPlan } from '@agent-planner/core/storage/plans.ts';
import { readTraceEvents } from '@agent-planner/core/domain/trace.ts';
import { freePort } from '@agent-planner/test-support/free-port.ts';
import { waitFor } from '@agent-planner/test-support/eventually.ts';
import type { ChildProcess } from 'node:child_process';
import { jsonBody, parseJson, parseJsonLines } from '@agent-planner/test-support/json.ts';
import type { DeliveryReply, FakeCall, StopHookReply } from '@agent-planner/test-support/payloads.ts';
import { writeTestRegistry } from '@agent-planner/test-support/registry.ts';
import { defined } from '@agent-planner/test-support/values.ts';
import type { StatePayload } from '../../apps/server/src/types.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-working-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe('end to end in plan "alpha"', async () => {
	const SESSION = 'abcdef12-1111-2222-3333-444444444444';
	const HANDLE = 'term_9f97160c-c7ee-45b4-a12c-b7c105296922';
	const base = path.join(tmp, 'base');
	const hooks = path.join(tmp, 'hooks');
	const projects = path.join(tmp, 'proj');
	const fakeLog = path.join(tmp, 'orca.log');
	const transcript = path.join(projects, 'p1', `${SESSION}.jsonl`);
	const port = await freePort();
	const origin = `http://127.0.0.1:${port}`;
	let child: ChildProcess | undefined;
	let root: string;
	const env = () => ({ ...process.env, DASHBOARD_PLANS_BASE: base, DASHBOARD_HOOK_STATE_DIR: hooks, DASHBOARD_REPO_ROOT: base, CLAUDE_PROJECTS_DIR: projects, CLAUDE_CODE_SESSION_ID: SESSION });
	const pendingCli = (...args: string[]) => spawnSync(process.execPath, [path.join(dashboardDir, 'apps/cli/pending.ts'), '--plan', 'alpha', ...args], { encoding: 'utf8', env: env() });
	const state = async () => jsonBody<StatePayload>(await fetch(`${origin}/api/state?plan=alpha`));
	const nudge = () => fetch(`${origin}/api/pickup/nudge`, { method: 'POST', headers: { origin, 'x-dashboard': '1', 'content-type': 'application/json' }, body: JSON.stringify({ plan: 'alpha' }) });
	const sends = () => (existsSync(fakeLog) ? parseJsonLines<FakeCall>(readFileSync(fakeLog, 'utf8')).filter((call) => call[1] === 'send') : []);
	const item = (title: string, trace: string) => `---\nkind: question\ntitle: ${title}\ntrace: ${trace}\n---\nbody`;
	const hook = (name: string, input: unknown) => spawnSync(process.execPath, [path.join(dashboardDir, 'apps', 'hooks', name)], { input: JSON.stringify(input), encoding: 'utf8', env: env() }).stdout;

	beforeAll(async () => {
		root = createPlan(base, { id: 'alpha', title: 'Alpha' });
		mkdirSync(hooks, { recursive: true });
		mkdirSync(path.join(projects, 'p1'), { recursive: true });
		writeFileSync(transcript, '{}\n');
		writeFileSync(path.join(root, 'pickup', '20260101-question-a.md'), item('A', 'tr_aaaaaaaa01'));
		writeFileSync(path.join(root, 'pickup', '20260101-question-b.md'), item('B', 'tr_bbbbbbbb02'));
		writeFileSync(path.join(root, 'pending', '20260101-question-c.md'), item('C', 'tr_cccccccc03'));
		writeTestRegistry(hooks, { plans: { alpha: { sessionId: SESSION, terminal: HANDLE } }, workers: [] });
		child = spawn(process.execPath, [path.join(dashboardDir, 'apps/server/server.ts')], { env: { ...env(), DASHBOARD_PORT: String(port), DASHBOARD_NO_POLL: '1', DASHBOARD_ORCA_BIN: path.join(dashboardDir, 'packages', 'test-support', 'fake-orca.ts'), DASHBOARD_CONFIRM_MS: '600', FAKE_LOG: fakeLog, FAKE_HANDLE: HANDLE, FAKE_TRANSCRIPT: transcript }, stdio: 'ignore' });
		await waitFor(async () => fetch(`${origin}/api/state?plan=alpha`).then((res) => res.ok, () => false), 'server start');
	});
	afterAll(() => child?.kill());

	test('the CLI: only a pickup item, needs a session, inherits the item trace, shows in list', () => {
		assert.equal(pendingCli('pickup', '20260101-question-c', '--note', 'x').status, 1, 'an item still in review cannot be picked up');
		assert.equal(pendingCli('pickup', '20260101-question-nope').status, 1);
		assert.equal(pendingCli('pickup').status, 2);
		const noSession = spawnSync(process.execPath, [path.join(dashboardDir, 'apps/cli/pending.ts'), '--plan', 'alpha', 'pickup', '20260101-question-a'], { encoding: 'utf8', env: { ...env(), CLAUDE_CODE_SESSION_ID: '' } });
		assert.equal(noSession.status, 2);
		const ok = pendingCli('pickup', '20260101-question-a', '--note', '  writing   the report ');
		assert.equal(ok.status, 0, ok.stderr);
		assert.match(ok.stdout, /picked up 20260101-question-a {2}\(trace tr_aaaaaaaa01\) {2}note: writing the report/);
		const event = defined(readTraceEvents(root).find((entry) => entry.action === 'item.picked-up'), 'the picked-up event');
		assert.deepEqual([event.actor, event.session, event.trace, event.detail], ['agent', SESSION, 'tr_aaaaaaaa01', 'writing the report']);
		const list = pendingCli('list').stdout;
		assert.match(list, /\[picked-up\] 20260101-question-a/);
		assert.match(list, /\[pickup\] 20260101-question-b/);
		assert.match(list, /\[pending\] 20260101-question-c/);
	});

	test('the payload marks it; the nudge counts and names only items still waiting; the hooks stay quiet about it', async () => {
		const payload = await waitFor(async () => {
			const current = await state();
			return current.pending.find((entry) => entry.id === '20260101-question-a')?.working ? current : null;
		}, 'working in the payload');
		const byId = Object.fromEntries(payload.pending.map((entry) => [entry.id, entry]));
		assert.deepEqual([byId['20260101-question-a']?.working?.note, byId['20260101-question-a']?.working?.session], ['writing the report', SESSION]);
		assert.equal(byId['20260101-question-b']?.working, null);
		assert.equal(byId['20260101-question-a']?.status, 'pickup', 'it stays in pickup/: only `done` archives it');
		assert.equal(defined(byId['20260101-question-c'], 'item c').working, undefined, 'items outside pickup carry no flag');

		const res = await nudge();
		assert.equal(res.status, 200);
		assert.equal((await jsonBody<DeliveryReply>(res)).items, 1);
		assert.match(sends()?.[0]?.[5] ?? '', /^Dashboard: 1 item is waiting in Ready for pickup \(plan alpha\)/);

		const remind = hook('remind.ts', { session_id: SESSION, prompt: 'hi' });
		assert.match(remind, /1 item\(s\) the user moved to PICKUP are waiting/);
		assert.match(remind, /20260101-question-b/);
		assert.doesNotMatch(remind, /20260101-question-a/, 'the item being worked on is not listed again');
		assert.match(remind, /picked up, in progress: 1/);
		assert.match(remind, /pending\.ts --plan alpha pickup <id> --note/);
		const stop = parseJson<StopHookReply>(hook('finish-check.ts', { session_id: SESSION }));
		assert.match(stop.reason ?? '', /in PICKUP: 20260101-question-b/);
		assert.doesNotMatch(stop.reason ?? '', /question-a/);
	});

	test('with everything picked up there is nothing to nudge or remind; done archives and clears it', async () => {
		assert.equal(pendingCli('pickup', '20260101-question-b', '--note', 'also on it').status, 0);
		await waitFor(async () => (await state()).pending.filter((entry) => entry.status === 'pickup' && entry.working).length === 2, 'both working');
		assert.equal((await nudge()).status, 409, 'nothing is waiting any more, so nothing is typed');
		assert.equal(sends().length, 1);
		const remind = hook('remind.ts', { session_id: SESSION, prompt: 'hi' });
		assert.doesNotMatch(remind, />>>/);
		assert.match(remind, /ready for pickup: 0 \| picked up, in progress: 2/);
		const done = pendingCli('done', '20260101-question-a');
		assert.equal(done.status, 0, done.stderr);
		const after = await waitFor(async () => {
			const current = await state();
			return current.pending.some((entry) => entry.id === '20260101-question-a') ? null : current;
		}, 'archived');
		assert.ok(after.pending.every((entry) => entry.id !== '20260101-question-a'), 'a refresh reads only what is live: the archived card is not in the payload');
	});

	test('a review item takes comments on a row (block + quote) and on the whole item; archived items take none', async () => {
		const post = (doc: string, extra: Record<string, unknown>) => fetch(`${origin}/api/comments`, { method: 'POST', headers: { origin, 'x-dashboard': '1', 'content-type': 'application/json' }, body: JSON.stringify({ plan: 'alpha', doc, text: 'about this', ...extra }) });
		const live = '20260101-question-c';
		assert.ok((await post(`pending:${live}`, { block: 3, quote: 'Verdict: ok' })).ok);
		assert.ok((await post(`pending:${live}`, { whole: true, block: 9, quote: 'ignored', row: 2 })).ok);
		assert.ok((await post(`pending:${live}`, { block: 2, row: 1, quote: 'Axie inventory | ok' })).ok);
		assert.ok((await post(`pending:${live}`, { block: 2, row: -1, quote: 'bad row' })).ok, 'an invalid row is dropped, not an error');
		const comments = (await state()).comments.filter((comment) => comment.doc === `pending:${live}`);
		const row = defined(comments.find((comment) => comment.quote), 'row');
		const whole = defined(comments.find((comment) => comment.whole), 'whole');
		assert.deepEqual([row.block, row.quote, row.whole], [3, 'Verdict: ok', undefined]);
		assert.deepEqual([whole.block, whole.quote, whole.whole, whole.row], [0, '', true, undefined], 'a whole-item comment carries no row');
		const onRow = defined(comments.find((comment) => comment.quote === 'Axie inventory | ok'), 'onRow');
		assert.deepEqual([onRow.block, onRow.row], [2, 1], 'a table row / list item comment keeps its row');
		assert.equal(defined(comments.find((comment) => comment.quote === 'bad row'), 'the bad row comment').row, undefined);
		assert.equal((await post('pending:20260101-question-a', { block: 0 })).status, 409, 'archived: move it back to review first');
	});
});
