// `pending.ts review <id>`: the main session's "Move back to review" (pickup/ -> pending/).
import { findArchivedCard } from '@agent-planner/core/storage/archive-index.ts';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { createPlan, extraPlanDir } from '@agent-planner/core/storage/plans.ts';
import { createPendingStore } from '@agent-planner/core/storage/pending-store.ts';
import { readTraceEvents } from '@agent-planner/core/domain/trace.ts';
import { captured, defined } from '@agent-planner/test-support/values.ts';
import { QUESTION_BODY } from '@agent-planner/test-support/question-card.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const base = mkdtempSync(path.join(tmpdir(), 'dashboard-review-cli-'));
afterAll(() => rmSync(base, { recursive: true, force: true }));
const dir = createPlan(base, { id: 'alpha', title: 'Alpha' });
const cli = (...args: string[]) => spawnSync(process.execPath, [path.join(dashboardDir, 'apps/cli/pending.ts'), '--plan', 'alpha', ...args], { encoding: 'utf8', env: { ...process.env, DASHBOARD_PLANS_BASE: base, CLAUDE_CODE_SESSION_ID: 'sess-1' } });

test('an item in pickup goes back to review, with the note in the trace; other states are refused', () => {
	const body = path.join(base, 'body.md');
	writeFileSync(body, QUESTION_BODY);
	const added = cli('add', 'question', 'Needs an answer', '--body-file', body, '--trace', 'new');
	const id = captured(/added (\S+)/, added.stdout);
	assert.match(cli('review', id).stderr, /is in pending: only an item in pickup/);
	const store = createPendingStore({ root: dir, useDb: false });
	assert.ok(store.moveToPickup(id).ok);
	const moved = cli('review', id, '--note', 'needs the user first');
	assert.equal(moved.status, 0, moved.stderr);
	assert.ok(existsSync(path.join(dir, 'pending', `${id}.md`)));
	assert.ok(!existsSync(path.join(dir, 'pickup', `${id}.md`)));
	const event = defined(readTraceEvents(extraPlanDir(base, 'alpha')).find((e) => e.action === 'item.review'), 'event');
	assert.equal(event.actor, 'agent');
	assert.match(event.detail ?? '', /needs the user first/);
	assert.equal(cli('review', 'no-such-item-here').status, 1);
	assert.equal(cli('review').status, 2);
});

test('closing an item whose task is still waiting-user names the task and the plan.ts command; a moved task prints nothing', () => {
	const waitingTask = { id: 't-1', phase: 'P', title: 'Waits', owner: 'MAIN', depends_on: [], owned_paths: [], acceptance_gates: [], status: 'waiting-user', outcome: '', evidence: '' };
	writeFileSync(path.join(dir, 'plan.json'), JSON.stringify({ tasks: [waitingTask, { ...waitingTask, id: 't-2', status: 'done' }] }));
	const addPickup = (title: string, task?: string) => {
		const added = cli('add', 'question', title, '--body', QUESTION_BODY, ...(task ? ['--task', task] : []), '--trace', 'new');
		assert.equal(added.status, 0, added.stderr);
		const id = captured(/added (\S+)/, added.stdout);
		assert.ok(createPendingStore({ root: dir, useDb: false }).moveToPickup(id).ok);
		return { id, trace: captured(/trace (tr_[a-z0-9]+)/, added.stdout) };
	};
	const closeCli = (...args: string[]) => spawnSync(process.execPath, [path.join(dashboardDir, 'apps/cli/close.ts'), '--plan', 'alpha', ...args], { encoding: 'utf8', env: { ...process.env, DASHBOARD_PLANS_BASE: base, CLAUDE_CODE_SESSION_ID: 'sess-1' } });
	const line = (trace: string) => `task t-1 is still waiting-user on this item: move it with bun "${path.join(dashboardDir, 'apps/cli/plan.ts')}" --plan alpha finish t-1 '<evidence>' --trace ${trace}   # or: bun "${path.join(dashboardDir, 'apps/cli/plan.ts')}" --plan alpha set t-1 pending '<why>' --trace ${trace}`;

	const viaPending = addPickup('Waiting one', 't-1');
	const done = cli('done', viaPending.id);
	assert.equal(done.status, 0, done.stderr);
	assert.ok(findArchivedCard(path.join(dir, 'done'), viaPending.id), 'the item is still archived');
	assert.ok(done.stdout.split('\n').includes(line(viaPending.trace)), done.stdout);

	const viaClose = addPickup('Waiting two', 't-1');
	const closed = closeCli('done', viaClose.id);
	assert.equal(closed.status, 0, closed.stderr);
	assert.ok(closed.stdout.split('\n').includes(line(viaClose.trace)), closed.stdout);

	assert.doesNotMatch(cli('done', addPickup('Finished task', 't-2').id).stdout, /still waiting-user/);
	assert.doesNotMatch(cli('done', addPickup('No task').id).stdout, /still waiting-user/);
});

