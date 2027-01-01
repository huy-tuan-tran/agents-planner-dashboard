// GET /api/chat-diff through a real dashboard: the files a page's chat session changed (from its raw transcript) and the commits made since its
// first record. A plan page and a project page, a page with no session, and the refusals. The record reader is unit tested in
// apps/server/test/main-session/chat-changes.test.ts.
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, test } from 'bun:test';
import { createPlan } from '@agent-planner/core/storage/plans.ts';
import { addPlans, createProject } from '@agent-planner/core/storage/projects.ts';
import { freePort } from '@agent-planner/test-support/free-port.ts';
import { jsonBody } from '@agent-planner/test-support/json.ts';
import { writeTestRegistry } from '@agent-planner/test-support/registry.ts';
import { sleep } from '@agent-planner/test-support/timing.ts';
import { waitForServer } from '@agent-planner/test-support/wait-for-server.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-chat-diff-'));
let server: ChildProcess | undefined;
afterAll(() => {
	server?.kill();
	rmSync(tmp, { recursive: true, force: true });
});

interface Reply {
	session: string | null;
	since: string;
	files: { path: string; status: string; additions: number; deletions: number; source: string; hunks: { lines: string[] }[] }[];
	commits: { subject: string }[];
	problems: string[];
}

const PLAN_SESSION = '33333333-aaaa-bbbb-cccc-000000000003';
const PROJECT_SESSION = '44444444-aaaa-bbbb-cccc-000000000004';
const base = path.join(tmp, 'data');
const repo = path.join(tmp, 'repo');
let origin = '';

const record = (fields: Record<string, unknown>) => JSON.stringify(fields);
const edited = (filePath: string, lines: string[]) => record({ type: 'user', timestamp: '2026-01-01T00:01:00.000Z', message: { content: [{ type: 'tool_result' }] }, toolUseResult: { filePath, structuredPatch: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines }] } });

beforeAll(async () => {
	mkdirSync(repo, { recursive: true });
	const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: path.join(tmp, 'no-gitconfig'), GIT_CONFIG_NOSYSTEM: '1' };
	const git = (...args: string[]) => assert.equal(spawnSync('git', ['-C', repo, '-c', 'user.email=t@example.invalid', '-c', 'user.name=Tester', '-c', 'commit.gpgsign=false', ...args], { env: gitEnv }).status, 0, args.join(' '));
	git('init', '-q');
	writeFileSync(path.join(repo, 'a.ts'), 'x\n');
	git('add', '-A');
	git('commit', '-qm', 'made by the chat');

	createPlan(base, { id: 'alpha', title: 'Alpha' });
	createPlan(base, { id: 'quiet', title: 'Quiet' });
	createProject(base, { id: 'apd', title: 'Agent planner', session: 's', trace: 'tr_abcdefgh1' });
	addPlans(base, 'apd', ['alpha'], { session: 's', trace: 'tr_abcdefgh1' });
	const state = path.join(base, '.runtime');
	const transcripts = path.join(base, 'transcripts', 'p1');
	mkdirSync(transcripts, { recursive: true });
	writeFileSync(path.join(transcripts, `${PLAN_SESSION}.jsonl`), `${[record({ type: 'user', timestamp: '2020-01-01T00:00:00.000Z', message: { content: 'start' } }), edited(path.join(repo, 'src', 'a.ts'), ['-old', '+new']), 'not json'].join('\n')}\n`);
	writeFileSync(path.join(transcripts, `${PROJECT_SESSION}.jsonl`), `${[record({ type: 'user', timestamp: '2099-01-01T00:00:00.000Z', message: { content: 'future' } }), edited(path.join(repo, 'b.ts'), ['+b'])].join('\n')}\n`);
	writeTestRegistry(state, { plans: { alpha: { sessionId: PLAN_SESSION, terminal: null } }, projects: { apd: { sessionId: PROJECT_SESSION, terminal: null } }, workers: [] });
	const port = await freePort();
	server = spawn(process.execPath, [path.join(dashboardDir, 'apps', 'server', 'server.ts')], {
		env: { ...process.env, DASHBOARD_PORT: String(port), DASHBOARD_NO_POLL: '1', DASHBOARD_PLANS_BASE: base, DASHBOARD_HOOK_STATE_DIR: state, CLAUDE_PROJECTS_DIR: path.join(base, 'transcripts'), CLAUDE_CONFIG_DIR: path.join(base, 'claude'), AGENT_PLANNER_PROJECT: repo, GIT_CONFIG_GLOBAL: path.join(tmp, 'no-gitconfig'), GIT_CONFIG_NOSYSTEM: '1' },
		stdio: 'ignore',
	});
	origin = `http://127.0.0.1:${port}`;
	await waitForServer(origin);
}, 30_000);

const get = (query: string, init?: RequestInit) => fetch(`${origin}/api/chat-diff?${query}`, init);

describe('GET /api/chat-diff', () => {
	test('a plan page: the files its session edited, relative to the project, and the commits since the first record', async () => {
		const body = await jsonBody<Reply>(await get('plan=alpha'));
		assert.equal(body.session, PLAN_SESSION.slice(0, 8));
		assert.equal(body.since, '2020-01-01T00:00:00.000Z');
		assert.deepEqual(body.files.map((file) => [file.path, file.source, file.additions, file.deletions, file.hunks[0]?.lines]), [['src/a.ts', 'session', 1, 1, ['-old', '+new']]]);
		assert.deepEqual(body.commits.map((commit) => commit.subject), ['made by the chat']);
	});

	test('a project page reads the project main session; a session that started after every commit lists none', async () => {
		const body = await jsonBody<Reply>(await get('project=apd'));
		assert.deepEqual([body.session, body.files.map((file) => file.path), body.commits], [PROJECT_SESSION.slice(0, 8), ['b.ts'], []]);
	});

	test('a page with no session answers an empty list', async () => {
		const body = await jsonBody<Reply>(await get('plan=quiet'));
		assert.deepEqual([body.session, body.files, body.commits], [null, [], []]);
	});

	test('refusals: unknown page, foreign origin, a write', async () => {
		assert.equal((await get('plan=ghost')).status, 404);
		assert.equal((await get('project=ghost')).status, 404);
		assert.equal((await get('plan=alpha', { headers: { origin: 'http://evil.example' } })).status, 403);
		assert.equal((await fetch(`${origin}/api/chat-diff?plan=alpha`, { method: 'POST', headers: { origin, 'x-dashboard': '1', 'content-type': 'application/json' }, body: '{}' })).status, 405);
	});

	test('the route is core: answered with no addons.json, and with an old file that still names git-viewer off (the entry is no add-on any more)', async () => {
		assert.equal((await get('plan=alpha')).status, 200, 'no addons.json');
		writeFileSync(path.join(base, 'addons.json'), JSON.stringify({ v: 1, addons: { 'git-viewer': { on: false, since: '2026-12-03T00:00:00.000Z', nonce: 'a'.repeat(32) } } }));
		await sleep(1100);
		const body = await jsonBody<Reply>(await get('plan=alpha'));
		assert.equal(body.session, PLAN_SESSION.slice(0, 8));
		const addons = await jsonBody<{ addons: { name: string }[] }>(await fetch(`${origin}/api/addons`));
		assert.ok(!addons.addons.some((addon) => addon.name === 'git-viewer'));
	});
});
