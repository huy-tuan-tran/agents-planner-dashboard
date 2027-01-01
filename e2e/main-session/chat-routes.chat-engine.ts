// The chat engine through the dashboard's routes, against the real Agent SDK and the fake `claude`: Start makes a fresh session and sends the
// main-session prompt; GET /api/chat serves the host's rows and status under its epoch; a send keeps its lines, carries attached images and
// refuses a command that needs a terminal; keys and controls reach the session; a session whose prompt has waited past the stale age is still
// alive (no takeover without --force, no delete); Stop (the header's too) answers with the resume command; Resume continues the session; a
// terminal taking it over is traced; /clear starts a fresh session and /resume continues a listed one. Only `bun run test:chat-engine` runs this file (it needs the optional SDK).
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, test } from 'bun:test';
import { readTraceEvents } from '@agent-planner/core/domain/trace.ts';
import { processRunning, readRegistry, transcriptPath } from '@agent-planner/core/storage/sessions.ts';
import { readChatHostRecord } from '../../apps/server/src/addons/chat-engine/chat-host/protocol.ts';
import type { ChatAttachReply, ChatControlReply, ChatReply, ChatStartReply } from '../../apps/server/src/types.ts';
import type { ChatConversationsReply, ChatSessionSwitchReply } from '../../apps/server/src/addons/chat-engine/routes/chat-host.ts';
import { freePort } from '@agent-planner/test-support/free-port.ts';
import { waitFor } from '@agent-planner/test-support/eventually.ts';
import { jsonBody, parseJsonLines } from '@agent-planner/test-support/json.ts';
import type { ErrorReply } from '@agent-planner/test-support/payloads.ts';
import { PNG } from '@agent-planner/test-support/png.ts';
import { afterGap } from '@agent-planner/test-support/timing.ts';
import { waitForServer } from '@agent-planner/test-support/wait-for-server.ts';
import { defined } from '@agent-planner/test-support/values.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(path.join(tmpdir(), 'chat-routes-engine-'));
const data = path.join(tmp, 'data');
const state = path.join(tmp, 'rt');
const config = path.join(tmp, 'claude');
const traces = () => readTraceEvents(path.join(data, 'plans', 'alpha'));
let server: ChildProcess | undefined;
let origin = '';
let env: NodeJS.ProcessEnv = {};
const helpers: ChildProcess[] = [];

afterAll(() => {
	for (const owner of [{ kind: 'plan' as const, id: 'alpha' }, { kind: 'project' as const, id: 'apd' }]) {
		const pid = readChatHostRecord(state, owner)?.pid;
		if (pid && processRunning(pid)) process.kill(pid, 'SIGKILL');
	}
	for (const helper of helpers) helper.kill('SIGKILL');
	server?.kill();
	rmSync(tmp, { recursive: true, force: true });
});

/** What the fake logs per turn (see fake-claude-cli.mjs). */
type TurnLog = { turn?: { text: string; images: number } };
// A message the route sends ends in the line that carries its recorded id (`[your message id m_...]`, apps/server/src/routes/terminal.ts); `text` is the user's words without it.
const ID_LINE = /\n\n\[your message id m_[0-9a-z]{9,16}\]$/;
const turns = () => {
	const file = path.join(config, 'fake-claude.log');
	return existsSync(file) ? parseJsonLines<TurnLog>(readFileSync(file, 'utf8')).flatMap((entry) => (entry.turn ? [{ ...entry.turn, text: entry.turn.text.replace(ID_LINE, '') }] : [])) : [];
};
const post = (route: string, body: unknown) => fetch(`${origin}${route}`, { method: 'POST', headers: { origin, 'x-dashboard': '1', 'content-type': 'application/json' }, body: JSON.stringify({ plan: 'alpha', ...(body as object) }) });
async function refusal(route: string, body: unknown): Promise<[number, string | undefined]> {
	const res = await post(route, body);
	return [res.status, (await jsonBody<ErrorReply>(res)).error];
}
const chat = async () => jsonBody<ChatReply>(await fetch(`${origin}/api/chat?plan=alpha`));
const idle = () => waitFor(async () => (await chat()).engine.host?.state === 'idle', 'the chat session idle');

