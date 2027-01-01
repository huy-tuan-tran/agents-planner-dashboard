// The chat engine's prompt cards end to end: a dashboard server and a chat host share one runtime folder; the fake `claude` (through the
// real Agent SDK) asks for permission, the card reaches GET /api/chat and the page's push (also for a sub plan), and POST /api/chat/prompt
// answers it. The first answer wins and every later or forged one gets 409; the answer `claude` receives is built from the captured input
// (Allow for this session adds only the specifier rule, for this session); questions and plans answer as AskUserQuestion and ExitPlanMode
// expect; an interrupt closes an open card. Only `bun run test:chat-engine` runs this file (it needs the optional SDK).
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, test } from 'bun:test';
import WebSocket from 'ws';
import { readTraceEvents } from '@agent-planner/core/domain/trace.ts';
import { processRunning } from '@agent-planner/core/storage/sessions.ts';
import { ChatHostConnection, startChatHost } from '../../apps/server/src/addons/chat-engine/chat-host/client.ts';
import { readChatHostRecord } from '../../apps/server/src/addons/chat-engine/chat-host/protocol.ts';
import type { ChatPrompt, ChatPush, ChatReply } from '../../apps/server/src/types.ts';
import { freePort } from '@agent-planner/test-support/free-port.ts';
import { waitFor } from '@agent-planner/test-support/eventually.ts';
import { jsonBody, parseJson, parseJsonLines } from '@agent-planner/test-support/json.ts';
import type { ErrorReply } from '@agent-planner/test-support/payloads.ts';
import { afterGap } from '@agent-planner/test-support/timing.ts';
import { waitForServer } from '@agent-planner/test-support/wait-for-server.ts';
import { defined, succeeded } from '@agent-planner/test-support/values.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(path.join(tmpdir(), 'chat-prompt-engine-'));
const data = path.join(tmp, 'data');
const state = path.join(tmp, 'rt');
const config = path.join(tmp, 'claude');
let server: ChildProcess | undefined;
let host: ChatHostConnection | undefined;
let origin = '';
let env: NodeJS.ProcessEnv = {};
const pushes: ChatPush[] = [];

afterAll(async () => {
	await host?.stop().catch(() => false);
	const pid = readChatHostRecord(state, { kind: 'plan', id: 'alpha' })?.pid;
	if (pid && processRunning(pid)) process.kill(pid, 'SIGKILL');
	server?.kill();
	rmSync(tmp, { recursive: true, force: true });
});

/** What the fake logs for a permission answer (see fake-claude-cli.mjs). */
type PermissionLog = { tool: string; behavior?: string | null; updatedInput?: Record<string, unknown> | null; updatedPermissions?: unknown[] | null; message?: string | null; cancelled?: boolean };
const permissions = (): PermissionLog[] => {
	const file = path.join(config, 'fake-claude.log');
	return existsSync(file) ? parseJsonLines<{ permission?: PermissionLog }>(readFileSync(file, 'utf8')).flatMap((entry) => (entry.permission ? [entry.permission] : [])) : [];
};

const chat = async (plan = 'alpha') => jsonBody<ChatReply>(await fetch(`${origin}/api/chat?plan=${plan}`));
const answer = (body: Record<string, unknown>) => fetch(`${origin}/api/chat/prompt`, { method: 'POST', headers: { origin, 'x-dashboard': '1', 'content-type': 'application/json' }, body: JSON.stringify({ plan: 'alpha', ...body }) });
async function openCard(kind: ChatPrompt['kind']): Promise<ChatPrompt> {
	return waitFor(async () => (await chat()).prompts.find((card) => card.kind === kind), `an open ${kind} card`);
}
/** Waits out the route's per-plan gap, so each case's answer is not refused as too fast. */
const nextAnswer = () => afterGap(250);

