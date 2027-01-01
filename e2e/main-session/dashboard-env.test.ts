// What the server starts for a dashboard runs in that dashboard's folders (plan j-one-port, j-6): one server serves dashboards a and b while
// its own environment names a's data folder (as when a's SessionStart hook started it). Starting b's main session runs session.ts against b's
// folder with b's own switches, a chat host started for b keeps its record in b's .runtime/, and b's library page reads b's library/.
// The server runs in this process (createDashboardServer, as server.ts builds it); session.ts, the chat host and context.ts run as processes.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, test } from 'bun:test';
import { writeSetting } from '@agent-planner/core/integrations/daemon.ts';
import { planPaths } from '@agent-planner/core/storage/plans.ts';
import { readRegistry } from '@agent-planner/core/storage/sessions.ts';
import { waitFor } from '@agent-planner/test-support/eventually.ts';
import { freePort } from '@agent-planner/test-support/free-port.ts';
import { jsonBody, parseJson } from '@agent-planner/test-support/json.ts';
import type { ErrorReply, FakeTmuxSessions } from '@agent-planner/test-support/payloads.ts';
import { afterGap } from '@agent-planner/test-support/timing.ts';
import { defined } from '@agent-planner/test-support/values.ts';
import type { DashboardContext } from '../../apps/server/src/context.ts';
import type { LibraryListResponse, LibrarySearchResponse } from '../../apps/server/src/addons/library/routes.ts';

const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(path.join(os.tmpdir(), 'dashboard-env-'));
const tmuxDir = path.join(tmp, 'tmux');
mkdirSync(tmuxDir);

/** A dashboard named `name` with plan alpha, in a repo folder of its own. */
function folders(name: string): { name: string; dataDir: string; stateDir: string; repoRoot: string } {
	const repoRoot = path.join(tmp, name);
	const dataDir = path.join(repoRoot, '.agents', 'dashboard');
	const paths = planPaths(dataDir, 'alpha');
	mkdirSync(paths.root, { recursive: true });
	writeFileSync(path.join(paths.stateDir, 'state.json'), JSON.stringify({ meta: {}, tasks: [], findings: [], log: [] }));
	return { name, dataDir, stateDir: path.join(dataDir, '.runtime'), repoRoot };
}
const aFolders = folders('a');
const bFolders = folders('b');

// This process stands for a server a's hook started: a's folders in its environment, switches b must not get, and the Orca, herdr and tmux
// identity of the terminal a's session runs in (no session the server starts may inherit it).
const port = await freePort();
const claudeConfig = path.join(tmp, 'claude-config');
mkdirSync(path.join(claudeConfig, 'sessions'), { recursive: true });
Object.assign(process.env, {
	ORCA_TERMINAL_HANDLE: 'term_b8b4a7d6',
	ORCA_AGENT_PANE: '9807cd0e:a2b4dc63',
	ORCA_AGENT_LAUNCH: '1',
	ORCA_AGENT_HOOK_TOKEN: 'hook-token',
	HERDR_ENV: '1',
	HERDR_PANE_ID: 'w1:p2',
	TMUX: '/tmp/tmux-501/default,1,0',
	TMUX_PANE: '%9',
	CLAUDE_CONFIG_DIR: claudeConfig,
	DASHBOARD_PORT: String(port),
	AGENT_PLANNER_DATA: aFolders.dataDir,
	DASHBOARD_PLANS_BASE: aFolders.dataDir,
	DASHBOARD_HOOK_STATE_DIR: aFolders.stateDir,
	AGENT_PLANNER_PROJECT: aFolders.repoRoot,
	DASHBOARD_CLAUDE_BIN: '/starter/claude',
	DASHBOARD_TMUX_BIN: path.join(repo, 'packages', 'test-support', 'fake-tmux.ts'),
	FAKE_TMUX_DIR: tmuxDir,
	FAKE_LOG: path.join(tmp, 'tmux.log'),
	DASHBOARD_EMBEDDER: 'off',
});
const { createDashboardContext } = await import('../../apps/server/src/context.ts');
const { createDashboardServer } = await import('../../apps/server/src/http-server.ts');
const { createRegistry } = await import('../../apps/server/src/registry.ts');
const { chatHostsOf } = await import('../../apps/server/src/routes/terminal.ts');

const origin = `http://127.0.0.1:${port}`;
const registry = createRegistry();
let server: Server;
let a: DashboardContext;
let b: DashboardContext;

beforeAll(async () => {
	writeSetting(bFolders.stateDir, 'claude-bin', '/opt/b/claude');
	a = registry.add(createDashboardContext(aFolders), { watchRoot: null, pollGit: false });
	b = registry.add(createDashboardContext(bFolders), { watchRoot: null, pollGit: false });
	server = createDashboardServer(registry, 'machine').server;
	await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
	await waitFor(async () => (await fetch(`${origin}/d/b/api/state?plan=alpha`)).status === 200, "b's plan alpha");
});

