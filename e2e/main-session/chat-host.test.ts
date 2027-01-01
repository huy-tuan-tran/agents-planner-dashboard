// The chat host's startup checks that need no Agent SDK, so they pass whether the optional SDK is installed or not: the engine off without
// DASHBOARD_HEADLESS=on, an unknown plan, a sub plan, and a second start of a plan whose host already listens. Each is refused with its reason
// before `claude` starts, and nothing is registered. Everything that drives the SDK is in chat-host.chat-engine.ts (`bun run test:chat-engine`).
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, test } from 'bun:test';
import { readRegistry } from '@agent-planner/core/storage/sessions.ts';
import { startChatHost } from '../../apps/server/src/addons/chat-engine/chat-host/client.ts';
import { chatHostPaths, readChatHostRecord } from '../../apps/server/src/addons/chat-engine/chat-host/protocol.ts';
import { failed } from '@agent-planner/test-support/values.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(path.join(tmpdir(), 'chat-host-checks-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

function world(name: string): { state: string; config: string; env: NodeJS.ProcessEnv } {
	const dir = mkdtempSync(path.join(tmp, `${name}-`));
	const data = path.join(dir, 'data');
	for (const [plan, meta] of [['alpha', { title: 'Alpha', status: 'active' }], ['sub', { title: 'Sub', status: 'active', kind: 'subplan', parent: 'alpha', parentTask: '1' }]] as const) {
		mkdirSync(path.join(data, 'plans', plan), { recursive: true });
		writeFileSync(path.join(data, 'plans', plan, 'state.json'), '{"meta":{},"tasks":[],"findings":[],"log":[]}\n');
		writeFileSync(path.join(data, 'plans', plan, 'plan-meta.json'), JSON.stringify(meta));
	}
	const state = path.join(dir, 'rt');
	const config = path.join(dir, 'claude');
	mkdirSync(state, { recursive: true });
	mkdirSync(config, { recursive: true });
	const env = { ...process.env, AGENT_PLANNER_DATA: data, DASHBOARD_HOOK_STATE_DIR: state, AGENT_PLANNER_PROJECT: dir, CLAUDE_CONFIG_DIR: config, CLAUDE_PROJECTS_DIR: path.join(config, 'projects'), DASHBOARD_CLAUDE_BIN: path.join(dashboardDir, 'packages', 'test-support', 'fake-claude-cli.mjs'), DASHBOARD_HEADLESS: 'on' };
	return { state, config, env };
}

const start = (w: ReturnType<typeof world>, plan: string, env: NodeJS.ProcessEnv = w.env) => startChatHost({ stateDir: w.state, owner: { kind: 'plan', id: plan }, sessionId: crypto.randomUUID(), mode: 'new', env, readyMs: 15000 });

describe('startup checks without the SDK', () => {
	test('the engine is off without DASHBOARD_HEADLESS=on, and the reason says how to turn it on', async () => {
		const w = world('switch');
		assert.equal(failed(await start(w, 'alpha', { ...w.env, DASHBOARD_HEADLESS: 'off' })).error, 'the chat engine is off: set DASHBOARD_HEADLESS=on to turn it on');
		assert.equal(readChatHostRecord(w.state, { kind: 'plan', id: 'alpha' })?.state, 'stopped');
		assert.deepEqual(readRegistry(w.state).plans, {});
		assert.ok(!existsSync(path.join(w.config, 'fake-claude.log')), 'claude never ran, not even for its version');
	});

	test('an unknown plan and a sub plan are refused before anything else is checked', async () => {
		const w = world('plans');
		assert.equal(failed(await start(w, 'nope')).error, 'there is no plan "nope"');
		assert.equal(failed(await start(w, 'sub')).error, '"sub" is a sub plan: it uses its root plan\'s chat session');
		assert.deepEqual(readRegistry(w.state).plans, {});
		assert.ok(!existsSync(path.join(w.config, 'fake-claude.log')));
	});

	test('a plan whose host already listens is refused without starting a second one', async () => {
		const w = world('busy');
		const { dir, socket } = chatHostPaths(w.state, 'plan:alpha');
		mkdirSync(dir, { recursive: true });
		const listening = net.createServer();
		await new Promise<void>((resolve) => listening.listen(socket, () => resolve()));
		assert.equal(failed(await start(w, 'alpha')).error, 'a chat session already runs for this plan');
		assert.equal(readChatHostRecord(w.state, { kind: 'plan', id: 'alpha' }), null, 'no host was spawned to write one');
		listening.close();
	});
});
