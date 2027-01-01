// A project's dashboard tmux session through the real entry points, with the fake tmux: `session.ts --project` starts it as
// dashboard-project_<id>, which plan "project-<id>" (dashboard-project-<id>) can never clash with; a session a project started under the old
// name is still found and stopped while the project registered it last, and is never stopped or typed into for plan "project-<id>"; once that
// plan takes the old name over, the server no longer types the project's messages into it.
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, test } from 'bun:test';
import { createPlan } from '@agent-planner/core/storage/plans.ts';
import { createProject } from '@agent-planner/core/storage/projects.ts';
import { readRegistry } from '@agent-planner/core/storage/sessions.ts';
import { freePort } from '@agent-planner/test-support/free-port.ts';
import { jsonBody, parseJson, parseJsonLines } from '@agent-planner/test-support/json.ts';
import type { ErrorReply, FakeCall, FakeTmuxSessions } from '@agent-planner/test-support/payloads.ts';
import { writeTestRegistry } from '@agent-planner/test-support/registry.ts';
import { defined } from '@agent-planner/test-support/values.ts';
import { waitForServer } from '@agent-planner/test-support/wait-for-server.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-project-tmux-'));
const servers: ChildProcess[] = [];
afterAll(() => {
	for (const server of servers) server.kill();
	rmSync(tmp, { recursive: true, force: true });
});

const PROJECT_SESSION = '22222222-aaaa-bbbb-cccc-000000000002';
const PLAN_SESSION = '55555555-aaaa-bbbb-cccc-000000000005';
const CALLER = { session: 'sess-1', trace: 'tr_abcdefgh1' };
const OLD_NAME = 'dashboard-project-apd';
const NEW_NAME = 'dashboard-project_apd';

/** A data folder with project apd and plan project-apd (the plan whose session name the old project name was), and the fake tmux's folders. */
function world(name: string) {
	const base = mkdtempSync(path.join(tmp, `${name}-`));
	createPlan(base, { id: 'project-apd', title: 'A plan named like the project' });
	createProject(base, { id: 'apd', title: 'Agent planner', ...CALLER });
	const state = path.join(base, '.runtime');
	const tmuxDir = path.join(base, 'tmux');
	const transcripts = path.join(base, 'transcripts', 'p1');
	for (const folder of [state, tmuxDir, transcripts]) mkdirSync(folder, { recursive: true });
	const env = { ...process.env, DASHBOARD_PLANS_BASE: base, DASHBOARD_HOOK_STATE_DIR: state, CLAUDE_PROJECTS_DIR: path.dirname(transcripts), CLAUDE_CODE_SESSION_ID: '', DASHBOARD_TMUX_BIN: path.join(dashboardDir, 'packages', 'test-support', 'fake-tmux.ts'), DASHBOARD_CLAUDE_BIN: 'claude-x', DASHBOARD_REPO_ROOT: base, FAKE_TMUX_DIR: tmuxDir, FAKE_LOG: path.join(base, 'tmux.log') };
	const session = (...args: string[]) => spawnSync(process.execPath, [path.join(dashboardDir, 'apps', 'cli', 'session.ts'), ...args], { encoding: 'utf8', env });
	const tmuxSessions = (): FakeTmuxSessions => {
		try {
			return parseJson<FakeTmuxSessions>(readFileSync(path.join(tmuxDir, 'sessions.json'), 'utf8'));
		} catch {
			return {};
		}
	};
	/** A tmux session that already runs, as if started earlier. */
	const running = (sessionName: string) => writeFileSync(path.join(tmuxDir, 'sessions.json'), JSON.stringify({ ...tmuxSessions(), [sessionName]: { cwd: base, command: ['claude-x'] } }));
	const transcript = (sessionId: string) => writeFileSync(path.join(transcripts, `${sessionId}.jsonl`), '{}\n');
	return { base, state, env, session, tmuxSessions, running, transcript, transcriptFile: (sessionId: string) => path.join(transcripts, `${sessionId}.jsonl`) };
}

