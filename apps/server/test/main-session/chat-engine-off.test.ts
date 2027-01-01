// The chat-engine add-on off (specs/addons/chat-engine.md): every engine and ask route is skipped by the route table (the router's plain 404 by any
// method), the engine reads as unavailable and no chat host starts even with DASHBOARD_HEADLESS=on, while the routes of the terminal Main session
// (send, key, screen, the pick-up nudge, the page's chat read) stay core. The Brainstorm session's own policy is ask-policy.test.ts and is not touched.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, test } from 'bun:test';
import { writeSetting } from '@agent-planner/core/integrations/daemon.ts';
import { overrideAddonForTests } from '@agent-planner/core/domain/addons.ts';
import { createDashboardContext } from '../../src/context.ts';
import { DASHBOARD_ROUTES, offAddonRouteAt, readRouteFor, writeRouteFor } from '../../src/route-table.ts';
import { chatEngineOn } from '../../src/switches.ts';
import { engineAvailability, handleChatKey, refreshEngineAvailability } from '../../src/routes/terminal.ts';
import { handleChatAttach, handleChatControl, handleChatPrompt, handleChatStart } from '../../src/addons/installed.ts';

const ENGINE_POSTS = ['/api/chat/prompt', '/api/chat/start', '/api/chat/control', '/api/chat/attach?plan=alpha', '/api/chat/clear', '/api/chat/resume-conversation', '/api/ask/start', '/api/ask/answer', '/api/ask/main', '/api/ask/chat', '/api/ask/save', '/api/ask/control'];
const ENGINE_READS = ['/api/ask?project=apd', '/api/chat/conversations?plan=alpha'];
const TERMINAL_POSTS = ['/api/chat/send', '/api/chat/key', '/api/pickup/nudge', '/api/comments/direct', '/api/session/start', '/api/session/stop'];
const TERMINAL_READS = ['/api/chat?plan=alpha', '/api/chat/screen?plan=alpha', '/api/chat/commands?plan=alpha', '/api/chat-agent?plan=alpha&tool=t1'];
const read = (pathname: string) => readRouteFor(DASHBOARD_ROUTES, new URL(pathname, 'http://127.0.0.1:4173'));

const folders: string[] = [];
const headless = process.env.DASHBOARD_HEADLESS;
beforeAll(() => {
	process.env.DASHBOARD_HEADLESS = 'on';
});
afterAll(() => {
	if (headless === undefined) delete process.env.DASHBOARD_HEADLESS;
	else process.env.DASHBOARD_HEADLESS = headless;
	for (const folder of folders) rmSync(folder, { recursive: true, force: true });
});
afterEach(() => overrideAddonForTests('chat-engine', null));

test('with the chat engine on, its routes are served and owned by it', () => {
	for (const target of ENGINE_POSTS) {
		assert.equal(writeRouteFor(DASHBOARD_ROUTES, target)?.owner, 'chat-engine', target);
		assert.equal(offAddonRouteAt(DASHBOARD_ROUTES, target), false, target);
	}
	for (const target of ENGINE_READS) assert.equal(read(target)?.entry.owner, 'chat-engine', target);
});

test("with it off, every engine and ask route is skipped and named as an off add-on's (the plain 404), the terminal Main session's are not", () => {
	overrideAddonForTests('chat-engine', false);
	for (const target of ENGINE_POSTS) {
		assert.equal(writeRouteFor(DASHBOARD_ROUTES, target), undefined, target);
		assert.equal(offAddonRouteAt(DASHBOARD_ROUTES, target), true, target);
	}
	for (const target of ENGINE_READS) {
		assert.equal(read(target), undefined, target);
		assert.equal(offAddonRouteAt(DASHBOARD_ROUTES, target), true, target);
	}
	for (const target of TERMINAL_POSTS) {
		assert.equal(writeRouteFor(DASHBOARD_ROUTES, target)?.owner, 'core', target);
		assert.equal(offAddonRouteAt(DASHBOARD_ROUTES, target), false, target);
	}
	for (const target of TERMINAL_READS) assert.equal(read(target)?.entry.owner, 'core', target);
});

function dashboard() {
	const repoRoot = mkdtempSync(path.join(os.tmpdir(), 'chat-engine-off-'));
	folders.push(repoRoot);
	const dataDir = path.join(repoRoot, '.agents', 'dashboard');
	return createDashboardContext({ name: 'off', dataDir, stateDir: path.join(dataDir, '.runtime'), repoRoot }, { switchesFromEnv: true });
}

