// Each project keeps its own context library on the one machine server (plan j-one-port, j-16): a note saved in project A is found under
// /d/A/ and never under /d/B/, and a session in a member repo of A (with the environment its .claude/settings.local.json gives it, as init.ts
// writes it) saves into and searches A's library. The server runs in this process (createDashboardServer); context.ts runs as a process.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, test } from 'bun:test';
import { freePort } from '@agent-planner/test-support/free-port.ts';
import { jsonBody } from '@agent-planner/test-support/json.ts';
import { settingsBlockFor } from '@agent-planner/core/integrations/repo-settings.ts';
import type { LibrarySearchResponse } from '../../apps/server/src/addons/library/routes.ts';

const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(path.join(os.tmpdir(), 'project-libraries-'));

/** A project's home repo with its data folder, and the paths a dashboard needs. */
function project(name: string): { name: string; dataDir: string; stateDir: string; repoRoot: string } {
	const repoRoot = path.join(tmp, name);
	const dataDir = path.join(repoRoot, '.agents', 'dashboard');
	mkdirSync(dataDir, { recursive: true });
	return { name, dataDir, stateDir: path.join(dataDir, '.runtime'), repoRoot };
}
const shop = project('shop');
const blog = project('blog');
const shopMember = path.join(tmp, 'shop-frontend');
mkdirSync(shopMember);

const port = await freePort();
process.env.DASHBOARD_PORT = String(port);
const { createDashboardContext } = await import('../../apps/server/src/context.ts');
const { createDashboardServer } = await import('../../apps/server/src/http-server.ts');
const { createRegistry } = await import('../../apps/server/src/registry.ts');
const origin = `http://127.0.0.1:${port}`;
const registry = createRegistry();
let server: Server;

beforeAll(async () => {
	for (const folders of [shop, blog]) registry.add(createDashboardContext(folders), { watchRoot: null, pollGit: false });
	server = createDashboardServer(registry, 'machine').server;
	await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
});

afterAll(async () => {
	server.closeAllConnections();
	await new Promise((resolve) => server.close(resolve));
	registry.disposeAll();
	rmSync(tmp, { recursive: true, force: true });
});

/** context.ts as a session in `cwd` runs it: the environment its settings give it, nothing of this test's data folder. */
function contextCli(cwd: string, env: Record<string, string>, ...args: string[]): string {
	const clean: NodeJS.ProcessEnv = { ...process.env };
	for (const name of ['AGENT_PLANNER_DATA', 'DASHBOARD_PLANS_BASE', 'DASHBOARD_DATA_DIR', 'DASHBOARD_HOOK_STATE_DIR', 'AGENT_PLANNER_PROJECT', 'DASHBOARD_REPO_ROOT']) delete clean[name];
	const result = spawnSync(process.execPath, [path.join(repo, 'apps', 'cli', 'context.ts'), ...args], { cwd, encoding: 'utf8', env: { ...clean, ...env, CLAUDE_CODE_SESSION_ID: 'project-libraries-session', DASHBOARD_EMBEDDER: 'off', DASHBOARD_LIBRARY_WORKER: 'off', HOME: tmp } });
	assert.equal(result.status, 0, `${args.join(' ')}\n${result.stderr}`);
	return result.stdout;
}
const sessionEnvOf = (dataDir: string) => settingsBlockFor({ homeDir: repo, dataDir, port: undefined }).env;
const titlesFound = async (name: string, query: string): Promise<string[]> => {
	const reply = await jsonBody<LibrarySearchResponse>(await fetch(`${origin}/d/${name}/api/library/search?q=${encodeURIComponent(query)}`));
	return reply.library ? [...new Set(reply.results.map((hit) => hit.title))] : [];
};

describe("each project's own library", () => {
	test('a note saved in one project is found under its /d/<name>/ and never under the other', async () => {
		contextCli(shop.repoRoot, sessionEnvOf(shop.dataDir), 'note', 'Refunds are approved by the shop lead within two days.', '--title', 'Refund approvals', '--summary', 'Who approves refunds', '--trace', 'new');
		contextCli(blog.repoRoot, sessionEnvOf(blog.dataDir), 'note', 'Posts are approved by the editor before they go out.', '--title', 'Post approvals', '--summary', 'Who approves posts', '--trace', 'new');
		assert.deepEqual(await titlesFound('shop', 'approved'), ['Refund approvals']);
		assert.deepEqual(await titlesFound('blog', 'approved'), ['Post approvals']);
	});

	test("a session in a member repo saves into and searches its project's library", async () => {
		contextCli(shopMember, sessionEnvOf(shop.dataDir), 'note', 'The checkout button is disabled while a payment is pending.', '--title', 'Checkout button', '--summary', 'Why checkout is disabled', '--trace', 'new');
		assert.match(contextCli(shopMember, sessionEnvOf(shop.dataDir), 'search', 'checkout pending', '--context', 'fixing the checkout page'), /Checkout button/);
		assert.deepEqual(await titlesFound('shop', 'checkout'), ['Checkout button']);
		assert.deepEqual(await titlesFound('blog', 'checkout'), []);
	});
});
