// Unified documents: one format and one CLI for decision docs, reports and explainers, each following a plan, a task or nothing (global).
// `docs.ts` for every target (a sub plan's docs land on its root plan), retargeting, the old reports.ts,
// the payload, and comments on docs, including the one review item a global doc's comments become for every plan that can see it.
// The format helpers are in packages/core/test/docs/docs.test.ts, the hooks' global item filter in apps/hooks/test/docs/docs.test.ts.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { createPlan } from '@agent-planner/core/storage/plans.ts';
import { readTraceEvents } from '@agent-planner/core/domain/trace.ts';
import { freePort } from '@agent-planner/test-support/free-port.ts';
import { waitFor } from '@agent-planner/test-support/eventually.ts';
import { waitForServer } from '@agent-planner/test-support/wait-for-server.ts';
import type { ChildProcess } from 'node:child_process';
import { captured, defined } from '@agent-planner/test-support/values.ts';
import { writeTestRegistry } from '@agent-planner/test-support/registry.ts';
import { jsonBody, parseJson } from '@agent-planner/test-support/json.ts';
import type { Doc } from '@agent-planner/core/types/docs.ts';
import type { CloseItemReply } from '@agent-planner/test-support/payloads.ts';
import type { PlansResponse, StatePayload } from '../../apps/server/src/types.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-docs-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const base = path.join(tmp, 'base');
const hooks = path.join(tmp, 'hooks');
mkdirSync(hooks, { recursive: true });
for (const [id, title] of [['alpha', 'Alpha'], ['beta', 'Beta'], ['gamma', 'Gamma']] as const) createPlan(base, { id, title });
createPlan(base, { id: 'alpha-sub', title: 'Alpha sub', subplanOf: { plan: 'alpha', task: 'a-1' } });
writeFileSync(path.join(base, 'plans', 'alpha', 'plan.json'), JSON.stringify({ tasks: [{ id: 'a-1', title: 'First' }, { id: 'a-2', title: 'Second' }] }));
writeFileSync(path.join(base, 'plans', 'alpha-sub', 'plan.json'), JSON.stringify({ tasks: [{ id: 's-1', title: 'Inner' }] }));
const SESSION = 'docs-session';
const cli = (script: string, ...args: string[]) => spawnSync(process.execPath, [path.join(dashboardDir, 'apps', 'cli', script), ...args], { encoding: 'utf8', env: { ...process.env, AGENT_PLANNER_DATA: base, DASHBOARD_PLANS_BASE: base, CLAUDE_CODE_SESSION_ID: SESSION } });
const docs = (...args: string[]) => cli('docs.ts', ...args);
const added = (result: { stdout: string }) => captured(/([^/\s]+)\.(?:md|html) {2}\[/, result.stdout);
const listJson = (...args: string[]) => parseJson<Doc[]>(docs('list', '--json', ...args).stdout);

describe('docs.ts add: every target', () => {
	test('needs a session and a trace, writes one new file, never overwrites, traces it', () => {
		assert.equal(docs('add', '--plan', 'alpha', '--title', 'T', '--body', 'b').status, 2, 'a trace is required');
		const noSession = spawnSync(process.execPath, [path.join(dashboardDir, 'apps', 'cli', 'docs.ts'), 'add', '--plan', 'alpha', '--title', 'T', '--body', 'b', '--trace', 'new'], { encoding: 'utf8', env: { ...process.env, AGENT_PLANNER_DATA: base, CLAUDE_CODE_SESSION_ID: '' } });
		assert.match(noSession.stderr, /missing session id/);
		assert.equal(docs('add', '--plan', 'alpha', '--title', 'T', '--trace', 'new').status, 2, 'a body is required');
		const first = docs('add', '--plan', 'alpha', '--title', 'Plan doc', '--body', '## Hi', '--trace', 'new');
		assert.equal(first.status, 0, first.stderr);
		assert.match(first.stdout, /\[md, decision, plan\]/);
		const id = added(first);
		assert.ok(existsSync(path.join(base, 'plans', 'alpha', 'docs', `${id}.md`)));
		const again = docs('add', '--plan', 'alpha', '--title', 'Plan doc', '--body', 'second', '--trace', 'new');
		assert.equal(again.status, 1, 'the same title in the same minute is the same id: never overwritten');
		assert.match(again.stderr, /already exists/);
		assert.equal(docs('add', '--plan', 'alpha', '--title', 'Plan doc', '--body', 'second', '--name', 'plan-doc-2.md', '--trace', 'new').status, 0);
		const event = defined(readTraceEvents(path.join(base, 'plans', 'alpha')).find((entry) => entry.action === 'doc.add'), 'event');
		assert.deepEqual([event.actor, event.session, event.target], ['agent', SESSION, `doc:${id}.md`]);
	});

	test('a task doc follows <plan>:<task> (or a bare id of --plan); an unknown task or plan is refused', () => {
		const bare = docs('add', '--plan', 'alpha', '--task', 'a-1', '--kind', 'report', '--title', 'Task report', '--body', 'r', '--trace', 'new');
		assert.equal(bare.status, 0, bare.stderr);
		assert.match(bare.stdout, /\[md, report, task\]/);
		assert.equal(listJson('--plan', 'alpha')?.find((doc) => doc.title === 'Task report')?.task, 'alpha:a-1');
		assert.match(docs('add', '--plan', 'alpha', '--task', 'nope', '--title', 'x', '--body', 'y', '--trace', 'new').stderr, /has no task "nope"/);
		assert.match(docs('add', '--plan', 'alpha', '--task', 'ghost:1', '--title', 'x', '--body', 'y', '--trace', 'new').stderr, /unknown plan "ghost"/);
		assert.match(docs('add', '--plan', 'alpha', '--related', 'beta', '--title', 'x', '--body', 'y', '--trace', 'new').stderr, /only applies to a global doc/);
	});

	test('a sub plan keeps no plan docs: they are stored on its root plan, and its tasks\' docs too', () => {
		const sub = docs('add', '--plan', 'alpha-sub', '--title', 'From the sub plan', '--body', 'x', '--trace', 'new');
		assert.equal(sub.status, 0, sub.stderr);
		assert.match(sub.stdout, /stored on root plan alpha, because alpha-sub is a sub plan/);
		const id = added(sub);
		assert.ok(existsSync(path.join(base, 'plans', 'alpha', 'docs', `${id}.md`)) && !existsSync(path.join(base, 'plans', 'alpha-sub', 'docs', `${id}.md`)));
		const task = docs('add', '--plan', 'alpha-sub', '--task', 's-1', '--title', 'Inner task doc', '--body', 'x', '--trace', 'new');
		assert.equal(task.status, 0, task.stderr);
		assert.equal(listJson('--plan', 'alpha')?.find((doc) => doc.title === 'Inner task doc')?.task, 'alpha-sub:s-1');
		assert.equal(readdirSync(path.join(base, 'plans', 'alpha-sub', 'docs')).filter((name) => name !== 'plan-status.md').length, 0);
	});

	test('a global doc: one-time or related to plans; it needs no plan and is listed by every plan that can see it', () => {
		assert.equal(docs('add', '--global', '--task', 'a-1', '--title', 'x', '--body', 'y', '--trace', 'new').status, 2);
		assert.match(docs('add', '--global', '--related', 'ghost', '--title', 'x', '--body', 'y', '--trace', 'new').stderr, /unknown related plan "ghost"/);
		assert.equal(docs('add', '--global', '--title', 'One time note', '--body', 'x', '--trace', 'new').status, 0);
		assert.equal(docs('add', '--global', '--related', 'alpha,beta', '--kind', 'explainer', '--title', 'Two plans', '--body', 'x', '--trace', 'new').status, 0);
		assert.ok(existsSync(path.join(base, 'global', 'docs')));
		assert.deepEqual(listJson('--global').map((doc) => doc.title).sort(), ['One time note', 'Two plans']);
		assert.ok(listJson('--plan', 'beta').some((doc) => doc.title === 'Two plans'));
		assert.ok(!listJson('--plan', 'gamma').some((doc) => doc.title === 'Two plans'), 'not related to gamma');
		assert.ok(listJson('--plan', 'gamma').some((doc) => doc.title === 'One time note'), 'a one-time doc is for every plan');
		assert.ok(listJson('--plan', 'alpha-sub').some((doc) => doc.title === 'Two plans'), 'a sub plan sees what relates to its root plan');
	});
});

describe('docs.ts: edit, retarget, history, show', () => {
	let id: string;
	beforeAll(() => {
		id = added(docs('add', '--plan', 'beta', '--title', 'Editable', '--body', '# v1', '--trace', 'new'));
	});
	test('the creator replaces a doc: same id, the old version kept, an edited mark; others cannot', () => {
		assert.equal(docs('edit', id, '--plan', 'beta', '--body', '# v2', '--title', 'Editable 2', '--trace', 'new').status, 0);
		assert.match(docs('show', id, '--plan', 'beta').stdout, /# Editable 2\n\n# v2/);
		const versions = docs('history', id, '--plan', 'beta').stdout.trim().split('\n');
		assert.equal(versions.length, 1);
		assert.match(readFileSync(path.join(base, 'plans', 'beta', 'docs', `${id}.history`, defined(versions[0]?.split(' ')[0], 'the first version')), 'utf8'), /# v1/);
		assert.match(readFileSync(path.join(base, 'plans', 'beta', 'docs', `${id}.md`), 'utf8'), /\nedited: /);
		const stranger = spawnSync(process.execPath, [path.join(dashboardDir, 'apps', 'cli', 'docs.ts'), 'edit', id, '--plan', 'beta', '--body', 'x', '--trace', 'new'], { encoding: 'utf8', env: { ...process.env, AGENT_PLANNER_DATA: base, CLAUDE_CODE_SESSION_ID: 'someone-else' } });
		assert.equal(stranger.status, 1);
		assert.match(stranger.stderr, /another session/);
		assert.equal(docs('edit', id, '--plan', 'beta', '--trace', 'new').status, 2, 'something to change');
		assert.equal(docs('edit', id, '--plan', 'beta', '--related', 'alpha', '--trace', 'new').status, 2, 'only a global doc has related plans');
	});
	test('an archived doc is restored before it is edited; the format never changes; an html doc stays html through edits', () => {
		const guarded = added(docs('add', '--plan', 'beta', '--title', 'Guarded doc', '--body', 'body', '--trace', 'new'));
		writeFileSync(path.join(tmp, 'page.html'), '<p>html</p>');
		const format = docs('edit', guarded, '--plan', 'beta', '--body-file', path.join(tmp, 'page.html'), '--trace', 'new');
		assert.equal(format.status, 2);
		assert.match(format.stderr, /format cannot change/);
		assert.equal(docs('remove', guarded, '--plan', 'beta', '--trace', 'new').status, 0);
		assert.equal(docs('edit', guarded, '--plan', 'beta', '--title', 'x', '--trace', 'new').status, 1, 'archived: restore first');
		assert.equal(docs('restore', guarded, '--plan', 'beta', '--trace', 'new').status, 0);
		assert.match(docs('history', guarded, '--plan', 'beta').stdout, /no earlier versions/);
		writeFileSync(path.join(tmp, 'v1.html'), '<h1>one</h1>');
		writeFileSync(path.join(tmp, 'v2.html'), '<h1>two</h1>');
		const html = added(docs('add', '--plan', 'beta', '--title', 'Page', '--body-file', path.join(tmp, 'v1.html'), '--trace', 'new'));
		assert.equal(docs('edit', html, '--plan', 'beta', '--body-file', path.join(tmp, 'v2.html'), '--trace', 'new').status, 0);
		assert.equal(listJson('--plan', 'beta')?.find((doc) => doc.id === html)?.format, 'html');
		assert.match(docs('show', html, '--plan', 'beta').stdout, /two/);
	});
	test('retarget moves a doc (with its images and history) between a plan, a task and the global docs', () => {
		const moved = docs('retarget', id, '--plan', 'beta', '--to-global', '--related', 'beta,gamma', '--trace', 'new');
		assert.equal(moved.status, 0, moved.stderr);
		assert.ok(!existsSync(path.join(base, 'plans', 'beta', 'docs', `${id}.md`)) && existsSync(path.join(base, 'global', 'docs', `${id}.md`)));
		assert.ok(existsSync(path.join(base, 'global', 'docs', `${id}.history`)), 'history goes along');
		const global = defined(listJson('--global').find((doc) => doc.id === id), 'global');
		assert.deepEqual([global.target, global.related], ['global', ['beta', 'gamma']]);
		assert.equal(docs('retarget', id, '--global', '--to-plan', 'alpha-sub', '--trace', 'new').status, 0);
		assert.ok(existsSync(path.join(base, 'plans', 'alpha', 'docs', `${id}.md`)), 'a sub plan target lands on the root plan');
		assert.equal(docs('retarget', id, '--plan', 'alpha', '--task', 'a-2', '--trace', 'new').status, 0);
		assert.equal(listJson('--plan', 'alpha')?.find((doc) => doc.id === id)?.task, 'alpha:a-2');
		assert.equal(docs('retarget', id, '--plan', 'alpha', '--trace', 'new').status, 2, 'it needs a destination');
		assert.ok(readTraceEvents(path.join(base, 'plans', 'beta')).some((event) => event.action === 'doc.retarget'));
	});
});

describe('reports.ts is docs.ts for reports', () => {
	test('add stores a doc of kind report; list shows only reports; archive and restore follow', () => {
		const result = cli('reports.ts', 'add', '--plan', 'gamma', '--title', 'Old way', '--body', 'b', '--trace', 'new');
		assert.equal(result.status, 0, result.stderr);
		assert.match(result.stdout, /\[md, report, plan\]/);
		const id = added(result);
		docs('add', '--plan', 'gamma', '--title', 'Not a report', '--body', 'b', '--trace', 'new');
		assert.deepEqual(cli('reports.ts', 'list', '--plan', 'gamma', '--json').stdout.includes('Not a report'), false);
		assert.equal(cli('reports.ts', 'archive', id, '--plan', 'gamma', '--trace', 'new').status, 0);
		assert.ok(existsSync(path.join(base, 'plans', 'gamma', 'docs', 'archive', `${id}.md`)));
		assert.equal(cli('reports.ts', 'restore', id, '--plan', 'gamma', '--trace', 'new').status, 0);
		assert.equal(cli('reports.ts', 'nope').status, 2);
	});
});

describe('the dashboard: docs in the payload, comments, and the shared review item', async () => {
	const port = await freePort();
	const origin = `http://127.0.0.1:${port}`;
	const headers = { origin, 'x-dashboard': '1', 'content-type': 'application/json' };
	let child: ChildProcess | undefined;
	const state = async (plan: string) => jsonBody<StatePayload>(await fetch(`${origin}/api/state?plan=${plan}`));
	const post = (route: string, body: unknown) => fetch(`${origin}${route}`, { method: 'POST', headers, body: JSON.stringify(body) });
	const comment = (plan: string, doc: string, text = 'please change this', extra: Record<string, unknown> = {}) => post('/api/comments', { plan, doc, block: 0, quote: '', text, ...extra });
	beforeAll(async () => {
		writeTestRegistry(hooks, { plans: {}, workers: [] });
		child = spawn(process.execPath, [path.join(dashboardDir, 'apps/server/server.ts')], { env: { ...process.env, DASHBOARD_PORT: String(port), DASHBOARD_NO_POLL: '1', AGENT_PLANNER_DATA: base, DASHBOARD_PLANS_BASE: base, DASHBOARD_HOOK_STATE_DIR: hooks, DASHBOARD_REPO_ROOT: tmp }, stdio: 'ignore' });
		await waitForServer(origin, { path: '/api/plans' });
	});
	afterAll(() => child?.kill());

	test('a plan lists its docs (kind, target, task) and the global docs meant for it; the plans list carries the global docs', async () => {
		const alpha = await waitFor(async () => {
			const current = await state('alpha');
			return current.docs.some((doc) => doc.title === 'Two plans') && current.docs.some((doc) => doc.title === 'Inner task doc') ? current : null;
		}, 'alpha docs');
		const byTitle = Object.fromEntries(alpha.docs.map((doc) => [doc.title, doc]));
		assert.deepEqual([byTitle['Task report']?.kind, byTitle['Task report']?.target, byTitle['Task report']?.task], ['report', 'task', 'alpha:a-1']);
		assert.deepEqual([byTitle['Two plans']?.target, byTitle['Two plans']?.related], ['global', ['alpha', 'beta']]);
		assert.match(byTitle['Plan doc']?.content ?? '', /## Hi/, 'the body comes without its front matter');
		const gamma = await state('gamma');
		assert.ok(gamma.docs.some((doc) => doc.title === 'One time note') && !gamma.docs.some((doc) => doc.title === 'Two plans'));
		const sub = await state('alpha-sub');
		assert.ok(sub.docs.some((doc) => doc.title === 'Inner task doc'), 'the sub plan page lists its tasks\' docs, stored on the root plan');
		assert.ok(!sub.docs.some((doc) => doc.title === 'Plan doc'));
		const plans = await jsonBody<PlansResponse>(await fetch(`${origin}/api/plans`));
		assert.deepEqual(plans.globalDocs?.map((doc) => doc.title).sort(), ['One time note', 'Two plans']);
		assert.ok(!('content' in defined(plans.globalDocs?.[0], 'a global doc')));
	});

	test('a comment on a doc joins one batch per doc; the old report:<id> name still works; unknown docs are refused', async () => {
		const { docs: listed } = await state('alpha');
		const doc = defined(listed.find((entry) => entry.title === 'Task report'), 'doc');
		assert.equal((await comment('alpha', 'ghost.md')).status, 400);
		assert.equal((await comment('alpha', 'report:20200101-0000-ghost')).status, 400);
		assert.ok((await comment('alpha', doc.name)).ok);
		assert.ok((await comment('alpha', `report:${doc.id}`, 'by the old name', { whole: true })).ok, 'accepted as a comment on the same doc');
		const payload = await waitFor(async () => {
			const current = await state('alpha');
			return current.pending.some((item) => item.kind === 'comments' && item.group.startsWith('doc-') && !item.shared) ? current : null;
		}, 'a comment batch for the doc');
		assert.equal(payload.comments.filter((entry) => entry.doc === doc.name).length, 2, 'the page sees both on the doc');
		assert.ok(existsSync(path.join(base, 'plans', 'alpha', 'docs', doc.name)), 'the doc file itself is untouched');
	});

	test('a comment on a global doc becomes ONE review item every plan that sees the doc shows; others never see it', async () => {
		const doc = defined((await state('alpha')).docs.find((entry) => entry.title === 'Two plans'), 'the Two plans doc');
		const target = `global:${doc.name}`;
		assert.equal((await comment('gamma', target)).status, 400, 'gamma cannot see this doc');
		assert.ok((await comment('alpha', target, 'add a section')).ok);
		assert.ok((await comment('beta', target, 'and an example')).ok, 'beta comments on the same doc');
		const shared = (payload: StatePayload) => payload.pending.filter((item) => item.shared);
		const alpha = await waitFor(async () => {
			const current = await state('alpha');
			return shared(current).length === 1 && current.comments.filter((entry) => entry.doc === target).length === 2 ? current : null;
		}, 'one shared item with both comments');
		const sharedItem = defined(shared(alpha)[0], 'the shared item');
		assert.equal(sharedItem.kind, 'comments');
		assert.match(sharedItem.body, /add a section/);
		assert.match(sharedItem.body, /and an example/);
		assert.match(sharedItem.body, /close\.ts" --global resolve/, 'the main session is told to answer with --global');
		const beta = await state('beta');
		assert.equal(shared(beta)?.[0]?.id, shared(alpha)?.[0]?.id, 'the same item');
		assert.deepEqual(shared(await state('gamma')), [], 'gamma is not related');
		assert.equal(shared(await state('alpha-sub')).length, 1, 'a sub plan sees what its root plan sees');
		assert.ok(existsSync(path.join(base, 'global', 'pending')) && readdirSync(path.join(base, 'global', 'pending')).length === 1);
		assert.equal(readdirSync(path.join(base, 'plans', 'beta', 'pending')).length, 0, 'nothing was filed in beta itself');
		const summary = (await jsonBody<PlansResponse>(await fetch(`${origin}/api/plans`))).plans;
		assert.equal(summary.find((plan) => plan.id === 'beta')?.toReview, 1);
		assert.equal(summary.find((plan) => plan.id === 'gamma')?.toReview, 0);
	});

	test('moving the shared item to pickup from one plan moves it for all; Complete tells no one while nobody picked it up', async () => {
		const item = defined((await state('beta')).pending.find((entry) => entry.shared), 'item');
		assert.equal((await post('/api/pending/move', { plan: 'gamma', id: item.id, to: 'pickup' })).status, 404, 'gamma has no such item');
		const moved = await post('/api/pending/move', { plan: 'beta', id: item.id, to: 'pickup' });
		assert.equal(moved.status, 200);
		assert.ok(existsSync(path.join(base, 'global', 'pickup', `${item.id}.md`)));
		await waitFor(async () => (await state('alpha')).pending.find((entry) => entry.id === item.id)?.status === 'pickup', 'alpha sees it in pickup');
		const complete = await jsonBody<CloseItemReply>(await post('/api/pending/move', { plan: 'alpha', id: item.id, to: 'close', closeComments: true }));
		assert.deepEqual([complete.completed, complete.notified], [true, false]);
		assert.match(complete.notifyError ?? '', /no main session has picked it up/);
		assert.ok(readdirSync(path.join(base, 'global', 'pickup')).includes(`${item.id}.md`), 'still waiting for a main session to archive it');
	});

	test('"Send to agent now" is not offered for a global doc, and screenshots are refused there', async () => {
		const doc = defined((await state('alpha')).docs.find((entry) => entry.title === 'Two plans'), 'the Two plans doc');
		const direct = await post('/api/comments/direct', { plan: 'alpha', doc: `global:${doc.name}`, text: 'now' });
		assert.equal(direct.status, 400);
		assert.equal((await comment('alpha', `global:${doc.name}`, 'with a picture', { images: ['abcdef012345'] })).status, 400);
	});
});

describe('a global item through the CLI and the hooks', () => {
	test('pending.ts --global lists and picks up the item; the reminder and the Stop hook show it to a related main session once', () => {
		const list = cli('pending.ts', '--global', 'list');
		assert.match(list.stdout, /\[pickup\]/);
		const id = captured(/\[pickup\] (\S+)/, list.stdout);
		const itemTrace = captured(/trace (tr_\w+)/, list.stdout);
		const mainSession = '11111111-2222-3333-4444-555555555555';
		writeTestRegistry(hooks, { plans: { alpha: { sessionId: mainSession } }, workers: [] });
		const env = { ...process.env, AGENT_PLANNER_DATA: base, DASHBOARD_PLANS_BASE: base, DASHBOARD_HOOK_STATE_DIR: hooks, DASHBOARD_REPO_ROOT: tmp };
		const remind = (session: string) => spawnSync(process.execPath, [path.join(dashboardDir, 'apps', 'hooks', 'remind.ts')], { encoding: 'utf8', env, input: JSON.stringify({ session_id: session, prompt: 'hello' }) }).stdout;
		const before = remind(mainSession);
		assert.match(before, /1 GLOBAL item\(s\)/);
		assert.match(before, new RegExp(id));
		assert.match(before, /pending\.ts" --global pickup/);
		const claimed = spawnSync(process.execPath, [path.join(dashboardDir, 'apps', 'cli', 'pending.ts'), '--global', 'pickup', id, '--note', 'on it', '--trace', itemTrace], { encoding: 'utf8', env: { ...env, CLAUDE_CODE_SESSION_ID: mainSession } });
		assert.equal(claimed.status, 0, claimed.stderr);
		assert.match(remind(mainSession), /THE USER MARKED THIS COMPLETE/, 'the item was completed by the user: its holder is still told to archive it');
		writeTestRegistry(hooks, { plans: { alpha: { sessionId: mainSession }, beta: { sessionId: '99999999-8888-7777-6666-555555555555' } }, workers: [] });
		assert.doesNotMatch(remind('99999999-8888-7777-6666-555555555555'), /GLOBAL item/, 'another plan\'s main session skips what a session holds');
		const stop = spawnSync(process.execPath, [path.join(dashboardDir, 'apps', 'hooks', 'finish-check.ts')], { encoding: 'utf8', env, input: JSON.stringify({ session_id: '99999999-8888-7777-6666-555555555555' }) }).stdout;
		assert.doesNotMatch(stop, /GLOBAL/);
	});
});
