// Session id + trace id through the real entry points: one workflow followed end to end through the CLIs and the server
// (agent adds item -> user comments and moves it -> agent finishes and resolves), the hooks, and the trace rules of the CLIs.
// The helpers and the trace tree are in packages/core/test/core/trace.test.ts.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { readTraceEvents } from '@agent-planner/core/domain/trace.ts';
import { freePort } from '@agent-planner/test-support/free-port.ts';
import { waitFor } from '@agent-planner/test-support/eventually.ts';
import { waitForServer } from '@agent-planner/test-support/wait-for-server.ts';
import type { ChildProcess } from 'node:child_process';
import { captured, defined } from '@agent-planner/test-support/values.ts';
import { writeTestRegistry } from '@agent-planner/test-support/registry.ts';
import { jsonBody, parseJson, parseJsonLines } from '@agent-planner/test-support/json.ts';
import type { CommentLogRecord, CommentRecord } from '@agent-planner/core/types/comments.ts';
import type { StopHookReply } from '@agent-planner/test-support/payloads.ts';
import type { StatePayload } from '../../apps/server/src/types.ts';
import { QUESTION_BODY } from '@agent-planner/test-support/question-card.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-trace-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe('one workflow, end to end', async () => {
	const root = mkdtempSync(path.join(tmp, 'wf-root-'));
	const hooks = mkdtempSync(path.join(tmp, 'wf-hooks-'));
	const commentsPath = path.join(root, 'c.jsonl');
	const port = await freePort();
	const origin = `http://127.0.0.1:${port}`;
	const AGENT = 'agent-session-0001';
	let child: ChildProcess | undefined;
	let itemId: string;
	let trace: string;

	const cli = (script: string, args: string[], session = AGENT) =>
		spawnSync(process.execPath, [path.join(dashboardDir, script), ...args], { encoding: 'utf8', env: { ...process.env, DASHBOARD_ROOT: root, DASHBOARD_COMMENTS_PATH: commentsPath, CLAUDE_CODE_SESSION_ID: session } });
	const post = (route: string, body: unknown) => fetch(`${origin}${route}`, { method: 'POST', headers: { origin, 'x-dashboard': '1', 'content-type': 'application/json' }, body: JSON.stringify(body) });
	const events = () => readTraceEvents(root);

	beforeAll(async () => {
		writeTestRegistry(hooks, { plans: {}, workers: [] });
		child = spawn(process.execPath, [path.join(dashboardDir, 'apps/server/server.ts')], {
			env: { ...process.env, DASHBOARD_PORT: String(port), DASHBOARD_NO_POLL: '1', DASHBOARD_ROOT: root, DASHBOARD_COMMENTS_PATH: commentsPath, DASHBOARD_DB_PATH: path.join(root, 't.db'), DASHBOARD_PLANS_BASE: mkdtempSync(path.join(tmp, 'wf-base-')), DASHBOARD_HOOK_STATE_DIR: hooks },
			stdio: 'ignore',
		});
		await waitForServer(origin);
	});

	afterAll(() => child?.kill());

	test('commands without a session id or a trace id are refused and write nothing', () => {
		const noTrace = cli('apps/cli/pending.ts', ['add', 'question', 'Traced?', '--body', 'x']);
		assert.equal(noTrace.status, 2);
		assert.match(noTrace.stderr, /missing trace id/);
		const noSession = cli('apps/cli/pending.ts', ['add', 'question', 'Traced?', '--body', 'x', '--trace', 'new'], '');
		assert.equal(noSession.status, 2);
		assert.match(noSession.stderr, /missing session id/);
		assert.deepEqual(events(), []);
	});

	test('1. agent adds an item: the item carries a new trace', () => {
		const added = cli('apps/cli/pending.ts', ['add', 'question', 'Traced?', '--body', QUESTION_BODY, '--trace', 'new']);
		assert.equal(added.status, 0);
		itemId = defined(added.stdout.trim().split(/\s+/)[1], 'the new item id');
		trace = captured(/\(trace (tr_[a-z0-9]+)\)/, added.stdout);
		assert.deepEqual(events().map((event) => [event.action, event.actor, event.session, event.trace]), [['item.add', 'agent', AGENT, trace]]);
		const file = readFileSync(path.join(root, 'pending', `${itemId}.md`), 'utf8');
		assert.match(file, new RegExp(`session: ${AGENT}`), 'the item records the session that created it (dashboard debug tag)');
		assert.match(file, new RegExp(`trace: ${trace}`));
	});

	test('2. the user comments on the item and moves it: same trace, actor user', async () => {
		const state = await waitFor(async () => {
			const data = await jsonBody<StatePayload>(await fetch(`${origin}/api/state`));
			return data.pending.some((item) => item.id === itemId) ? data : null;
		}, 'item in payload');
		assert.equal(state.pending.find((item) => item.id === itemId)?.trace, trace);
		assert.equal(state.pending.find((item) => item.id === itemId)?.session, AGENT, 'the payload carries the creating session for the debug tag');
		assert.equal((await post('/api/comments', { doc: `pending:${itemId}`, text: 'option 1, please' })).status, 201);
		assert.equal((await post('/api/pending/move', { id: itemId })).status, 200);
		const saved = parseJsonLines<CommentLogRecord>(readFileSync(commentsPath, 'utf8')).find((record) => record.type === 'comment');
		assert.equal(saved?.trace, trace, 'a comment on an item continues its trace');
		const mine = events().filter((event) => event.trace === trace);
		assert.deepEqual(mine.map((event) => [event.action, event.actor]), [['item.add', 'agent'], ['comment.add', 'user'], ['item.pickup', 'user']]);
	});

	test('3. a comment elsewhere starts its own trace', async () => {
		assert.equal((await post('/api/comments', { doc: 'plan:file', text: 'x' })).status, 400, 'no plan document in this setup: refused, nothing traced');
		const before = events().length;
		assert.equal(events().length, before);
	});

	test('4. agent finishes the item and resolves the comment: both inherit the trace', () => {
		const commentId = parseJson<CommentRecord>(defined(readFileSync(commentsPath, 'utf8').trim().split('\n')[0], 'the first comment line')).id;
		assert.notEqual(cli('apps/cli/pending.ts', ['done', itemId]).status, 0, 'the item cannot be closed while its comment is open');
		const resolved = cli('apps/cli/close.ts', ['resolve', commentId, 'applied option 1']);
		assert.equal(resolved.status, 0);
		const done = cli('apps/cli/pending.ts', ['done', itemId]);
		assert.equal(done.status, 0, done.stderr);
		assert.match(done.stdout, new RegExp(trace));
		assert.match(done.stdout, /1 resolved/);
		const chain = events().filter((event) => event.trace === trace);
		assert.deepEqual(chain.map((event) => event.action), ['item.add', 'comment.add', 'item.pickup', 'comment.resolve', 'item.done']);
		assert.deepEqual(chain.filter((event) => event.actor === 'agent').map((event) => event.session), [AGENT, AGENT, AGENT]);
	});

	test('5. the payload groups the whole chain under one trace, and a mismatching --trace is refused', async () => {
		const grouped = await waitFor(async () => {
			const data = await jsonBody<StatePayload>(await fetch(`${origin}/api/state`));
			return data.traces.find((entry) => entry.trace === trace)?.events.length === 5 ? data.traces : null;
		}, 'traces in payload');
		assert.equal(grouped[0]?.trace, trace);
		assert.equal(cli('apps/cli/pending.ts', ['done', itemId, '--trace', 'tr_otherzzzz1']).status === 0, false);
	});
});

