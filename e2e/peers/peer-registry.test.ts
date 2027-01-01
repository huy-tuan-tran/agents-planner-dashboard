// The owners' Orca runs, peers and early links survive every registry writer that runs as a process: the prompt hook (the worker marker and
// --register-main, a takeover included), session.ts start, plans.ts delete, projects.ts delete and the server's plan delete route; and a peer
// session is refused --register-main. The rules alone are in packages/core/test/peers/peer-registry.test.ts.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { registeringAs } from '@agent-planner/test-support/register-env.ts';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, test } from 'bun:test';
import type { ChildProcess } from 'node:child_process';
import { createPlan } from '@agent-planner/core/storage/plans.ts';
import { addPlans, createProject } from '@agent-planner/core/storage/projects.ts';
import { STALE_AFTER_MS, readRegistry } from '@agent-planner/core/storage/sessions.ts';
import type { PeerEntry, SessionRegistry } from '@agent-planner/core/types/sessions.ts';
import { freePort } from '@agent-planner/test-support/free-port.ts';
import { writeTestRegistry } from '@agent-planner/test-support/registry.ts';
import { waitForServer } from '@agent-planner/test-support/wait-for-server.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-peer-registry-'));
let server: ChildProcess | undefined;
afterAll(() => {
	server?.kill();
	rmSync(tmp, { recursive: true, force: true });
});

const MAIN = '11111111-aaaa-bbbb-cccc-000000000001';
const PROJECT_MAIN = '22222222-aaaa-bbbb-cccc-000000000002';
const PEER_SESSION = '33333333-aaaa-bbbb-cccc-000000000003';
const NEWCOMER = '44444444-aaaa-bbbb-cccc-000000000004';
const TASK_KEY = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const PLAN_KEY = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const CALLER = { session: 'sess-1', trace: 'tr_abcdefgh1' };

const peer = (key: string, extra: Partial<PeerEntry> = {}): PeerEntry => ({ key, owner: { kind: 'plan', id: 'alpha' }, role: 'task-peer', plan: 'alpha', taskPlan: 'alpha', tasks: ['t1'], dispatchIds: ['ctx_0123456789ab'], worktree: 'current', mode: 'terminal', openedBy: MAIN, openedAt: '2026-11-23T11:00:00.000Z', trace: 'tr_abcdefgh1', state: 'opened', sessionIds: [PEER_SESSION], transcriptPaths: [], ...extra });
const PEER_FIELDS = {
	alpha: { orcaRun: 'run_0123456789ab', peers: { [TASK_KEY]: peer(TASK_KEY) }, peerLinks: { [NEWCOMER]: { sessionId: NEWCOMER, at: '2026-11-23T11:01:00.000Z' } } },
	apd: { orcaRun: 'run_aaaaaaaaaaaa', peers: { [PLAN_KEY]: peer(PLAN_KEY, { owner: { kind: 'project', id: 'apd' }, role: 'plan-session', plan: 'beta', taskPlan: 'beta', tasks: [], sessionIds: [] }) } },
};
const peerFields = (registry: SessionRegistry) => ({ alpha: { orcaRun: registry.plans.alpha?.orcaRun, peers: registry.plans.alpha?.peers, peerLinks: registry.plans.alpha?.peerLinks }, apd: { orcaRun: registry.projects.apd?.orcaRun, peers: registry.projects.apd?.peers } });

/** Plans alpha (main session MAIN, a task peer), beta (in project apd, whose main session opened its plan session), loose and gone; projects apd and spare. */
function dataFolder() {
	const base = mkdtempSync(path.join(tmp, 'base-'));
	for (const id of ['alpha', 'beta', 'loose', 'gone']) createPlan(base, { id, title: id });
	createProject(base, { id: 'apd', title: 'Agent planner', ...CALLER });
	createProject(base, { id: 'spare', title: 'Spare', ...CALLER });
	addPlans(base, 'apd', ['beta'], CALLER);
	const hooks = path.join(base, '.runtime');
	const transcripts = path.join(base, 'transcripts', 'p1');
	mkdirSync(transcripts, { recursive: true });
	writeTestRegistry(hooks, { plans: { alpha: { sessionId: MAIN, ...PEER_FIELDS.alpha } }, projects: { apd: { sessionId: PROJECT_MAIN, ...PEER_FIELDS.apd } }, workers: [] });
	const transcript = (sessionId: string, ageMs = 0) => {
		const file = path.join(transcripts, `${sessionId}.jsonl`);
		writeFileSync(file, '{}');
		const when = new Date(Date.now() - ageMs);
		utimesSync(file, when, when);
	};
	transcript(MAIN);
	transcript(PROJECT_MAIN);
	transcript(PEER_SESSION);
	return { base, hooks, transcript, transcriptsDir: path.dirname(transcripts) };
}

