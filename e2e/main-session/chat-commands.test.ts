// GET /api/chat/commands through a real dashboard: the repo's skills (reached through the .claude/skills link), the user's commands and an
// enabled plugin's, from a throwaway CLAUDE_CONFIG_DIR, plus the built-in list. The scanner's hostile cases are unit tested in
// apps/server/test/main-session/slash-commands.test.ts.
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, test } from 'bun:test';
import { createPlan } from '@agent-planner/core/storage/plans.ts';
import { freePort } from '@agent-planner/test-support/free-port.ts';
import { jsonBody } from '@agent-planner/test-support/json.ts';
import { waitForServer } from '@agent-planner/test-support/wait-for-server.ts';
import type { ChatSlashCommandsPayload } from '../../apps/server/src/types.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-chat-commands-'));
const servers: ChildProcess[] = [];
afterAll(() => {
	for (const server of servers) server.kill();
	rmSync(tmp, { recursive: true, force: true });
});

const base = path.join(tmp, 'data');
const repo = path.join(tmp, 'repo');
const claude = path.join(tmp, 'claude');
let origin = '';
let chatOffOrigin = '';

const write = (file: string, text: string) => {
	mkdirSync(path.dirname(file), { recursive: true });
	writeFileSync(file, text);
};

async function start(extraEnv: Record<string, string>): Promise<string> {
	const port = await freePort();
	servers.push(
		spawn(process.execPath, [path.join(dashboardDir, 'apps', 'server', 'server.ts')], {
			env: { ...process.env, DASHBOARD_PORT: String(port), DASHBOARD_NO_POLL: '1', DASHBOARD_PLANS_BASE: base, DASHBOARD_HOOK_STATE_DIR: path.join(base, '.runtime'), CLAUDE_CONFIG_DIR: claude, AGENT_PLANNER_PROJECT: repo, ...extraEnv },
			stdio: 'ignore',
		}),
	);
	const url = `http://127.0.0.1:${port}`;
	await waitForServer(url);
	return url;
}

beforeAll(async () => {
	createPlan(base, { id: 'alpha', title: 'Alpha' });
	write(path.join(repo, 'skills', 'repo-skill', 'SKILL.md'), '---\nname: repo-skill\ndescription: From the repo\n---\n');
	mkdirSync(path.join(repo, '.claude'), { recursive: true });
	symlinkSync('../skills', path.join(repo, '.claude', 'skills'));
	write(path.join(claude, 'commands', 'mine.md'), '---\ndescription: User command\nargument-hint: <what>\n---\n');
	const pluginDir = path.join(claude, 'plugins', 'cache', 'tools');
	write(path.join(pluginDir, 'commands', 'go.md'), '---\ndescription: Plugin command\n---\n');
	write(path.join(claude, 'plugins', 'installed_plugins.json'), JSON.stringify({ version: 2, plugins: { 'tools@market': [{ scope: 'user', installPath: pluginDir, version: '1' }], 'off@market': [{ scope: 'user', installPath: pluginDir, version: '1' }] } }));
	write(path.join(claude, 'settings.json'), JSON.stringify({ enabledPlugins: { 'tools@market': true } }));
	origin = await start({});
	chatOffOrigin = await start({ DASHBOARD_CHAT: 'off' });
}, 30_000);

const get = (query: string, init?: RequestInit, from = origin) => fetch(`${from}/api/chat/commands?${query}`, init);

describe('GET /api/chat/commands', () => {
	test('lists the built-in list, the repo skills through the link, the user commands and the enabled plugin, each with its kind', async () => {
		const body = await jsonBody<ChatSlashCommandsPayload>(await get('plan=alpha'));
		const byName = Object.fromEntries(body.commands.map((command) => [command.name, command]));
		assert.equal(byName.clear?.kind, 'session');
		assert.equal(byName.model?.kind, 'menu');
		assert.equal(byName.compact?.kind, 'runs');
		assert.deepEqual([byName['repo-skill']?.source, byName['repo-skill']?.description], ['repo', 'From the repo']);
		assert.deepEqual([byName.mine?.source, byName.mine?.argumentHint], ['user', '<what>']);
		assert.deepEqual([byName['tools:go']?.source, byName['tools:go']?.plugin], ['plugin', 'tools']);
		assert.equal(body.truncated, false);
	});

	test('refusals: unknown page, foreign origin, a write, chat off', async () => {
		assert.equal((await get('plan=ghost')).status, 404);
		assert.equal((await get('project=ghost')).status, 404);
		assert.equal((await get('')).status, 404);
		assert.equal((await get('plan=alpha', { headers: { origin: 'http://evil.example' } })).status, 403);
		assert.equal((await fetch(`${origin}/api/chat/commands?plan=alpha`, { method: 'POST', headers: { origin, 'x-dashboard': '1', 'content-type': 'application/json' }, body: '{}' })).status, 405);
		assert.equal((await get('plan=alpha', undefined, chatOffOrigin)).status, 404);
	});
});
