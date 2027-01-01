// Multi-plan through the real entry points: the reminder and Stop hooks (one main session per plan, crash takeover), the --plan CLIs,
// and plan routing on the server. Plan folders and the registry rules alone are in packages/core/test/plans/plans.test.ts.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { registeringAs } from '@agent-planner/test-support/register-env.ts';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { cliCommand } from '@agent-planner/core/domain/commands.ts';
import { createPlan } from '@agent-planner/core/storage/plans.ts';
import { STALE_AFTER_MS, readRegistry } from '@agent-planner/core/storage/sessions.ts';
import { freePort } from '@agent-planner/test-support/free-port.ts';
import { waitForServer } from '@agent-planner/test-support/wait-for-server.ts';
import type { ChildProcess } from 'node:child_process';
import { writeTestRegistry } from '@agent-planner/test-support/registry.ts';
import { jsonBody, parseJson, parseJsonLines } from '@agent-planner/test-support/json.ts';
import type { StopHookReply } from '@agent-planner/test-support/payloads.ts';
import type { StatePayload } from '../../apps/server/src/types.ts';
import { QUESTION_BODY } from '@agent-planner/test-support/question-card.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-plans-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const S1 = '11111111-aaaa-bbbb-cccc-000000000001';
const S2 = '22222222-aaaa-bbbb-cccc-000000000002';
const S3 = '33333333-aaaa-bbbb-cccc-000000000003';

