// A chat host started before projects existed, through the real entry points: it listens on chat-hosts/<plan>.sock (a bare plan id) and still
// runs the old code, whose registry writes keep only `plans` and `workers`. While it runs, a project's main session cannot be registered
// (`remind.ts --register-main --project`), nor started in tmux (`session.ts --project start`) or in chat (POST /api/chat/start), each refusal
// naming the plan to stop first; once its old writer has parked it and its socket is gone, the project registers and keeps its entry.
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { registeringAs } from '@agent-planner/test-support/register-env.ts';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, test } from 'bun:test';
import { createPlan } from '@agent-planner/core/storage/plans.ts';
import { createProject } from '@agent-planner/core/storage/projects.ts';
import { readRegistry } from '@agent-planner/core/storage/sessions.ts';
import { freePort } from '@agent-planner/test-support/free-port.ts';
import { jsonBody, parseJson } from '@agent-planner/test-support/json.ts';
import type { ErrorReply } from '@agent-planner/test-support/payloads.ts';
import { writeTestRegistry } from '@agent-planner/test-support/registry.ts';
import { waitForServer } from '@agent-planner/test-support/wait-for-server.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-legacy-chat-host-'));
const cleanups: (() => void)[] = [];
afterAll(() => {
	for (const cleanup of cleanups) cleanup();
	rmSync(tmp, { recursive: true, force: true });
});

const LEGACY_SESSION = '66666666-aaaa-bbbb-cccc-000000000006';
const PROJECT_SESSION = '22222222-aaaa-bbbb-cccc-000000000002';
const CALLER = { session: 'sess-1', trace: 'tr_abcdefgh1' };
const REFUSAL = /plan "alpha" has a chat session started before projects existed: its host would drop every project's main session from the registry\. Stop that chat session first/;

describe('a chat host from before projects', () => {
	test('blocks every way of registering a project\'s main session until it stops; then the project registers and keeps its entry', async () => {
		const base = mkdtempSync(path.join(tmp, 'base-'));
		createPlan(base, { id: 'alpha', title: 'Alpha' });
		createProject(base, { id: 'apd', title: 'Agent planner', ...CALLER });
		const state = path.join(base, '.runtime');
		const hostsDir = path.join(state, 'chat-hosts');
		const transcripts = path.join(base, 'transcripts', 'p1');
		const tmuxDir = path.join(base, 'tmux');
		for (const folder of [hostsDir, transcripts, tmuxDir]) mkdirSync(folder, { recursive: true });
		writeFileSync(path.join(transcripts, `${PROJECT_SESSION}.jsonl`), '{}\n');

		// The legacy host, as the old code left it: a record keyed by the bare plan id (with `plan`, no `owner`), its pid in the registry's
		// plans entry (an old registry: no `projects`), and its socket listening.
		writeFileSync(path.join(hostsDir, 'alpha.json'), JSON.stringify({ pid: process.pid, plan: 'alpha', sessionId: LEGACY_SESSION, epoch: 'e-old', mode: 'default', model: null, state: 'idle', updatedAt: new Date().toISOString() }));
		writeFileSync(path.join(state, 'sessions.json'), JSON.stringify({ plans: { alpha: { sessionId: LEGACY_SESSION, engine: 'chat', hostPid: process.pid, terminal: null, registeredAt: new Date().toISOString() } }, workers: [] }));
		const connections = new Set<net.Socket>();
		const legacyHost = net.createServer((socket) => {
			connections.add(socket);
			socket.on('close', () => connections.delete(socket));
		});
		await new Promise<void>((resolve) => legacyHost.listen(path.join(hostsDir, 'alpha.sock'), () => resolve()));
		/** The old host goes away: its socket closes, and so does every connection to it (the server's included). */
		const stopLegacyHost = () => {
			legacyHost.close();
			for (const socket of connections) socket.destroy();
		};
		cleanups.push(stopLegacyHost);
		/** What the old host's stop wrote: its entry parked, and the registry in the old shape (plans and workers only). */
		const oldParkingWrite = () => {
			const plans = readRegistry(state).plans;
			const { hostPid: _gone, ...parked } = plans.alpha ?? { sessionId: LEGACY_SESSION, terminal: null };
			writeFileSync(path.join(state, 'sessions.json'), JSON.stringify({ plans: { ...plans, alpha: parked }, workers: [] }));
		};

		const env = { ...process.env, DASHBOARD_PLANS_BASE: base, DASHBOARD_HOOK_STATE_DIR: state, CLAUDE_PROJECTS_DIR: path.dirname(transcripts), CLAUDE_CODE_SESSION_ID: '', DASHBOARD_TMUX_BIN: path.join(dashboardDir, 'packages', 'test-support', 'fake-tmux.ts'), DASHBOARD_CLAUDE_BIN: 'claude-x', DASHBOARD_REPO_ROOT: base, FAKE_TMUX_DIR: tmuxDir };
		const run = (script: string, ...args: string[]) => spawnSync(process.execPath, [path.join(dashboardDir, script), ...args], { input: '{}', encoding: 'utf8', env: registeringAs(args, env) });

		const registered = run('apps/hooks/remind.ts', '--register-main', '--project', 'apd', PROJECT_SESSION);
		assert.equal(registered.status, 1);
		assert.match(registered.stderr, REFUSAL);
		const started = run('apps/cli/session.ts', 'start', '--project', 'apd');
		assert.equal(started.status, 1);
		assert.match(started.stderr, REFUSAL);
		assert.equal(readRegistry(state).projects.apd, undefined, 'nothing registered');

		const port = await freePort();
		const server: ChildProcess = spawn(process.execPath, [path.join(dashboardDir, 'apps', 'server', 'server.ts')], { env: { ...env, DASHBOARD_PORT: String(port), DASHBOARD_NO_POLL: '1', DASHBOARD_HEADLESS: 'on', CLAUDE_CONFIG_DIR: path.join(base, 'claude') }, stdio: 'ignore' });
		cleanups.push(() => server.kill());
		const origin = `http://127.0.0.1:${port}`;
		await waitForServer(origin);
		const chatStart = await fetch(`${origin}/api/chat/start`, { method: 'POST', headers: { origin, 'x-dashboard': '1', 'content-type': 'application/json' }, body: JSON.stringify({ project: 'apd', mode: 'new' }) });
		assert.equal(chatStart.status, 409);
		assert.match((await jsonBody<ErrorReply>(chatStart)).error ?? '', REFUSAL);
		assert.equal(readRegistry(state).projects.apd, undefined);

		// The old host stops: its writer parks it in the old shape and its socket goes. Now the project registers, and keeps its entry.
		oldParkingWrite();
		stopLegacyHost();
		const after = run('apps/hooks/remind.ts', '--register-main', '--project', 'apd', PROJECT_SESSION);
		assert.equal(after.status, 0, after.stderr);
		const registry = parseJson<{ plans: Record<string, unknown>; projects?: Record<string, { sessionId: string }> }>(readFileSync(path.join(state, 'sessions.json'), 'utf8'));
		assert.equal(registry.projects?.apd?.sessionId, PROJECT_SESSION);
		assert.ok(registry.plans.alpha, 'the parked plan session is kept');
	}, 30000);
});
