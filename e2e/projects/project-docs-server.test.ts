// Docs in a project through the server: a plan page lists the project's docs about it and the project-wide ones (never its old docs/), doc
// images are served from the project's folder, names and paths are refused, a comment lands in the inbox of the doc's target (the plan's for a
// plan or task doc, the project's for a project-wide doc, from either page) and shows on both pages, and Complete on a project item reaches the
// project's main session only. Send to agent now follows the same owner (a plan's doc on the project page goes to the session handling that
// plan; a doc naming a plan outside the project stays the project's), the notices are rate limited per receiving session, and Complete on a
// global item reaches only the session that picked it up.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, test } from 'bun:test';
import { appendTraceEvent } from '@agent-planner/core/domain/trace.ts';
import { buildItem } from '@agent-planner/core/storage/pending-core.ts';
import { fileURLToPath } from 'node:url';
import { planDocsDir, projectDocsDir } from '@agent-planner/core/storage/doc-store.ts';
import { buildDoc } from '@agent-planner/core/storage/docs-core.ts';
import { createPlan, extraPlanDir, globalPaths } from '@agent-planner/core/storage/plans.ts';
import { addPlans, createProject } from '@agent-planner/core/storage/projects.ts';
import type { ChildProcess } from 'node:child_process';
import { waitFor } from '@agent-planner/test-support/eventually.ts';
import { freePort } from '@agent-planner/test-support/free-port.ts';
import { jsonBody, parseJsonLines } from '@agent-planner/test-support/json.ts';
import type { FakeCall } from '@agent-planner/test-support/payloads.ts';
import { PNG } from '@agent-planner/test-support/png.ts';
import { writeTestRegistry } from '@agent-planner/test-support/registry.ts';
import { defined } from '@agent-planner/test-support/values.ts';
import { afterGap } from '@agent-planner/test-support/timing.ts';
import { waitForServer } from '@agent-planner/test-support/wait-for-server.ts';
import type { ProjectPayload, StatePayload } from '../../apps/server/src/types.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-project-docs-server-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const CALLER = { session: 'sess-1', trace: 'tr_abcdefgh1' };
const HANDLES = { project: 'term_00000000-0000-4000-8000-000000000001', alpha: 'term_00000000-0000-4000-8000-000000000002', gamma: 'term_00000000-0000-4000-8000-000000000003' };
const SESSIONS = { project: '22222222-aaaa-bbbb-cccc-000000000002', alpha: '11111111-aaaa-bbbb-cccc-000000000001', gamma: '33333333-aaaa-bbbb-cccc-000000000003' };