describe('multi-plan hook and CLIs', () => {
	const base = mkdtempSync(path.join(tmp, 'hook-base-'));
	const hooks = mkdtempSync(path.join(tmp, 'hook-state-'));
	const projects = mkdtempSync(path.join(tmp, 'hook-proj-'));
	mkdirSync(path.join(projects, 'p1'));
	createPlan(base, { id: 'alpha', title: 'Alpha' });
	createPlan(base, { id: 'tera', title: 'Tera' });
	const env = { ...process.env, DASHBOARD_PLANS_BASE: base, DASHBOARD_HOOK_STATE_DIR: hooks, CLAUDE_PROJECTS_DIR: projects, CLAUDE_CODE_SESSION_ID: '' };
	const hook = (args: string[], input = '{}') => spawnSync(process.execPath, [path.join(dashboardDir, 'apps', 'hooks', 'remind.ts'), ...args], { input, encoding: 'utf8', env: registeringAs(args, env) });
	const prompt = (id: string, text = 'hi', extra: Record<string, unknown> = {}) => JSON.stringify({ session_id: id, prompt: text, ...extra });
	const transcript = (id: string, ageMs = 0) => {
		const file = path.join(projects, 'p1', `${id}.jsonl`);
		writeFileSync(file, '{}');
		const when = new Date(Date.now() - ageMs);
		utimesSync(file, when, when);
	};

	test('register validates plan and session id', () => {
		assert.equal(hook(['--register-main', '--plan', 'ghost', S1]).status, 2);
		assert.equal(hook(['--register-main', '--plan', 'alpha', 'not-a-uuid']).status, 1);
		assert.equal(hook(['--register-main', '--plan', 'alpha']).status, 1, 'no id given and none in env');
	});

	test('a session registers only itself: a named session id from no session or from another session is refused, and nothing is registered', () => {
		const raw = (sessionEnv: string | undefined) => spawnSync(process.execPath, [path.join(dashboardDir, 'apps', 'hooks', 'remind.ts'), '--register-main', '--plan', 'alpha', S1], { encoding: 'utf8', env: { ...env, CLAUDE_CODE_SESSION_ID: sessionEnv } as NodeJS.ProcessEnv });
		const unset = { ...env } as Record<string, string | undefined>;
		delete unset.CLAUDE_CODE_SESSION_ID;
		const noEnv = spawnSync(process.execPath, [path.join(dashboardDir, 'apps', 'hooks', 'remind.ts'), '--register-main', '--plan', 'alpha', S1], { encoding: 'utf8', env: unset as NodeJS.ProcessEnv });
		for (const refused of [noEnv, raw(''), raw(S2)]) {
			assert.equal(refused.status, 1);
			assert.match(refused.stderr, /a session registers itself/);
		}
	});

	test('each plan gets exactly its own main session; others are silent', () => {
		transcript(S1);
		transcript(S2);
		assert.equal(hook(['--register-main', S1]).status, 0);
		assert.equal(hook(['--register-main', '--plan', 'alpha', S2]).status, 0);
		assert.match(hook([], prompt(S1)).stdout, /plan "tera"/);
		const alpha = hook([], prompt(S2)).stdout;
		assert.match(alpha, /plan "alpha"/);
		assert.match(alpha, /--plan alpha/, 'commands carry the plan flag');
		assert.equal(hook([], prompt(S3)).stdout, '', 'unrelated session gets nothing while both plans have live mains');
	});

	test('items in pickup are named in the main session reminder with the instruction to act and archive', () => {
		const pickupDir = path.join(base, 'plans', 'alpha', 'pickup');
		mkdirSync(pickupDir, { recursive: true });
		writeFileSync(path.join(pickupDir, '20260101-question-act-on-me.md'), '---\nkind: question\ntitle: Act on me\n---\nbody');
		const text = hook([], prompt(S2)).stdout;
		assert.match(text, /1 item\(s\) the user moved to PICKUP are waiting for you\. Act on each now, before any other work, even work this prompt asks for: it is the user's earlier answer/);
		assert.match(text, /20260101-question-act-on-me: Act on me/);
		assert.match(text, /close\.ts --plan alpha done <item id>/);
		rmSync(pickupDir, { recursive: true, force: true });
		assert.doesNotMatch(hook([], prompt(S2)).stdout, /moved to PICKUP/, 'nothing in pickup, no instruction');
	});

	test('workers are marked from their first prompt and stay silent', () => {
		const workerPrompt = 'You are working inside Orca, a multi-agent IDE. You are a dispatched worker. orca orchestration send ...';
		assert.equal(hook([], prompt(S3, workerPrompt)).stdout, '');
		assert.ok(readRegistry(hooks).workers.includes(S3));
		transcript(S1, STALE_AFTER_MS + 60000);
		assert.equal(hook([], prompt(S3)).stdout, '', 'a marked worker never sees the takeover hint');
	});

	test('after a crash the plan is stale: a new session sees the hint and can take over', () => {
		const fresh = '44444444-aaaa-bbbb-cccc-000000000004';
		const hint = hook([], prompt(fresh)).stdout;
		assert.match(hint, /Plans without a live main session/);
		assert.match(hint, /--register-main --plan tera/);
		assert.doesNotMatch(hint, /--plan alpha/, 'alpha main is still alive');
		transcript(fresh);
		const taken = hook(['--register-main', fresh]);
		assert.equal(taken.status, 0);
		assert.match(taken.stdout, /took over/);
		assert.match(hook([], prompt(fresh)).stdout, /plan "tera"/);
		assert.equal(hook([], prompt(S1)).stdout, '', 'the crashed session is no longer main');
	});

	test('the takeover hint shows once per session, and again only when the plans without a live main session change', () => {
		const asker = '55555555-aaaa-bbbb-cccc-000000000005';
		const other = '66666666-aaaa-bbbb-cccc-000000000006';
		transcript('44444444-aaaa-bbbb-cccc-000000000004', STALE_AFTER_MS + 60000);
		const first = hook([], prompt(asker)).stdout;
		assert.match(first, /--register-main --plan tera/);
		assert.doesNotMatch(first, /--plan alpha/);
		assert.equal(hook([], prompt(asker)).stdout, '', 'the same set: not again for this session');
		assert.match(hook([], prompt(other)).stdout, /--register-main --plan tera/, 'another session still sees it once');
		transcript(S2, STALE_AFTER_MS + 60000);
		const changed = hook([], prompt(asker)).stdout;
		assert.match(changed, /--register-main --plan tera/);
		assert.match(changed, /--register-main --plan alpha/, 'alpha lost its main session: the set changed, so it shows again');
		assert.equal(hook([], prompt(asker)).stdout, '');
		transcript(S2);
		transcript('44444444-aaaa-bbbb-cccc-000000000004');
	});

	test('plan CLIs scope to plans/<id> with --plan and reject unknown plans', () => {
		const cliEnv: NodeJS.ProcessEnv = { ...env, DASHBOARD_ROOT: '', DASHBOARD_COMMENTS_PATH: '', CLAUDE_CODE_SESSION_ID: 'test-session' };
		delete cliEnv.DASHBOARD_ROOT;
		delete cliEnv.DASHBOARD_COMMENTS_PATH;
		const run = (script: string, args: string[]) => spawnSync(process.execPath, [path.join(dashboardDir, script), ...args], { encoding: 'utf8', env: cliEnv });
		const added = run('apps/cli/pending.ts', ['--plan', 'alpha', 'add', 'question', 'Scoped item', '--body', QUESTION_BODY, '--trace', 'new']);
		assert.equal(added.status, 0);
		const id = added.stdout.trim().split(/\s+/)[1];
		assert.ok(existsSync(path.join(base, 'plans', 'alpha', 'pending', `${id}.md`)));
		assert.match(run('apps/cli/pending.ts', ['--plan', 'alpha', 'list']).stdout, /Scoped item/);
		assert.equal(run('apps/cli/pending.ts', ['--plan', 'ghost', 'list']).status, 2);
		assert.equal(run('apps/cli/pending.ts', ['--plan', '../x', 'list']).status, 2);
		assert.equal(run('apps/cli/comments.ts', ['--plan', 'alpha', 'list']).stdout.trim(), 'No open comments.');
		const created = run('apps/cli/plans.ts', ['create', 'beta', 'Beta plan', '--trace', 'new']);
		assert.equal(created.status, 0);
		assert.match(run('apps/cli/plans.ts', ['list']).stdout, /beta {2}Beta plan/);
	});
});

describe('server plan routing', async () => {
	const base = mkdtempSync(path.join(tmp, 'srv-base-'));
	const root = mkdtempSync(path.join(tmp, 'srv-root-'));
	const hooks = mkdtempSync(path.join(tmp, 'srv-hooks-'));
	const projects = mkdtempSync(path.join(tmp, 'srv-proj-'));
	mkdirSync(path.join(projects, 'p1'));
	const port = await freePort();
	const origin = `http://127.0.0.1:${port}`;
	const headers = { origin, 'x-dashboard': '1', 'content-type': 'application/json' };
	const repo = mkdtempSync(path.join(tmp, 'srv-repo-'));
	mkdirSync(path.join(repo, '.agents', 'plans'), { recursive: true });
	writeFileSync(path.join(repo, '.agents', 'plans', 'alpha-plan.md'), '# Alpha\n\nFirst paragraph.\n\n- item one\n- item two\n');
	let child: ChildProcess | undefined;

	beforeAll(async () => {
		createPlan(base, { id: 'alpha', title: 'Alpha plan', planFile: '.agents/plans/alpha-plan.md' });
		writeFileSync(path.join(base, 'plans', 'alpha', 'state.json'), JSON.stringify({ meta: {}, tasks: [{ id: 'a-1', title: 'Alpha task', status: 'pending' }], findings: [], log: [] }));
		writeFileSync(path.join(projects, 'p1', `${S1}.jsonl`), '{}');
		writeTestRegistry(hooks, { plans: { alpha: { sessionId: S1 } }, workers: [] });
		child = spawn(process.execPath, [path.join(dashboardDir, 'apps/server/server.ts')], {
			env: { ...process.env, DASHBOARD_PORT: String(port), DASHBOARD_NO_POLL: '1', DASHBOARD_PLANS_BASE: base, DASHBOARD_ROOT: root, DASHBOARD_DB_PATH: path.join(root, 't.db'), DASHBOARD_COMMENTS_PATH: path.join(root, 'c.jsonl'), DASHBOARD_HOOK_STATE_DIR: hooks, CLAUDE_PROJECTS_DIR: projects, DASHBOARD_REPO_ROOT: repo },
			stdio: 'ignore',
		});
		await waitForServer(origin, { path: '/api/state?plan=alpha', ready: async (res) => ((await jsonBody<StatePayload>(res)).tasks?.length ?? 0) > 0 });
	});

	afterAll(() => child?.kill());

	const get = async (query: string) => jsonBody<StatePayload>(await fetch(`${origin}/api/state${query}`));
	const post = (route: string, body: unknown) => fetch(`${origin}${route}`, { method: 'POST', headers, body: JSON.stringify(body) });

	test('plan param picks the plan; default is tera; unknown or malformed plans are 404', async () => {
		assert.equal((await get('?plan=alpha')).plan.id, 'alpha');
		assert.equal((await get('')).plan.id, 'tera');
		assert.equal((await fetch(`${origin}/api/state?plan=ghost`)).status, 404);
		assert.equal((await fetch(`${origin}/api/state?plan=${encodeURIComponent('../x')}`)).status, 404);
		assert.equal((await fetch(`${origin}/events?plan=ghost`)).status, 404);
	});

	test('payload lists every plan with its main session state', async () => {
		const { plans } = await get('?plan=alpha');
		assert.deepEqual(plans.map((plan) => plan.id), ['alpha', 'tera']);
		assert.equal(plans.find((plan) => plan.id === 'alpha')?.main.state, 'alive');
		assert.equal(plans.find((plan) => plan.id === 'tera')?.main.state, 'none');
	});

	test('comments go to the named plan only, validated against that plan', async () => {
		assert.equal((await post('/api/comments', { plan: 'alpha', doc: 'state:tasks:a-1', text: 'alpha note' })).status, 201);
		assert.match(readFileSync(path.join(base, 'plans', 'alpha', 'comments.jsonl'), 'utf8'), /alpha note/);
		assert.ok(!existsSync(path.join(root, 'c.jsonl')) || !readFileSync(path.join(root, 'c.jsonl'), 'utf8').includes('alpha note'));
		assert.equal((await post('/api/comments', { plan: 'tera', doc: 'state:tasks:a-1', text: 'wrong plan' })).status, 400, 'alpha task id is unknown to tera');
		assert.equal((await post('/api/comments', { plan: 'ghost', doc: 'x', text: 'y' })).status, 400);
		assert.equal((await post('/api/comments', { plan: '../x', doc: 'x', text: 'y' })).status, 400);
	});

	test('the plan markdown is served read-only in the payload; plans without one get null', async () => {
		const alpha = await get('?plan=alpha');
		assert.equal(alpha.planDoc?.path, '.agents/plans/alpha-plan.md');
		assert.equal(alpha.planDoc?.lineCount, 7);
		assert.match(alpha.planDoc?.content, /First paragraph/);
		assert.equal((await get('')).planDoc, null, 'tera has no plan.json in this temp setup');
	});

	test('comments on the whole plan or on lines are accepted; bad ranges and unknown plans are not', async () => {
		const ok = (doc: string) => post('/api/comments', { plan: 'alpha', doc, quote: 'First paragraph.', text: 'plan note' });
		assert.equal((await ok('plan:file')).status, 201);
		assert.equal((await ok('plan:L3')).status, 201);
		assert.equal((await ok('plan:L5-6')).status, 201);
		for (const bad of ['plan:L0', 'plan:L8', 'plan:L6-5', 'plan:L2-99', 'plan:L-1', 'plan:L1-', 'plan:lines', 'plan:file ']) {
			assert.equal((await ok(bad)).status, 400, bad);
		}
		assert.equal((await post('/api/comments', { plan: 'tera', doc: 'plan:file', text: 'no plan here' })).status, 400, 'tera has no plan document');
		const saved = readFileSync(path.join(base, 'plans', 'alpha', 'comments.jsonl'), 'utf8');
		assert.match(saved, /"doc":"plan:L5-6"/);
		assert.match(spawnSync(process.execPath, [path.join(dashboardDir, 'apps/cli/comments.ts'), '--plan', 'alpha', 'list'], { encoding: 'utf8', env: { ...process.env, DASHBOARD_PLANS_BASE: base, DASHBOARD_REPO_ROOT: repo } }).stdout, /plan lines? 5-6: - item one|plan line 3: First paragraph/);
	});

	test('pending move is scoped by plan', async () => {
		const id = '20260101-question-scoped';
		writeFileSync(path.join(base, 'plans', 'alpha', 'pending', `${id}.md`), '---\nkind: question\ntitle: Scoped\n---\nbody');
		assert.equal((await post('/api/pending/move', { plan: 'tera', id })).status, 404, 'tera has no such item');
		assert.equal((await post('/api/pending/move', { plan: 'alpha', id })).status, 200);
		assert.ok(existsSync(path.join(base, 'plans', 'alpha', 'pickup', `${id}.md`)));
		assert.equal((await post('/api/pending/move', { plan: 'ghost', id })).status, 400);
	});

	const waitForPlan = async (id: string, present: boolean) => {
		for (let attempt = 0; attempt < 50; attempt += 1) {
			if ((await get('')).plans.some((plan) => plan.id === id) === present) return;
			await new Promise((resolve) => setTimeout(resolve, 100));
		}
		assert.fail(`plan ${id} ${present ? 'never appeared' : 'was never removed'}`);
	};

	test('a plan folder created while running appears, and disappears when deleted, without a restart', async () => {
		createPlan(base, { id: 'gamma', title: 'Gamma plan' });
		await waitForPlan('gamma', true);
		rmSync(path.join(base, 'plans', 'gamma'), { recursive: true, force: true });
		await waitForPlan('gamma', false);
		assert.equal((await fetch(`${origin}/api/state?plan=gamma`)).status, 404);
		assert.equal((await post('/api/comments', { plan: 'gamma', doc: 'x', text: 'y' })).status, 400);
	});
});

describe('finish-check Stop hook (main session only)', () => {
	const base = mkdtempSync(path.join(tmp, 'fin-base-'));
	const hooks = mkdtempSync(path.join(tmp, 'fin-hooks-'));
	const repo = mkdtempSync(path.join(tmp, 'fin-repo-'));
	mkdirSync(path.join(repo, '.agents', 'plans'), { recursive: true });
	writeFileSync(path.join(repo, '.agents', 'plans', 'alpha.md'), '# plan');
	const alpha = createPlan(base, { id: 'alpha', title: 'Alpha', planFile: '.agents/plans/alpha.md' });
	writeFileSync(path.join(alpha, 'state.json'), '{"meta":{},"tasks":[],"findings":[],"log":[]}');
	writeTestRegistry(hooks, { plans: { alpha: { sessionId: S1 } }, workers: [] });
	const env = { ...process.env, DASHBOARD_PLANS_BASE: base, DASHBOARD_HOOK_STATE_DIR: hooks, DASHBOARD_REPO_ROOT: repo };
	const stop = (input: unknown) => spawnSync(process.execPath, [path.join(dashboardDir, 'apps', 'hooks', 'finish-check.ts')], { input: JSON.stringify(input), encoding: 'utf8', env });
	const older = (file: string, msAgo: number) => {
		const when = new Date(Date.now() - msAgo);
		utimesSync(file, when, when);
	};

	test('nothing left: silent', () => {
		const result = stop({ session_id: S1 });
		assert.equal(result.status, 0);
		assert.equal(result.stdout, '');
	});

	test('only the registered main session is checked', () => {
		writeFileSync(path.join(alpha, 'pickup', '20260101-question-left-over.md'), '---\nkind: question\ntitle: Left over\n---\nbody');
		assert.equal(stop({ session_id: S2 }).stdout, '', 'another session, even with leftovers present');
		assert.equal(stop({ session_id: '' }).stdout, '');
		assert.equal(stop({}).stdout, '');
	});

	test('leftovers block once with instructions; the same set never blocks twice; stop_hook_active never blocks', () => {
		assert.equal(stop({ session_id: S1, stop_hook_active: true }).stdout, '', 'loop guard');
		const first = parseJson<StopHookReply>(stop({ session_id: S1 }).stdout);
		assert.equal(first.decision, 'block');
		assert.match(first.reason ?? '', /plan "alpha"/);
		assert.match(first.reason ?? '', /in PICKUP: 20260101-question-left-over/);
		assert.ok(first.reason?.includes(`${cliCommand('close', 'alpha')} done 20260101-question-left-over`));
		assert.equal(stop({ session_id: S1 }).stdout, '', 'asked once for this exact set');
	});

	test('a changed set of leftovers asks again: open comments and a stale state.json', () => {
		writeFileSync(path.join(alpha, 'comments.jsonl'), `${JSON.stringify({ type: 'comment', id: 'c_1', doc: 'plan:file', block: 0, quote: '', text: 'please update the plan', at: '2026-01-01T00:00:00Z' })}\n`);
		const second = parseJson<StopHookReply>(stop({ session_id: S1 }).stdout);
		assert.match(second.reason ?? '', /OPEN comment c_1 on plan:file/);
		assert.doesNotMatch(second.reason ?? '', /in PICKUP/, 'what it already raised is not repeated');
		assert.ok(second.reason?.includes(`${cliCommand('close', 'alpha')} resolve c_1`));
		older(path.join(alpha, 'state.json'), 60 * 60 * 1000);
		older(path.join(alpha, 'plan.json'), 60 * 60 * 1000);
		const third = parseJson<StopHookReply>(stop({ session_id: S1 }).stdout);
		assert.match(third.reason ?? '', /was edited after state\.json\/plan\.json/);
	});

	test('plan.ts-style updates are not a leftover: the plan file only a moment newer than the board', () => {
		const dir = path.join(alpha);
		rmSync(path.join(alpha, 'pickup', '20260101-question-left-over.md'), { force: true });
		const nowMs = Date.now();
		const stamp = (file: string, msAgo: number) => {
			const when = new Date(nowMs - msAgo);
			utimesSync(file, when, when);
		};
		writeFileSync(path.join(dir, 'plan.json'), JSON.stringify({ planFile: '.agents/plans/alpha.md', tasks: [] }));
		rmSync(path.join(hooks, '.finish-seen.json'), { force: true });
		writeFileSync(path.join(alpha, 'comments.jsonl'), '');
		stamp(path.join(dir, 'state.json'), 5000);
		stamp(path.join(dir, 'plan.json'), 5000);
		stamp(path.join(repo, '.agents', 'plans', 'alpha.md'), 3000);
		assert.equal(stop({ session_id: S1 }).stdout, '', '2s gap right after plan.ts set: normal');
		stamp(path.join(repo, '.agents', 'plans', 'alpha.md'), 0);
		stamp(path.join(dir, 'state.json'), 10 * 60 * 1000);
		assert.equal(stop({ session_id: S1 }).stdout, '', 'a fresh plan.json alone also counts as the board being up to date');
		stamp(path.join(dir, 'plan.json'), 10 * 60 * 1000);
		assert.match(parseJson<StopHookReply>(stop({ session_id: S1 }).stdout).reason ?? '', /edited after state\.json\/plan\.json/, 'a real hand edit of the plan with an old board still asks');
		rmSync(path.join(hooks, '.finish-seen.json'), { force: true });
	});

	test('after cleanup it is silent again', () => {
		rmSync(path.join(alpha, 'pickup', '20260101-question-left-over.md'), { force: true });
		writeFileSync(path.join(alpha, 'comments.jsonl'), `${JSON.stringify({ type: 'comment', id: 'c_1', doc: 'plan:file', block: 0, quote: '', text: 'x', at: '2026-01-01T00:00:00Z' })}\n${JSON.stringify({ type: 'resolve', id: 'c_1', note: 'done', at: '2026-01-01T00:01:00Z' })}\n`);
		const now = new Date();
		utimesSync(path.join(alpha, 'state.json'), now, now);
		assert.equal(stop({ session_id: S1 }).stdout, '');
	});

	test('the seen list is capped per session and in sessions', () => {
		const many = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`s-${i}`, ['k']]));
		writeFileSync(path.join(hooks, '.finish-seen.json'), JSON.stringify(many));
		writeFileSync(path.join(alpha, 'pickup', '20260101-question-cap-test.md'), '---\nkind: question\ntitle: Cap\n---\nb');
		assert.equal(parseJson<StopHookReply>(stop({ session_id: S1 }).stdout).decision, 'block');
		const seen = parseJson<Record<string, string[]>>(readFileSync(path.join(hooks, '.finish-seen.json'), 'utf8'));
		assert.ok(Object.keys(seen).length <= 50, 'sessions capped at 50');
		assert.ok(seen[S1]?.includes('pickup:20260101-question-cap-test'));
		rmSync(path.join(alpha, 'pickup', '20260101-question-cap-test.md'));
	});

	test('bad stdin never errors', () => {
		const result = spawnSync(process.execPath, [path.join(dashboardDir, 'apps', 'hooks', 'finish-check.ts')], { input: 'not json', encoding: 'utf8', env });
		assert.equal(result.status, 0);
		assert.equal(result.stdout, '');
	});
});

