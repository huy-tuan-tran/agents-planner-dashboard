// What the Overview tab shows, decided without the DOM (apps/web/ui/overview/overview-view.ts): the plan status table, the working tree,
// the findings with the comments that belong to them, and the activity log.
import assert from 'node:assert/strict';
import { test } from 'bun:test';
import type { Comment } from '@agent-planner/core/types/comments.ts';
import { changesView, findingKey, findingTarget, findingsView, labelled, logRows, parseDiffStat, parsePlanStatusDoc, planView, readyText, statusNotInDiff } from '../../ui/overview/overview-view.ts';
import { defined } from '@agent-planner/test-support/values.ts';

const NOW = Date.parse('2026-01-01T12:00:00.000Z');
const ago = (seconds: number) => new Date(NOW - seconds * 1000).toISOString();

const comment = (id: string, doc: string, quote = '', status: Comment['status'] = 'open'): Comment => ({ id, doc, block: 0, quote, text: 't', status, at: ago(0) }) as Comment;

test('parseDiffStat reads the file, the count and the lengths of the +/- bar; a line without a bar keeps its path', () => {
	assert.deepEqual(parseDiffStat(' src/a.ts | 12 +++++-----\n docs/b.md |  3 +++\n 2 files changed, 15 insertions(+), 5 deletions(-)'), [
		{ path: 'src/a.ts', changes: '12', plus: 5, minus: 5 },
		{ path: 'docs/b.md', changes: '3', plus: 3, minus: 0 },
	]);
	assert.deepEqual(parseDiffStat(' img.png | Bin 0 -> 120 bytes'), [{ path: 'img.png | Bin 0 -> 120 bytes', changes: '', plus: 0, minus: 0 }]);
	assert.deepEqual(parseDiffStat(undefined), []);
});

test('statusNotInDiff keeps what the diff table does not list: untracked files, renames by their new path, a shortened long path counts as listed', () => {
	const rows = parseDiffStat(' src/a.ts | 2 ++\n .../deep/long/name.ts | 1 +');
	assert.deepEqual(statusNotInDiff([' M src/a.ts', '?? notes.md', 'R  old.ts -> src/a.ts', ' M x/deep/long/name.ts'], rows), ['?? notes.md']);
});

test('the working tree view: git error, clean tree, and changes with the count and the untracked files', () => {
	assert.deepEqual(changesView({ error: 'not a repo', updatedAt: ago(30) }, NOW), { updated: '30s ago', message: 'git is unavailable right now: not a repo', rows: [], extra: [], extraTitle: '' });
	assert.equal(changesView({ status: '', diffStat: '', updatedAt: null }, NOW).updated, '--');
	assert.match(changesView({ status: '', diffStat: '', updatedAt: ago(10) }, NOW).message, /clean/);
	const view = changesView({ status: ' M a.ts\n?? b.ts', diffStat: ' a.ts | 1 +', updatedAt: ago(10), error: null }, NOW);
	assert.equal(view.updated, '2 files · 10s ago');
	assert.equal(view.message, '');
	assert.deepEqual(view.extra, ['?? b.ts']);
	assert.equal(view.extraTitle, 'Not in the diff (untracked)');
	const untrackedOnly = changesView({ status: '?? b.ts', diffStat: '', updatedAt: ago(10), error: null }, NOW);
	assert.equal(untrackedOnly.updated, '1 file · 10s ago');
	assert.equal(untrackedOnly.extraTitle, 'git status --short');
});

const PLAN_DOC = ['# Plan', 'Ready: 1 task', '', '## Phase 1', '| Task | Title | Owner | Status | Ready | Evidence |', '| --- | --- | --- | --- | --- | --- |', '| 1-1 | Build | me | done | -- | `abc` |', '| 1-2 | Test | me | pending | ready | e |', '', '## Phase 2', '| 2-1 | Ship | you | ready | ready | x |'].join('\n');