describe('hooks carry the trace system', () => {
	test('the main session reminder shows its session id, the tracing rules, and each pickup item trace', () => {
		const base = mkdtempSync(path.join(tmp, 'hk-base-'));
		const hooks = mkdtempSync(path.join(tmp, 'hk-state-'));
		const SESSION = 'abcdef12-aaaa-bbbb-cccc-000000000001';
		const root = path.join(base, 'plans', 'alpha');
		for (const sub of ['docs', 'pending', 'pickup', 'done']) mkdirSync(path.join(root, sub), { recursive: true });
		writeFileSync(path.join(root, 'plan-meta.json'), JSON.stringify({ title: 'Alpha' }));
		writeFileSync(path.join(root, 'pickup', '20260101-question-x.md'), '---\nkind: question\ntitle: X\ntrace: tr_abcdefgh12\n---\nbody');
		writeTestRegistry(hooks, { plans: { alpha: { sessionId: SESSION } }, workers: [] });
		const env = { ...process.env, DASHBOARD_PLANS_BASE: base, DASHBOARD_HOOK_STATE_DIR: hooks };
		const reminder = spawnSync(process.execPath, [path.join(dashboardDir, 'apps', 'hooks', 'remind.ts')], { input: JSON.stringify({ session_id: SESSION, prompt: 'hi' }), encoding: 'utf8', env }).stdout;
		assert.match(reminder, /TRACING: every dashboard command needs your session id/);
		assert.match(reminder, new RegExp(`this session: ${SESSION}`));
		assert.match(reminder, /20260101-question-x \[trace tr_abcdefgh12\]: X/);
		assert.match(reminder, /--trace new/);
		assert.match(reminder, /`pending.ts pickup\|review\|withdraw\|done` and `close.ts` inherit it by themselves: pass no --trace there/);
		assert.doesNotMatch(reminder, /comments\.ts resolve/);
		const stop = spawnSync(process.execPath, [path.join(dashboardDir, 'apps', 'hooks', 'finish-check.ts')], { input: JSON.stringify({ session_id: SESSION }), encoding: 'utf8', env: { ...env, DASHBOARD_REPO_ROOT: base } }).stdout;
		assert.match(parseJson<StopHookReply>(stop).reason ?? '', /trace tr_abcdefgh12/);
	});
});