test('closing an item names a task a session set waiting-user under the item\'s trace although no item field links it, once per task', () => {
	const taskInProgress = (id: string) => ({ id, phase: 'P', title: id, owner: 'MAIN', depends_on: [], owned_paths: [], acceptance_gates: [], status: 'in_progress', outcome: '', evidence: '' });
	writeFileSync(path.join(dir, 'plan.json'), JSON.stringify({ tasks: [taskInProgress('u-1'), taskInProgress('u-2')] }));
	const added = cli('add', 'question', 'Unlinked waiting', '--body', QUESTION_BODY, '--trace', 'new');
	assert.equal(added.status, 0, added.stderr);
	const id = captured(/added (\S+)/, added.stdout);
	const trace = captured(/trace (tr_[a-z0-9]+)/, added.stdout);
	assert.ok(createPendingStore({ root: dir, useDb: false }).moveToPickup(id).ok);
	const planCli = (...args: string[]) => spawnSync(process.execPath, [path.join(dashboardDir, 'apps/cli/plan.ts'), '--plan', 'alpha', ...args], { encoding: 'utf8', env: { ...process.env, DASHBOARD_PLANS_BASE: base, CLAUDE_CODE_SESSION_ID: 'sess-1' } });
	// The item links no task; the two tasks are set waiting with the item's trace, one through `set` and one through `task edit` (two history shapes).
	const first = planCli('set', 'u-1', 'waiting-user', 'asked the user', '--trace', trace);
	assert.equal(first.status, 0, first.stderr);
	const second = planCli('task', 'edit', 'u-2', '--status', 'waiting-user', '--trace', trace);
	assert.equal(second.status, 0, second.stderr);

	const done = cli('done', id);
	assert.equal(done.status, 0, done.stderr);
	const named = done.stdout.split('\n').filter((line) => line.includes('is still waiting-user on this item'));
	assert.equal(named.length, 2, done.stdout);
	assert.ok(named.some((line) => line.startsWith('task u-1 ')) && named.some((line) => line.startsWith('task u-2 ')), done.stdout);
});

test('--trace new on pickup, review, done and close.ts is accepted as the item\'s own trace, with a note; a different trace is still refused', () => {
	const closeCli = (...args: string[]) => spawnSync(process.execPath, [path.join(dashboardDir, 'apps/cli/close.ts'), '--plan', 'alpha', ...args], { encoding: 'utf8', env: { ...process.env, DASHBOARD_PLANS_BASE: base, CLAUDE_CODE_SESSION_ID: 'sess-1' } });
	const added = cli('add', 'question', 'Inherits', '--body', QUESTION_BODY, '--trace', 'new');
	const id = captured(/added (\S+)/, added.stdout);
	const trace = captured(/trace (tr_[a-z0-9]+)/, added.stdout);
	assert.ok(createPendingStore({ root: dir, useDb: false }).moveToPickup(id).ok);
	const noted = new RegExp(`note: ${id} already belongs to trace ${trace}; it is used`);

	const pickedUp = cli('pickup', id, '--trace', 'new');
	assert.equal(pickedUp.status, 0, pickedUp.stderr);
	assert.match(pickedUp.stderr, noted);
	assert.match(pickedUp.stdout, new RegExp(`trace ${trace}`));
	const mismatch = cli('pickup', id, '--trace', 'tr_otherzzzz1');
	assert.equal(mismatch.status, 2);
	assert.match(mismatch.stderr, /trace mismatch/);
	assert.equal(cli('review', id, '--trace', 'new').status, 0);
	assert.ok(createPendingStore({ root: dir, useDb: false }).moveToPickup(id).ok);

	const resolved = closeCli('resolve', id, 'looked', '--trace', 'new');
	assert.equal(resolved.status, 0, resolved.stderr);
	assert.match(resolved.stderr, noted);
	assert.match(resolved.stdout, new RegExp(`trace ${trace}`));

	const second = cli('add', 'question', 'Done inherits', '--body', QUESTION_BODY, '--trace', 'new');
	const secondId = captured(/added (\S+)/, second.stdout);
	assert.ok(createPendingStore({ root: dir, useDb: false }).moveToPickup(secondId).ok);
	const done = cli('done', secondId, '--trace', 'new');
	assert.equal(done.status, 0, done.stderr);
	assert.match(done.stderr, /already belongs to trace tr_/);
});

test('a question card without its context, options and recommendation is refused, and an accepted one ends with how to answer it', () => {
	const thin = cli('add', 'question', 'Ship it?', '--body', 'Should we ship? A or B.', '--trace', 'new');
	assert.equal(thin.status, 2, thin.stderr);
	assert.match(thin.stderr, /a question card must explain itself and carry your best choice/);
	for (const missing of ['## Context: missing or empty', '## Options: missing or empty', '## Recommendation: missing or empty']) assert.ok(thin.stderr.includes(missing), missing);
	assert.match(thin.stderr, /Nothing was written/);
	assert.ok(!createPendingStore({ root: dir, useDb: false }).scanWithArchive().some((item) => item.title === 'Ship it?'), 'no item was written');

	const added = cli('add', 'question', 'Roll out behind a flag?', '--body', QUESTION_BODY, '--trace', 'new');
	assert.equal(added.status, 0, added.stderr);
	const id = captured(/added (\S+)/, added.stdout);
	const body = defined(createPendingStore({ root: dir, useDb: false }).readItem(id), 'the item').body;
	assert.match(body, /## How to answer\n\n\*\*Complete\*\* picks the recommended option/);

	const edited = cli('edit', id, '--body', 'Never mind, A.', '--trace', 'new');
	assert.equal(edited.status, 2, edited.stderr);
	assert.match(edited.stderr, /## Options: missing or empty/);
	const review = cli('add', 'review', 'Phase 1 done', '--body', '## Summary\n\nDone.', '--trace', 'new');
	assert.equal(review.status, 0, 'a review card keeps its own, looser shape');
});
