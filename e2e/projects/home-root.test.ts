// A session in a member repo of a project (CLAUDE_PROJECT_DIR is `fe`, AGENT_PLANNER_DATA is the home repo's data folder) still means the home repo
// wherever the data folder's own repo is the root: plan.json's planFile and historyFile, docs links, the Stop hook's plan file check, the server's
// plan document. One test per place that used to take the caller's repo, each failing on the code before homeRepo().
// The resolver is in packages/core/test/projects/project-repos.test.ts.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { createPlan, updatePlanMeta } from '@agent-planner/core/storage/plans.ts';
import { readRegistry } from '@agent-planner/core/storage/sessions.ts';
import { freePort } from '@agent-planner/test-support/free-port.ts';
import { jsonBody, parseJson } from '@agent-planner/test-support/json.ts';
import type { StopHookReply } from '@agent-planner/test-support/payloads.ts';
import { repoWorld } from '@agent-planner/test-support/repo-world.ts';
import { writeTestRegistry } from '@agent-planner/test-support/registry.ts';
import { captured } from '@agent-planner/test-support/values.ts';
import { waitForServer } from '@agent-planner/test-support/wait-for-server.ts';
import type { StatePayload } from '../../apps/server/src/types.ts';
import { QUESTION_BODY } from '@agent-planner/test-support/question-card.ts';

const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-home-root-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const S1 = '11111111-aaaa-bbbb-cccc-000000000001';
const PLAN_FILE = '.agents/plans/beta.md';
const HISTORY_FILE = '.agents/history/beta.jsonl';

/** The repo world plus plan `beta`: a plan markdown and a history file named relative to the home repo, which holds them. */
function world(name: string) {
	const w = repoWorld(tmp, name);
	const dir = createPlan(w.data, { id: 'beta', title: 'Beta', planFile: PLAN_FILE });
	updatePlanMeta(dir, { historyFile: HISTORY_FILE });
	mkdirSync(path.join(w.repos.workspace, '.agents', 'plans'), { recursive: true });
	mkdirSync(path.join(w.repos.workspace, '.agents', 'history'), { recursive: true });
	writeFileSync(path.join(w.repos.workspace, PLAN_FILE), '# Beta plan\n\n- item one\n- item two\n');
	writeFileSync(path.join(dir, 'plan.json'), JSON.stringify({ planFile: PLAN_FILE, tasks: [] }));
	const homeHistory = path.join(w.repos.workspace, HISTORY_FILE);
	const plan = (args: string[], from = 'fe') => w.cli('plan', ['--plan', 'beta', ...args, '--trace', 'new'], from);
	return { ...w, dir, homeHistory, plan, memberHas: (rel: string) => existsSync(path.join(w.repos.fe, rel)) };
}