test('parsePlanStatusDoc groups the rows under their headings, skips the header and the rule, strips the evidence backticks', () => {
	const { summaryLine, groups } = parsePlanStatusDoc(PLAN_DOC);
	assert.equal(summaryLine, 'Ready: 1 task');
	assert.deepEqual(groups.map((group) => [group.label, group.rows.map((row) => row.id)]), [['Phase 1', ['1-1', '1-2']], ['Phase 2', ['2-1']]]);
	assert.equal(defined(groups[0]?.rows[0], 'the first row').evidence, 'abc');
});

test('the plan view: a missing doc says how to generate it; a doc counts its ready tasks and done tasks per group', () => {
	const missing = planView(undefined, 'demo', 'bun plan.ts --plan demo', NOW);
	assert.deepEqual([missing.readyChip, missing.groups.length, missing.meta], ['0 ready', 0, '']);
	assert.match(missing.message, /^Run `bun plan.ts --plan demo status`/);
	const view = planView({ name: 'plan-status.md', content: PLAN_DOC, updatedAt: ago(300) }, 'demo', 'x', NOW);
	assert.equal(view.readyChip, '2 ready');
	assert.equal(view.message, '');
	assert.equal(view.summaryLine, 'Ready: 1 task');
	assert.equal(view.meta, "demo's docs/plan-status.md · edited 5m ago");
	assert.deepEqual(view.groups.map((group) => group.title), ['Phase 1 (1/2 done)', 'Phase 2 (0/1 done)']);
});

test('a plan doc without tasks (or whose body was left out) says so', () => {
	const view = planView({ name: 'plan-status.md', content: '', updatedAt: ago(0) }, 'demo', 'x', NOW);
	assert.equal(view.message, 'No tasks in plan.json yet.');
	assert.equal(view.readyChip, '0 ready');
});

test('labels fall back to the raw value; the Ready column is "ready" or "--"', () => {
	assert.equal(labelled({ done: 'Done' }, 'done'), 'Done');
	assert.equal(labelled({ done: 'Done' }, 'odd'), 'odd');
	assert.equal(readyText('ready'), 'ready');
	assert.equal(readyText('blocked by 1-1'), '--');
});

test('findings: blockers, then info, then wins; the number stays the place in state.json; comments match by target and quote', () => {
	const findings = [
		{ severity: 'win' as const, title: 'Fast' },
		{ severity: 'blocker' as const, title: 'Broken build', detail: 'see log' },
		{ severity: 'info' as const, title: '' },
	];
	const view = findingsView(findings, [comment('c1', findingTarget(1), 'Broken'), comment('c2', findingTarget(1), 'Other title'), comment('c3', findingTarget(7), 'Gone')]);
	assert.deepEqual(view.rows.map((row) => [row.index, row.severity, row.title]), [[1, 'blocker', 'Broken build'], [2, 'info', 'Untitled finding'], [0, 'win', 'Fast']]);
	const blocker = defined(view.rows[0], 'the blocker');
	assert.equal(blocker.target, 'state:findings:1');
	assert.equal(blocker.key, findingKey(1));
	assert.equal(blocker.detail, 'see log');
	assert.deepEqual(blocker.comments.map((c) => c.id), ['c1']);
	assert.deepEqual(view.orphans.map((c) => c.id), ['c2', 'c3'], 'a quote that no longer starts the title, and an index that is gone');
	assert.equal(findingsView([], []).rows.length, 0);
});

test('a comment with no quote follows the finding at its index', () => {
	const view = findingsView([{ severity: 'info', title: 'A' }], [comment('c1', findingTarget(0))]);
	assert.deepEqual(view.rows[0]?.comments.map((c) => c.id), ['c1']);
	assert.deepEqual(view.orphans, []);
});

test('the log lists the newest first, with "event" for a missing kind', () => {
	const rows = logRows([
		{ at: ago(100), kind: 'iteration', text: 'old' },
		{ at: ago(10), kind: '', text: 'new' },
	]);
	assert.deepEqual(rows.map((row) => [row.text, row.kind]), [['new', 'event'], ['old', 'iteration']]);
});
