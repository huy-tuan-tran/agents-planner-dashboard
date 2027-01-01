// The session summary's Lessons learned: incidents from the record, split by origin (work, repo harness, dashboard harness, not recorded), each with the right kind
// of suggestion, repeats flagged, an existing ticket linked, and nothing invented.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach, describe, test } from 'bun:test';
import { causeKey, improvementFor, incidentFromLesson, lessonLines, proposeCommand } from '@agent-planner/core/domain/session-lessons.ts';
import type { Incident } from '@agent-planner/core/domain/session-lessons.ts';
import { windowLessons, writeSessionSummary } from '@agent-planner/core/integrations/session-summary-write.ts';
import { autopilotSwitchPath } from '@agent-planner/core/storage/autopilot-switch.ts';
import type { AutopilotSwitchFile, AutopilotTake } from '@agent-planner/core/storage/autopilot-switch.ts';
import { createPendingStore } from '@agent-planner/core/storage/pending-store.ts';
import { projectDir } from '@agent-planner/core/storage/locations.ts';
import { createPlan, extraPlanDir } from '@agent-planner/core/storage/plans.ts';
import { addPlans, createProject } from '@agent-planner/core/storage/projects.ts';
import { defined } from '@agent-planner/test-support/values.ts';

const incident = (extra: Partial<Incident>): Incident => ({ kind: 'bug', what: 'something broke', item: '', commit: '', cause: '', fix: '', fixCommits: [], origin: '', next: '', source: 'alpha', ...extra });

describe('a lesson log line', () => {
	test('is "<what> | <cause> | <fix> | origin: <origin> | next: <text>"; an origin the line does not name is not recorded', () => {
		const parsed = incidentFromLesson('gates ignored the switch | the brief missed the parallel API | sent back | origin: work | next: name the API landing in parallel', 'alpha');
		assert.deepEqual([parsed.what, parsed.cause, parsed.fix, parsed.origin, parsed.next], ['gates ignored the switch', 'the brief missed the parallel API', 'sent back', 'work', 'name the API landing in parallel']);
		assert.equal(incidentFromLesson('a | b | c', 'alpha').origin, '');
		assert.equal(incidentFromLesson('a | b | c | origin: elsewhere', 'alpha').origin, '', 'an unknown origin is not taken');
		assert.equal(incidentFromLesson('a merge gate scanned words | scanned words | fixed | origin: dashboard-harness', 'alpha').kind, 'autopilot');
		assert.equal(incidentFromLesson('a test failed | cause | fix | origin: work', 'alpha').kind, 'bug');
	});
});

describe('causeKey', () => {
	test('keeps the letters and digits of every alphabet, and plain ASCII text as it was', () => {
		assert.equal(causeKey('  The gate_reads `words`, v2! '), 'the gate reads words v2');
		assert.equal(causeKey('⚠️ flaky'), 'flaky');
		assert.equal(causeKey('Lỗi cổng: KHÔNG đọc được'), 'lỗi cổng không đọc được');
		assert.equal(causeKey('lỗi'.normalize('NFD')), 'lỗi');
		assert.equal(causeKey('हिन्दी ไทยที่'), 'हिन्दी ไทยที่');
		assert.notEqual(causeKey('テストが失敗した'), causeKey('ビルドが失敗した'));
		assert.equal(improvementFor('テストが失敗した', [{ task: 't', ticket: 'x', cause: 'ビルドが失敗した', state: 'open' }]), undefined);
	});
});