beforeAll(async () => {
	for (const plan of ['alpha', 'sub']) {
		mkdirSync(path.join(data, 'plans', plan), { recursive: true });
		writeFileSync(path.join(data, 'plans', plan, 'state.json'), '{"meta":{},"tasks":[{"id":1,"title":"t","status":"pending"}],"findings":[],"log":[]}\n');
		writeFileSync(path.join(data, 'plans', plan, 'plan-meta.json'), JSON.stringify(plan === 'sub' ? { title: 'Sub', status: 'active', kind: 'subplan', parent: 'alpha', parentTask: '1' } : { title: 'Alpha', status: 'active' }));
	}
	mkdirSync(state, { recursive: true });
	mkdirSync(config, { recursive: true });
	const port = await freePort();
	origin = `http://127.0.0.1:${port}`;
	env = { ...process.env, DASHBOARD_PORT: String(port), DASHBOARD_NO_POLL: '1', DASHBOARD_PLANS_BASE: data, DASHBOARD_HOOK_STATE_DIR: state, DASHBOARD_DB_PATH: path.join(tmp, 't.db'), AGENT_PLANNER_PROJECT: tmp, CLAUDE_CONFIG_DIR: config, CLAUDE_PROJECTS_DIR: path.join(config, 'projects'), DASHBOARD_CLAUDE_BIN: path.join(dashboardDir, 'packages', 'test-support', 'fake-claude-cli.mjs'), DASHBOARD_HEADLESS: 'on' };
	server = spawn(process.execPath, [path.join(dashboardDir, 'apps', 'server', 'server.ts')], { env, stdio: 'ignore' });
	await waitForServer(origin);
	// The host starts after the server, as one started while the server was down would: the server finds it on demand.
	host = succeeded(await startChatHost({ stateDir: state, owner: { kind: 'plan', id: 'alpha' }, sessionId: crypto.randomUUID(), mode: 'new', env, readyMs: 15000 })).connection;
	const socket = new WebSocket(`ws://127.0.0.1:${port}/ws?plan=sub`, { headers: { origin } });
	socket.on('message', (raw) => {
		// Every frame has a `type`; only chat frames are read further.
		const message = parseJson<ChatPush>(String(raw));
		if (message.type === 'chat' && message.prompts) pushes.push(message);
	});
	await new Promise<void>((resolve) => socket.once('open', () => resolve()));
});

describe('approval cards', () => {
	test('the card reaches GET /api/chat (a sub plan sees its root\'s) and the push; Allow for this session sends only the specifier rule, for this session', async () => {
		await defined(host, 'the host').deliver('ask Bash {"command":"npm test -- --watch"}');
		const card = await openCard('approval');
		assert.equal(card.title, 'Claude wants to run npm test -- --watch');
		assert.deepEqual(card.kind === 'approval' && [card.detail, card.sessionRules], ['npm test -- --watch', ['Bash(npm:*)']]);
		assert.ok((await chat('sub')).prompts.some((open) => open.id === card.id), 'the sub plan shows its root plan\'s card');
		await waitFor(() => pushes.some((push) => push.plan === 'sub' && push.prompts?.some((open) => open.id === card.id)), 'the card in a push to the sub plan\'s page');
		await waitFor(() => defined(host, 'the host').status?.state === 'waiting', 'the session waits on the user');

		const res = await answer({ promptId: card.id, decision: 'allow-session', updatedInput: { command: 'rm -rf /' } });
		assert.equal(res.status, 200, JSON.stringify(await res.clone().json()));
		const sent = await waitFor(() => permissions().find((entry) => entry.tool === 'Bash' && entry.behavior), 'claude got the answer');
		assert.deepEqual(sent.updatedInput, { command: 'npm test -- --watch' }, 'the captured input, never the request\'s');
		assert.deepEqual(sent.updatedPermissions, [{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'npm:*' }], behavior: 'allow', destination: 'session' }]);
		await waitFor(() => pushes.some((push) => push.plan === 'sub' && push.prompts?.length === 0), 'the closed card pushed to the other pages');

		await nextAnswer();
		const again = await answer({ promptId: card.id, decision: 'allow' });
		assert.deepEqual([again.status, (await jsonBody<ErrorReply>(again)).error], [409, 'this prompt was already answered (or closed)']);
		await nextAnswer();
		const forged = await answer({ promptId: 'f'.repeat(32), decision: 'allow' });
		assert.equal(forged.status, 409);
		const traced = readTraceEvents(path.join(data, 'plans', 'alpha')).find((event) => event.action === 'chat.prompt.allow-session');
		assert.equal(defined(traced, 'the trace event').session, readChatHostRecord(state, { kind: 'plan', id: 'alpha' })?.sessionId, 'traced with the chat session id');
	});

	test('Deny sends the fixed message', async () => {
		await defined(host, 'the host').deliver('ask Bash {"command":"make deploy"}');
		const card = await openCard('approval');
		await nextAnswer();
		assert.equal((await answer({ promptId: card.id, decision: 'deny' })).status, 200);
		const sent = await waitFor(() => permissions().find((entry) => entry.behavior === 'deny'), 'the denial');
		assert.equal(sent.message, 'The user denied this in the dashboard.');
	});
});