describe('the CLIs and the prompt hook keep the peer fields', () => {
	const { base, hooks, transcript, transcriptsDir } = dataFolder();
	const tmuxDir = path.join(base, 'tmux');
	mkdirSync(tmuxDir, { recursive: true });
	const env = { ...process.env, DASHBOARD_PLANS_BASE: base, DASHBOARD_HOOK_STATE_DIR: hooks, CLAUDE_PROJECTS_DIR: transcriptsDir, CLAUDE_CODE_SESSION_ID: '', DASHBOARD_TMUX_BIN: path.join(dashboardDir, 'packages', 'test-support', 'fake-tmux.ts'), DASHBOARD_CLAUDE_BIN: 'claude-x', DASHBOARD_REPO_ROOT: base, FAKE_TMUX_DIR: tmuxDir, FAKE_LOG: path.join(base, 'tmux.log') };
	const run = (script: string, args: string[], input = '{}') => spawnSync(process.execPath, [path.join(dashboardDir, script), ...args], { input, encoding: 'utf8', env: registeringAs(args, env) });
	const kept = (after: string) => assert.deepEqual(peerFields(readRegistry(hooks)), PEER_FIELDS, `after ${after}`);

	test('the worker marker', () => {
		const worker = '55555555-aaaa-bbbb-cccc-000000000005';
		const marked = run('apps/hooks/remind.ts', [], JSON.stringify({ session_id: worker, prompt: 'You are a dispatched worker. orca orchestration send ...' }));
		assert.equal(marked.status, 0, marked.stderr);
		assert.ok(readRegistry(hooks).workers.includes(worker));
		kept('the worker marker');
	});

	test('a peer session is refused --register-main, for any plan or project, even with --force', () => {
		for (const args of [['--register-main', '--plan', 'loose'], ['--register-main', '--plan', 'alpha', '--force'], ['--register-main', '--project', 'spare', '--force']]) {
			const refused = run('apps/hooks/remind.ts', [...args, '--session', PEER_SESSION]);
			assert.equal(refused.status, 1, args.join(' '));
			assert.match(refused.stderr, /this session is a peer session working tasks t1 of plan "alpha"[\s\S]*never registered as/);
		}
		assert.equal(readRegistry(hooks).plans.loose, undefined);
	});

	test('session.ts start of another plan, and plans.ts and projects.ts delete of another owner', () => {
		const started = run('apps/cli/session.ts', ['start', '--plan', 'loose']);
		assert.equal(started.status, 0, started.stderr);
		kept('session.ts start');
		const deleted = run('apps/cli/plans.ts', ['delete', 'gone', '--yes', '--trace', 'new', '--session', 'sess-1']);
		assert.equal(deleted.status, 0, deleted.stderr);
		kept('plans.ts delete');
		const dropped = run('apps/cli/projects.ts', ['delete', 'spare', '--yes', '--trace', 'new', '--session', 'sess-1']);
		assert.equal(dropped.status, 0, dropped.stderr);
		kept('projects.ts delete');
	});

	test('--register-main taking over a stale main session keeps its Orca run and peers', () => {
		transcript(MAIN, STALE_AFTER_MS + 60000);
		transcript(NEWCOMER);
		const registered = run('apps/hooks/remind.ts', ['--register-main', '--plan', 'alpha', '--session', NEWCOMER]);
		assert.equal(registered.status, 0, registered.stderr);
		assert.match(registered.stdout, /took over from a stale session/);
		const registry = readRegistry(hooks);
		assert.deepEqual([registry.plans.alpha?.sessionId, registry.plans.alpha?.tookOverFrom], [NEWCOMER, MAIN]);
		kept('a takeover');
	});
});

test("the server's plan delete keeps the other owners' peer fields", async () => {
	const { base, hooks, transcriptsDir } = dataFolder();
	const port = await freePort();
	const origin = `http://127.0.0.1:${port}`;
	server = spawn(process.execPath, [path.join(dashboardDir, 'apps/server/server.ts')], {
		env: { ...process.env, DASHBOARD_PORT: String(port), DASHBOARD_NO_POLL: '1', DASHBOARD_ROOT: path.join(base, 'root'), DASHBOARD_DB_PATH: path.join(base, 't.db'), DASHBOARD_COMMENTS_PATH: path.join(base, 'c.jsonl'), DASHBOARD_PLANS_BASE: base, DASHBOARD_HOOK_STATE_DIR: hooks, CLAUDE_PROJECTS_DIR: transcriptsDir, DASHBOARD_CLAUDE_BIN: 'claude-x', DASHBOARD_REPO_ROOT: base },
		stdio: 'ignore',
	});
	await waitForServer(origin);
	const deleted = await fetch(`${origin}/api/plans/delete`, { method: 'POST', headers: { origin, 'x-dashboard': '1', 'content-type': 'application/json' }, body: JSON.stringify({ plan: 'gone', confirm: 'gone' }) });
	assert.equal(deleted.status, 200, await deleted.text());
	assert.deepEqual(peerFields(readRegistry(hooks)), PEER_FIELDS);
});
