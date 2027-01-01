// The server's project routes through a real dashboard: GET /api/projects and GET /api/project (names checked, no paths served), the project
// page route, a plan page's project breadcrumb, docs and project items, the live push of a project's changes (its own stream and every stream's
// `projects` frame), the chat and session routes with `project` in place of `plan` (the fake tmux), their switches, and a chat host started
// before hosts were keyed by owner (a plan's old socket) still found and stopped. A project's chat session against the real Agent SDK is in
// e2e/main-session/chat-host.chat-engine.ts.
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, test } from 'bun:test';
import { buildDoc } from '@agent-planner/core/storage/docs-core.ts';
import { buildItem } from '@agent-planner/core/storage/pending-core.ts';
import { createPlan, extraPlanDir, globalPaths } from '@agent-planner/core/storage/plans.ts';
import { addPlans, createProject } from '@agent-planner/core/storage/projects.ts';
import { projectDir } from '@agent-planner/core/storage/locations.ts';
import { readRegistry } from '@agent-planner/core/storage/sessions.ts';
import { waitFor } from '@agent-planner/test-support/eventually.ts';
import { freePort } from '@agent-planner/test-support/free-port.ts';
import { jsonBody, parseJson } from '@agent-planner/test-support/json.ts';
import type { CloseItemReply, ErrorReply, FakeTmuxSessions } from '@agent-planner/test-support/payloads.ts';
import { writeTestRegistry } from '@agent-planner/test-support/registry.ts';
import { afterGap } from '@agent-planner/test-support/timing.ts';
import { defined } from '@agent-planner/test-support/values.ts';
import { waitForServer } from '@agent-planner/test-support/wait-for-server.ts';
import type { ChatControlReply, ChatReply, PlansResponse, ProjectPayload, ProjectsResponse, StatePayload } from '../../apps/server/src/types.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-project-routes-'));
const servers: ChildProcess[] = [];
const closers: (() => void)[] = [];
afterAll(() => {
	for (const server of servers) server.kill();
	for (const close of closers) close();
	rmSync(tmp, { recursive: true, force: true });
});

const PROJECT_MAIN = '22222222-aaaa-bbbb-cccc-000000000002';
const CALLER = { session: 'sess-1', trace: 'tr_abcdefgh1' };

type World = { base: string; state: string; transcripts: string; tmuxDir: string; origin: string };

/**
 * Plans alpha (with its sub plan alpha-sub) in project apd and beta in no project; projects apd (its main session alive) and solo (no session,
 * no plans). apd holds a project-wide doc, alpha's plan doc and one review item; alpha has an item in pickup, alpha-sub one in Pending review.
 */
function dataFolder(name: string): Omit<World, 'origin'> {
	const base = mkdtempSync(path.join(tmp, `${name}-`));
	createPlan(base, { id: 'alpha', title: 'Alpha' });
	createPlan(base, { id: 'alpha-sub', title: 'Alpha sub', subplanOf: { plan: 'alpha', task: '1' } });
	createPlan(base, { id: 'beta', title: 'Beta' });
	createProject(base, { id: 'apd', title: 'Agent planner', ...CALLER });
	createProject(base, { id: 'solo', title: 'Solo project', ...CALLER });
	addPlans(base, 'apd', ['alpha'], CALLER);
	const docs = path.join(projectDir(base, 'apd'), 'docs');
	mkdirSync(docs, { recursive: true });
	writeFileSync(path.join(docs, 'roadmap.md'), buildDoc({ title: 'Roadmap', body: 'The whole project.', target: 'project' }));
	writeFileSync(path.join(docs, 'alpha-notes.md'), buildDoc({ title: 'Alpha notes', body: 'About alpha.', target: 'plan', plan: 'alpha' }));
	const globalDocs = globalPaths(base).docsDir;
	mkdirSync(globalDocs, { recursive: true });
	writeFileSync(path.join(globalDocs, 'everyone.md'), buildDoc({ title: 'For every plan', body: 'All.', target: 'global' }));
	writeFileSync(path.join(globalDocs, 'beta-only.md'), buildDoc({ title: 'Beta only', body: 'Beta.', target: 'global', related: ['beta'] }));
	writeItem(projectDir(base, 'apd'), 'pending', 'question-scope', 'Which scope?');
	writeItem(extraPlanDir(base, 'alpha'), 'pickup', 'review-alpha-work', 'Alpha work');
	writeItem(extraPlanDir(base, 'alpha-sub'), 'pending', 'review-sub-work', 'Sub work');
	const state = path.join(base, '.runtime');
	const transcripts = path.join(base, 'transcripts');
	const tmuxDir = path.join(base, 'tmux');
	for (const folder of [state, path.join(transcripts, 'p1'), tmuxDir, path.join(state, 'chat-hosts')]) mkdirSync(folder, { recursive: true });
	writeFileSync(path.join(transcripts, 'p1', `${PROJECT_MAIN}.jsonl`), '{}\n');
	writeTestRegistry(state, { plans: {}, projects: { apd: { sessionId: PROJECT_MAIN, terminal: null } }, workers: [] });
	return { base, state, transcripts, tmuxDir };
}