beforeAll(async () => {
	mkdirSync(path.join(data, 'plans', 'alpha'), { recursive: true });
	writeFileSync(path.join(data, 'plans', 'alpha', 'state.json'), '{"meta":{},"tasks":[],"findings":[],"log":[]}\n');
	writeFileSync(path.join(data, 'plans', 'alpha', 'plan-meta.json'), '{"title":"Alpha","status":"active"}\n');
	mkdirSync(state, { recursive: true });
	mkdirSync(config, { recursive: true });
	const port = await freePort();
	origin = `http://127.0.0.1:${port}`;
	env = { ...process.env, DASHBOARD_PORT: String(port), DASHBOARD_NO_POLL: '1', DASHBOARD_PLANS_BASE: data, DASHBOARD_HOOK_STATE_DIR: state, DASHBOARD_DB_PATH: path.join(tmp, 't.db'), AGENT_PLANNER_PROJECT: tmp, CLAUDE_CONFIG_DIR: config, CLAUDE_PROJECTS_DIR: path.join(config, 'projects'), DASHBOARD_CLAUDE_BIN: path.join(dashboardDir, 'packages', 'test-support', 'fake-claude-cli.mjs'), DASHBOARD_HEADLESS: 'on' };
	server = spawn(process.execPath, [path.join(dashboardDir, 'apps', 'server', 'server.ts')], { env, stdio: 'ignore' });
	await waitForServer(origin);
});