describe('plan.ts on a non-default plan never touches tera files', () => {
	test('set and log write only to that plan folder and its own plan markdown', () => {
		const base = mkdtempSync(path.join(tmp, 'pm-base-'));
		const repo = mkdtempSync(path.join(tmp, 'pm-repo-'));
		mkdirSync(path.join(repo, '.agents', 'plans'), { recursive: true });
		mkdirSync(path.join(repo, '.agents', 'reviews', 'plan-state'), { recursive: true });
		const alphaMd = path.join(repo, '.agents', 'plans', 'alpha.md');
		writeFileSync(alphaMd, '# Alpha\n\n## Tasks\n\n| # | Task | Status | Notes |\n| --- | --- | --- | --- |\n| 1-1 | First | pending | |\n\n## Progress Log\n\n### 2026-01-01\n\n- start\n');
		const teraMd = path.join(repo, '.agents', 'plans', '20261012-refactor-tera-design-system.md');
		writeFileSync(teraMd, '# Tera\n');
		const dir = createPlan(base, { id: 'alpha', title: 'Alpha', planFile: '.agents/plans/alpha.md' });
		writeFileSync(path.join(dir, 'plan.json'), JSON.stringify({ planFile: '.agents/plans/alpha.md', tasks: [{ id: '1-1', title: 'First', owner: 'o', status: 'pending', depends_on: [] }] }));
		const env: NodeJS.ProcessEnv = { ...process.env, DASHBOARD_PLANS_BASE: base, DASHBOARD_REPO_ROOT: repo, CLAUDE_CODE_SESSION_ID: 'pm-session' };
		for (const key of ['DASHBOARD_ROOT', 'DASHBOARD_COMMENTS_PATH', 'DASHBOARD_PLAN']) delete env[key];
		const run = (...args: string[]) => spawnSync(process.execPath, [path.join(dashboardDir, 'apps/cli/plan.ts'), '--plan', 'alpha', ...args], { encoding: 'utf8', env });
		const set = run('set', '1-1', 'done', 'evidence here', '--trace', 'new');
		assert.equal(set.status, 0, set.stderr);
		assert.match(readFileSync(alphaMd, 'utf8'), /\[plan\.ts\] 1-1 First -> done/, "alpha's own plan markdown got the Progress Log line");
		assert.equal(readFileSync(teraMd, 'utf8'), '# Tera\n', "tera's plan markdown is untouched");
		const history = parseJsonLines<{ plan?: string; id?: string; session?: string }>(readFileSync(path.join(dir, 'history.jsonl'), 'utf8'));
		assert.deepEqual([history[0]?.plan, history[0]?.id, history[0]?.session], ['alpha', '1-1', 'pm-session']);
		assert.ok(!existsSync(path.join(repo, '.agents', 'reviews', 'plan-state', 'history.jsonl')), "tera's history is untouched");
		assert.equal(run('log', 'event', 'alpha only', '--trace', 'new').status, 0);
		assert.match(readFileSync(path.join(dir, 'verify-log.md'), 'utf8'), /alpha only/);
		assert.ok(!existsSync(path.join(repo, '.agents', 'reviews', '20261012-tera-migration-verify-log.md')), "tera's verify log is untouched");
	});
});