function writeItem(root: string, folder: 'pending' | 'pickup', id: string, title: string): void {
	mkdirSync(path.join(root, folder), { recursive: true });
	writeFileSync(path.join(root, folder, `${id}.md`), buildItem({ kind: id.split('-')[0], title, body: 'body', trace: 'tr_abcdefgh1' }));
}

async function serve(name: string, env: Record<string, string> = {}, prepare: (world: Omit<World, 'origin'>) => void | Promise<void> = () => undefined): Promise<World> {
	const world = dataFolder(name);
	await prepare(world);
	const port = await freePort();
	const server = spawn(process.execPath, [path.join(dashboardDir, 'apps', 'server', 'server.ts')], {
		env: { ...process.env, DASHBOARD_PORT: String(port), DASHBOARD_NO_POLL: '1', DASHBOARD_PLANS_BASE: world.base, DASHBOARD_HOOK_STATE_DIR: world.state, CLAUDE_PROJECTS_DIR: world.transcripts, CLAUDE_CONFIG_DIR: path.join(world.base, 'claude'), AGENT_PLANNER_PROJECT: world.base, DASHBOARD_TMUX_BIN: path.join(dashboardDir, 'packages', 'test-support', 'fake-tmux.ts'), DASHBOARD_CLAUDE_BIN: 'claude-x', FAKE_TMUX_DIR: world.tmuxDir, FAKE_LOG: path.join(world.base, 'tmux.log'), DASHBOARD_ORCA_BIN: path.join(world.base, 'no-orca'), DASHBOARD_HERDR_BIN: path.join(world.base, 'no-herdr'), ...env },
		stdio: 'ignore',
	});
	servers.push(server);
	const origin = `http://127.0.0.1:${port}`;
	await waitForServer(origin);
	return { ...world, origin };
}

const post = (origin: string, route: string, body: unknown) => fetch(`${origin}${route}`, { method: 'POST', headers: { origin, 'x-dashboard': '1', 'content-type': 'application/json' }, body: JSON.stringify(body) });
const errorOf = async (res: Response): Promise<[number, string | undefined]> => [res.status, (await jsonBody<ErrorReply>(res)).error];
const projectPayload = async (origin: string) => jsonBody<ProjectPayload>(await fetch(`${origin}/api/project?id=apd`));

/** Reads an event stream into `text` until aborted. */
function stream(url: string): { text: () => string; close: () => void } {
	const controller = new AbortController();
	let text = '';
	void (async () => {
		try {
			const res = await fetch(url, { signal: controller.signal });
			const reader = defined(res.body, 'the stream body').getReader();
			const decoder = new TextDecoder();
			for (;;) {
				const { done, value } = await reader.read();
				if (done) return;
				text += decoder.decode(value, { stream: true });
			}
		} catch {
			// aborted
		}
	})();
	closers.push(() => controller.abort());
	return { text: () => text, close: () => controller.abort() };
}