describe('a chat session through the routes', () => {
	test('Start makes a fresh session, registers it with the host, and sends the main-session prompt; GET /api/chat serves the host\'s rows and status', async () => {
		const res = await post('/api/chat/start', { mode: 'new' });
		assert.equal(res.status, 200, JSON.stringify(await res.clone().json()));
		const started = await jsonBody<ChatStartReply>(res);
		const entry = defined(readRegistry(state).plans.alpha, 'the registry entry');
		assert.deepEqual([entry.engine, entry.hostPid, entry.sessionId.slice(0, 8)], ['chat', started.status.pid, started.session]);
		const first = await waitFor(() => turns()[0], 'the first turn');
		assert.match(first.text, /^You are the main \(coordinator\) session for dashboard plan "alpha"/);
		await idle();
		const reply = await chat();
		assert.equal(reply.epoch, started.status.epoch, 'the host run is the chat source');
		assert.equal(reply.engine.engine, 'chat');
		assert.ok(reply.rows.some((row) => row.kind === 'text' && row.role === 'assistant' && row.text.startsWith('echo: You are the main')));
		assert.deepEqual(traces().filter((event) => event.action === 'chat.start' || event.action === 'session.start').map((event) => [event.action, event.session, event.detail]), [['chat.start', entry.sessionId, `chat session ${started.session}`], ['session.start', entry.sessionId, 'engine: chat']]);
		await afterGap(3000);
		assert.deepEqual(await refusal('/api/chat/start', { mode: 'new' }), [409, 'a chat session already runs for this plan']);
	});

	test('a send keeps its lines; a command that needs a terminal is refused; another slash command is traced; attached images go with the next message', async () => {
		assert.equal((await post('/api/chat/send', { text: 'first line\nsecond line' })).status, 200);
		await waitFor(() => turns().some((turn) => turn.text === 'first line\nsecond line'), 'the two-line message');
		const sessionId = defined(readRegistry(state).plans.alpha, 'the registry entry').sessionId;
		const sendLines = traces().filter((event) => event.action === 'chat.send' && event.detail?.includes('first line second line'));
		assert.deepEqual(sendLines.map((event) => [event.session, event.detail]), [[sessionId, `-> chat session ${sessionId.slice(0, 8)}: "first line second line" (delivered)`]], 'one line, written by the host, in the route\'s format');
		await idle();
		await afterGap(2000);
		assert.deepEqual(await refusal('/api/chat/send', { text: '/config' }), [400, '/config needs a terminal: use Continue in terminal']);
		assert.equal((await post('/api/chat/send', { text: '/compact keep it short' })).status, 200);
		await waitFor(() => traces().some((event) => event.action === 'chat.command' && event.detail === '/compact'), 'the command traced');
		await idle();
		const attached = await fetch(`${origin}/api/chat/attach?plan=alpha`, { method: 'POST', headers: { origin, 'x-dashboard': '1', 'content-type': 'image/png' }, body: PNG });
		assert.equal(attached.status, 201);
		const { id } = await jsonBody<ChatAttachReply>(attached);
		await afterGap(2000);
		assert.equal((await post('/api/chat/send', { text: 'what is in this picture', images: [id] })).status, 200);
		await waitFor(() => turns().some((turn) => turn.text === 'what is in this picture' && turn.images === 1), 'the image went with the text');
		await idle();
		await afterGap(2000);
		assert.deepEqual(await refusal('/api/chat/send', { text: 'again', images: [id] }), [400, 'an image is unknown or waited too long: attach it again']);
		assert.ok(traces().some((event) => event.action === 'chat.attach'));
	});

	test('an image removed from the composer frees its place: an attach keeps only the images it names, and a send forgets the ones it does not', async () => {
		const attach = async (keep: readonly string[]): Promise<[number, Partial<ChatAttachReply> & ErrorReply]> => {
			// One attach per root plan every 250 ms (CHAT_ATTACH_MIN_GAP_MS), as the page spaces its uploads.
			await afterGap(250);
			const res = await fetch(`${origin}/api/chat/attach?plan=alpha&keep=${keep.join(',')}`, { method: 'POST', headers: { origin, 'x-dashboard': '1', 'content-type': 'image/png' }, body: PNG });
			return [res.status, await jsonBody<Partial<ChatAttachReply> & ErrorReply>(res)];
		};
		const ids: string[] = [];
		for (let count = 0; count < 4; count += 1) {
			const [status, reply] = await attach(ids);
			assert.equal(status, 201);
			ids.push(defined(reply.id, 'the image id'));
		}
		const [fullStatus, full] = await attach(ids);
		assert.deepEqual([fullStatus, full.error], [409, 'at most 4 images wait for the next message: send it first']);
		const [removed, ...kept] = ids;
		const [freedStatus, freed] = await attach(kept);
		assert.equal(freedStatus, 201, 'the removed chip no longer counts');
		const fifth = defined(freed.id, 'the image id');
		assert.deepEqual((await attach(['not-an-id']))[0], 400);
		await idle();
		await afterGap(2000);
		assert.deepEqual(await refusal('/api/chat/send', { text: 'the removed one', images: [defined(removed, 'the removed id')] }), [400, 'an image is unknown or waited too long: attach it again']);
		await afterGap(2000);
		assert.equal((await post('/api/chat/send', { text: 'two of them', images: [fifth, defined(kept[0], 'a kept id')] })).status, 200);
		await waitFor(() => turns().some((turn) => turn.text === 'two of them' && turn.images === 2), 'the two named images went');
		await idle();
		await afterGap(2000);
		assert.deepEqual(await refusal('/api/chat/send', { text: 'the unnamed one', images: [defined(kept[1], 'a kept id')] }), [400, 'an image is unknown or waited too long: attach it again']);
	});

	test('keys and controls: interrupt only, mode and model through the host, no terminal screen', async () => {
		const keysOfATerminal = ['escape', 'enter', 'up', 'down', 'left', 'right', 'space', 'tab', '1', '9'];
		// Every key, refused or not, starts the 150 ms key gap (KEY_MIN_GAP_MS), so each waits for the one before.
		for (const key of keysOfATerminal) {
			await afterGap(150);
			assert.deepEqual(await refusal('/api/chat/key', { key, screen: '0123456789abcdef' }), [400, 'a chat session takes only interrupt (the other keys belong to a terminal)'], key);
		}
		await afterGap(150);
		assert.equal((await post('/api/chat/key', { key: 'interrupt' })).status, 200);
		assert.equal((await post('/api/chat/control', { action: 'permission-mode', value: 'acceptEdits' })).status, 200);
		await afterGap(500);
		assert.equal((await post('/api/chat/control', { action: 'model', value: 'fake-haiku' })).status, 200);
		await afterGap(500);
		assert.deepEqual(await refusal('/api/chat/control', { action: 'permission-mode', value: 'auto' }), [409, 'auto mode is not available for this model']);
		const status = defined((await chat()).engine.host, 'the host status');
		assert.deepEqual([status.mode, status.model, status.autoAvailable], ['acceptEdits', 'fake-haiku', false]);
		assert.ok(['chat.control.interrupt', 'chat.control.mode', 'chat.control.model'].every((action) => traces().some((event) => event.action === action && event.session === status.sessionId)));
		const screen = await fetch(`${origin}/api/chat/screen?plan=alpha`);
		assert.equal(screen.status, 404);
	});

	test('a message sent while the server restarts keeps its one chat.send line: the host writes it with the outcome', async () => {
		await idle();
		await afterGap(2000);
		assert.equal((await post('/api/chat/send', { text: `slow ${'busy '.repeat(10)}` })).status, 200);
		await waitFor(() => turns().some((turn) => turn.text.startsWith('slow busy')), 'the slow turn running');
		await afterGap(2000);
		// The second message waits in claude's queue behind the slow turn, so the route is still waiting for its outcome when the server dies.
		const waiting = post('/api/chat/send', { text: 'sent across a restart' }).catch(() => null);
		const logFile = path.join(config, 'fake-claude.log');
		await waitFor(() => parseJsonLines<{ queued?: unknown }>(readFileSync(logFile, 'utf8')).some((entry) => entry.queued), 'claude queued the message');
		const dying = defined(server, 'the server');
		const exited = new Promise((resolve) => dying.once('exit', resolve));
		dying.kill('SIGKILL');
		await exited;
		await waiting;
		const lineFor = () => traces().filter((event) => event.detail?.includes('sent across a restart'));
		await waitFor(() => lineFor().length > 0, 'the chat.send line');
		const sent = lineFor();
		const sessionId = defined(readRegistry(state).plans.alpha, 'the registry entry').sessionId;
		assert.deepEqual(sent.map((event) => [event.action, event.session, event.detail]), [['chat.send', sessionId, `-> chat session ${sessionId.slice(0, 8)}: "sent across a restart" (delivered)`]]);
		server = spawn(process.execPath, [path.join(dashboardDir, 'apps', 'server', 'server.ts')], { env, stdio: 'ignore' });
		await waitForServer(origin);
		await idle();
	});

	test('a session whose prompt waits past the stale age is still alive: --register-main needs --force and the plan cannot be deleted', async () => {
		const sessionId = defined(readRegistry(state).plans.alpha, 'the entry').sessionId;
		const transcript = defined(transcriptPath(sessionId, { projectsDir: path.join(config, 'projects') }), 'the transcript');
		const hourAgo = new Date(Date.now() - 60 * 60 * 1000);
		utimesSync(transcript, hourAgo, hourAgo);
		const other = crypto.randomUUID();
		const register = spawnSync(process.execPath, [path.join(dashboardDir, 'apps', 'hooks', 'remind.ts'), '--register-main', '--plan', 'alpha'], { env: { ...env, CLAUDE_CODE_SESSION_ID: other }, encoding: 'utf8' });
		assert.equal(register.status, 1);
		assert.match(register.stderr, /has a live main session/);
		const deleted = await post('/api/plans/delete', { confirm: 'alpha' });
		assert.equal(deleted.status, 409);
		assert.match((await jsonBody<ErrorReply>(deleted)).error ?? '', /main session/);
	});

	test('the header\'s Stop stops the host and answers with the resume command; Resume continues the session; Stop does the same from the chat', async () => {
		const sessionId = defined(readRegistry(state).plans.alpha, 'the entry').sessionId;
		const stopped = await post('/api/session/stop', {});
		assert.equal(stopped.status, 200, JSON.stringify(await stopped.clone().json()));
		assert.match((await jsonBody<ChatControlReply>(stopped)).resumeCommand ?? '', new RegExp(`claude --resume ${sessionId}$`));
		assert.equal(readRegistry(state).plans.alpha?.hostPid, undefined, 'parked');
		const parked = await waitFor(async () => {
			const reply = await chat();
			return reply.engine.ended ? reply : null;
		}, 'the stopped session in GET /api/chat');
		assert.deepEqual([parked.engine.ended?.state, parked.engine.host], ['stopped', null]);
		assert.equal(traces().filter((event) => event.action === 'chat.stop').length, 1, 'traced once');

		await afterGap(3000);
		const resumed = await post('/api/chat/start', { mode: 'resume' });
		assert.equal(resumed.status, 200, JSON.stringify(await resumed.clone().json()));
		assert.equal((await jsonBody<ChatStartReply>(resumed)).session, sessionId.slice(0, 8));
		assert.ok(traces().some((event) => event.action === 'chat.resume' && event.session === sessionId));
		await afterGap(500);
		const control = await post('/api/chat/control', { action: 'stop' });
		assert.equal(control.status, 200);
		assert.match((await jsonBody<ChatControlReply>(control)).resumeCommand ?? '', /claude --resume/);
	});

	test('a terminal taking the session over stops the host, and the server traces it', async () => {
		await afterGap(3000);
		assert.equal((await post('/api/chat/start', { mode: 'resume' })).status, 200);
		const sessionId = defined(readRegistry(state).plans.alpha, 'the entry').sessionId;
		const terminal = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' });
		helpers.push(terminal);
		const pid = defined(terminal.pid, 'the stand-in terminal pid');
		writeFileSync(path.join(config, 'sessions', `${pid}.json`), JSON.stringify({ pid, sessionId, entrypoint: 'cli' }));
		const taken = await waitFor(() => traces().find((event) => event.action === 'chat.takeover'), 'the takeover traced');
		assert.equal(taken.session, sessionId);
		assert.match(taken.detail ?? '', new RegExp(`taken over by a terminal \\(pid ${pid}\\)`));
	});
});