afterAll(async () => {
	server.closeAllConnections();
	await new Promise((resolve) => server.close(resolve));
	registry.disposeAll();
	rmSync(tmp, { recursive: true, force: true });
});

const post = (pathname: string, body: unknown) => fetch(`${origin}${pathname}`, { method: 'POST', headers: { origin, 'x-dashboard': '1', 'content-type': 'application/json' }, body: JSON.stringify(body) });

describe("processes started for dashboard b run in b's folders", () => {
	test("POST /d/b/api/session/start runs session.ts against b's folder with b's claude-bin switch", async () => {
		const started = await post('/d/b/api/session/start', { plan: 'alpha' });
		assert.equal(started.status, 200, await started.clone().text());
		const sessions = parseJson<FakeTmuxSessions>(readFileSync(path.join(tmuxDir, 'sessions.json'), 'utf8'));
		const command = defined(sessions['dashboard-alpha'], 'the dashboard tmux session').command;
		assert.equal(command[0], '/opt/b/claude', "b's own switch, not the starter's DASHBOARD_CLAUDE_BIN");
		assert.equal(readRegistry(b.stateDir).plans.alpha?.sessionId, command[2], "registered in b's .runtime/");
		assert.equal(readRegistry(a.stateDir).plans.alpha, undefined, "a's registry is untouched");
		assert.deepEqual(sessions['dashboard-alpha']?.env, {}, "no Orca, herdr or tmux variable of a's terminal reaches b's session");
	});

	test('Resume is refused while a process still holds the session id, with where it runs, and starts nothing', async () => {
		const sessionId = defined(readRegistry(b.stateDir).plans.alpha?.sessionId, "b's registered session");
		await afterGap(3000);
		assert.equal((await post('/d/b/api/session/stop', { plan: 'alpha' })).status, 200);
		const holder = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)', '--', '--resume', sessionId], { stdio: 'ignore' });
		try {
			const pid = defined(holder.pid, 'the stand-in claude');
			writeFileSync(path.join(claudeConfig, 'sessions', `${pid}.json`), JSON.stringify({ pid, sessionId, entrypoint: 'cli', cwd: bFolders.repoRoot }));
			await waitFor(() => spawnSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8' }).stdout.includes(sessionId), 'the stand-in claude has started');
			await afterGap(3000);
			const refused = await post('/d/b/api/session/start', { plan: 'alpha', resume: true });
			assert.equal(refused.status, 409);
			assert.match(defined((await jsonBody<ErrorReply>(refused)).error, 'the refusal'), new RegExp(`a process still holds the session id ${sessionId} \\(pid ${pid}`));
			const sessions = parseJson<FakeTmuxSessions>(readFileSync(path.join(tmuxDir, 'sessions.json'), 'utf8'));
			assert.equal('dashboard-alpha' in sessions, false, 'nothing started');
		} finally {
			holder.kill();
		}
	});

	test("a chat host started for b keeps its record in b's .runtime/, none in a's", async () => {
		const owner = { kind: 'plan', id: 'alpha' } as const;
		await chatHostsOf(b).start({ owner, sessionId: crypto.randomUUID(), mode: 'new', readyMs: 10000 });
		await waitFor(() => existsSync(path.join(b.stateDir, 'chat-hosts')), "b's chat-hosts folder");
		assert.equal(existsSync(path.join(a.stateDir, 'chat-hosts')), false, "nothing of b's host reached a's .runtime/");
	});

	test("b's library page and search read b's library/, a's has none", async () => {
		const saved = spawnSync(process.execPath, [path.join(repo, 'apps', 'cli', 'context.ts'), 'note', 'Invoices are sent on the first workday of the month.', '--title', 'Invoice day', '--summary', 'When invoices go out', '--trace', 'new'], {
			encoding: 'utf8',
			env: { ...process.env, AGENT_PLANNER_DATA: b.dataDir, DASHBOARD_PLANS_BASE: b.dataDir, DASHBOARD_HOOK_STATE_DIR: b.stateDir, CLAUDE_CODE_SESSION_ID: 'dashboard-env-session', DASHBOARD_LIBRARY_WORKER: 'off', HOME: tmp },
		});
		assert.equal(saved.status, 0, saved.stderr);
		const listOfB = await jsonBody<LibraryListResponse>(await fetch(`${origin}/d/b/api/library`));
		assert.ok(listOfB.library && listOfB.items.some((item) => item.title === 'Invoice day'));
		const found = await jsonBody<LibrarySearchResponse>(await fetch(`${origin}/d/b/api/library/search?q=invoices`));
		assert.ok(found.library && found.results.some((hit) => hit.title === 'Invoice day'), JSON.stringify(found));
		assert.deepEqual(await jsonBody<LibraryListResponse>(await fetch(`${origin}/d/a/api/library`)), { library: false, notice: 'No library yet: an agent runs context.ts setup' });
	});
});