describe('lessonLines', () => {
	test('causes with no letter or digit are not the same cause', () => {
		const odd = incident({ origin: 'dashboard-harness', cause: '???' });
		const text = lessonLines([odd, { ...odd, what: 'another', cause: '!!!' }], []).join('\n');
		assert.doesNotMatch(text, /repeated|the same cause as above/);
	});

	const work = incident({ what: 'gates ignored addons.ts off', cause: 'the brief missed the parallel API', fix: 'sent back', origin: 'work', next: 'name the API landing in parallel in the brief' });
	const repo = incident({ what: 'merge.ts aborted on decisions.md', cause: 'every decision goes at the top of one file', fix: 'kept both entries', origin: 'repo-harness', next: 'a decisions log layout parallel branches do not collide on' });
	const dashboard = incident({ what: 'the merge gate scanned words', cause: 'the gate read words of the note', fix: 'words are never scanned', origin: 'dashboard-harness', kind: 'autopilot', fixCommits: ['9'.repeat(7) + 'a'] });
	const unknown = incident({ what: 'a verify round did not pass', item: '20261207-review-a-b-c' });

	test('one entry of each origin sits in its own list with its own kind of suggestion; only the dashboard harness one gets improve.ts propose', () => {
		const text = lessonLines([work, repo, dashboard, unknown], []).join('\n');
		const section = (heading: RegExp, next: RegExp): string => text.slice(text.search(heading), next ? text.search(next) : undefined);
		const workPart = section(/#### Work issues/, /#### Repo harness/);
		const repoPart = section(/#### Repo harness/, /#### Dashboard harness/);
		const dashPart = section(/#### Dashboard harness/, /#### Origin not recorded/);
		const unknownPart = text.slice(text.search(/#### Origin not recorded/));
		assert.match(workPart, /^- gates ignored addons\.ts off\n  - \*\*Root cause:\*\* the brief missed the parallel API\n  - \*\*Fix:\*\* sent back\n  - \*\*Next time:\*\* name the API landing in parallel in the brief$/m);
		assert.match(repoPart, /\n  - \*\*Fix in the repo:\*\* a decisions log layout parallel branches do not collide on/);
		assert.match(dashPart, /^- \*\*autopilot\*\* the merge gate scanned words\n  - \*\*Root cause:\*\* the gate read words of the note\n  - \*\*Fix:\*\* words are never scanned \(\[`9999999a`\]\(#commit\/9{7}a\)\)\n/m);
		assert.match(dashPart, /  - \*\*Suggested:\*\* `bun "[^"]*improve\.ts" propose --ticket-file <md> --cause "the gate read words of the note" --source alpha --task "Fix: the gate read words of the note" --trace new` \(the user approves the ticket\)/);
		assert.doesNotMatch(dashPart, /--project/, 'it targets the dashboard\'s own improvements project, whichever repo the summary is for');
		assert.doesNotMatch(workPart + repoPart + unknownPart, /improve\.ts" propose|\*\*Suggested:\*\*/, 'a work or repo harness issue is not a dashboard ticket');
		assert.match(unknownPart, /^- a verify round did not pass \(\[`20261207-review-a-b-c`\]\(#review\/20261207-review-a-b-c\)\)\n  - \*\*Root cause:\*\* not recorded\n  - \*\*Fix:\*\* open$/m);
		assert.match(unknownPart, /Log the origin with/);
	});

	test('a cause seen twice is flagged repeated; the suggestion for it is made once', () => {
		const lines = lessonLines([dashboard, { ...dashboard, what: 'the gate again', item: '20261207-review-x-y-z' }], []);
		assert.equal(lines.filter((line) => line.startsWith('- ') && line.includes('**repeated** (2 times)')).length, 2);
		assert.equal(lines.filter((line) => line.startsWith('  - **Suggested:** `bun')).length, 1);
		assert.equal(lines.filter((line) => line.startsWith('  - **Suggested:** the same cause as above')).length, 1);
		assert.equal(lessonLines([work, repo], []).filter((line) => line.includes('repeated')).length, 0);
	});

	test('two identical lesson lines are one incident: listed once, not counted as a repeat; different incidents with the same cause still are', () => {
		const once = lessonLines([dashboard, { ...dashboard }], []);
		assert.equal(once.filter((line) => line.startsWith('- ')).length, 1);
		assert.equal(once.filter((line) => line.includes('repeated')).length, 0);
		const twice = lessonLines([dashboard, { ...dashboard }, { ...dashboard, what: 'the gate again, another card' }], []);
		assert.equal(twice.filter((line) => line.startsWith('- ') && line.includes('**repeated** (2 times)')).length, 2, 'the duplicate is dropped; the other incident repeats the cause once');
	});

	test('an existing improvement ticket is linked, with its state, instead of a new suggestion', () => {
		const lines = lessonLines([dashboard], [{ task: 'imp-7', ticket: '20261201-ticket-the-gate', cause: 'The gate read words of the note.', state: 'waiting' }]);
		assert.match(lines.join('\n'), /  - \*\*Ticket:\*\* \[`imp-7`\]\(#review\/20261201-ticket-the-gate\), waiting \(already filed for this cause\)/);
		assert.doesNotMatch(lines.join('\n'), /\*\*Suggested:\*\*/);
	});

	test('a trailing "harness issue" in the fix is dropped once the origin is recorded, and kept while it is not', () => {
		const text = lessonLines([incident({ origin: 'repo-harness', what: 'a', cause: 'b', fix: 'merged by hand; harness issue: entries collide', next: 'n' }), incident({ origin: '', what: 'c', cause: 'd', fix: 'fixed; harness issue: why' })], []).join('\n');
		assert.match(text, /\*\*Fix:\*\* merged by hand\n/);
		assert.match(text, /\*\*Fix:\*\* fixed; harness issue: why\n/);
	});

	test('a dashboard harness incident with no recorded cause gets no suggestion and says "root cause: not recorded"', () => {
		const lines = lessonLines([incident({ origin: 'dashboard-harness', what: 'a hook did nothing' })], []).join('\n');
		assert.match(lines, /\*\*Root cause:\*\* not recorded/);
		assert.doesNotMatch(lines, /\*\*Suggested:\*\*/);
	});

	test('the suggested command is well formed whatever the cause says', () => {
		const command = proposeCommand('a "quoted" `cause` with $HOME and \\ slash\nand a newline', 'plan one', 'Title');
		assert.doesNotMatch(command, /`|\$|\\|\n/);
		assert.match(command, /^bun "[^"]*improve\.ts" propose --ticket-file <md> --cause "a quoted cause with HOME and slash and a newline" --source planone --task "Title" --trace new$/);
	});

	test('with nothing recorded the section is empty, so the card has no heading for it', () => {
		assert.deepEqual(lessonLines([], []), []);
	});
});

describe('the incidents the writer finds', () => {
	const tmp = realpathSync(mkdtempSync(path.join(tmpdir(), 'dashboard-lessons-')));
	afterAll(() => rmSync(tmp, { recursive: true, force: true }));
	const caller = { session: 'test-session', trace: 'tr_testtrace01' };
	const git = (cwd: string, ...args: string[]) => spawnSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' });
	let base: string;
	let stateDir: string;
	let repo: string;
	const take = (extra: Partial<AutopilotTake>): AutopilotTake => ({ item: 'q-one', plan: 'alpha', task: '1-1', kind: 'design', option: 'Small change', optionsHash: 'h', progress: 'none', at: '2026-12-01T10:00:00.000Z', ...extra });

	beforeEach(() => {
		base = mkdtempSync(path.join(tmp, 'base-'));
		stateDir = mkdtempSync(path.join(tmp, 'state-'));
		repo = mkdtempSync(path.join(tmp, 'repo-'));
		git(repo, 'init', '-q', '-b', 'main');
		git(repo, 'commit', '--allow-empty', '-q', '-m', 'first');
		createProject(base, { id: 'proj', title: 'Proj', ...caller });
		const dir = createPlan(base, { id: 'alpha', title: 'Alpha plan' });
		addPlans(base, 'proj', ['alpha'], caller);
		writeFileSync(path.join(dir, 'plan.json'), JSON.stringify({ tasks: [{ id: '1-1', title: 'First', status: 'running' }] }));
		const log = [
			{ at: '2026-12-02T08:00:00.000Z', kind: 'lesson', text: 'merge.ts aborted on decisions.md | one file takes every decision | kept both | origin: repo-harness | next: one file per decision' },
			{ at: '2026-12-02T09:00:00.000Z', kind: 'lesson', text: 'the gate ignored the switch | the brief missed the API | sent back | origin: work | next: name the API' },
			{ at: '2026-12-02T10:00:00.000Z', kind: 'lesson', text: 'a hook printed nothing' },
			{ at: '2026-11-01T10:00:00.000Z', kind: 'lesson', text: 'too old | cause | fix | origin: work' },
			{ at: '2026-12-02T11:00:00.000Z', kind: 'event', text: 'not a lesson' },
		];
		writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ meta: {}, tasks: [], findings: [], log }));
		const store = createPendingStore({ root: dir, dbPath: '', useDb: false });
		store.addItem({ kind: 'question', title: 'Reopened', body: '## Question\n\nQ?\n', trace: 'tr_testtrace01' });
		const file = autopilotSwitchPath(stateDir, 'proj');
		mkdirSync(path.dirname(file), { recursive: true });
		const content: AutopilotSwitchFile = { v: 1, on: true, since: '2026-12-01T09:00:00.000Z', nonce: 'a'.repeat(32), plan: 'alpha', takes: [take({ item: 'card-reopened-one', option: 'Wrong one', reopened: true }), take({ item: 'card-matched-two', option: 'Right one', at: '2026-12-01T11:00:00.000Z' })] };
		writeFileSync(file, JSON.stringify(content));
	});

	test("windowLessons reads the plans' lesson lines after the window start and marks one a merge of the repo names", () => {
		git(repo, 'checkout', '-q', '-b', 'feature');
		git(repo, 'commit', '--allow-empty', '-q', '-m', 'work');
		git(repo, 'checkout', '-q', 'main');
		git(repo, 'merge', '--no-ff', '-q', '-m', 'Merge the-gate-fix into main', 'feature');
		const sha = git(repo, 'rev-parse', 'HEAD').stdout.trim();
		const found = windowLessons({ dataDir: base, projectId: 'proj', since: '2026-12-01T00:00:00.000Z', repoRoot: repo });
		assert.deepEqual(found.map((lesson) => lesson.what), ['merge.ts aborted on decisions.md', 'the gate ignored the switch', 'a hook printed nothing']);
		assert.equal(found.every((lesson) => lesson.fixedIn === ''), true, 'no lesson names the merge yet');
		const dir = extraPlanDir(base, 'alpha');
		const state = JSON.parse(readFileSync(path.join(dir, 'state.json'), 'utf8'));
		state.log.push({ at: '2026-12-03T10:00:00.000Z', kind: 'event', text: 'lesson fix: the-gate-fix | the gate ignored the switch' });
		writeFileSync(path.join(dir, 'state.json'), JSON.stringify(state));
		assert.equal(windowLessons({ dataDir: base, projectId: 'proj', since: '2026-12-01T00:00:00.000Z', repoRoot: repo }).every((lesson) => lesson.fixedIn === ''), true, 'a linked task with no merge record names no commit');
		const store = createPendingStore({ root: dir, dbPath: '', useDb: false });
		const record = store.addItem({ kind: 'review', title: 'Merge the gate fix', body: '## Summary\n\ns\n', task: 'the-gate-fix', trace: 'tr_testtrace01' });
		store.moveToPickup(record);
		store.archiveAs(record, { outcome: 'autopilot', reason: `merged by autopilot: ${sha}` });
		writeFileSync(path.join(dir, 'plan.json'), JSON.stringify({ tasks: [{ id: 'the-hook-fix', status: 'done', evidence: `merged ${sha.slice(0, 8)}: same branch` }] }));
		state.log.push({ at: '2026-12-03T10:00:00.000Z', kind: 'event', text: 'lesson fix: the-hook-fix | a hook printed nothing' });
		writeFileSync(path.join(dir, 'state.json'), JSON.stringify(state));
		const again = windowLessons({ dataDir: base, projectId: 'proj', since: '2026-12-01T00:00:00.000Z', repoRoot: repo });
		assert.deepEqual(again.map((lesson) => [lesson.what, lesson.count, lesson.fixedIn !== '']), [['merge.ts aborted on decisions.md', 1, false], ['the gate ignored the switch', 1, true], ['a hook printed nothing', 1, true]]);
	});

	/** A merge of a new branch into the repo's main; its sha. */
	const mergeBranch = (name: string): string => {
		git(repo, 'checkout', '-q', '-b', name);
		writeFileSync(path.join(repo, name), name);
		git(repo, 'add', name);
		git(repo, 'commit', '-q', '-m', `work of ${name}`);
		git(repo, 'checkout', '-q', 'main');
		git(repo, 'merge', '--no-ff', '-q', '-m', `Merge ${name}`, name);
		return git(repo, 'rev-parse', 'HEAD').stdout.trim();
	};
	const writeLog = (dir: string, log: { kind: string; text: string }[]) => writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ meta: {}, tasks: [], findings: [], log: log.map((entry) => ({ at: '2026-12-02T08:00:00.000Z', ...entry })) }));
	const fixedOfAll = () => windowLessons({ dataDir: base, projectId: 'proj', since: '2026-12-01T00:00:00.000Z', repoRoot: repo }).map((lesson) => [lesson.what, lesson.fixedIn]);

	test("a user-approved record names the merge at the end of its range only, so a reverted end names nothing", () => {
		const earlier = mergeBranch('unrelated');
		const own = mergeBranch('the-fix');
		assert.equal(git(repo, 'revert', '--no-edit', '-m', '1', own).status, 0);
		const dir = extraPlanDir(base, 'alpha');
		const store = createPendingStore({ root: dir, dbPath: '', useDb: false });
		store.addItem({ kind: 'review', title: 'Approved merge', body: '## Approval\n\n- user answer: card\n', task: 'the-fix', commits: `${earlier}..${own}`, trace: 'tr_testtrace01' });
		writeLog(dir, [{ kind: 'lesson', text: 'a bug | a cause' }, { kind: 'event', text: 'lesson fix: the-fix | a bug' }]);
		assert.deepEqual(fixedOfAll(), [['a bug', '']]);
	});

	test("from a worktree on an older branch it reads the main branch's merges and reverts", () => {
		const old = path.join(mkdtempSync(path.join(tmp, 'wt-')), 'older');
		assert.equal(git(repo, 'worktree', 'add', '-q', '-b', 'older', old).status, 0);
		const kept = mergeBranch('kept').slice(0, 8);
		const undone = mergeBranch('undone').slice(0, 8);
		assert.equal(git(repo, 'revert', '--no-edit', '-m', '1', undone).status, 0);
		writeLog(extraPlanDir(base, 'alpha'), [{ kind: 'lesson', text: `a bug | cause a | fixed by ${kept}` }, { kind: 'lesson', text: `b bug | cause b | fixed by ${undone}` }]);
		const from = (repoRoot: string) => windowLessons({ dataDir: base, projectId: 'proj', since: '2026-12-01T00:00:00.000Z', repoRoot }).map((lesson) => lesson.fixedIn);
		assert.deepEqual(from(old), [kept, '']);
		git(repo, 'branch', '-m', 'main', 'master');
		assert.deepEqual(from(old), [kept, ''], 'master is the main branch where there is no main');
		git(repo, 'branch', '-m', 'master', 'trunk');
		assert.deepEqual([from(repo), from(old)], [[kept, ''], ['', '']], "with neither, the checkout's own history");
	});

	test('a task id is read in the plan that logged the line; from the project it must be the only one of that id', () => {
		const sha = mergeBranch('alpha-fix').slice(0, 8);
		const alpha = extraPlanDir(base, 'alpha');
		const beta = createPlan(base, { id: 'beta', title: 'Beta plan' });
		addPlans(base, 'proj', ['beta'], caller);
		const done = { id: '1-1', title: 'First', status: 'done', evidence: `merged ${sha}: done` };
		writeFileSync(path.join(alpha, 'plan.json'), JSON.stringify({ tasks: [done, { ...done, id: '1-2' }] }));
		writeFileSync(path.join(beta, 'plan.json'), JSON.stringify({ tasks: [{ id: '1-1', title: 'First', status: 'running' }] }));
		writeLog(alpha, [{ kind: 'lesson', text: 'alpha bug | cause a' }, { kind: 'event', text: 'lesson fix: 1-1 | alpha bug' }]);
		writeLog(beta, [{ kind: 'lesson', text: 'beta bug | cause b' }, { kind: 'event', text: 'lesson fix: 1-1 | beta bug' }, { kind: 'lesson', text: 'beta says | cause c | fixed by task 1-1' }]);
		writeLog(projectDir(base, 'proj'), [{ kind: 'lesson', text: 'shared id | cause d' }, { kind: 'event', text: 'lesson fix: 1-1 | shared id' }, { kind: 'lesson', text: 'own id | cause e' }, { kind: 'event', text: 'lesson fix: 1-2 | own id' }]);
		assert.deepEqual(Object.fromEntries(fixedOfAll()), { 'alpha bug': sha, 'beta bug': '', 'beta says': '', 'shared id': '', 'own id': sha });
	});

	test('a merge reverted with revert.reference=true, which quotes a short sha, is not the fix', () => {
		const sha = mergeBranch('undone');
		git(repo, '-c', 'revert.reference=true', 'revert', '--no-edit', '-m', '1', sha);
		assert.match(git(repo, 'log', '-1', '--format=%b').stdout, /This reverts commit [0-9a-f]{7,39} \(/);
		writeLog(extraPlanDir(base, 'alpha'), [{ kind: 'lesson', text: `a bug | a cause | fixed by ${sha.slice(0, 8)}` }]);
		assert.deepEqual(fixedOfAll(), [['a bug', '']]);
	});

	test("the card counts the merges into main, not the commits the tasks' records name", () => {
		const first = mergeBranch('two-commits-a');
		git(repo, 'checkout', '-q', '-b', 'many');
		for (const name of ['one', 'two', 'three']) git(repo, 'commit', '--allow-empty', '-q', '-m', name);
		git(repo, 'checkout', '-q', 'main');
		git(repo, 'merge', '--no-ff', '-q', '-m', 'Merge many', 'many');
		git(repo, 'commit', '--allow-empty', '-q', '-m', 'straight onto main');
		const commits = git(repo, 'rev-list', `${first}^..HEAD`).stdout.trim().split('\n');
		assert.ok(commits.length > 4);
		const dir = extraPlanDir(base, 'alpha');
		createPendingStore({ root: dir, dbPath: '', useDb: false }).addItem({ kind: 'review', title: 'Merge many', body: '## Summary\n\ns\n', task: 't', commits: commits.join(','), trace: 'tr_testtrace01' });
		writeFileSync(path.join(dir, 'plan.json'), JSON.stringify({ tasks: [{ id: 't', title: 'T', status: 'done', owner: 'main' }] }));
		const written = defined(writeSessionSummary({ dataDir: base, stateDir, projectId: 'proj', reason: 'paused', plans: ['alpha'], repoRoot: repo }), 'the summary');
		assert.match(defined(createPendingStore({ root: dir, dbPath: '', useDb: false }).readItem(written.item), 'item').body, /^Merges into main \| 2$/m);
	});

	test('lessons in the window are listed by origin; a reopened autopilot choice is listed as an autopilot incident; a matched option is not', () => {
		const written = defined(writeSessionSummary({ dataDir: base, stateDir, projectId: 'proj', reason: 'paused', plans: ['alpha'], repoRoot: repo }), 'the summary');
		const body = defined(createPendingStore({ root: extraPlanDir(base, 'alpha'), dbPath: '', useDb: false }).readItem(written.item), 'item').body;
		const section = body.slice(body.indexOf('## Lessons learned'), body.indexOf('## Pause and resume plan'));
		assert.ok(body.indexOf('## What was done') < body.indexOf('## Lessons learned'));
		assert.match(section, /#### Work issues[^\n]*\n- the gate ignored the switch\n  - \*\*Root cause:\*\* the brief missed the API\n  - \*\*Fix:\*\* sent back\n  - \*\*Next time:\*\* name the API/);
		assert.match(section, /#### Repo harness issues[^\n]*\n- merge\.ts aborted on decisions\.md\n  - \*\*Root cause:\*\* one file takes every decision\n  - \*\*Fix:\*\* kept both\n  - \*\*Fix in the repo:\*\* one file per decision/);
		assert.match(section, /#### Dashboard harness issues[^\n]*\n- \*\*autopilot\*\* autopilot's design choice \(Wrong one\) was reopened by you \(\[`card-reopened-one`\]\(#review\/card-reopened-one\)\)\n  - \*\*Root cause:\*\* not recorded\n  - \*\*Fix:\*\* open/);
		assert.match(section, /#### Origin not recorded[^\n]*\n- a hook printed nothing\n  - \*\*Root cause:\*\* not recorded\n  - \*\*Fix:\*\* open/);
		assert.doesNotMatch(section, /too old|not a lesson|Right one|card-matched-two/);
		assert.doesNotMatch(section, /\*\*Suggested:\*\*/, 'the reopened choice has no recorded cause, so nothing is suggested');
	});
});