test('with it off the engine is unavailable even with DASHBOARD_HEADLESS=on: nothing can start a chat host', async () => {
	const ctx = dashboard();
	assert.equal(chatEngineOn(ctx), true, 'on, with headless on');
	overrideAddonForTests('chat-engine', false);
	assert.equal(chatEngineOn(ctx), false);
	await refreshEngineAvailability(ctx);
	assert.deepEqual({ ...engineAvailability(ctx), checkedAt: 0 }, { available: false, reason: 'the chat engine add-on is off', checkedAt: 0 });
	assert.equal(ctx.chat.hosts, null, 'no host pool was made');
});

test('a handler reached by a direct call while it is off still refuses with 404 and starts nothing, and the terminal key route is not an engine route', async () => {
	const ctx = dashboard();
	overrideAddonForTests('chat-engine', false);
	const handlers: Record<string, typeof handleChatStart> = { '/prompt': handleChatPrompt, '/start': handleChatStart, '/control': handleChatControl, '/key': handleChatKey };
	const server = createServer((req, res) => {
		const url = new URL(req.url ?? '', 'http://x');
		if (url.pathname === '/attach') return void handleChatAttach(ctx, req, res, url).catch(() => res.destroy());
		const handler = handlers[url.pathname];
		if (handler) handler(ctx, req, res).catch(() => res.destroy());
		else res.writeHead(404).end();
	});
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	const headers = { origin, 'x-dashboard': '1', 'content-type': 'application/json' };
	for (const route of ['/prompt', '/start', '/control']) {
		const reply = await fetch(`${origin}${route}`, { method: 'POST', headers, body: JSON.stringify({ plan: 'alpha', mode: 'new' }) });
		assert.equal(reply.status, 404, route);
	}
	const attach = await fetch(`${origin}/attach?plan=alpha`, { method: 'POST', headers: { origin, 'x-dashboard': '1', 'content-type': 'image/png' }, body: new Uint8Array([137, 80, 78, 71]) });
	assert.equal(attach.status, 404, '/attach');
	const key = await fetch(`${origin}/key`, { method: 'POST', headers, body: JSON.stringify({ plan: 'nope', key: 'enter' }) });
	assert.notEqual(key.status, 404, 'the terminal key route is not an engine route');
	assert.equal(ctx.chat.hosts, null, 'no host pool was made');
	server.close();
});

test('on the machine server the engine follows daemon-settings.json and the SDK on disk within the refresh, never a read per call', () => {
	const repoRoot = mkdtempSync(path.join(os.tmpdir(), 'chat-engine-flip-'));
	folders.push(repoRoot);
	const dataDir = path.join(repoRoot, '.agents', 'dashboard');
	const ctx = createDashboardContext({ name: 'flip', dataDir, stateDir: path.join(dataDir, '.runtime'), repoRoot });
	const home = path.join(repoRoot, 'home');
	mkdirSync(path.join(home, 'apps', 'server'), { recursive: true });
	writeFileSync(path.join(home, 'apps', 'server', 'package.json'), JSON.stringify({ chatEngineDependencies: { '@anthropic-ai/claude-agent-sdk': '0.3.328' } }));
	delete process.env.DASHBOARD_HEADLESS;
	const at = (ms: number) => engineAvailability(ctx, 10_000 + ms, home);
	assert.equal(at(0).available, false, 'no setting');
	writeSetting(ctx.stateDir, 'headless', 'on');
	assert.equal(at(500).available, false, 'inside the refresh the held answer stands');
	assert.match(at(1500).reason ?? '', /the Agent SDK 0\.3\.328 is not installed: run bun \S+daemon\.ts up$/, 'setting on, SDK missing: the command needs no variable');
	const sdkDir = path.join(home, 'apps', 'server', 'node_modules', '@anthropic-ai', 'claude-agent-sdk');
	mkdirSync(sdkDir, { recursive: true });
	writeFileSync(path.join(sdkDir, 'package.json'), JSON.stringify({ version: '0.3.328' }));
	assert.equal(at(3000).available, true, 'the SDK appeared');
	writeSetting(ctx.stateDir, 'headless', 'off');
	assert.equal(at(3500).available, true, 'inside the refresh');
	assert.equal(at(5000).available, false, 'off again');
	writeSetting(ctx.stateDir, 'headless', 'on');
	assert.equal(at(7000).available, true, 'on again');
	writeFileSync(path.join(ctx.stateDir, 'daemon-settings.json'), '{ not json');
	assert.equal(at(9000).available, false, 'an unreadable settings file is off');
});