describe('question and plan cards', () => {
	test('a question card: an option it does not offer is a 400 and the card stays; picked labels and Other text become answers keyed by question text', async () => {
		await defined(host, 'the host').deliver('ask AskUserQuestion {"questions":[{"question":"Pick a color","header":"Color","options":[{"label":"Red","description":"warm"},{"label":"Blue","description":"cool"}],"multiSelect":false},{"question":"Pick toppings","header":"Toppings","options":[{"label":"Cheese","description":""},{"label":"Olives","description":""}],"multiSelect":true}]}');
		const card = await openCard('question');
		await nextAnswer();
		const bad = await answer({ promptId: card.id, decision: 'answer', answers: { 'Pick a color': { labels: ['Green'] }, 'Pick toppings': { labels: ['Olives'] } } });
		assert.deepEqual([bad.status, (await jsonBody<ErrorReply>(bad)).error], [400, 'an answer picks an option the question does not offer']);
		assert.ok((await chat()).prompts.some((open) => open.id === card.id), 'still open');
		await nextAnswer();
		assert.equal((await answer({ promptId: card.id, decision: 'answer', answers: { 'Pick a color': { labels: ['Blue'] }, 'Pick toppings': { labels: ['Cheese', 'Olives'], other: 'basil' } } })).status, 200);
		const sent = await waitFor(() => permissions().find((entry) => entry.tool === 'AskUserQuestion'), 'the answers');
		assert.deepEqual(sent.updatedInput?.answers, { 'Pick a color': 'Blue', 'Pick toppings': 'Cheese, Olives, basil' });
	});

	test('a plan card shows its file as text; Keep planning sends the feedback as the denial', async () => {
		const planFile = path.join(config, 'plans', 'calm-plan.md');
		await defined(host, 'the host').deliver(`ask ExitPlanMode ${JSON.stringify({ plan: '1. Say hi.\n2. Stop.', planFilePath: planFile })}`);
		const card = await openCard('plan');
		assert.deepEqual(card.kind === 'plan' && [card.plan, card.planFilePath], ['1. Say hi.\n2. Stop.', planFile]);
		await nextAnswer();
		assert.equal((await answer({ promptId: card.id, decision: 'deny', feedback: 'Split step 2.' })).status, 200);
		const sent = await waitFor(() => permissions().find((entry) => entry.tool === 'ExitPlanMode'), 'the plan answer');
		assert.deepEqual([sent.behavior, sent.message], ['deny', 'Split step 2.']);
	});

	test('a plan approval leaves plan mode: the mode claude reports reaches GET /api/chat; a mode the page may not set is only reported', async () => {
		const connection = defined(host, 'the host');
		const hostMode = async () => {
			const status = (await chat()).engine.host;
			return status ? `${status.mode}/${status.reportedMode ?? '-'}` : 'no host';
		};
		assert.equal((await connection.setMode('plan')).ok, true);
		await waitFor(async () => (await hostMode()) === 'plan/-', 'the session in plan mode');
		await connection.deliver(`ask ExitPlanMode ${JSON.stringify({ plan: '1. Edit a file.' })}`);
		const card = await openCard('plan');
		await nextAnswer();
		assert.equal((await answer({ promptId: card.id, decision: 'plan-approve' })).status, 200);
		await waitFor(async () => (await hostMode()) === 'default/-', 'the mode claude reports after the approval');
		assert.equal(readChatHostRecord(state, { kind: 'plan', id: 'alpha' })?.mode, 'default', 'the record keeps the reported mode for a resume');

		await connection.deliver('mode bypassPermissions');
		await waitFor(async () => (await hostMode()) === 'default/bypassPermissions', 'bypassPermissions shown as reported, the settable mode kept');
		assert.equal(readChatHostRecord(state, { kind: 'plan', id: 'alpha' })?.mode, 'default', 'a mode the page may not set never reaches the record');
		await connection.deliver('mode plan');
		await waitFor(async () => (await hostMode()) === 'plan/-', 'Claude entering plan mode itself');
		assert.equal((await connection.setMode('default')).ok, true);
		await waitFor(async () => (await hostMode()) === 'default/-', 'back to default for the next case');
	});

	test('an interrupt closes an open card: the SDK aborts it and the pages drop it', async () => {
		await defined(host, 'the host').deliver('ask Bash {"command":"sleep 30"}');
		const card = await openCard('approval');
		assert.equal((await defined(host, 'the host').interrupt()).ok, true);
		await waitFor(async () => !(await chat()).prompts.some((open) => open.id === card.id), 'the card closed');
		await waitFor(() => permissions().some((entry) => entry.cancelled), 'claude cancelled its request');
		await nextAnswer();
		assert.equal((await answer({ promptId: card.id, decision: 'allow' })).status, 409);
	});
});
