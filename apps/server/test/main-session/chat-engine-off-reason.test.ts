// The engine-off reply names which of the three is off and who fixes it: the add-on (addons.ts), chat (daemon.ts set chat on), headless (daemon.ts set headless on).
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, test } from 'bun:test';
import { overrideAddonForTests } from '@agent-planner/core/domain/addons.ts';
import { createDashboardContext } from '../../src/context.ts';
import { chatEngineOff, chatEngineOn } from '../../src/switches.ts';
import { handleAskMain, handleChatStart } from '../../src/addons/installed.ts';

const folders: string[] = [];
const saved = { headless: process.env.DASHBOARD_HEADLESS, chat: process.env.DASHBOARD_CHAT };
const restore = (name: string, value: string | undefined) => (value === undefined ? delete process.env[name] : (process.env[name] = value));
beforeEach(() => {
	process.env.DASHBOARD_HEADLESS = 'on';
	delete process.env.DASHBOARD_CHAT;
});
afterEach(() => overrideAddonForTests('chat-engine', null));
afterAll(() => {
	restore('DASHBOARD_HEADLESS', saved.headless);
	restore('DASHBOARD_CHAT', saved.chat);
	for (const folder of folders) rmSync(folder, { recursive: true, force: true });
});

const ADDON = 'the chat engine is off: the chat-engine add-on is off (the user turns it on: addons.ts on chat-engine)';
const CHAT = 'the chat engine is off: chat is off (the user turns it on: daemon.ts set chat on)';
const HEADLESS = 'the chat engine is off: headless is off (the user turns it on: daemon.ts set headless on)';

function dashboard() {
	const repoRoot = mkdtempSync(path.join(os.tmpdir(), 'chat-engine-reason-'));
	folders.push(repoRoot);
	const dataDir = path.join(repoRoot, '.agents', 'dashboard');
	return createDashboardContext({ name: 'reason', dataDir, stateDir: path.join(dataDir, '.runtime'), repoRoot }, { switchesFromEnv: true });
}

const CAUSES: [string, () => void, string][] = [
	['the add-on', () => overrideAddonForTests('chat-engine', false), ADDON],
	['chat', () => (process.env.DASHBOARD_CHAT = 'off'), CHAT],
	['headless', () => delete process.env.DASHBOARD_HEADLESS, HEADLESS],
];

test('chatEngineOff is null when the engine is on and names the cause when it is off', () => {
	const ctx = dashboard();
	assert.equal(chatEngineOff(ctx), null);
	for (const [name, turnOff, reason] of CAUSES) {
		turnOff();
		assert.equal(chatEngineOff(ctx), reason, name);
		assert.equal(chatEngineOn(ctx), false, name);
		overrideAddonForTests('chat-engine', null);
		process.env.DASHBOARD_HEADLESS = 'on';
		delete process.env.DASHBOARD_CHAT;
	}
});

test('the 404 of an engine route carries that reason', async () => {
	const ctx = dashboard();
	const handlers = { '/ask-main': handleAskMain, '/start': handleChatStart };
	const server = createServer((req, res) => {
		const handler = handlers[new URL(req.url ?? '', 'http://x').pathname as keyof typeof handlers];
		handler(ctx, req, res).catch(() => res.destroy());
	});
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	const headers = { origin, 'x-dashboard': '1', 'content-type': 'application/json' };
	for (const [name, turnOff, reason] of CAUSES) {
		turnOff();
		for (const route of Object.keys(handlers)) {
			const reply = await fetch(`${origin}${route}`, { method: 'POST', headers, body: JSON.stringify({ project: 'apd', plan: 'alpha', action: 'status' }) });
			assert.deepEqual([reply.status, ((await reply.json()) as { error: string }).error], [404, reason], `${name} ${route}`);
		}
		overrideAddonForTests('chat-engine', null);
		process.env.DASHBOARD_HEADLESS = 'on';
		delete process.env.DASHBOARD_CHAT;
	}
	server.close();
});