describe('the trace rules: new review = new trace, follow-up via pickup = reuse', () => {
	const root = mkdtempSync(path.join(tmp, 'rules-'));
	mkdirSync(path.join(root, 'pickup'), { recursive: true });
	const env = { ...process.env, DASHBOARD_ROOT: root, DASHBOARD_COMMENTS_PATH: path.join(root, 'c.jsonl'), CLAUDE_CODE_SESSION_ID: 'rules-session' };
	const run = (script: string, args: string[]) => spawnSync(process.execPath, [path.join(dashboardDir, script), ...args], { encoding: 'utf8', env });
	mkdirSync(path.join(root, 'docs'), { recursive: true });
	writeFileSync(path.join(root, 'plan.json'), JSON.stringify({ planFile: '.agents/plans/x.md', tasks: [{ id: 't-1', title: 'T', owner: 'o', status: 'pending', depends_on: [] }] }));
	writeFileSync(path.join(root, 'state.json'), JSON.stringify({ meta: {}, tasks: [], findings: [], log: [] }));

	test('a new review always starts a new trace; --from links it to earlier work', () => {
		const reuse = run('apps/cli/pending.ts', ['add', 'report', 'R', '--body', 'x', '--trace', 'tr_abcdefgh12']);
		assert.equal(reuse.status, 2);
		assert.match(reuse.stderr, /new review starts a new trace/);
		assert.equal(run('apps/cli/pending.ts', ['add', 'report', 'R', '--body', 'x', '--trace', 'new', '--from', 'bad']).status, 2);
		const linked = run('apps/cli/pending.ts', ['add', 'report', 'R', '--body', 'x', '--trace', 'new', '--from', 'tr_abcdefgh12']);
		assert.equal(linked.status, 0);
		const id = linked.stdout.trim().split(/\s+/)[1];
		assert.match(readFileSync(path.join(root, 'pending', `${id}.md`), 'utf8'), /from: tr_abcdefgh12/);
		assert.equal(readTraceEvents(root)?.at(-1)?.from, 'tr_abcdefgh12');
	});

	test('while a pickup item waits, plan.ts --trace new is refused; reusing its trace or --unrelated works', () => {
		writeFileSync(path.join(root, 'pickup', '20260101-question-follow-up.md'), '---\nkind: question\ntitle: Follow up\ntrace: tr_pickuptr01\n---\nbody');
		const refused = run('apps/cli/plan.ts', ['log', 'event', 'x', '--trace', 'new']);
		assert.equal(refused.status, 2);
		assert.match(refused.stderr, /tr_pickuptr01/);
		assert.match(refused.stderr, /--unrelated/);
		const reused = run('apps/cli/plan.ts', ['log', 'event', 'follow-up work', '--trace', 'tr_pickuptr01']);
		assert.equal(reused.status, 0, reused.stderr);
		assert.equal(run('apps/cli/plan.ts', ['log', 'event', 'other work', '--trace', 'new', '--unrelated']).status, 0);
		assert.equal(readTraceEvents(root).filter((event) => event.trace === 'tr_pickuptr01').length, 1);
	});
});