describe('the project routes', () => {
	let world: World;
	let origin = '';
	beforeAll(async () => {
		world = await serve('routes');
		origin = world.origin;
	});

	test('GET /api/projects: each project with its plans, their sub plans and plan sessions, what waits across it, and its main session', async () => {
		const { projects } = await jsonBody<ProjectsResponse>(await fetch(`${origin}/api/projects`));
		assert.deepEqual(projects.map((project) => project.id), ['apd', 'solo']);
		const apd = defined(projects[0], 'apd');
		assert.deepEqual([apd.title, apd.status], ['Agent planner', 'active']);
		assert.deepEqual(apd.plans.map((plan) => [plan.id, plan.subplans, plan.session.state, plan.waiting]), [['alpha', ['alpha-sub'], 'none', { toReview: 1, needsYou: 1, pickup: 1, openComments: 0 }]]);
		assert.deepEqual(apd.waiting, { toReview: 2, needsYou: 2, pickup: 1, openComments: 0 }, 'the project item, plus alpha and its sub plan');
		assert.deepEqual([apd.main.state, apd.main.sessionShort, apd.main.owner], ['alive', PROJECT_MAIN.slice(0, 8), { kind: 'project', id: 'apd' }]);
		assert.equal(apd.planSessionsAlive, 0);
		assert.deepEqual(defined(projects[1], 'solo').plans, []);
	});

	test('GET /api/plans names each plan\'s project (a sub plan its root plan\'s) and carries the project summaries', async () => {
		const reply = await jsonBody<PlansResponse>(await fetch(`${origin}/api/plans`));
		const projectOf = (id: string) => reply.plans.find((plan) => plan.id === id)?.project;
		assert.deepEqual([projectOf('alpha'), projectOf('alpha-sub'), projectOf('beta')], ['apd', 'apd', undefined]);
		assert.deepEqual(reply.projects.map((project) => project.id), ['apd', 'solo']);
		// The project's own pending item (question-scope) is counted once, on the project: never on each of its plans.
		const toReviewOf = (id: string) => reply.plans.find((plan) => plan.id === id)?.toReview;
		assert.deepEqual([toReviewOf('alpha'), toReviewOf('alpha-sub')], [0, 1], 'alpha has only a pickup item of its own, alpha-sub one pending item');
		assert.equal(reply.projects.find((project) => project.id === 'apd')?.waiting.toReview, 2, 'the project counts its own item and its plans\' items');
	});

	test('GET /api/project: its own items, each plan\'s waiting items, its summary; never a path; an id is checked and must name a project', async () => {
		const response = await fetch(`${origin}/api/project?id=apd`);
		const text = await response.text();
		const payload = parseJson<ProjectPayload>(text);
		assert.deepEqual(payload.pending.map((item) => item.id), ['question-scope']);
		assert.deepEqual(payload.planInboxes.map((inbox) => [inbox.plan, inbox.title, inbox.pending.map((item) => [item.id, item.status])]), [['alpha', 'Alpha', [['review-alpha-work', 'pickup']]], ['alpha-sub', 'Alpha sub', [['review-sub-work', 'pending']]]], 'each plan with waiting items, a sub plan after its root plan');
		assert.deepEqual(payload.map.map((plan) => [plan.id, plan.parent, plan.more]), [['alpha', undefined, 0], ['alpha-sub', 'alpha', 0]], 'the map: every plan of the project, a sub plan after its root plan');
		assert.equal(payload.project.id, 'apd');
		assert.deepEqual(payload.docs.map((doc) => [doc.name, doc.target, doc.storedOn]).sort(), [['alpha-notes.md', 'plan', 'project:apd'], ['everyone.md', 'global', '_global'], ['roadmap.md', 'project', 'project:apd']], 'its folder\'s docs and the global docs its plans see');
		assert.ok(!text.includes(world.base), 'no path of the data folder');
		for (const id of ['nope', '../apd', 'Apd', 'alpha', '', '_deleted']) assert.equal((await fetch(`${origin}/api/project?id=${encodeURIComponent(id)}`)).status, 404, id);
		assert.equal((await fetch(`${origin}/api/project`)).status, 404);
		const projectsText = await (await fetch(`${origin}/api/projects`)).text();
		assert.ok(!projectsText.includes(world.base), 'no path in the summaries either');
	});

	test('/project/<id> serves the plans shell; a name that is not an id is not found', async () => {
		const page = await fetch(`${origin}/project/apd`);
		assert.equal(page.status, 200);
		assert.match(page.headers.get('content-type') ?? '', /text\/html/);
		assert.equal(await page.text(), await (await fetch(`${origin}/`)).text());
		for (const bad of ['/project/Bad', '/project/apd/x', '/project/', '/project/..%2Fx']) assert.equal((await fetch(`${origin}${bad}`)).status, 404, bad);
	});

	test('a plan page in a project: the breadcrumb, its docs from the project folder, the project items, and who handles it', async () => {
		const alpha = await jsonBody<StatePayload>(await fetch(`${origin}/api/state?plan=alpha`));
		assert.deepEqual(alpha.project, { id: 'apd', title: 'Agent planner' });
		assert.deepEqual(alpha.docs.map((doc) => [doc.name, doc.target, doc.storedOn]).sort(), [['alpha-notes.md', 'plan', 'project:apd'], ['everyone.md', 'global', '_global'], ['roadmap.md', 'project', 'project:apd']]);
		assert.ok(alpha.pending.some((item) => item.id === 'question-scope' && item.shared), 'the project item, shared');
		assert.deepEqual(alpha.plans.find((plan) => plan.id === 'alpha')?.main.owner, { kind: 'project', id: 'apd' }, 'no plan session: the project main session handles it');
		const beta = await jsonBody<StatePayload>(await fetch(`${origin}/api/state?plan=beta`));
		assert.equal(beta.project, null);
		assert.ok(!beta.pending.some((item) => item.id === 'question-scope'));
	});

	test('GET /api/chat?project= is the project main session\'s chat; an unknown project is not found', async () => {
		const chat = await jsonBody<ChatReply>(await fetch(`${origin}/api/chat?project=apd`));
		assert.deepEqual([chat.session, chat.state], [PROJECT_MAIN.slice(0, 8), 'alive']);
		assert.equal((await fetch(`${origin}/api/chat?project=nope`)).status, 404);
		assert.equal((await fetch(`${origin}/api/chat/screen?project=nope`)).status, 404);
	});

	test('a change in the project folder reaches the project page\'s stream and every page\'s `projects` frame', async () => {
		const projectStream = stream(`${origin}/events?project=apd`);
		const planStream = stream(`${origin}/events?plan=beta`);
		await waitFor(() => projectStream.text().includes('event: project\n'), 'the first project frame');
		await waitFor(() => planStream.text().includes('data: '), 'the plan page\'s first snapshot');
		writeItem(projectDir(world.base, 'apd'), 'pending', 'question-later', 'Later?');
		await waitFor(() => projectStream.text().split('event: project\n').length > 2 && projectStream.text().includes('question-later'), 'a new project frame with the item');
		await waitFor(() => /event: projects\ndata: .*"toReview":3/.test(planStream.text()), 'the projects frame on another page');
		projectStream.close();
		planStream.close();
		assert.equal((await fetch(`${origin}/events?project=nope`)).status, 404);
	});

	test('POST /api/session/start|stop {project}: a dashboard tmux session dashboard-project_<id> registered as the project main session', async () => {
		const [status, error] = await errorOf(await post(origin, '/api/session/start', { project: 'apd' }));
		assert.equal(status, 409);
		assert.match(error ?? '', /project "apd" has a live main session/);
		await afterGap(3000);
		const started = await post(origin, '/api/session/start', { project: 'solo' });
		assert.equal(started.status, 200);
		const sessions = parseJson<FakeTmuxSessions>(readFileSync(path.join(world.tmuxDir, 'sessions.json'), 'utf8'));
		const command = defined(sessions['dashboard-project_solo'], 'the project tmux session').command;
		assert.deepEqual(command.slice(0, 2), ['claude-x', '--session-id']);
		assert.match(command.at(-1) ?? '', /main \(coordinator\) session for dashboard project "solo".*projects\.ts" show solo/);
		const entry = defined(readRegistry(world.state).projects.solo, 'the project entry');
		assert.deepEqual([entry.sessionId, entry.tmux?.target], [command[2], 'dashboard-project_solo']);
		writeFileSync(path.join(world.transcripts, 'p1', `${entry.sessionId}.jsonl`), '{}\n');
		const { projects } = await jsonBody<ProjectsResponse>(await fetch(`${origin}/api/projects`));
		assert.deepEqual([projects.find((project) => project.id === 'solo')?.main.state, projects.find((project) => project.id === 'solo')?.main.owned], ['alive', true]);
		await afterGap(3000);
		assert.equal((await post(origin, '/api/session/stop', { project: 'solo' })).status, 200);
		assert.deepEqual(parseJson<unknown>(readFileSync(path.join(world.tmuxDir, 'sessions.json'), 'utf8')), {});
		assert.deepEqual(await errorOf(await post(origin, '/api/session/start', { project: 'nope' })), [400, 'unknown project']);
		assert.deepEqual(await errorOf(await post(origin, '/api/session/start', { project: '../solo' })), [400, 'unknown project']);
		// Two starts sent in the same tick, so the gap between them cannot outgrow the rate limit on a busy machine: one gets past the rate limit (and is refused for its own reason, 409), the other is 429.
		await afterGap(3000);
		const both = await Promise.all([post(origin, '/api/session/start', { project: 'solo', plan: 'alpha' }), post(origin, '/api/session/start', { project: 'solo', plan: 'alpha' })]);
		assert.deepEqual(both.map((response) => response.status).sort(), [409, 429], 'project wins over plan, and the rate limit is the project\'s');
	});
});

describe('the switches', () => {
	test('DASHBOARD_SESSION_START=off refuses a project\'s session buttons, DASHBOARD_CHAT=off its chat; the chat engine routes need DASHBOARD_HEADLESS=on', async () => {
		const { origin } = await serve('switches', { DASHBOARD_SESSION_START: 'off', DASHBOARD_CHAT: 'off' });
		assert.deepEqual(await errorOf(await post(origin, '/api/session/start', { project: 'solo' })), [403, 'starting sessions from the dashboard is disabled (DASHBOARD_SESSION_START=off)']);
		assert.deepEqual(await errorOf(await post(origin, '/api/chat/send', { project: 'apd', text: 'hi' })), [404, 'chat is disabled']);
		assert.deepEqual(await errorOf(await post(origin, '/api/chat/start', { project: 'apd', mode: 'new' })), [404, 'the chat engine is off: chat is off (the user turns it on: daemon.ts set chat on)']);
	});

	test('with the chat engine on: start refuses a project with a live main session, and DASHBOARD_SESSION_START=off refuses it first', async () => {
		const on = await serve('engine-on', { DASHBOARD_HEADLESS: 'on' });
		const [status, error] = await errorOf(await post(on.origin, '/api/chat/start', { project: 'apd', mode: 'new' }));
		assert.equal(status, 409);
		assert.match(error ?? '', /project "apd" has a live main session/);
		assert.deepEqual(await errorOf(await post(on.origin, '/api/chat/start', { project: 'nope', mode: 'new' })), [400, 'unknown project']);
		assert.deepEqual(await errorOf(await post(on.origin, '/api/chat/control', { project: 'solo', action: 'interrupt' })), [409, 'no chat session runs for this project']);
		const off = await serve('engine-start-off', { DASHBOARD_HEADLESS: 'on', DASHBOARD_SESSION_START: 'off' });
		assert.deepEqual(await errorOf(await post(off.origin, '/api/chat/start', { project: 'solo', mode: 'new' })), [403, 'starting chat sessions from the dashboard is disabled (DASHBOARD_SESSION_START=off)']);
	});
});

describe('chat hosts keyed by owner', () => {
	test('a plan\'s host started before hosts had owners (chat-hosts/<plan>.sock) is still found, answered as it names itself, and stopped cleanly', async () => {
		const sessionId = '33333333-aaaa-bbbb-cccc-000000000003';
		const seen: Record<string, unknown>[] = [];
		const { origin, state } = await serve('legacy-host', { DASHBOARD_HEADLESS: 'on' }, async ({ state: runtime }) => {
			const host = net.createServer((socket) => {
				let buffer = '';
				socket.on('data', (chunk) => {
					buffer += chunk.toString();
					for (let newline = buffer.indexOf('\n'); newline !== -1; newline = buffer.indexOf('\n')) {
						const command = parseJson<Record<string, unknown>>(buffer.slice(0, newline));
						buffer = buffer.slice(newline + 1);
						seen.push(command);
						if (command.type === 'hello') socket.write(`${JSON.stringify({ type: 'status', status: { plan: 'alpha', sessionId, epoch: 'e-old', pid: process.pid, state: 'idle', mode: 'default', model: null, autoAvailable: false, models: [], commands: [], account: { apiProvider: null, subscriptionType: null }, apiKeySource: null, costUsd: 0, claudeVersion: null } })}\n${JSON.stringify({ type: 'rows', epoch: 'e-old', reset: true, rows: [] })}\n`);
						else if (command.type === 'prompt-answer') socket.write(`${JSON.stringify({ type: 'reply', id: command.id, ok: false, error: 'settled', code: 'settled' })}\n`);
						else if (command.type === 'stop') {
							socket.end(`${JSON.stringify({ type: 'reply', id: command.id, ok: true })}\n`);
							host.close();
						}
					}
				});
			});
			await new Promise<void>((resolve) => host.listen(path.join(runtime, 'chat-hosts', 'alpha.sock'), () => resolve()));
			closers.push(() => host.close());
			writeTestRegistry(runtime, { plans: { alpha: { sessionId, engine: 'chat', hostPid: process.pid, terminal: null } }, projects: { apd: { sessionId: PROJECT_MAIN, terminal: null } }, workers: [] });
		});
		// The server connects to every live host when it starts: the old one on its old socket.
		const chat = await waitFor(async () => {
			const reply = await jsonBody<ChatReply>(await fetch(`${origin}/api/chat?plan=alpha`));
			return reply.engine.host ? reply : null;
		}, 'the old host reached');
		assert.deepEqual([chat.session, chat.engine.engine, chat.engine.host?.sessionId], [sessionId.slice(0, 8), 'chat', sessionId]);
		const [status] = await errorOf(await post(origin, '/api/chat/prompt', { plan: 'alpha', promptId: 'a'.repeat(32), decision: 'deny' }));
		assert.equal(status, 409);
		assert.equal(seen.find((command) => command.type === 'prompt-answer')?.plan, 'alpha', 'a card answer names the host as it names itself');
		const stopped = await post(origin, '/api/chat/control', { plan: 'alpha', action: 'stop' });
		assert.equal(stopped.status, 200);
		assert.equal((await jsonBody<ChatControlReply>(stopped)).action, 'stop');
		assert.ok(seen.some((command) => command.type === 'stop'));
		assert.equal(readRegistry(state).projects.apd?.sessionId, PROJECT_MAIN, 'the projects map is kept');
	});
});

describe("the project page's plan cards act on their own plan", () => {
	const ALPHA_MAIN = '33333333-aaaa-bbbb-cccc-000000000003';
	test("a sub plan's card carries its comments, and its Complete and Send to agent now go to the sub plan's item and its handler, the root plan's session", async () => {
		// alpha's plan session is a chat session (its host: this process); the chat engine is off here, so a message that reaches it says so.
		const w = await serve('plan-cards', {}, (world) => writeTestRegistry(world.state, { plans: { alpha: { sessionId: ALPHA_MAIN, engine: 'chat', hostPid: process.pid, terminal: null } }, projects: { apd: { sessionId: PROJECT_MAIN, terminal: null } }, workers: [] }));
		const inboxOf = async (plan: string) => defined((await projectPayload(w.origin)).planInboxes.find((inbox) => inbox.plan === plan), `${plan}'s cards`);
		assert.equal((await post(w.origin, '/api/comments', { plan: 'alpha-sub', doc: 'pending:review-sub-work', block: 0, quote: '', text: 'Looks right to me' })).status, 201);
		await waitFor(async () => (await inboxOf('alpha-sub')).comments.some((comment) => comment.text === 'Looks right to me'), "the comment on the sub plan's card");
		assert.equal((await inboxOf('alpha')).comments.length, 0, "never on the root plan's card");
		assert.equal(readFileSync(path.join(extraPlanDir(w.base, 'alpha-sub'), 'comments.jsonl'), 'utf8').includes('Looks right to me'), true, "stored with the sub plan's own comments");

		const [status, error] = await errorOf(await post(w.origin, '/api/comments/direct', { plan: 'alpha-sub', doc: 'pending:review-sub-work', block: 0, quote: '', text: 'Ship it' }));
		assert.equal(status, 409);
		assert.match(error ?? '', /chat session/, "Send to agent now went to alpha's chat session (the sub plan's handler), not the project's terminal session");

		const completed = await jsonBody<CloseItemReply>(await post(w.origin, '/api/pending/move', { plan: 'alpha-sub', id: 'review-sub-work', to: 'close', note: '', closeComments: true }));
		assert.equal(completed.completed, true);
		assert.match(completed.notifyError ?? '', /chat session/, "Complete's notice was addressed to the root plan's session");
		await waitFor(async () => (await inboxOf('alpha-sub')).pending.some((item) => item.id === 'review-sub-work' && item.status === 'pickup'), "the sub plan's item in Ready for pickup");
	});
});