describe('a session in a member repo reads and writes the home repo\'s files', () => {
	test('plan.ts: a task add lands in the home\'s history file and plan markdown, and nothing is written into the member repo', () => {
		const w = world('plan');
		const added = w.plan(['task', 'add', '--id', 't1', '--phase', 'Build', '--title', 'Do it']);
		assert.equal(added.status, 0, added.stderr);
		assert.match(readFileSync(w.homeHistory, 'utf8'), /"op":"task\.add"/);
		assert.equal(w.memberHas('.agents'), false);
		const note = w.plan(['note', 'decision', 'kept in the home plan']);
		assert.equal(note.status, 0, note.stderr);
		assert.match(readFileSync(path.join(w.repos.workspace, PLAN_FILE), 'utf8'), /kept in the home plan/);
	});

	test('plans.ts cap: the cap history line goes to the home\'s history file (plan-cap-io.ts)', () => {
		const w = world('cap');
		writeTestRegistry(path.join(w.data, '.runtime'), { plans: { beta: { sessionId: 'sess-1' } }, workers: [] });
		const cap = w.cli('plans', ['cap', 'beta', '--eval-rounds', '3', '--trace', 'new']);
		assert.equal(cap.status, 0, cap.stderr);
		assert.match(readFileSync(w.homeHistory, 'utf8'), /"plan":"beta"/);
		assert.equal(w.memberHas('.agents'), false);
	});

	test('pending.ts done: a task a session set waiting-user under the item\'s trace is found through the home\'s history (task-link.ts)', () => {
		const w = world('task-link');
		// Set from the home repo itself, so the history line is in the home's file whichever root the member repo's session would take.
		assert.equal(w.plan(['task', 'add', '--id', 't1', '--phase', 'Build', '--title', 'Do it'], 'workspace').status, 0);
		const waiting = w.plan(['set', 't1', 'waiting-user', 'needs the user'], 'workspace');
		assert.equal(waiting.status, 0, waiting.stderr);
		const trace = captured(/\(trace (tr_[a-z0-9]+)\)/, waiting.stdout);
		const id = '20260101-question-left-open';
		writeFileSync(path.join(w.dir, 'pickup', `${id}.md`), `---\nkind: question\ntitle: Left open\ntrace: ${trace}\nsession: sess-1\n---\n\nbody\n`);
		const done = w.cli('pending', ['--plan', 'beta', 'done', id, '--trace', trace]);
		assert.equal(done.status, 0, done.stderr);
		assert.match(done.stdout, /task t1 is still waiting-user on this item/);
	});

	test('comments.ts list: a comment on a plan line quotes the home\'s plan markdown', () => {
		const w = world('comments');
		writeFileSync(path.join(w.dir, 'comments.jsonl'), `${JSON.stringify({ type: 'comment', id: 'c_1', doc: 'plan:L3', block: 0, quote: '', text: 'check this', at: '2026-01-01T00:00:00Z' })}\n`);
		const listed = w.cli('comments', ['--plan', 'beta', 'list']);
		assert.equal(listed.status, 0, listed.stderr);
		assert.match(listed.stdout, /plan line 3: - item one/);
	});

	test('docs.ts add: the printed path is relative to the home repo, not to the member repo', () => {
		const w = world('docs');
		const src = path.join(w.root, 'notes.md');
		writeFileSync(src, '# Notes\n\nbody\n');
		const added = w.cli('docs', ['--plan', 'beta', 'add', src, '--trace', 'new']);
		assert.equal(added.status, 0, added.stderr);
		assert.match(added.stdout, /added to \.agents\/dashboard\/plans\/beta\/docs\/notes\.md /);
	});

	test('pending.ts add: a body naming a file of the data folder\'s docs gets no "dashboard cannot show it" warning (docs-import.ts)', () => {
		const w = world('docs-import');
		const body = `${QUESTION_BODY}\nsee .agents/dashboard/plans/beta/docs/notes.md and .agents/elsewhere/x.md`;
		const added = w.cli('pending', ['--plan', 'beta', 'add', 'question', 'Warn?', '--body', body, '--trace', 'new']);
		assert.equal(added.status, 0, added.stderr);
		assert.match(added.stderr, /\.agents\/elsewhere\/x\.md/, 'a file outside the dashboard is still named');
		assert.doesNotMatch(added.stderr, /dashboard\/plans\/beta\/docs\/notes\.md/);
	});

	test('pending.ts list --all: this dashboard is named after the home repo (every-repo.ts)', () => {
		const w = world('every-repo');
		assert.equal(w.cli('pending', ['--plan', 'beta', 'add', 'question', 'Listed?', '--body', QUESTION_BODY, '--trace', 'new']).status, 0);
		const listed = w.cli('pending', ['list', '--all']);
		assert.equal(listed.status, 0, listed.stderr);
		assert.match(listed.stdout, /\[workspace\] \[pending\] .*Listed\?/);
	});

	test('the Stop hook compares the home\'s plan markdown with the board (finish-check.ts)', () => {
		const w = world('finish');
		writeTestRegistry(path.join(w.data, '.runtime'), { plans: { beta: { sessionId: S1 } }, workers: [] });
		writeFileSync(path.join(w.dir, 'state.json'), '{"meta":{},"tasks":[],"findings":[],"log":[]}');
		const hourAgo = new Date(Date.now() - 60 * 60 * 1000);
		for (const file of ['state.json', 'plan.json']) utimesSync(path.join(w.dir, file), hourAgo, hourAgo);
		const stop = w.run('hooks/finish-check.ts', [], 'fe', { input: JSON.stringify({ session_id: S1 }) });
		assert.equal(stop.status, 0, stop.stderr);
		assert.match(parseJson<StopHookReply>(stop.stdout).reason ?? '', /\.agents\/plans\/beta\.md was edited after state\.json\/plan\.json/);
	});

	test('the reminder names a pickup item\'s folder by an absolute path when the data folder is outside the session\'s repo (remind.ts)', () => {
		const w = world('remind');
		writeTestRegistry(path.join(w.data, '.runtime'), { plans: { beta: { sessionId: S1 } }, workers: [] });
		writeFileSync(path.join(w.dir, 'pickup', '20260101-question-act-now.md'), '---\nkind: question\ntitle: Act now\n---\nbody');
		const prompt = w.run('hooks/remind.ts', [], 'fe', { input: JSON.stringify({ session_id: S1, prompt: 'hi' }) });
		assert.equal(prompt.status, 0, prompt.stderr);
		assert.ok(prompt.stdout.includes(`${w.dir}/pickup/`), prompt.stdout);
		assert.doesNotMatch(prompt.stdout, /\.\.\/workspace/);
	});

	test('the server\'s plan document comes from the home repo, whichever session started it (config.ts REPO_ROOT)', async () => {
		const w = world('server');
		const port = await freePort();
		const origin = `http://127.0.0.1:${port}`;
		const child = spawn(process.execPath, [path.join(import.meta.dir, '..', '..', 'apps/server/server.ts')], {
			env: { ...w.env('fe', { DASHBOARD_PORT: String(port), DASHBOARD_NO_POLL: '1', DASHBOARD_DB_PATH: path.join(w.root, 't.db') }) },
			stdio: 'ignore',
		});
		try {
			await waitForServer(origin, { path: '/api/state?plan=beta' });
			const state = await jsonBody<StatePayload>(await fetch(`${origin}/api/state?plan=beta`));
			assert.equal(state.planDoc?.path, PLAN_FILE);
			assert.match(state.planDoc?.content ?? '', /item one/);
		} finally {
			child.kill();
		}
	});
});