describe('docs in a project, through the server', async () => {
	const base = mkdtempSync(path.join(tmp, 'base-'));
	const hooks = path.join(base, '.runtime');
	const transcripts = path.join(base, 'transcripts', 'p1');
	const fakeLog = path.join(base, 'orca.log');
	const port = await freePort();
	const origin = `http://127.0.0.1:${port}`;
	const headers = { origin, 'x-dashboard': '1', 'content-type': 'application/json' };
	const post = (route: string, body: Record<string, unknown>) => fetch(`${origin}${route}`, { method: 'POST', headers, body: JSON.stringify(body) });
	const state = async (plan: string) => jsonBody<StatePayload>(await fetch(`${origin}/api/state?plan=${plan}`));
	const sends = () => (existsSync(fakeLog) ? parseJsonLines<FakeCall>(readFileSync(fakeLog, 'utf8')).filter((call) => call[1] === 'send' && call.includes('--text')) : []);
	const comments = (dir: string) => (existsSync(path.join(dir, 'comments.jsonl')) ? parseJsonLines<{ doc: string }>(readFileSync(path.join(dir, 'comments.jsonl'), 'utf8')).map((line) => line.doc) : []);
	const items = (dir: string) => readdirSync(path.join(dir, 'pending')).filter((name) => name.endsWith('.md'));
	const projectFolder = path.join(base, 'projects', 'apd');
	let child: ChildProcess | undefined;

	beforeAll(async () => {
		mkdirSync(transcripts, { recursive: true });
		for (const id of ['alpha', 'beta', 'gamma', 'outsider', 'delta']) createPlan(base, { id, title: id });
		// delta names project "broken", whose project.json does not parse: the server holds no runtime for it, and delta's old docs/ stays dark.
		writeFileSync(path.join(extraPlanDir(base, 'delta'), 'plan-meta.json'), JSON.stringify({ title: 'delta', status: 'active', project: 'broken' }));
		mkdirSync(path.join(base, 'projects', 'broken'), { recursive: true });
		writeFileSync(path.join(base, 'projects', 'broken', 'project.json'), '{ not json');
		writeFileSync(path.join(planDocsDir(base, 'delta'), 'old.md'), buildDoc({ title: 'Old', body: 'O' }));
		mkdirSync(path.join(planDocsDir(base, 'delta'), 'old.assets'), { recursive: true });
		writeFileSync(path.join(planDocsDir(base, 'delta'), 'old.assets', 'x.png'), PNG);
		writeFileSync(path.join(extraPlanDir(base, 'beta'), 'plan.json'), JSON.stringify({ tasks: [{ id: '1', status: 'pending', title: 'One' }] }));
		writeFileSync(path.join(extraPlanDir(base, 'beta'), 'state.json'), JSON.stringify({ meta: {}, tasks: [{ id: '1', status: 'pending', title: 'One' }], findings: [], log: [] }));
		writeFileSync(path.join(planDocsDir(base, 'beta'), 'notes.md'), buildDoc({ title: 'Beta notes', body: 'B' }));
		createProject(base, { id: 'apd', title: 'Agent planner', ...CALLER });
		const project = projectDocsDir(base, 'apd');
		writeFileSync(path.join(project, 'notes.md'), buildDoc({ title: 'Project notes', body: 'taken name', target: 'project' }));
		addPlans(base, 'apd', ['alpha', 'beta', 'gamma'], CALLER);
		// A doc in the project's folder that names a plan outside the project (written by hand): it stays the project's own.
		writeFileSync(path.join(project, 'outsider-doc.md'), buildDoc({ title: 'Names another plan', body: 'O', target: 'plan', plan: 'outsider' }));
		// Two global items in pickup: one picked up by alpha's live plan session, one by gamma's plan session, which is stale (the project handles gamma).
		const global = globalPaths(base);
		for (const [id, session] of [['review-picked-by-alpha', SESSIONS.alpha], ['review-picked-by-gamma', SESSIONS.gamma]] as const) {
			mkdirSync(path.join(global.root, 'pickup'), { recursive: true });
			writeFileSync(path.join(global.root, 'pickup', `${id}.md`), buildItem({ kind: 'review', title: id, body: 'b', trace: 'tr_abcdefgh2' }));
			appendTraceEvent(global.root, { trace: 'tr_abcdefgh2', plan: '_global', actor: 'agent', session, action: 'item.picked-up', target: `pending:${id}`, detail: 'on it' });
		}
		writeFileSync(path.join(project, 'alpha-notes.md'), buildDoc({ title: 'Alpha notes', body: 'A', target: 'plan', plan: 'alpha' }));
		mkdirSync(path.join(project, 'alpha-notes.assets'), { recursive: true });
		writeFileSync(path.join(project, 'alpha-notes.assets', 'shot.png'), PNG);
		writeFileSync(path.join(project, 'overview.md'), buildDoc({ title: 'Overview', body: 'All', target: 'project' }));
		writeFileSync(path.join(project, 'beta-task.md'), buildDoc({ title: 'Beta task', body: 'T', target: 'task', task: 'beta:1' }));
		// A file left in alpha's old docs/ (written by hand): never listed, never served.
		writeFileSync(path.join(planDocsDir(base, 'alpha'), 'stale.md'), buildDoc({ title: 'Stale', body: 'S' }));
		mkdirSync(path.join(planDocsDir(base, 'alpha'), 'stale.assets'), { recursive: true });
		writeFileSync(path.join(planDocsDir(base, 'alpha'), 'stale.assets', 'x.png'), PNG);
		writeFileSync(path.join(planDocsDir(base, 'alpha'), 'plan-status.md'), '# Plan view');
		for (const sessionId of Object.values(SESSIONS)) writeFileSync(path.join(transcripts, `${sessionId}.jsonl`), '{}\n');
		const longAgo = new Date(Date.now() - 60 * 60 * 1000);
		utimesSync(path.join(transcripts, `${SESSIONS.gamma}.jsonl`), longAgo, longAgo);
		writeTestRegistry(hooks, { plans: { alpha: { sessionId: SESSIONS.alpha, terminal: HANDLES.alpha, project: 'apd' }, gamma: { sessionId: SESSIONS.gamma, terminal: HANDLES.gamma, project: 'apd' } }, projects: { apd: { sessionId: SESSIONS.project, terminal: HANDLES.project } }, workers: [] });
		const terminals = Object.values(HANDLES).map((handle, index) => ({ handle, tabId: `aaaaaaaa-0000-0000-0000-00000000000${index}`, leafId: `bbbbbbbb-0000-0000-0000-00000000000${index}`, writable: true, preview: '' }));
		const perHandle = { [HANDLES.project]: path.join(transcripts, `${SESSIONS.project}.jsonl`), [HANDLES.alpha]: path.join(transcripts, `${SESSIONS.alpha}.jsonl`), [HANDLES.gamma]: path.join(transcripts, `${SESSIONS.gamma}.jsonl`) };
		child = spawn(process.execPath, [path.join(dashboardDir, 'apps/server/server.ts')], {
			env: { ...process.env, DASHBOARD_PORT: String(port), DASHBOARD_NO_POLL: '1', AGENT_PLANNER_DATA: base, DASHBOARD_PLANS_BASE: base, DASHBOARD_ROOT: path.join(base, 'root'), DASHBOARD_DB_PATH: path.join(base, 't.db'), DASHBOARD_COMMENTS_PATH: path.join(base, 'c.jsonl'), DASHBOARD_HOOK_STATE_DIR: hooks, CLAUDE_PROJECTS_DIR: path.dirname(transcripts), DASHBOARD_REPO_ROOT: base, DASHBOARD_ORCA_BIN: path.join(dashboardDir, 'packages', 'test-support', 'fake-orca.ts'), DASHBOARD_CONFIRM_MS: '600', FAKE_LOG: fakeLog, FAKE_TERMINALS: JSON.stringify(terminals), FAKE_TRANSCRIPTS: JSON.stringify(perHandle) },
			stdio: 'ignore',
		});
		await waitForServer(origin);
		await waitFor(async () => (await state('alpha')).docs.some((doc) => doc.name === 'overview.md'), 'the project docs on alpha\'s page');
	});
	afterAll(() => child?.kill());

	test('a plan page lists its plan view, the project\'s docs about it and the project-wide docs; never its old docs/ or another plan\'s', async () => {
		const docs = (await state('alpha')).docs;
		assert.deepEqual(docs.map((doc) => doc.name).sort(), ['alpha-notes.md', 'notes.md', 'overview.md', 'plan-status.md']);
		assert.equal(docs.find((doc) => doc.name === 'alpha-notes.md')?.storedOn, 'project:apd');
		const beta = (await state('beta')).docs;
		assert.deepEqual(beta.filter((doc) => doc.target !== 'project').map((doc) => doc.name).sort(), ['beta-task.md', 'notes-beta.md']);
		assert.equal(beta.find((doc) => doc.name === 'notes-beta.md')?.movedFrom, 'beta/notes.md', 'the page can follow an old deep link');
	});

	test('doc images come from the project\'s folder, also asked through the plan; the old folder and bad names are refused', async () => {
		const image = (route: string) => fetch(`${origin}/api/assets/${route}`);
		assert.equal((await image('project:apd/doc/alpha-notes/shot.png')).status, 200);
		assert.equal((await image('alpha/doc/alpha-notes/shot.png')).status, 200);
		assert.equal((await image('alpha/doc/stale/x.png')).status, 404, 'never the plan\'s old docs/');
		for (const bad of ['project:nope/doc/alpha-notes/shot.png', 'project%3A..%2Fx/doc/alpha-notes/shot.png', 'project:apd/doc/..%2Falpha-notes/shot.png', 'project:apd/doc/alpha-notes/..%2F..%2Fproject.json', 'project:apd/doc/alpha-notes/shot.png/extra']) assert.equal((await image(bad)).status, 404, bad);
	});

	test('a comment lands in the inbox of the doc\'s target, from the plan page and from the project page; bad names are refused', async () => {
		const comment = (body: Record<string, unknown>) => post('/api/comments', { text: 'Looks off', block: 0, ...body });
		assert.equal((await comment({ plan: 'alpha', doc: 'alpha-notes.md' })).status, 201);
		assert.equal((await comment({ plan: 'alpha', doc: 'overview.md' })).status, 201);
		assert.equal((await comment({ project: 'apd', doc: 'beta-task.md' })).status, 201);
		assert.equal((await comment({ project: 'apd', doc: 'notes.md' })).status, 201);
		assert.deepEqual(comments(extraPlanDir(base, 'alpha')), ['alpha-notes.md']);
		assert.deepEqual(comments(extraPlanDir(base, 'beta')), ['beta-task.md']);
		assert.deepEqual(comments(projectFolder).sort(), ['notes.md', 'overview.md']);
		assert.equal(items(extraPlanDir(base, 'alpha')).length, 1, 'one review item in alpha\'s inbox');
		assert.equal(items(extraPlanDir(base, 'beta')).length, 1);
		assert.equal(items(projectFolder).length, 2, 'one per project-wide doc, in the project\'s inbox');
		for (const bad of [{ plan: 'alpha', doc: 'stale.md' }, { plan: 'alpha', doc: '../projects/apd/docs/overview.md' }, { plan: 'beta', doc: 'alpha-notes.md' }]) assert.equal((await comment(bad)).status, 400, JSON.stringify(bad));
		for (const bad of [{ project: '../x', doc: 'overview.md' }, { project: 'nope', doc: 'overview.md' }, { project: 'project:apd', doc: 'overview.md' }]) assert.equal((await comment(bad)).status, 400, JSON.stringify(bad));
	});

	test('Complete on a project item reaches the project main session only; on a plan item, the plan session that handles it', async () => {
		await waitFor(async () => (await state('alpha')).pending.filter((item) => item.status === 'pending').length >= 3, 'alpha\'s item and the project items on alpha\'s page');
		const projectItem = defined(items(projectFolder)[0], 'a project item').slice(0, -3);
		const before = sends().length;
		const completed = await post('/api/pending/move', { plan: 'alpha', to: 'close', id: projectItem, closeComments: true });
		assert.equal(completed.status, 200, await completed.clone().text());
		assert.equal((await jsonBody<{ notified: boolean }>(completed)).notified, true);
		const sent = sends().slice(before);
		assert.equal(sent.length, 1);
		assert.equal(sent[0]?.[sent[0].indexOf('--terminal') + 1], HANDLES.project, 'the project main session, not alpha\'s live plan session');
		assert.match(String(sent[0]?.[sent[0].indexOf('--text') + 1]), new RegExp(`pending\\.ts --project apd done ${projectItem}`));
		assert.ok(existsSync(path.join(projectFolder, 'pickup', `${projectItem}.md`)), 'the item stays in the project\'s inbox');
		const planItem = defined(items(extraPlanDir(base, 'alpha'))[0], 'alpha\'s item').slice(0, -3);
		const middle = sends().length;
		assert.equal((await post('/api/pending/move', { plan: 'alpha', to: 'close', id: planItem, closeComments: true })).status, 200);
		const toPlan = sends().slice(middle);
		assert.equal(toPlan[0]?.[toPlan[0].indexOf('--terminal') + 1], HANDLES.alpha);
	});

	test('a comment on a plan\'s doc made on the project page shows on the project page and on the plan\'s page', async () => {
		assert.equal((await post('/api/comments', { project: 'apd', doc: 'alpha-notes.md', text: 'From the project page', block: 0 })).status, 201);
		const onProject = await waitFor(async () => {
			const payload = await jsonBody<ProjectPayload>(await fetch(`${origin}/api/project?id=apd`));
			return payload.comments.find((comment) => comment.text === 'From the project page');
		}, 'the comment on the project page');
		assert.equal(onProject.doc, 'alpha-notes.md');
		assert.ok((await state('alpha')).comments.some((comment) => comment.text === 'From the project page'), 'and on alpha\'s page');
		assert.ok(comments(extraPlanDir(base, 'alpha')).includes('alpha-notes.md'), 'stored with alpha');
		const projectPayload = await jsonBody<ProjectPayload>(await fetch(`${origin}/api/project?id=apd`));
		assert.ok(projectPayload.comments.some((comment) => comment.doc === 'overview.md'), 'the project\'s own comments too');
	});

	test('a doc in the project\'s folder that names a plan outside the project is the project\'s: its comment never reaches that plan', async () => {
		assert.equal((await post('/api/comments', { project: 'apd', doc: 'outsider-doc.md', text: 'Whose is this?', block: 0 })).status, 201);
		assert.ok(comments(projectFolder).includes('outsider-doc.md'), 'stored with the project');
		assert.ok(!existsSync(path.join(extraPlanDir(base, 'outsider'), 'comments.jsonl')), 'never with the outside plan');
	});

	test('Send to agent now on the project page goes to the session that handles the doc\'s plan; one receiving session gets one note per gap', async () => {
		await afterGap(5000);
		const note = (body: Record<string, unknown>) => post('/api/comments/direct', { text: 'A direct note', ...body });
		const terminalOf = (call: FakeCall | undefined) => call?.[call.indexOf('--terminal') + 1];
		let before = sends().length;
		assert.equal((await note({ project: 'apd', doc: 'alpha-notes.md' })).status, 200);
		assert.equal(terminalOf(sends()[before]), HANDLES.alpha, 'alpha\'s live plan session, not the project\'s main session');
		before = sends().length;
		assert.equal((await note({ project: 'apd', doc: 'outsider-doc.md' })).status, 200);
		assert.equal(terminalOf(sends()[before]), HANDLES.project, 'a doc naming a plan outside the project: the project\'s main session');
		before = sends().length;
		assert.equal((await note({ plan: 'beta', doc: 'beta-task.md' })).status, 429, 'beta is handled by the project\'s main session, which was just sent a note from another page');
		assert.equal(sends().length, before);
	});

	test('Complete on a global item reaches only the session that picked it up, never the one that handles its plan meanwhile', async () => {
		await afterGap(5000);
		await waitFor(async () => (await state('alpha')).pending.some((item) => item.id === 'review-picked-by-gamma' && item.working), 'the global items, marked picked up');
		const terminalOf = (call: FakeCall | undefined) => call?.[call.indexOf('--terminal') + 1];
		let before = sends().length;
		const stale = await post('/api/pending/move', { plan: 'alpha', to: 'close', id: 'review-picked-by-gamma' });
		assert.equal(stale.status, 200, await stale.clone().text());
		assert.equal((await jsonBody<{ notified: boolean }>(stale)).notified, false, 'gamma\'s plan session went stale: the project\'s main session that handles gamma did not pick it up');
		assert.equal(sends().length, before, 'nobody was messaged');
		before = sends().length;
		const live = await post('/api/pending/move', { plan: 'alpha', to: 'close', id: 'review-picked-by-alpha' });
		assert.equal((await jsonBody<{ notified: boolean }>(live)).notified, true);
		assert.equal(terminalOf(sends()[before]), HANDLES.alpha, 'the live session that picked it up');
	});

	test('a plan whose project the server holds no runtime for (its project.json does not parse) serves none of its old docs', async () => {
		await waitFor(async () => (await fetch(`${origin}/api/state?plan=delta`)).status === 200, 'delta known');
		const delta = await state('delta');
		assert.deepEqual(delta.docs.filter((doc) => doc.target !== 'global').map((doc) => doc.name), [], 'not the old docs/');
		assert.equal((await fetch(`${origin}/api/assets/delta/doc/old/x.png`)).status, 404, 'nor its images');
		assert.equal((await post('/api/comments', { plan: 'delta', doc: 'old.md', text: 'x', block: 0 })).status, 400, 'nor a comment on one');
	});
});