describe('/clear and /resume of a running chat session', () => {
	test('/clear stops the host and starts a fresh session with the main-session prompt; /resume lists the repo\'s conversations and continues the one picked', async () => {
		await afterGap(3000);
		const started = await post('/api/chat/start', { mode: 'new' });
		assert.equal(started.status, 200, JSON.stringify(await started.clone().json()));
		await idle();
		const before = defined(readRegistry(state).plans.alpha, 'the entry').sessionId;
		const promptsBefore = turns().filter((turn) => turn.text.startsWith('You are the main')).length;
		await afterGap(3000);
		const cleared = await post('/api/chat/clear', {});
		assert.equal(cleared.status, 200, JSON.stringify(await cleared.clone().json()));
		const after = defined(readRegistry(state).plans.alpha, 'the entry');
		assert.notEqual(after.sessionId, before, 'a fresh session id');
		assert.equal((await jsonBody<ChatSessionSwitchReply>(cleared)).session, after.sessionId.slice(0, 8));
		assert.equal(after.engine, 'chat');
		await waitFor(() => turns().filter((turn) => turn.text.startsWith('You are the main')).length === promptsBefore + 1, 'the main-session prompt, once');
		const followed = await waitFor(async () => ((await chat()).engine.host?.sessionId === after.sessionId ? true : null), 'GET /api/chat follows the new session');
		assert.ok(followed);
		assert.ok(traces().some((event) => event.action === 'chat.clear' && event.session === after.sessionId));
		assert.deepEqual(await refusal('/api/chat/send', { text: '/clear' }), [400, '/clear is run by the chat box, not sent as a message: send /clear alone from the chat box']);

		await idle();
		const listed = await jsonBody<ChatConversationsReply>(await fetch(`${origin}/api/chat/conversations?plan=alpha`));
		assert.equal(listed.current, after.sessionId);
		assert.ok(listed.conversations.some((conversation) => conversation.sessionId === before), 'the conversation before /clear is listed');
		await afterGap(3000);
		assert.deepEqual(await refusal('/api/chat/resume-conversation', { session: '../../etc/passwd' }), [400, 'session must be a session id from the list']);
		await afterGap(3000);
		assert.deepEqual(await refusal('/api/chat/resume-conversation', { session: '00000000-1111-4222-8333-444444444444' }), [409, 'that conversation is not in the list of this repo']);
		await afterGap(3000);
		const resumed = await post('/api/chat/resume-conversation', { session: before });
		assert.equal(resumed.status, 200, JSON.stringify(await resumed.clone().json()));
		assert.equal(defined(readRegistry(state).plans.alpha, 'the entry').sessionId, before);
		assert.ok(traces().some((event) => event.action === 'chat.resume' && event.session === before));
		await afterGap(500);
		assert.equal((await post('/api/chat/control', { action: 'stop' })).status, 200);
	});
});