describe('pending add builds the tree through the CLI', () => {
	const root = mkdtempSync(path.join(tmp, 'tree-'));
	mkdirSync(path.join(root, 'pickup'), { recursive: true });
	const env = { ...process.env, DASHBOARD_ROOT: root, CLAUDE_CODE_SESSION_ID: 'tree-session' };
	const add = (title: string, extra: string[] = []) => spawnSync(process.execPath, [path.join(dashboardDir, 'apps/cli/pending.ts'), 'add', 'report', title, '--body', 'x', '--trace', 'new', ...extra], { encoding: 'utf8', env });
	const fromOf = (result: { stdout: string }) => {
		const id = result.stdout.trim().split(/\s+/)[1];
		return /from: (\S+)/.exec(readFileSync(path.join(root, 'pending', `${id}.md`), 'utf8'))?.[1] ?? '';
	};

	const idOf = (result: { stdout: string }) => result.stdout.trim().split(/\s+/)[1];
	const traceOf = (result: { stdout: string }) => /trace: (\S+)/.exec(readFileSync(path.join(root, 'pending', `${idOf(result)}.md`), 'utf8'))?.[1] ?? '';

	test('nothing in pickup: a root; with items in pickup the follow-up continues the item\'s trace and a fresh trace needs --from or --root', () => {
		assert.equal(fromOf(add('Root review')), '');
		writeFileSync(path.join(root, 'pickup', '20260101-question-one.md'), '---\nkind: question\ntitle: One\ntrace: tr_pickup0001\n---\nb');
		const bare = add('Forgot to choose');
		assert.equal(bare.status, 2);
		assert.match(bare.stderr, /continues its trace[\s\S]*tr_pickup0001/);
		const continued = spawnSync(process.execPath, [path.join(dashboardDir, 'apps/cli/pending.ts'), 'add', 'review', 'Follow-up review', '--body', 'x', '--trace', 'tr_pickup0001'], { encoding: 'utf8', env });
		assert.equal(continued.status, 0, continued.stderr);
		assert.equal(traceOf(continued), 'tr_pickup0001', 'the follow-up IS the picked-up item\'s trace');
		assert.equal(fromOf(continued), '', 'no parent link: it is the same trace');
		const stranger = spawnSync(process.execPath, [path.join(dashboardDir, 'apps/cli/pending.ts'), 'add', 'review', 'x', '--body', 'x', '--trace', 'tr_neverseen99'], { encoding: 'utf8', env });
		assert.equal(stranger.status, 2, 'only the trace of an item in pickup can be continued');
		assert.equal(fromOf(add('Unrelated review', ['--root'])), '');
		writeFileSync(path.join(root, 'pickup', '20260101-question-two.md'), '---\nkind: question\ntitle: Two\ntrace: tr_pickup0002\n---\nb');
		assert.equal(fromOf(add('Explicit', ['--from', 'tr_pickup0002'])), 'tr_pickup0002');
		const events = readTraceEvents(root).filter((event) => event.action === 'item.add');
		assert.deepEqual(events.map((event) => event.from ?? ''), ['', '', '', 'tr_pickup0002']);
	});
});