describe('remind.ts --register-main', () => {
	test('records the repo the session registered from when the project lists it, and nothing for a session outside the list', () => {
		const w = repoWorld(tmp, 'register');
		const projects = mkdtempSync(path.join(tmp, 'projects-'));
		mkdirSync(path.join(projects, 'p1'));
		writeFileSync(path.join(projects, 'p1', `${S1}.jsonl`), '{}');
		const register = (from: string) => w.run('hooks/remind.ts', ['--register-main', '--plan', 'alpha', S1], from, { extra: { CLAUDE_PROJECTS_DIR: projects, CLAUDE_CODE_SESSION_ID: S1 } });
		const outside = register(w.root);
		assert.equal(outside.status, 0, outside.stderr);
		assert.equal(readRegistry(path.join(w.data, '.runtime')).plans.alpha?.cwd, undefined);
		const inFe = w.run('hooks/remind.ts', ['--register-main', '--plan', 'alpha', '--force', S1], 'fe', { extra: { CLAUDE_PROJECTS_DIR: projects, CLAUDE_CODE_SESSION_ID: S1 } });
		assert.equal(inFe.status, 0, inFe.stderr);
		assert.equal(readRegistry(path.join(w.data, '.runtime')).plans.alpha?.cwd, w.repos.fe);
	});
});

describe('session.ts start', () => {
	// A project's (and a plan's) main session opens in the home repo, where the data folder and the plan files are, whichever repo the starter was in.
	test.each([['--project', 'terra'], ['--plan', 'alpha']])('%s: the main session\'s tmux window starts in the home repo, not the member repo it was started from', (flag, id) => {
		const w = repoWorld(tmp, 'session-start');
		const tmuxDir = path.join(w.root, 'tmux');
		mkdirSync(tmuxDir, { recursive: true });
		const started = w.run('cli/session.ts', ['start', flag, id], 'fe', {
			extra: { DASHBOARD_TMUX_BIN: path.join(import.meta.dir, '..', '..', 'packages', 'test-support', 'fake-tmux.ts'), DASHBOARD_CLAUDE_BIN: 'claude-x', FAKE_TMUX_DIR: tmuxDir, FAKE_LOG: path.join(w.root, 'tmux.log'), CLAUDE_PROJECTS_DIR: path.join(w.root, 'transcripts') },
		});
		assert.equal(started.status, 0, started.stderr);
		const sessions = parseJson<Record<string, { cwd: string }>>(readFileSync(path.join(tmuxDir, 'sessions.json'), 'utf8'));
		assert.deepEqual(Object.values(sessions).map((entry) => realpathSync(entry.cwd)), [realpathSync(w.repos.workspace)]);
	});
});
