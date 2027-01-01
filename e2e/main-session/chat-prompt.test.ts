// POST /api/chat/prompt without a chat session, so no Agent SDK is needed: the route is off unless DASHBOARD_HEADLESS=on, checks its body
// before anything else (the card id, the decision, the answers' shape, the feedback's length), and answers 409 when no chat session runs.
// GET /api/chat always carries the open cards (none here). The answer round trip against a running host is in chat-prompt.chat-engine.ts.
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, test } from 'bun:test';
import { freePort } from '@agent-planner/test-support/free-port.ts';
import { jsonBody } from '@agent-planner/test-support/json.ts';
import { waitForServer } from '@agent-planner/test-support/wait-for-server.ts';
import type { ErrorReply } from '@agent-planner/test-support/payloads.ts';
import type { ChatReply } from '../../apps/server/src/types.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(path.join(tmpdir(), 'chat-prompt-'));
const servers: ChildProcess[] = [];
afterAll(() => {
	for (const server of servers) server.kill();
	rmSync(tmp, { recursive: true, force: true });
});

const PROMPT_ID = 'a'.repeat(32);

async function serve(name: string, env: Record<string, string>): Promise<string> {
	const dir = path.join(tmp, name);
	const plan = path.join(dir, 'data', 'plans', 'alpha');
	mkdirSync(plan, { recursive: true });
	writeFileSync(path.join(plan, 'state.json'), '{"meta":{},"tasks":[],"findings":[],"log":[]}\n');
	writeFileSync(path.join(plan, 'plan-meta.json'), '{"title":"Alpha","status":"active"}\n');
	const port = await freePort();
	const server = spawn(process.execPath, [path.join(dashboardDir, 'apps', 'server', 'server.ts')], {
		env: { ...process.env, DASHBOARD_PORT: String(port), DASHBOARD_NO_POLL: '1', DASHBOARD_PLANS_BASE: path.join(dir, 'data'), DASHBOARD_HOOK_STATE_DIR: path.join(dir, 'rt'), DASHBOARD_DB_PATH: path.join(dir, 't.db'), CLAUDE_CONFIG_DIR: path.join(dir, 'claude'), CLAUDE_PROJECTS_DIR: path.join(dir, 'claude', 'projects'), ...env },
		stdio: 'ignore',
	});
	servers.push(server);
	const origin = `http://127.0.0.1:${port}`;
	await waitForServer(origin);
	return origin;
}

const post = (origin: string, body: unknown) => fetch(`${origin}/api/chat/prompt`, { method: 'POST', headers: { origin, 'x-dashboard': '1', 'content-type': 'application/json' }, body: JSON.stringify(body) });
async function refusal(origin: string, body: unknown): Promise<[number, string | undefined]> {
	const res = await post(origin, body);
	return [res.status, (await jsonBody<ErrorReply>(res)).error];
}

describe('POST /api/chat/prompt without a chat session', () => {
	test('off unless DASHBOARD_HEADLESS=on, and off with DASHBOARD_CHAT=off', async () => {
		const off = await serve('off', {});
		assert.deepEqual(await refusal(off, { plan: 'alpha', promptId: PROMPT_ID, decision: 'allow' }), [404, 'the chat engine is off: headless is off (the user turns it on: daemon.ts set headless on)']);
		const chatOff = await serve('chat-off', { DASHBOARD_HEADLESS: 'on', DASHBOARD_CHAT: 'off' });
		assert.deepEqual(await refusal(chatOff, { plan: 'alpha', promptId: PROMPT_ID, decision: 'allow' }), [404, 'the chat engine is off: chat is off (the user turns it on: daemon.ts set chat on)']);
	});

	test('the body is checked first: plan, card id, decision, answers and feedback; then no running session is a 409', async () => {
		const origin = await serve('on', { DASHBOARD_HEADLESS: 'on' });
		assert.deepEqual(await refusal(origin, { plan: 'nope', promptId: PROMPT_ID, decision: 'allow' }), [400, 'unknown plan']);
		assert.deepEqual(await refusal(origin, { plan: 'alpha', promptId: 'abc', decision: 'allow' }), [400, 'promptId must be the id of a prompt card']);
		assert.deepEqual(await refusal(origin, { plan: 'alpha', promptId: PROMPT_ID.toUpperCase(), decision: 'allow' }), [400, 'promptId must be the id of a prompt card']);
		assert.deepEqual(await refusal(origin, { plan: 'alpha', promptId: PROMPT_ID, decision: 'bypass' }), [400, 'decision must be one of allow, allow-session, deny, answer, plan-approve']);
		assert.deepEqual(await refusal(origin, { plan: 'alpha', promptId: PROMPT_ID, decision: 'answer', answers: { Q: 'Blue' } }), [400, 'answers must map each question to its picked labels and Other text']);
		assert.deepEqual(await refusal(origin, { plan: 'alpha', promptId: PROMPT_ID, decision: 'answer', answers: ['Blue'] }), [400, 'answers must map each question to its picked labels and Other text']);
		assert.deepEqual(await refusal(origin, { plan: 'alpha', promptId: PROMPT_ID, decision: 'deny', feedback: 'x'.repeat(4001) }), [400, 'feedback must be text of at most 4000 characters']);
		assert.deepEqual(await refusal(origin, { plan: 'alpha', promptId: PROMPT_ID, decision: 'deny', feedback: 3 }), [400, 'feedback must be text of at most 4000 characters']);
		assert.deepEqual(await refusal(origin, { plan: 'alpha', promptId: PROMPT_ID, decision: 'allow', updatedInput: { command: 'rm -rf /' } }), [409, 'no chat session runs for this plan'], 'an updatedInput in the body is never read');
		const chat = await jsonBody<ChatReply>(await fetch(`${origin}/api/chat?plan=alpha`));
		assert.deepEqual(chat.prompts, []);
	});
});
