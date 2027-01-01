// GET /api/chat-diff for a project that spans git repos: the files its session edited are grouped by the repo that holds them, and each repo
// lists its own commits since the session started. A plan of that project reads the same repos; a project with no list answers as before
// (apps/server/test/main-session/chat-changes.test.ts holds the record reader, e2e/main-session/chat-diff.test.ts the one-repo route).
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, test } from 'bun:test';
import { createPlan } from '@agent-planner/core/storage/plans.ts';
import { addPlans, createProject, setProjectRepos } from '@agent-planner/core/storage/projects.ts';
import { freePort } from '@agent-planner/test-support/free-port.ts';
import { jsonBody } from '@agent-planner/test-support/json.ts';
import { writeTestRegistry } from '@agent-planner/test-support/registry.ts';
import { waitForServer } from '@agent-planner/test-support/wait-for-server.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = realpathSync(mkdtempSync(path.join(tmpdir(), 'dashboard-chat-diff-repos-')));
let server: ChildProcess | undefined;
afterAll(() => {
	server?.kill();
	rmSync(tmp, { recursive: true, force: true });
});

interface Reply {
	session: string | null;
	repos?: string[];
	files: { path: string; repo?: string; source: string; additions: number }[];
	commits: { subject: string; repo?: string }[];
}

const PROJECT_SESSION = '55555555-aaaa-bbbb-cccc-000000000005';
const PLAN_SESSION = '66666666-aaaa-bbbb-cccc-000000000006';
const home = path.join(tmp, 'home');
const fe = path.join(tmp, 'fe');
const base = path.join(home, '.agents', 'dashboard');
let origin = '';

const record = (fields: Record<string, unknown>) => JSON.stringify(fields);
const edited = (filePath: string, lines: string[]) => record({ type: 'user', timestamp: '2026-01-01T00:01:00.000Z', message: { content: [{ type: 'tool_result' }] }, toolUseResult: { filePath, structuredPatch: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines }] } });
const sessionFile = (...edits: string[]) => `${[record({ type: 'user', timestamp: '2020-01-01T00:00:00.000Z', message: { content: 'start' } }), ...edits].join('\n')}\n`;

function repoWithCommit(folder: string, file: string, subject: string): void {
	mkdirSync(folder, { recursive: true });
	const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: path.join(tmp, 'no-gitconfig'), GIT_CONFIG_NOSYSTEM: '1' };
	const git = (...args: string[]) => assert.equal(spawnSync('git', ['-C', folder, '-c', 'user.email=t@example.invalid', '-c', 'user.name=Tester', '-c', 'commit.gpgsign=false', ...args], { env: gitEnv }).status, 0, args.join(' '));
	git('init', '-q');
	writeFileSync(path.join(folder, file), 'x\n');
	git('add', '-A');
	git('commit', '-qm', subject);
}

beforeAll(async () => {
	repoWithCommit(home, 'a.ts', 'home commit');
	repoWithCommit(fe, 'app.tsx', 'fe commit');
	mkdirSync(base, { recursive: true });
	const caller = { session: 's', trace: 'tr_abcdefgh1' };
	createPlan(base, { id: 'alpha', title: 'Alpha' });
	createProject(base, { id: 'terra', title: 'Terra', ...caller });
	addPlans(base, 'terra', ['alpha'], caller);
	assert.equal(setProjectRepos(base, 'terra', [{ name: 'home', path: home, home: true }, { name: 'fe', path: fe }], undefined, caller), true);
	const state = path.join(base, '.runtime');
	const transcripts = path.join(base, 'transcripts', 'p1');
	mkdirSync(transcripts, { recursive: true });
	writeFileSync(path.join(transcripts, `${PROJECT_SESSION}.jsonl`), sessionFile(edited(path.join(home, 'src', 'a.ts'), ['-old', '+new']), edited(path.join(fe, 'src', 'a.ts'), ['+fe'])));
	writeFileSync(path.join(transcripts, `${PLAN_SESSION}.jsonl`), sessionFile(edited(path.join(fe, 'app.tsx'), ['+x'])));
	writeTestRegistry(state, { plans: { alpha: { sessionId: PLAN_SESSION, terminal: null } }, projects: { terra: { sessionId: PROJECT_SESSION, terminal: null } }, workers: [] });
	const port = await freePort();
	server = spawn(process.execPath, [path.join(dashboardDir, 'apps', 'server', 'server.ts')], {
		env: { ...process.env, DASHBOARD_PORT: String(port), DASHBOARD_NO_POLL: '1', DASHBOARD_PLANS_BASE: base, DASHBOARD_HOOK_STATE_DIR: state, CLAUDE_PROJECTS_DIR: path.join(base, 'transcripts'), CLAUDE_CONFIG_DIR: path.join(base, 'claude'), AGENT_PLANNER_PROJECT: home, GIT_CONFIG_GLOBAL: path.join(tmp, 'no-gitconfig'), GIT_CONFIG_NOSYSTEM: '1' },
		stdio: 'ignore',
	});
	origin = `http://127.0.0.1:${port}`;
	await waitForServer(origin);
}, 30_000);

const get = (query: string) => fetch(`${origin}/api/chat-diff?${query}`);

describe('GET /api/chat-diff in a project of several repos', () => {
	test('the project session: files grouped by repo (same relative path in two repos stays two files) and each repo lists its own commits', async () => {
		const body = await jsonBody<Reply>(await get('project=terra'));
		assert.deepEqual(body.repos, ['home', 'fe']);
		assert.deepEqual(body.files.map((file) => [file.repo, file.path, file.source]), [['home', 'src/a.ts', 'session'], ['fe', 'src/a.ts', 'session']]);
		assert.deepEqual(body.commits.map((commit) => [commit.repo, commit.subject]), [['home', 'home commit'], ['fe', 'fe commit']]);
	});

	test('a plan of the project reads the same repos', async () => {
		const body = await jsonBody<Reply>(await get('plan=alpha'));
		assert.deepEqual(body.files.map((file) => [file.repo, file.path]), [['fe', 'app.tsx']]);
		assert.deepEqual(body.commits.map((commit) => commit.repo), ['home', 'fe']);
	});
});
