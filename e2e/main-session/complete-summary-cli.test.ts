// `remind.ts --complete-summary <item> --result-file <path>`: the registered main session closes a session summary card after the user's Complete session click, with the
// result attached (specs/addons/autopilot.md, "The session summary"). Only a registered main session, only a summary of its project, only after the click.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, test } from 'bun:test';
import { appendTraceEvent } from '@agent-planner/core/domain/trace.ts';
import { createPendingStore } from '@agent-planner/core/storage/pending-store.ts';
import { createPlan } from '@agent-planner/core/storage/plans.ts';
import { addPlans, createProject } from '@agent-planner/core/storage/projects.ts';
import { writeTestRegistry } from '@agent-planner/test-support/registry.ts';
import { defined } from '@agent-planner/test-support/values.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = realpathSync(mkdtempSync(path.join(tmpdir(), 'dashboard-complete-summary-')));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const SESSION = 'abcdef12-1111-2222-3333-444444444444';
const base = path.join(tmp, 'base');
const hooks = path.join(tmp, 'hooks');
const caller = { session: 'test-session', trace: 'tr_testtrace01' };
createProject(base, { id: 'proj', title: 'Proj', ...caller });
const root = createPlan(base, { id: 'alpha', title: 'Alpha' });
addPlans(base, 'proj', ['alpha'], caller);
mkdirSync(hooks, { recursive: true });
writeTestRegistry(hooks, { plans: { alpha: { sessionId: SESSION, terminal: 'term_9f97160c-c7ee-45b4-a12c-b7c105296922' } }, workers: [] });
const store = createPendingStore({ root, useDb: false });
const resultFile = path.join(tmp, 'result.md');
writeFileSync(resultFile, 'Docs: 2 files\nEval: eval: rule 3/3 -> 3/3 (n=3)\n');

const close = (item: string, session = SESSION) => spawnSync(process.execPath, [path.join(dashboardDir, 'apps', 'hooks', 'remind.ts'), '--complete-summary', item, '--result-file', resultFile], { encoding: 'utf8', env: { ...process.env, DASHBOARD_PLANS_BASE: base, AGENT_PLANNER_DATA: base, DASHBOARD_HOOK_STATE_DIR: hooks, DASHBOARD_REPO_ROOT: base, CLAUDE_CODE_SESSION_ID: session } });
const clicked = (id: string) => {
	const stamped = store.requestCompleteSession(id);
	assert.ok(stamped.ok);
	if (stamped.ok) appendTraceEvent(root, { trace: 'tr_testtrace01', plan: 'alpha', actor: 'user', session: null, action: 'complete-session.request', target: `pending:${id}`, detail: `${stamped.at} Session summary` });
};

test('the registered main session closes a clicked summary with the result; the card is archived as session-completed with a Results section', () => {
	const id = store.addItem({ kind: 'summary', title: 'Session summary: alpha (status)', body: 'Body', trace: 'tr_testtrace01' });
	clicked(id);
	const done = close(id);
	assert.equal(done.status, 0, done.stderr);
	assert.match(done.stdout, /closed with the wrap-up result/);
	const card = defined(store.readItem(id), 'the card');
	assert.deepEqual([card.status, card.outcome], ['done', 'session-completed']);
	assert.match(card.body, /## Results of Complete session\n\nDocs: 2 files\nEval: eval: rule 3\/3/);
});

test('it refuses a session that is not registered, a card nobody clicked, and a card that is not a summary, and changes nothing', () => {
	const plain = store.addItem({ kind: 'summary', title: 'Session summary: alpha (paused)', body: 'B' });
	const notRegistered = close(plain, 'ffffffff-1111-2222-3333-444444444444');
	assert.notEqual(notRegistered.status, 0);
	assert.match(notRegistered.stderr, /only a registered main session/);
	const unclicked = close(plain);
	assert.notEqual(unclicked.status, 0);
	assert.match(unclicked.stderr, /did not press Complete session/);
	const review = store.addItem({ kind: 'review', title: 'Work', body: 'B' });
	assert.match(close(review).stderr, /not a session summary/);
	assert.equal(store.readItem(plain)?.status, 'pending');
	assert.equal(store.readItem(review)?.status, 'pending');
});

test('the Results file must be a regular file (a symlink is refused) and is read for at most 20000 bytes; --session is not trusted', () => {
	const id = store.addItem({ kind: 'summary', title: 'Session summary: alpha (done)', body: 'B', trace: 'tr_testtrace01' });
	clicked(id);
	const link = path.join(tmp, 'link.md');
	symlinkSync(resultFile, link);
	const run = (file: string, extra: string[] = [], session = SESSION) => spawnSync(process.execPath, [path.join(dashboardDir, 'apps', 'hooks', 'remind.ts'), '--complete-summary', id, '--result-file', file, ...extra], { encoding: 'utf8', env: { ...process.env, DASHBOARD_PLANS_BASE: base, AGENT_PLANNER_DATA: base, DASHBOARD_HOOK_STATE_DIR: hooks, DASHBOARD_REPO_ROOT: base, CLAUDE_CODE_SESSION_ID: session } });
	assert.match(run(link).stderr, /not a regular file/);
	assert.match(run(resultFile, ['--session', SESSION], 'ffffffff-1111-2222-3333-444444444444').stderr, /only a registered main session/);
	const big = path.join(tmp, 'big.md');
	writeFileSync(big, 'x'.repeat(50000));
	assert.equal(run(big).status, 0);
	assert.ok((store.readItem(id)?.body.length ?? 0) < 20200);
});