describe('a project\'s chat session through the routes', () => {
	test('Start on a project registers the project\'s main session with the project prompt; its chat, send and stop take `project`; traces go to the project', async () => {
		mkdirSync(path.join(data, 'projects', 'apd', 'docs'), { recursive: true });
		writeFileSync(path.join(data, 'projects', 'apd', 'project.json'), JSON.stringify({ id: 'apd', title: 'Agent planner', status: 'active', created: '', session: 's', trace: 'tr_abcdefgh1' }));
		const projectChat = async () => jsonBody<ChatReply>(await fetch(`${origin}/api/chat?project=apd`));
		await waitFor(async () => (await fetch(`${origin}/api/chat?project=apd`)).status === 200, 'the server found the project');
		const projectPost = (route: string, body: object) => fetch(`${origin}${route}`, { method: 'POST', headers: { origin, 'x-dashboard': '1', 'content-type': 'application/json' }, body: JSON.stringify({ project: 'apd', ...body }) });
		const res = await projectPost('/api/chat/start', { mode: 'new' });
		assert.equal(res.status, 200, JSON.stringify(await res.clone().json()));
		const started = await jsonBody<ChatStartReply>(res);
		assert.equal(started.status.owner, 'project:apd');
		const entry = defined(readRegistry(state).projects.apd, 'the project entry');
		assert.deepEqual([entry.engine, entry.hostPid, entry.sessionId.slice(0, 8)], ['chat', started.status.pid, started.session]);
		assert.equal(readRegistry(state).plans.apd, undefined);
		await waitFor(() => turns().some((turn) => /^You are the main \(coordinator\) session for dashboard project "apd"/.test(turn.text)), 'the project prompt');
		await waitFor(async () => (await projectChat()).engine.host?.state === 'idle', 'the project session idle');
		assert.equal((await projectChat()).session, started.session);
		const projectTraces = () => readTraceEvents(path.join(data, 'projects', 'apd'));
		assert.deepEqual(projectTraces().filter((event) => event.action === 'chat.start').map((event) => [event.plan, event.target, event.session]), [['project:apd', 'project:apd', entry.sessionId]]);
		assert.equal((await projectPost('/api/chat/send', { text: 'hello project' })).status, 200);
		await waitFor(() => turns().some((turn) => turn.text === 'hello project'), 'the message reached the project session');
		await waitFor(() => projectTraces().some((event) => event.action === 'chat.send' && event.target === 'project:apd'), 'the send traced on the project by the host');
		await waitFor(async () => (await projectChat()).engine.host?.state === 'idle', 'the project session idle again');
		const stopped = await projectPost('/api/chat/control', { action: 'stop' });
		assert.equal(stopped.status, 200, JSON.stringify(await stopped.clone().json()));
		await waitFor(() => readRegistry(state).projects.apd?.hostPid === undefined, 'the project session parked');
		assert.equal(readRegistry(state).projects.apd?.sessionId, entry.sessionId);
	});
});