describe('session.ts --project', () => {
	test('starts dashboard-project_<id> beside a running dashboard-project-<id> of plan "project-<id>", and stops only its own', () => {
		const w = world('new-name');
		const planStarted = w.session('start', '--plan', 'project-apd');
		assert.equal(planStarted.status, 0, planStarted.stderr);
		const started = w.session('start', '--project', 'apd');
		assert.equal(started.status, 0, started.stderr);
		assert.match(started.stdout, new RegExp(`started tmux session ${NEW_NAME}: main session .* of project "apd"`));
		assert.deepEqual(Object.keys(w.tmuxSessions()).sort(), [OLD_NAME, NEW_NAME].sort(), 'two sessions, no clash');
		assert.equal(readRegistry(w.state).projects.apd?.tmux?.target, NEW_NAME);
		assert.equal(readRegistry(w.state).plans['project-apd']?.tmux?.target, OLD_NAME);
		assert.equal(parseJson<{ tmuxSession: string; running: boolean }>(w.session('status', '--project', 'apd').stdout).tmuxSession, NEW_NAME);
		assert.equal(w.session('stop', '--project', 'apd').status, 0);
		assert.deepEqual(Object.keys(w.tmuxSessions()), [OLD_NAME], 'the plan\'s session still runs');
	});

	test('a project session started under the old name is still found and stopped; plan "project-<id>" neither stops nor shares it', () => {
		const w = world('old-name');
		writeTestRegistry(w.state, { plans: {}, projects: { apd: { sessionId: PROJECT_SESSION, terminal: null, tmux: { target: OLD_NAME }, registeredAt: '2026-11-23T10:00:00.000Z' } }, workers: [] });
		w.running(OLD_NAME);
		const status = parseJson<{ tmuxSession: string; running: boolean; sessionId: string }>(w.session('status', '--project', 'apd').stdout);
		assert.deepEqual([status.tmuxSession, status.running, status.sessionId], [OLD_NAME, true, PROJECT_SESSION]);
		assert.match(w.session('start', '--project', 'apd').stdout, new RegExp(`already running: tmux session ${OLD_NAME}`), 'no second session for the project');
		const planStart = w.session('start', '--plan', 'project-apd');
		assert.equal(planStart.status, 1);
		assert.match(planStart.stderr, new RegExp(`tmux session ${OLD_NAME} runs the main session of project "apd", which registered it last: stop that one first \\(.*session\\.ts" --project apd stop\\)`));
		assert.match(w.session('stop', '--plan', 'project-apd').stdout, new RegExp(`not running: tmux session ${OLD_NAME}`));
		assert.deepEqual(Object.keys(w.tmuxSessions()), [OLD_NAME], 'the plan\'s stop left the project\'s session alone');
		const stopped = w.session('stop', '--project', 'apd');
		assert.match(stopped.stdout, new RegExp(`stopped tmux session ${OLD_NAME}`));
		assert.deepEqual(w.tmuxSessions(), {});
		const restarted = w.session('start', '--resume', '--project', 'apd');
		assert.equal(restarted.status, 0, restarted.stderr);
		assert.deepEqual(Object.keys(w.tmuxSessions()), [NEW_NAME], 'it comes back under the new name');
		assert.equal(readRegistry(w.state).projects.apd?.tmux?.target, NEW_NAME);
	});
});

describe('the server and the old name', () => {
	test('once plan "project-<id>" registered the old name later, a message to the project is not typed into it; the plan\'s still is', async () => {
		const w = world('server');
		w.transcript(PROJECT_SESSION);
		w.transcript(PLAN_SESSION);
		writeTestRegistry(w.state, {
			plans: { 'project-apd': { sessionId: PLAN_SESSION, terminal: null, tmux: { target: OLD_NAME }, registeredAt: '2026-11-23T11:00:00.000Z' } },
			projects: { apd: { sessionId: PROJECT_SESSION, terminal: null, tmux: { target: OLD_NAME }, registeredAt: '2026-11-23T10:00:00.000Z' } },
			workers: [],
		});
		w.running(OLD_NAME);
		const port = await freePort();
		const server = spawn(process.execPath, [path.join(dashboardDir, 'apps', 'server', 'server.ts')], { env: { ...w.env, DASHBOARD_PORT: String(port), DASHBOARD_NO_POLL: '1', DASHBOARD_TRANSPORT: 'tmux', FAKE_TRANSCRIPT: w.transcriptFile(PLAN_SESSION) }, stdio: 'ignore' });
		servers.push(server);
		const origin = `http://127.0.0.1:${port}`;
		await waitForServer(origin);
		const send = (body: object) => fetch(`${origin}/api/chat/send`, { method: 'POST', headers: { origin, 'x-dashboard': '1', 'content-type': 'application/json' }, body: JSON.stringify({ text: 'hello', ...body }) });
		const refused = await send({ project: 'apd' });
		assert.deepEqual([refused.status, (await jsonBody<ErrorReply>(refused)).error], [409, 'no usable tmux target is registered for the main session']);
		const log = path.join(w.base, 'tmux.log');
		const typed = () => (existsSync(log) ? parseJsonLines<FakeCall>(readFileSync(log, 'utf8')).filter((call) => call[1] === 'send-keys') : []);
		assert.deepEqual(typed(), [], 'nothing typed for the project');
		assert.equal((await send({ plan: 'project-apd' })).status, 200);
		assert.ok(defined(typed()[0], 'the plan\'s message').includes(OLD_NAME));
	});
});
