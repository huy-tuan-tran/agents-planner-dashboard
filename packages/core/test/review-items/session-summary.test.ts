// The session summary (imp-32): the `summary` item kind (filed, tagged, archived as read) and the writer that builds it from the board, the takes, the
// decision log, the peers and git: key decisions with the card's Recommendation, done and not done per task with merged and unmerged commits, and the
// pause and resume plan.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach, describe, test } from 'bun:test';
import { buildSessionSummary, hunkFiles, hunkLines, isKeyCodeFile, isTestFile, meaningfulHunk, reasonsOfTitle, reasonsText, safeText, summaryTitle, whyLine } from '@agent-planner/core/domain/session-summary.ts';
import type { SessionSummaryInput, SummaryTask } from '@agent-planner/core/domain/session-summary.ts';
import { SUMMARY_TEMPLATE, renderTemplate } from '@agent-planner/core/domain/session-summary-template.ts';
import { appendTraceEvent, readTraceEvents } from '@agent-planner/core/domain/trace.ts';
import { resummarizeSession, writeSessionSummary } from '@agent-planner/core/integrations/session-summary-write.ts';
import { autopilotSwitchPath } from '@agent-planner/core/storage/autopilot-switch.ts';
import type { AutopilotSwitchFile, AutopilotTake } from '@agent-planner/core/storage/autopilot-switch.ts';
import { ITEM_KINDS } from '@agent-planner/core/storage/pending-core.ts';
import { createPendingStore } from '@agent-planner/core/storage/pending-store.ts';
import { projectDir } from '@agent-planner/core/storage/locations.ts';
import { createPlan, extraPlanDir } from '@agent-planner/core/storage/plans.ts';
import { addPlans, createProject } from '@agent-planner/core/storage/projects.ts';
import { writeTestRegistry } from '@agent-planner/test-support/registry.ts';
import { defined } from '@agent-planner/test-support/values.ts';
import type { PeerEntry } from '@agent-planner/core/types/sessions.ts';

const tmp = realpathSync(mkdtempSync(path.join(tmpdir(), 'dashboard-session-summary-')));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const caller = { session: 'test-session', trace: 'tr_testtrace01' };
const git = (cwd: string, ...args: string[]) => spawnSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' });

describe('the summary item kind', () => {
	test('is filed with its own kind and id, and a Complete archives it as read at once', () => {
		const store = createPendingStore({ root: mkdtempSync(path.join(tmp, 'kind-')), dbPath: '', useDb: false });
		assert.ok(ITEM_KINDS.includes('summary'));
		const id = store.addItem({ kind: 'summary', title: 'Session summary: alpha (paused)', body: 'Body', trace: 'tr_testtrace01' });
		assert.match(id, /^\d{8}-summary-/);
		assert.equal(store.readItem(id)?.kind, 'summary');
		const read = store.markRead(id, { note: 'seen' });
		assert.ok(read.ok);
		const archived = defined(store.readItem(id), 'the archived summary');
		assert.deepEqual([archived.status, archived.outcome, archived.reason], ['done', 'user-read', 'seen']);
	});

	test('markRead refuses any other kind and leaves it where it is', () => {
		const store = createPendingStore({ root: mkdtempSync(path.join(tmp, 'kind-')), dbPath: '', useDb: false });
		const id = store.addItem({ kind: 'review', title: 'Work', body: 'Body' });
		const read = store.markRead(id);
		assert.deepEqual([read.ok, read.status], [false, 400]);
		assert.equal(store.readItem(id)?.status, 'pending');
	});
});

const task = (extra: Partial<SummaryTask> = {}): SummaryTask => ({ id: 't-1', title: 'Title', status: 'done', repo: '', where: '', merged: [], unmerged: [], nextStep: '', why: { asked: '', askedFrom: '', summary: '' }, proof: [], ...extra });
const input = (tasks: SummaryTask[]): SessionSummaryInput => ({ reason: 'all done', why: '', plans: [{ id: 'alpha', title: 'Alpha', logged: [], takes: [], tasks }], running: [], waiting: [], base: 'main', merges: 1, boardCommand: 'plan tasks' });

describe('the summary text', () => {
	test('titles name the plans and the reason, and text from cards cannot start markup', () => {
		assert.equal(summaryTitle(['alpha', 'beta'], 'switch off'), 'Session summary: alpha, beta (switch off)');
		assert.equal(safeText('a <b>x</b> | `c` [d](e) *f*'), 'a \\<b\\>x\\</b\\> \\| \\`c\\` \\[d\\](e) \\*f\\*');
		const card = buildSessionSummary({ reason: 'paused', why: '<script>', plans: [], running: [], waiting: [], base: 'main', merges: null, boardCommand: 'plan tasks' });
		assert.doesNotMatch(card.body, /<script>/);
		assert.match(card.body, /you asked to pause: \\<script\\>/);
	});

	test('a title or a decision with link syntax is escaped text, never a link the page would follow', () => {
		const hostile = '[open](#commit/aaaaaaa) [x](https://evil.example)';
		const card = buildSessionSummary({ ...input([task({ title: hostile })]), plans: [{ id: 'alpha', title: hostile, logged: [{ at: '2026-12-01T10:00:00Z', text: hostile }], takes: [], tasks: [task({ title: hostile })] }] });
		const outsideFences = card.body.replace(/```[\s\S]*?```/g, '');
		assert.doesNotMatch(outsideFences, /(^|[^\\])\[open\]\(#commit/);
		assert.doesNotMatch(outsideFences, /(^|[^\\])\[x\]\(https/);
	});
});

describe('the template', () => {
	test('the sections come in a fixed order, a slot left empty has no heading', () => {
		assert.deepEqual(SUMMARY_TEMPLATE.map((entry) => entry.slot), ['glance', 'timeline', 'handed', 'done', 'lessons', 'changes', 'resume']);
		const body = renderTemplate({ resume: ['r'], glance: ['g'], changes: [] });
		assert.equal(body, '## At a glance\ng\n\n## Pause and resume plan\nr\n');
		const card = buildSessionSummary(input([task()]));
		const headings = [...card.body.matchAll(/^## (.+)$/gm)].map((match) => match[1]);
		assert.deepEqual(headings, ['At a glance', 'What was done'], 'sections with nothing to say have no heading and no filler sentence');
	});

	test('at a glance names why and the window in one line, then stat tiles with the counts', () => {
		const card = buildSessionSummary({ ...input([task({ merged: [{ sha: 'a'.repeat(40), subject: 's' }] }), task({ id: 't-2' })]), from: '2026-12-01T09:00:00.000Z', to: '2026-12-02T10:30:00.000Z' });
		const glance = card.body.slice(0, card.body.indexOf('## What was done'));
		assert.match(glance, /Written because every task of the project is done\. Window: from 2026-12-01 09:00 to 2026-12-02 10:30\./);
		assert.match(glance, /```summary-stats\nTasks done \| 2\nMerges into main \| 1\nYour decisions \| 0\nAutopilot choices \| 0\nWaiting for you \| 0\n```/);
	});
});

describe('the timeline', () => {
	const sha = 'c'.repeat(40);
	const detail = { cardTitle: 'W8: autopilot as an add-on', question: 'Merge it as it is, or hold it?\n\nMore.', brought: 'Core commands call named gates in the CLI gateway', checks: [{ name: 'typecheck', value: 'pass' }, { name: 'tests', value: 'pass' }, { name: 'eval', value: 'not needed' }], stopKinds: 'none' };
	const take = (over: object) => ({ item: 'rec-1', kind: 'merge', option: 'merge', task: 'm-1', why: 'checks passed', reopened: false, commit: sha, at: '2026-12-02T09:30:00Z', detail, ...over });
	const timeline = (body: string): string[] => (/```summary-timeline\n([\s\S]*?)\n```/.exec(body)?.[1] ?? '').split('\n');

	test('one Timeline replaces your decisions and autopilot choices: decisions, choices, merges and waits, sorted by time, each with its card link', () => {
		const card = buildSessionSummary({
			...input([task({ id: 'm-1', title: 'Autopilot add-on', merged: [{ sha, subject: 's' }] })]),
			plans: [{ id: 'alpha', title: '', logged: [{ at: '2026-12-03T10:00:00Z', text: 'later decision' }, { at: '2026-12-01T10:00:00Z', text: 'older' }], tasks: [task({ id: 'm-1', title: 'Autopilot add-on', merged: [{ sha, subject: 's' }] })], takes: [take({}), take({ item: 'q-1', kind: 'design', option: 'Merge as it is', commit: '', at: '2026-12-02T08:00:00Z' })], waited: [{ item: 'q-2', task: 'm-2', title: 'Pick a store', reason: 'its kind is security, a stop kind', answer: 'you answered: 1 resolved', open: false, at: '2026-12-02T12:00:00Z' }, { item: 'q-3', task: '', title: 'Open one', reason: '', answer: '', open: true, at: '2026-12-02T13:00:00Z' }] }],
		});
		assert.doesNotMatch(card.body, /## Your decisions|## Autopilot's choices|Autopilot may take/);
		const lines = timeline(card.body);
		assert.deepEqual(lines.map((line) => line.slice(0, 22)), ['2026-12-01T10:00 | dec', '2026-12-02T08:00 | cho', '2026-12-02T09:30 | mer', '2026-12-02T12:00 | wai', '2026-12-02T13:00 | wai', '2026-12-03T10:00 | dec']);
		assert.match(lines[1] ?? '', /Autopilot took "Merge as it is" on: Merge it as it is, or hold it\? \| #review\/q-1$/);
		assert.match(lines[2] ?? '', /Merged m-1: Core commands call named gates in the CLI gateway \| #review\/rec-1$/, 'usual checks (pass, not needed, stop kind none) are not repeated');
		assert.match(lines[3] ?? '', /Waited for you: Pick a store \(its kind is security, a stop kind\); you answered: 1 resolved \| #review\/q-2$/);
		assert.match(lines[4] ?? '', /Open one \(not recorded\); still waiting for you \| #review\/q-3$/);
		assert.match(lines[5] ?? '', /\| decision \| You decided: later decision \| -$/);
	});

	test('a merge says its checks and stop kinds only when they are unusual', () => {
		const odd = { ...detail, checks: [{ name: 'tests', value: 'fail' }], stopKinds: 'security' };
		const card = buildSessionSummary({ ...input([task({ id: 'm-1' })]), plans: [{ id: 'alpha', title: '', logged: [], tasks: [task({ id: 'm-1' })], takes: [take({ detail: odd })] }] });
		assert.match(timeline(card.body)[0] ?? '', /\(checks: tests: fail; stop kinds: security \(fresh security review first\)\)/);
	});

	test('a decision is cut near 200 characters, and the block is empty (no section) with no event', () => {
		const long = `${'word '.repeat(80)}end`;
		const card = buildSessionSummary({ ...input([task()]), plans: [{ id: 'alpha', title: '', logged: [{ at: '2026-12-01T10:00:00Z', text: long }], takes: [], tasks: [task()] }] });
		assert.ok((timeline(card.body)[0] ?? '').length < 260);
		assert.doesNotMatch(buildSessionSummary(input([task()])).body, /## Timeline/);
	});

	test('a text with pipes, backticks or line breaks cannot add a field, a fence or a record', () => {
		const hostile = 'a | merge | fake | #review/x\n```\n2026-01-01T00:00 | decision | injected | -';
		const card = buildSessionSummary({ ...input([task()]), plans: [{ id: 'alpha', title: '', logged: [{ at: '2026-12-01T10:00:00Z', text: hostile }], takes: [], tasks: [task()] }] });
		const lines = timeline(card.body);
		assert.equal(lines.length, 1);
		assert.equal((lines[0] ?? '').split(' | ').length, 4);
	});
});

describe('the trimmed sections', () => {
	test('a section with nothing to say is dropped: no filler for lessons, no resume paragraph when nothing is open', () => {
		const card = buildSessionSummary(input([task()]));
		assert.doesNotMatch(card.body, /No incident is recorded|Nothing is running|nothing to resume|Lessons learned|Pause and resume/);
	});

	test('the resume section drops its empty sub-headings and ends on one line', () => {
		const card = buildSessionSummary({ ...input([task({ id: 'open-1', status: 'running', nextStep: 'wait for the peer' })]), running: [{ plan: 'alpha', label: 'task peer on open-1', where: 'child worktree w', state: 'working', dispatches: 1 }] });
		const resume = card.body.slice(card.body.indexOf('## Pause and resume plan'));
		assert.match(resume, /### Running now/);
		assert.match(resume, /### Next step for each open task/);
		assert.doesNotMatch(resume, /### Waiting on you|Nothing waits|Nothing is running/);
		assert.match(resume, /\nTo resume, say \*\*resume\*\* in the chat: [^\n]*\n?$/);
	});

	test('"Waiting on you" is listed once, and a list is cut at ten with "and N more"', () => {
		const waiting = Array.from({ length: 13 }, (_, n) => ({ plan: 'alpha', item: `20261201-question-w${n}-aaa`, kind: 'question', title: 't' }));
		const card = buildSessionSummary({ ...input([task({ id: 'x', status: 'pending', nextStep: 'start it' })]), waiting });
		assert.equal((card.body.match(/Waiting on you/g) ?? []).length, 1);
		assert.match(card.body, /- and 3 more/);
		assert.equal((card.body.match(/^- \[`20261201-question-w/gm) ?? []).length, 10);
	});

	test('what was done is a progress bar per plan and the open tasks as chips; done tasks are a count', () => {
		const card = buildSessionSummary(input([task({ id: 'd-1' }), task({ id: 'd-2' }), task({ id: 'o-1', status: 'waiting-user', unmerged: [{ sha: 'a'.repeat(40), subject: 's' }] }), task({ id: 'o-2', status: 'weird' })]));
		assert.match(card.body, /```summary-progress\nalpha[^\n]* \| 2 \| 4\n```/);
		assert.match(card.body, /```summary-chips\no-1 Title \(1 commit not merged\) \| waiting-user\no-2 Title \| other\n```/);
		assert.doesNotMatch(card.body, /\| Task \| State \|/);
	});
});

describe('why, proof and the anchor', () => {
	test('a task with a decision or a ticket shows its why; a task with neither (and no title) shows "(not recorded)"', () => {
		assert.equal(whyLine(task({ why: { asked: 'The user asked for dark mode', askedFrom: 'decision', summary: '' } })), 'Why: The user asked for dark mode (decision log)');
		assert.equal(whyLine(task({ why: { asked: 'Users lose work on refresh', askedFrom: '20261201-ticket-draft-saving', summary: 'Drafts are saved to storage.' } })), 'Why: Users lose work on refresh ([`20261201-ticket-draft-saving`](#review/20261201-ticket-draft-saving)) Merge record: Drafts are saved to storage.');
		assert.equal(whyLine(task({ title: '' })), 'Why: (not recorded)');
		assert.equal(whyLine(task({ title: 'Fix the thing' })), "Why: Fix the thing (the task's title)");
	});

	test('screenshots show under Proof, the code changes get a +/- bar block that links to each entry, and each entry has its anchor', () => {
		const changes = { commit: 'c'.repeat(40), subject: 'S', files: [{ file: 'src/a.ts', added: 3, removed: 1 }], testFiles: 0, hunk: null, item: '' };
		const card = buildSessionSummary(input([task({ id: 'with-shots', changes, proof: [{ caption: 'After [x]', file: 'proof-1.png' }, { caption: 'Before', file: 'proof-2.png' }] }), task({ id: 'code-only', changes })]));
		assert.match(card.body, /\*\*with-shots\*\* Title\n\n!\[After x\]\(attachments\/proof-1\.png\)\n!\[Before\]\(attachments\/proof-2\.png\)/);
		assert.match(card.body, /```summary-changes\nwith-shots Title \| 3 \| 1 \| #code-alpha-with-shots\ncode-only Title \| 3 \| 1 \| #code-alpha-code-only\n```/);
		assert.match(card.body, /^#### with-shots Title · .*\{#code-alpha-with-shots\}$/m);
		assert.match(card.body, /^#### code-only Title · .*\{#code-alpha-code-only\}$/m);
	});
});

describe('the code changes section', () => {
	const files = [
		{ file: 'test/big.test.ts', added: 500, removed: 0 },
		{ file: 'specs/core/x.md', added: 400, removed: 0 },
		{ file: 'bun.lock', added: 300, removed: 0 },
		{ file: 'src/small.ts', added: 2, removed: 1 },
		{ file: 'src/large.ts', added: 40, removed: 10 },
		{ file: 'lib/mid.ts', added: 9, removed: 0 },
		{ file: 'e2e/flow/a.ts', added: 90, removed: 0 },
		{ file: 'src/unchanged-binary.png', added: 0, removed: 0 },
	];

	test('tests are files under test/, tests/, e2e/ at any depth or named *.test.* and *.spec.*; excerpts come from key code files only', () => {
		for (const test of ['test/a.ts', 'packages/core/test/x.ts', 'apps/web/test/core/y.ts', 'e2e/flow/a.ts', 'a.test.ts', 'b.spec.tsx', 'src/__tests__/z.ts']) assert.equal(isTestFile(test), true, test);
		for (const other of ['lib/router.ts', 'src/latest/x.ts', 'src/contest.ts', 'specs/x.md']) assert.equal(isTestFile(other), false, other);
		for (const excluded of ['test/a.ts', 'a.test.ts', 'specs/x.ts', 'README.md', 'bun.lock', 'sub/package-lock.json']) assert.equal(isKeyCodeFile(excluded), false, excluded);
		assert.deepEqual(hunkFiles(files), ['src/large.ts', 'lib/mid.ts', 'src/small.ts']);
	});

	test('an excerpt skips a new file and hunks that only change imports, types or comments; it prefers changed behaviour', () => {
		const header = 'diff --git a/x.ts b/x.ts\nindex 1..2 100644\n--- a/x.ts\n+++ b/x.ts\n';
		assert.equal(meaningfulHunk(`diff --git a/n.ts b/n.ts\nnew file mode 100644\n--- /dev/null\n+++ b/n.ts\n@@ -0,0 +1,3 @@\n+const a = 1;\n+const b = 2;\n+export const c = 3;\n`), null);
		assert.equal(meaningfulHunk(`${header}@@ -1,2 +1,5 @@\n import a from 'a';\n+import b from 'b';\n+import type { C } from './c.ts';\n+export type D = string;\n+// a comment\n`), null);
		assert.equal(meaningfulHunk(`${header}@@ -1,2 +1,3 @@\n+import { x } from 'x';\n+interface Z {}\n`), null);
		const hunk = meaningfulHunk(`${header}@@ -1,2 +1,3 @@\n import a from 'a';\n+import b from 'b';\n@@ -40,3 +41,4 @@\n function run() {\n-	return old();\n+	const value = next();\n+	return value;\n }\n`);
		assert.deepEqual(hunk?.slice(0, 2), ['@@ -40,3 +41,4 @@', ' function run() {']);
		assert.equal(meaningfulHunk(`${header}@@ -1,1 +1,2 @@\n-	return old();\n+	return fresh();\n`)?.length, 3);
	});

	test('a deleted file gives no excerpt, and an excerpt starts at the first line that is behaviour, with its @@ numbers moved', () => {
		const header = 'diff --git a/x.ts b/x.ts\nindex 1..2 100644\n--- a/x.ts\n+++ b/x.ts\n';
		assert.equal(meaningfulHunk('diff --git a/x.ts b/x.ts\ndeleted file mode 100644\n--- a/x.ts\n+++ /dev/null\n@@ -1,3 +0,0 @@\n-const a = 1;\n-const b = 2;\n-const c = 3;\n'), null);
		const hunk = meaningfulHunk(`${header}@@ -10,8 +10,8 @@ top\n // old note\n-// a comment\n+// a better comment\n context line\n-	return old();\n+	return fresh();\n+	log(fresh);\n tail\n`);
		assert.deepEqual(hunk, ['@@ -12,3 +12,4 @@ top', ' context line', '-	return old();', '+	return fresh();', '+	log(fresh);', ' tail']);
	});

	test('a hunk is cut at seven lines and a diff line cannot start a code fence', () => {
		const long = ['@@ -1,30 +1,30 @@', ...Array.from({ length: 40 }, (_, at) => `+line ${at}`)];
		const cut = hunkLines(long);
		assert.equal(cut.length, 7);
		assert.match(cut.at(-1) ?? '', /^@@ cut/);
		assert.deepEqual(hunkLines(['@@ -1 +1 @@', '+a\u0007b']), ['@@ -1 +1 @@', '+ab']);
		const changes = { commit: 'a'.repeat(40), subject: 'S', files: [{ file: 'src/x.ts', added: 1, removed: 0 }], testFiles: 0, hunk: { file: 'src/x.ts', lines: ['@@ -1 +1 @@', '+<script>alert(1)</script>'] }, item: '' };
		const card = buildSessionSummary(input([task({ changes })]));
		assert.match(card.body, /```diff\n@@ -1 \+1 @@\n\+<script>alert\(1\)<\/script>\n```/, 'inside the fence it is text for the page, which renders a code block as text');
	});

	test('tests are named nowhere: their count is one short line, the totals leave them out, and a task with only tests shows only that line', () => {
		const sha = 'd'.repeat(40);
		const withCode = { commit: sha, subject: 'S', files: [{ file: 'src/a.ts', added: 4, removed: 2 }], testFiles: 3, hunk: null, item: '20261201-review-card' };
		const onlyTests = { commit: 'e'.repeat(40), subject: 'S', files: [], testFiles: 2, hunk: null, item: '' };
		const card = buildSessionSummary(input([task({ id: 'a-1', changes: withCode }), task({ id: 'a-2', changes: onlyTests })]));
		const section = card.body.slice(card.body.indexOf('## Code changes'));
		assert.match(section, /#### a-1 Title · \[`dddddddd`\]\(#commit\/d{40}\) · \[View diff\]\(#commit\/d{40}\) · \[`20261201-review-card`\]\(#review\/20261201-review-card\) \{#code-alpha-a-1\}/);
		assert.match(section, /- 1 file, \+4 -2 \(tests excluded\): /);
		assert.match(section, /\[`src\/a\.ts`\]\(#commit\/d{40}\/src\/a\.ts\) \+4 -2, \+ 3 test files/);
		assert.match(section, /#### a-2 Title · \[`eeeeeeee`\][^\n]* \{#code-alpha-a-2\}\n- Why: [^\n]*\n- \+ 2 test files\n/);
		assert.doesNotMatch(section, /\.test\.|\/test\//);
	});

	describe('written from git', () => {
		let base: string;
		let stateDir: string;
		let repo: string;
		const sha: Record<string, string> = {};
		const lines = (marker: string, count: number): string => Array.from({ length: count }, (_, at) => `${marker} ${at}`).join('\n');
		const put = (file: string, text: string) => {
			mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
			writeFileSync(path.join(repo, file), `${text}\n`);
		};
		const commit = (name: string, message: string) => {
			git(repo, 'add', '-A');
			git(repo, 'commit', '-q', '-m', message);
			sha[name] = git(repo, 'rev-parse', 'HEAD').stdout.trim();
		};

		beforeEach(() => {
			base = mkdtempSync(path.join(tmp, 'cbase-'));
			stateDir = mkdtempSync(path.join(tmp, 'cstate-'));
			repo = mkdtempSync(path.join(tmp, 'crepo-'));
			git(repo, 'init', '-q', '-b', 'main');
			git(repo, 'commit', '--allow-empty', '-q', '-m', 'root commit');
			sha.root = git(repo, 'rev-parse', 'HEAD').stdout.trim();
			put('src/a.ts', lines('alpha', 30));
			put('src/b.ts', lines('bravo', 10));
			put('test/a.test.ts', lines('TESTLINE', 50));
			put('specs/x.md', lines('SPECLINE', 40));
			put('bun.lock', lines('LOCKLINE', 60));
			for (let at = 0; at < 6; at += 1) put(`src/small-${at}.ts`, `small ${at}`);
			commit('big', 'the big change');
			put('src/a.ts', `${lines('alpha', 2)}\nbeta changed 2\nbeta changed 3\n${lines('alpha', 30).split('\n').slice(4).join('\n')}`);
			commit('modify', 'Alpha behaviour changes in a.ts');
			put('test/a.test.ts', lines('TESTLINE two', 5));
			commit('tests', 'Only tests');
			put('src/b.ts', `import one from 'one';\nimport two from 'two';\nexport type Three = string;\n${lines('bravo', 10)}`);
			commit('imports', 'Only imports and a type');
			createProject(base, { id: 'proj', title: 'Proj', ...caller });
			const dir = createPlan(base, { id: 'alpha', title: 'Alpha plan' });
			addPlans(base, 'proj', ['alpha'], caller);
			writeFileSync(path.join(dir, 'plan.json'), JSON.stringify({ tasks: [{ id: 'k-1', title: 'Big', status: 'done' }, { id: 'k-2', title: 'Unreadable', status: 'done' }, { id: 'k-3', title: 'Not merged', status: 'ready' }, { id: 'k-4', title: 'Modify', status: 'done' }, { id: 'k-5', title: 'Tests only', status: 'done' }, { id: 'k-6', title: 'Imports only', status: 'done' }] }));
			writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ meta: {}, tasks: [], findings: [], log: [{ at: '2026-12-02T08:00:00.000Z', kind: 'decision', text: 'Do k-4 now: the user wants alpha changed' }] }));
			const store = createPendingStore({ root: dir, dbPath: '', useDb: false });
			store.addItem({ kind: 'review', title: 'Big', body: '## Summary\n\nThe big change lands.\n', task: 'k-1', commits: sha.big, trace: 'tr_testtrace01' });
			store.addItem({ kind: 'review', title: 'Root', body: 'Done', task: 'k-2', commits: sha.root, trace: 'tr_testtrace01' });
			store.addItem({ kind: 'review', title: 'Modify', body: '## Summary\n\nAlpha now reports the changed value.\n', task: 'k-4', commits: sha.modify, trace: 'tr_testtrace01' });
			store.addItem({ kind: 'review', title: 'Tests', body: 'Done', task: 'k-5', commits: sha.tests, trace: 'tr_testtrace01' });
			store.addItem({ kind: 'review', title: 'Imports', body: 'Done', task: 'k-6', commits: sha.imports, trace: 'tr_testtrace01' });
			const file = autopilotSwitchPath(stateDir, 'proj');
			mkdirSync(path.dirname(file), { recursive: true });
			const content: AutopilotSwitchFile = { v: 1, on: true, since: '2026-12-01T09:00:00.000Z', nonce: 'a'.repeat(32), plan: 'alpha', takes: [] };
			writeFileSync(file, JSON.stringify(content));
		});

		const written = (): { body: string; section: string; dir: string; item: string } => {
			const result = defined(writeSessionSummary({ dataDir: base, stateDir, projectId: 'proj', reason: 'done', plans: ['alpha'], repoRoot: repo }), 'the summary');
			const dir = extraPlanDir(base, 'alpha');
			const body = defined(createPendingStore({ root: dir, dbPath: '', useDb: false }).readItem(result.item), 'item').body;
			return { body, section: body.slice(body.indexOf('## Code changes')), dir, item: result.item };
		};

		test('lists the non-test files with counts and links, counts tests in one line, links View diff, and says "diff not available" for an unreadable merge', () => {
			const { section } = written();
			assert.match(section, new RegExp(`#### k-1 Big · \\[\`${sha.big?.slice(0, 8)}\`\\]\\(#commit/${sha.big}\\) · \\[View diff\\]\\(#commit/${sha.big}\\)[^\\n]* \\{#code-alpha-k-1\\}`));
			assert.match(section, /- 10 files, \+\d+ -0 \(tests excluded\): /);
			assert.match(section, new RegExp(`\\[\`src/a\\.ts\`\\]\\(#commit/${sha.big}/src/a\\.ts\\) \\+30 -0`));
			assert.match(section, /and 7 more files, \+ 1 test file/);
			assert.doesNotMatch(section, /a\.test\.ts|TESTLINE/, 'no test file is named or shown');
			assert.match(section, /#### k-2 Unreadable \{#code-alpha-k-2\}\n- diff not available/);
			assert.doesNotMatch(section, /#### k-3/, 'a task with nothing merged has no entry');
		});

		test('shows a meaningful excerpt of a modified file with the commit subject as its caption; a new file, imports and a type give none', () => {
			const { section } = written();
			const entry = (id: string): string => {
				const at = section.indexOf(`#### ${id} `);
				const next = section.indexOf('#### ', at + 5);
				return section.slice(at, next === -1 ? undefined : next);
			};
			assert.match(entry('k-4'), /- Excerpt of \[`src\/a\.ts`\]\(#commit\/[0-9a-f]{40}\/src\/a\.ts\), Alpha behaviour changes in a\.ts:\n```diff\n@@ [^\n]*\n[\s\S]*\+beta changed 2/);
			assert.doesNotMatch(entry('k-1'), /```diff/, 'a new file has no excerpt');
			assert.doesNotMatch(entry('k-6'), /```diff/, 'imports and a type declaration give no excerpt');
			const blocks = [...section.matchAll(/```diff\n([\s\S]*?)\n```/g)].map((match) => match[1] ?? '');
			assert.ok(blocks.length >= 1 && blocks.every((block) => block.split('\n').length <= 7));
		});

		test('a task whose only changes are tests shows only "+ N test files"', () => {
			const { section } = written();
			const entry = section.slice(section.indexOf('#### k-5 '), section.indexOf('#### k-6 '));
			assert.match(entry, /\n- \+ 1 test file\n$/);
			assert.doesNotMatch(entry, /\[`[^`]*`\]\(#commit\/[0-9a-f]{40}\/.+\)/, 'no file link');
			assert.doesNotMatch(entry, /```diff/);
		});

		test('each entry says why: the decision log line that names the task, the merge record, or (not recorded)', () => {
			const { section } = written();
			assert.match(section, /#### k-4 Modify [^\n]*\{#code-alpha-k-4\}\n- Why: Do k-4 now: the user wants alpha changed \(decision log\) Merge record: Alpha now reports the changed value\./);
			assert.match(section, /#### k-1 Big [^\n]*\{#code-alpha-k-1\}\n- Why: Merge record: The big change lands\./);
			assert.match(section, /#### k-5 Tests only [^\n]*\{#code-alpha-k-5\}\n- Why: Tests only \(the task's title\)/);
		});

		test('a task with a linked ticket shows the ticket\'s Why; a task with neither shows "(not recorded)"', () => {
			const dir = extraPlanDir(base, 'alpha');
			const store = createPendingStore({ root: dir, dbPath: '', useDb: false });
			const ticket = store.addItem({ kind: 'ticket', title: 'Improve k-6', body: '## Why\n\nReaders lose their place when the list reloads.\n', improves: ['k-6'], trace: 'tr_testtrace01' });
			const plan = JSON.parse(readFileSync(path.join(dir, 'plan.json'), 'utf8')) as { tasks: { id: string; title: string; status: string }[] };
			plan.tasks.push({ id: 'k-7', title: '', status: 'done' });
			writeFileSync(path.join(dir, 'plan.json'), JSON.stringify(plan));
			store.addItem({ kind: 'review', title: 'Seven', body: 'Done', task: 'k-7', commits: sha.imports, trace: 'tr_testtrace01' });
			const { section } = written();
			assert.match(section, new RegExp(`#### k-6 Imports only [^\\n]*\\n- Why: Readers lose their place when the list reloads\\. \\(\\[\`${ticket}\`\\]\\(#review/${ticket}\\)\\)`));
			assert.match(section, /#### k-7 - [^\n]*\{#code-alpha-k-7\}\n- Why: \(not recorded\)/);
		});

		test('proof: screenshots on a linked card are copied into the summary (two per task, eight per card) and the Proof cell counts them', () => {
			const dir = extraPlanDir(base, 'alpha');
			const store = createPendingStore({ root: dir, dbPath: '', useDb: false });
			const png = Buffer.from('89504e470d0a1a0a', 'hex');
			const card = store.addItem({ kind: 'review', title: 'With shots', body: '## Summary\n\nShots.\n\n![First view](attachments/one.png)\n![Second view](attachments/two.png)\n![Third view](attachments/three.png)\n', task: 'k-1', trace: 'tr_testtrace01' });
			mkdirSync(path.join(dir, 'attachments', card), { recursive: true });
			for (const name of ['one', 'two', 'three']) writeFileSync(path.join(dir, 'attachments', card, `${name}.png`), png);
			symlinkSync(path.join(dir, 'attachments', card, 'one.png'), path.join(dir, 'attachments', card, 'link.png'));
			const { body, item } = written();
			assert.match(body, /Big \| \d+ \| \d+ \| #code-alpha-k-1\n/);
			assert.match(body, /### Proof\n\n\*\*k-1\*\* Big\n\n!\[First view\]\(attachments\/proof-1\.png\)\n!\[Second view\]\(attachments\/proof-2\.png\)\n/);
			assert.doesNotMatch(body, /Third view|link\.png/);
			const folder = path.join(dir, 'attachments', item);
			assert.deepEqual(readdirSync(folder).sort(), ['proof-1.png', 'proof-2.png']);
			assert.doesNotMatch(body, /\*\*k-2\*\*/, 'a task with no screenshot has no proof entry');
		});
	});
});

describe('writeSessionSummary', () => {
	let base: string;
	let stateDir: string;
	let repo: string;
	let worktree: string;
	let mergedSha: string;
	const switchFile = (on: boolean, takes: AutopilotTake[]) => {
		const file = autopilotSwitchPath(stateDir, 'proj');
		mkdirSync(path.dirname(file), { recursive: true });
		const content: AutopilotSwitchFile = { v: 1, on, since: '2026-12-01T09:00:00.000Z', nonce: 'a'.repeat(32), plan: 'alpha', takes };
		writeFileSync(file, JSON.stringify(content));
	};
	const take = (extra: Partial<AutopilotTake>): AutopilotTake => ({ item: 'q-one', plan: 'alpha', task: '1-1', kind: 'design', option: 'Small change', optionsHash: 'h', progress: 'none', at: '2026-12-01T10:00:00.000Z', ...extra });
	const inbox = (plan: string) => createPendingStore({ root: extraPlanDir(base, plan), dbPath: '', useDb: false }).scanWithArchive();
	const projectDirOf = () => projectDir(base, 'proj');

	beforeEach(() => {
		base = mkdtempSync(path.join(tmp, 'base-'));
		stateDir = mkdtempSync(path.join(tmp, 'state-'));
		repo = mkdtempSync(path.join(tmp, 'repo-'));
		git(repo, 'init', '-q', '-b', 'main');
		git(repo, 'commit', '--allow-empty', '-q', '-m', 'first');
		git(repo, 'commit', '--allow-empty', '-q', '-m', 'task one lands in main');
		mergedSha = git(repo, 'rev-parse', 'HEAD').stdout.trim();
		worktree = path.join(tmp, `wt-${path.basename(repo)}`);
		git(repo, 'worktree', 'add', '-q', '-b', 'feature-two', worktree);
		git(worktree, 'commit', '--allow-empty', '-q', '-m', 'task two work not merged');
		createProject(base, { id: 'proj', title: 'Proj', ...caller });
		const dir = createPlan(base, { id: 'alpha', title: 'Alpha plan' });
		addPlans(base, 'proj', ['alpha'], caller);
		writeFileSync(path.join(dir, 'plan.json'), JSON.stringify({ tasks: [{ id: '1-1', title: 'First task', status: 'done' }, { id: '1-2', title: 'Second task', status: 'running' }, { id: '1-3', title: 'Third task', status: 'pending', depends_on: ['1-2'] }] }));
		writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ meta: {}, tasks: [], findings: [], log: [{ at: '2026-12-02T08:00:00.000Z', kind: 'decision', text: 'Keep sqlite for the index' }, { at: '2026-12-02T09:00:00.000Z', kind: 'event', text: 'not a decision' }] }));
		const store = createPendingStore({ root: dir, dbPath: '', useDb: false });
		const question = store.addItem({ kind: 'question', title: 'Which size', body: '## Question\n\nWhich?\n\n## Options\n\n- **Small change** (recommended): small.\n- **Rewrite**: big.\n\n## Recommendation\n\nTake the small change because it is cheap and reversible.\n', trace: 'tr_testtrace01' });
		assert.ok(store.discard(question, { outcome: 'autopilot', reason: 'taken by autopilot: Small change' }).ok);
		store.addItem({ kind: 'review', title: 'Task one', body: 'Done', task: '1-1', commits: mergedSha, trace: 'tr_testtrace01' });
		const peer: PeerEntry = { key: 'a'.repeat(32), owner: { kind: 'project', id: 'proj' }, role: 'task-peer', plan: 'alpha', taskPlan: 'alpha', tasks: ['1-2'], dispatchIds: ['d1', 'd2'], worktree: path.basename(worktree), mode: 'terminal', openedBy: 'main', openedAt: new Date().toISOString(), trace: 'tr_testtrace01', state: 'opened', sessionIds: [], transcriptPaths: [] };
		writeTestRegistry(stateDir, { plans: {}, projects: { proj: { sessionId: 's1', terminal: null, registeredAt: '', peers: { [peer.key]: peer } } }, workers: [] });
		switchFile(true, [take({ item: question })]);
	});

	test("a pause fills the sections in order: at a glance, the decision log, the take with the card's reason, a merged and an unmerged task, the running peer and how to resume", () => {
		const written = defined(writeSessionSummary({ dataDir: base, stateDir, projectId: 'proj', reason: 'paused', why: 'going to lunch', repoRoot: repo }), 'the summary');
		assert.equal(written.title, 'Session summary: alpha (paused)');
		assert.equal(written.plan, 'alpha');
		const card = defined(inbox('alpha').find((item) => item.id === written.item), 'the filed item');
		assert.deepEqual([card.kind, card.status], ['summary', 'pending']);
		const { body } = card;
		const headings = [...body.matchAll(/^## (.+)$/gm)].map((match) => match[1]);
		assert.deepEqual(headings, ['At a glance', 'Timeline', 'What was done', 'Code changes', 'Pause and resume plan']);
		assert.match(body, /Written because you asked to pause: going to lunch\./);
		assert.match(body, /2026-12-02T08:00 \| decision \| You decided: Keep sqlite for the index \| -\n/);
		assert.doesNotMatch(body, /not a decision/);
		assert.match(body, /2026-12-01T10:00 \| choice \| Autopilot took "Small change" on: Which\? \| #review\/\S+\n/);
		assert.match(body, /```summary-progress\nalpha: Alpha plan \| 1 \| 3\n```/);
		assert.match(body, /```summary-chips\n1-2 Second task \(1 commit not merged\) \| running\n1-3 Third task \| pending\n```/);
		assert.match(body, new RegExp(`^#### 1-1 First task · \\[\`${mergedSha.slice(0, 8)}\`\\]\\(#commit/${mergedSha}\\)`, 'm'));
		assert.match(body, /task peer on 1-2 \(plan alpha\): opened, child worktree wt-.*, 2 dispatches/);
		assert.match(body, /- alpha `1-2` \(running\): wait for the peer on it .*Then merge branch feature-two \(1 commit not in main\)/);
		assert.match(body, /- alpha `1-3` \(pending\): waits for `1-2`; then /);
		assert.match(body, /To resume, say \*\*resume\*\* in the chat/);
		const event = defined(readTraceEvents(extraPlanDir(base, 'alpha')).find((entry) => entry.action === 'item.add' && entry.target === `pending:${written.item}`), 'the trace event');
		assert.match(event.detail ?? '', /^summary: Session summary: alpha \(paused\)/);
	});

	test('a pause with the switch off writes nothing, and neither does a missing switch file', () => {
		switchFile(false, []);
		assert.equal(writeSessionSummary({ dataDir: base, stateDir, projectId: 'proj', reason: 'paused', onlyWhileOn: true, repoRoot: repo }), null);
		assert.equal(writeSessionSummary({ dataDir: base, stateDir: mkdtempSync(path.join(tmp, 'empty-')), projectId: 'proj', reason: 'paused', repoRoot: repo }), null);
	});

	test('a plan done with the switch off and no take in it writes nothing; one with a take writes the done card', () => {
		switchFile(false, [take({ plan: 'other', item: 'q-x' })]);
		assert.equal(writeSessionSummary({ dataDir: base, stateDir, projectId: 'proj', reason: 'done', plans: ['alpha'], repoRoot: repo }), null);
		switchFile(false, [take({ item: 'q-y' })]);
		const written = defined(writeSessionSummary({ dataDir: base, stateDir, projectId: 'proj', reason: 'done', plans: ['alpha'], repoRoot: repo }), 'the done summary');
		assert.equal(written.title, 'Session summary: alpha (done)');
		assert.match(defined(inbox('alpha').find((item) => item.id === written.item), 'item').body, /Written because a plan is done\./);
	});

	test('the switch turned off writes the card for the plans the switch and its takes name', () => {
		const written = defined(writeSessionSummary({ dataDir: base, stateDir, projectId: 'proj', reason: 'switch off', repoRoot: repo }), 'the summary');
		assert.equal(written.title, 'Session summary: alpha (switch off)');
	});

	test('a status update writes the card with reason status (no pause wording), then a second one updates the same unread card', () => {
		const first = defined(writeSessionSummary({ dataDir: base, stateDir, projectId: 'proj', reason: 'status', why: 'status update', onlyWhileOn: true, repoRoot: repo }), 'the summary');
		assert.equal(first.title, 'Session summary: alpha (status)');
		const second = defined(writeSessionSummary({ dataDir: base, stateDir, projectId: 'proj', reason: 'status', why: 'status update', onlyWhileOn: true, repoRoot: repo }), 'the summary again');
		assert.equal(second.item, first.item);
	});

	test('a card is rendered again in place: same id, trace and reason, the new record in its body; refused for another kind and for a card no longer in Pending review', () => {
		const written = defined(writeSessionSummary({ dataDir: base, stateDir, projectId: 'proj', reason: 'paused', why: 'lunch', repoRoot: repo }), 'the summary');
		const store = createPendingStore({ root: extraPlanDir(base, 'alpha'), dbPath: '', useDb: false });
		const before = defined(store.readItem(written.item), 'the card');
		assert.doesNotMatch(before.body, /a lesson logged afterwards/);
		const logFile = path.join(extraPlanDir(base, 'alpha'), 'state.json');
		const state = JSON.parse(readFileSync(logFile, 'utf8')) as { log: object[] };
		state.log.unshift({ at: new Date(Date.now() + 1000).toISOString(), kind: 'lesson', text: 'a lesson logged afterwards | its cause | its fix | origin: work' });
		writeFileSync(logFile, JSON.stringify(state));
		const again = resummarizeSession({ dataDir: base, stateDir, projectId: 'proj', item: written.item, repoRoot: repo });
		assert.deepEqual([again.item, again.title], [written.item, written.title]);
		const after = defined(store.readItem(written.item), 'the card again');
		assert.deepEqual([after.id, after.trace, after.kind, after.status, after.title], [before.id, before.trace, 'summary', 'pending', before.title]);
		assert.match(after.body, /a lesson logged afterwards/);
		assert.ok(after.edited, 'the edit time is set, as pending.ts edit does');
		const event = readTraceEvents(extraPlanDir(base, 'alpha')).find((entry) => entry.action === 'item.edit' && entry.target === `pending:${written.item}`);
		assert.ok(event, 'a trace event records it');
		const question = defined(store.scanWithArchive().find((item) => item.kind === 'question'), 'a question card');
		assert.throws(() => resummarizeSession({ dataDir: base, stateDir, projectId: 'proj', item: question.id, repoRoot: repo }), /not a session summary/);
		assert.equal(store.markRead(written.item).ok, true);
		assert.throws(() => resummarizeSession({ dataDir: base, stateDir, projectId: 'proj', item: written.item, repoRoot: repo }), /no longer in Pending review/);
		assert.throws(() => resummarizeSession({ dataDir: base, stateDir, projectId: 'proj', item: 'no-such-card', repoRoot: repo }), /no session summary/);
	});
	describe('one unread card per autopilot session', () => {
		const run = (reason: 'paused' | 'done' | 'switch off' | 'all done', extra: { plans?: string[] } = {}) => writeSessionSummary({ dataDir: base, stateDir, projectId: 'proj', reason, repoRoot: repo, ...extra });
		const summaries = () => inbox('alpha').filter((item) => item.kind === 'summary');
		const wait = () => {
			const until = Date.now() + 5;
			while (Date.now() < until) {
				// created times differ by a millisecond at least
			}
		};

		test('a second trigger while the card is unread updates it in place: same id and trace, reasons in order, an item.edit event; no second card', () => {
			const first = defined(run('paused'), 'the pause card');
			const before = defined(summaries()[0], 'the card');
			const second = defined(run('switch off'), 'the second trigger');
			assert.equal(second.item, first.item);
			assert.equal(summaries().length, 1);
			const after = defined(summaries()[0], 'the card again');
			assert.deepEqual([after.id, after.trace, after.status], [before.id, before.trace, 'pending']);
			assert.equal(after.title, 'Session summary: alpha (paused, then switch off)');
			assert.match(after.body, /Written because you asked to pause, then you turned the autopilot switch off\./);
			const event = defined(readTraceEvents(extraPlanDir(base, 'alpha')).find((entry) => entry.action === 'item.edit' && entry.target === `pending:${first.item}`), 'the edit event');
			assert.match(event.detail ?? '', /^summary updated by switch off/);
		});

		test('a card the user marked read is left alone: the next trigger files a new card', () => {
			const first = defined(run('paused'), 'the pause card');
			assert.equal(createPendingStore({ root: extraPlanDir(base, 'alpha'), dbPath: '', useDb: false }).markRead(first.item).ok, true);
			const second = defined(run('switch off'), 'the new card');
			assert.notEqual(second.item, first.item);
			assert.equal(summaries().filter((item) => item.status === 'pending').length, 1);
			assert.equal(second.title, 'Session summary: alpha (switch off)');
		});

		test('two unread cards from two switch-ons fold into one: the newest is kept, the window starts at the oldest start, the old one is archived as merged', () => {
			const planStore = createPendingStore({ root: extraPlanDir(base, 'alpha'), dbPath: '', useDb: false });
			const earlier = planStore.addItem({ kind: 'summary', title: 'Session summary: alpha (switch off)', body: 'earlier switch-on', trace: 'tr_earlierearl1', windowFrom: '2026-11-30T08:00:00.000Z', windowTo: '2026-11-30T12:00:00.000Z' });
			wait();
			const current = planStore.addItem({ kind: 'summary', title: 'Session summary: alpha (paused)', body: 'current switch-on', trace: 'tr_currentcurr1', windowFrom: '2026-12-01T09:00:00.000Z', windowTo: '2026-12-01T11:00:00.000Z' });
			wait();
			const written = defined(run('switch off'), 'the next write');
			assert.equal(written.item, current);
			const old = defined(planStore.scanWithArchive().find((item) => item.id === earlier), 'the earlier card');
			assert.deepEqual([old.status, old.outcome, old.reason], ['done', 'merged', `merged into ${current}`]);
			assert.equal(summaries().filter((item) => item.status === 'pending').length, 1);
			assert.equal(defined(planStore.scanWithArchive().find((item) => item.id === current), 'the kept card').windowFrom, '2026-11-30T08:00:00.000Z');
		});

		test('an unread Autopilot summary review card is folded into the session summary; a read summary card is never touched', () => {
			const planStore = createPendingStore({ root: extraPlanDir(base, 'alpha'), dbPath: '', useDb: false });
			const review = planStore.addItem({ kind: 'review', title: 'Autopilot summary: 2 choices in alpha', body: 'choices', trace: 'tr_choicechoi1' });
			const readCard = planStore.addItem({ kind: 'summary', title: 'Session summary: alpha (paused)', body: 'read body', trace: 'tr_readreadrea1' });
			assert.equal(planStore.markRead(readCard).ok, true);
			const written = defined(run('switch off'), 'the write');
			const gone = defined(planStore.scanWithArchive().find((item) => item.id === review), 'the review card');
			assert.deepEqual([gone.status, gone.outcome, gone.reason], ['done', 'merged', `merged into ${written.item}`]);
			assert.notEqual(written.item, readCard);
			const read = defined(planStore.scanWithArchive().find((item) => item.id === readCard), 'the read card');
			assert.equal(read.body, 'read body');
			assert.equal(read.outcome, 'user-read');
		});

		test('two unread cards of one session are merged by the next write: the newest is kept and re-rendered over both, the other is archived as merged', () => {
			const planStore = createPendingStore({ root: extraPlanDir(base, 'alpha'), dbPath: '', useDb: false });
			const projectStore = createPendingStore({ root: projectDirOf(), dbPath: '', useDb: false });
			const older = projectStore.addItem({ kind: 'summary', title: 'Session summary: proj (all done)', body: 'older body', trace: 'tr_olderolder1' });
			wait();
			const newer = planStore.addItem({ kind: 'summary', title: 'Session summary: alpha (paused)', body: 'newer body', trace: 'tr_newernewer1' });
			const written = defined(run('switch off'), 'the merging write');
			assert.equal(written.item, newer);
			const kept = defined(planStore.readItem(newer), 'the kept card');
			assert.equal(kept.trace, 'tr_newernewer1');
			assert.equal(kept.status, 'pending');
			assert.equal(kept.title, 'Session summary: alpha, proj (all done, then paused, then switch off)');
			assert.doesNotMatch(kept.body, /newer body/);
			const gone = defined(projectStore.scanWithArchive().find((item) => item.id === older), 'the other card');
			assert.deepEqual([gone.status, gone.outcome, gone.reason], ['done', 'merged', `merged into ${newer}`]);
			assert.equal(summaries().length, 1);
		});

		test('re-rendering a card also folds in the other unread cards of its session', () => {
			const planStore = createPendingStore({ root: extraPlanDir(base, 'alpha'), dbPath: '', useDb: false });
			const projectStore = createPendingStore({ root: projectDirOf(), dbPath: '', useDb: false });
			const older = projectStore.addItem({ kind: 'summary', title: 'Session summary: proj (all done)', body: 'older body', trace: 'tr_olderolder1' });
			wait();
			const newer = planStore.addItem({ kind: 'summary', title: 'Session summary: alpha (paused)', body: 'newer body', trace: 'tr_newernewer1' });
			const done = resummarizeSession({ dataDir: base, stateDir, projectId: 'proj', item: older, repoRoot: repo });
			assert.equal(done.item, older, 'the named card is the one kept');
			const kept = defined(projectStore.readItem(older), 'the named card');
			assert.equal(kept.title, 'Session summary: alpha, proj (all done, then paused)');
			const folded = defined(planStore.scanWithArchive().find((item) => item.id === newer), 'the folded card');
			assert.deepEqual([folded.status, folded.outcome], ['done', 'merged']);
		});

		describe('the window start', () => {
			const SWITCH_ON = '2026-12-01T09:00:00.000Z';
			const planStore = () => createPendingStore({ root: extraPlanDir(base, 'alpha'), dbPath: '', useDb: false });
			const projectStore = () => createPendingStore({ root: projectDirOf(), dbPath: '', useDb: false });

			test('folding two cards keeps the earliest stored start, and the card stores it', () => {
				const older = projectStore().addItem({ kind: 'summary', title: 'Session summary: proj (all done)', body: 'older', trace: 'tr_olderolder1', windowFrom: '2026-12-01T09:30:00.000Z' });
				wait();
				const newer = planStore().addItem({ kind: 'summary', title: 'Session summary: alpha (paused)', body: 'newer', trace: 'tr_newernewer1', windowFrom: '2026-12-01T12:00:00.000Z' });
				const written = defined(run('switch off'), 'the fold');
				assert.equal(written.item, newer);
				assert.equal(defined(planStore().readItem(newer), 'kept').windowFrom, '2026-12-01T09:30:00.000Z');
				assert.match(defined(planStore().readItem(newer), 'kept').body, /Window: from 2026-12-01 09:30 to /);
				assert.equal(defined(projectStore().scanWithArchive().find((item) => item.id === older), 'folded').outcome, 'merged');
			});

			test('a card archived as merged does not bound the next window, and a re-render keeps the stored start', () => {
				const first = defined(run('paused'), 'first card');
				assert.equal(defined(planStore().readItem(first.item), 'first').windowFrom, SWITCH_ON);
				wait();
				const second = planStore().addItem({ kind: 'summary', title: 'Session summary: alpha (all done)', body: 'later', trace: 'tr_laterlater1' });
				resummarizeSession({ dataDir: base, stateDir, projectId: 'proj', item: second, repoRoot: repo });
				const kept = defined(planStore().readItem(second), 'kept');
				assert.equal(kept.windowFrom, SWITCH_ON, 'the folded card was merged, the start stays the switch-on time');
				assert.equal(defined(planStore().readItem(first.item), 'folded').outcome, 'merged');
				const third = planStore().addItem({ kind: 'summary', title: 'Session summary: alpha (paused)', body: 'x', trace: 'tr_thirdthird1' });
				resummarizeSession({ dataDir: base, stateDir, projectId: 'proj', item: second, repoRoot: repo });
				assert.equal(defined(planStore().readItem(second), 'again').windowFrom, SWITCH_ON);
				assert.equal(defined(planStore().scanWithArchive().find((item) => item.id === third), 'third').outcome, 'merged');
				resummarizeSession({ dataDir: base, stateDir, projectId: 'proj', item: second, repoRoot: repo });
				assert.equal(defined(planStore().readItem(second), 'once more').windowFrom, SWITCH_ON, 'a re-render keeps windowFrom');
			});

			test('a card the user marked read ends the previous window', () => {
				const first = defined(run('paused'), 'first card');
				const readAt = defined(planStore().readItem(first.item), 'first').created;
				assert.equal(planStore().markRead(first.item).ok, true);
				wait();
				const second = defined(run('switch off'), 'second card');
				assert.equal(defined(planStore().readItem(second.item), 'second').windowFrom, readAt);
			});

			test('a card written before windowFrom is stored takes the switch-on time, not a merged card', () => {
				const merged = projectStore().addItem({ kind: 'summary', title: 'Session summary: proj (all done)', body: 'a', trace: 'tr_olderolder1' });
				wait();
				const kept = planStore().addItem({ kind: 'summary', title: 'Session summary: alpha (paused)', body: 'b', trace: 'tr_newernewer1' });
				resummarizeSession({ dataDir: base, stateDir, projectId: 'proj', item: kept, repoRoot: repo });
				assert.equal(defined(planStore().readItem(kept), 'kept').windowFrom, SWITCH_ON);
				wait();
				const later = planStore().addItem({ kind: 'summary', title: 'Session summary: alpha (all done)', body: 'c', trace: 'tr_laterlater1' });
				resummarizeSession({ dataDir: base, stateDir, projectId: 'proj', item: later, repoRoot: repo });
				assert.equal(defined(planStore().readItem(later), 'later').windowFrom, SWITCH_ON);
				assert.equal(defined(projectStore().scanWithArchive().find((item) => item.id === merged), 'merged').outcome, 'merged');
			});

			test('an update in place moves windowTo forward, and a fold keeps the latest windowTo', () => {
				const first = defined(run('paused'), 'first card');
				const before = defined(planStore().readItem(first.item), 'first').windowTo ?? '';
				assert.match(before, /^\d{4}-\d\d-\d\dT/);
				wait();
				run('all done');
				const after = defined(planStore().readItem(first.item), 'after').windowTo ?? '';
				assert.ok(after > before, 'the later trigger moved the end');
				const old = planStore().addItem({ kind: 'summary', title: 'Session summary: alpha (all done)', body: 'x', trace: 'tr_olderolder1', windowFrom: SWITCH_ON, windowTo: '2999-01-01T00:00:00.000Z' });
				run('switch off');
				assert.equal(defined(planStore().readItem(old), 'kept').windowTo, '2999-01-01T00:00:00.000Z', 'the newest card is kept and ends at the latest end');
				assert.equal(defined(planStore().scanWithArchive().find((item) => item.id === first.item), 'folded').outcome, 'merged');
			});

			test('a re-render while the session is open ends at now; after switch-off it keeps the stored end', () => {
				const first = defined(run('paused'), 'first card');
				const created = defined(planStore().readItem(first.item), 'first').created;
				wait();
				resummarizeSession({ dataDir: base, stateDir, projectId: 'proj', item: first.item, repoRoot: repo });
				const open = defined(planStore().readItem(first.item), 'open').windowTo ?? '';
				assert.ok(open > created, 'ends at now, not at the created time');
				assert.match(defined(planStore().readItem(first.item), 'open').body, new RegExp(`to ${open.slice(0, 16).replace('T', ' ')}\\.`));
				switchFile(false, []);
				wait();
				resummarizeSession({ dataDir: base, stateDir, projectId: 'proj', item: first.item, repoRoot: repo });
				assert.equal(defined(planStore().readItem(first.item), 'closed').windowTo, open, 'the session ended: the stored end stays');
			});

			test('the same all-done reason firing again adds no second reason', () => {
				run('all done');
				run('all done');
				assert.equal(defined(summaries()[0], 'the card').title, 'Session summary: alpha (all done)');
			});
		});

		describe('Waited for you reads the recorded reason first', () => {
			const store = () => createPendingStore({ root: extraPlanDir(base, 'alpha'), dbPath: '', useDb: false });
			const ask = (title: string) => store().addItem({ kind: 'question', title, body: 'No recommendation here.\n', trace: 'tr_testtrace01' });
			const waitedLine = (title: string) => defined(defined(run('paused'), 'the card') && summaries()[0], 'the card').body.split('\n').find((line) => line.includes(`| Waited for you: ${title} (`)) ?? '';

			test('the field on the card wins over the trace event and the fallbacks', () => {
				const id = ask('Recorded one');
				assert.equal(store().recordWaited(id, 'kind direction is on the stop list'), true);
				appendTraceEvent(extraPlanDir(base, 'alpha'), { trace: 'tr_testtrace01', plan: 'alpha', actor: 'agent', session: null, action: 'autopilot.waited', target: `item:${id}`, detail: 'a different reason' });
				const card = defined(store().readItem(id), 'the card');
				assert.equal(card.autopilotWaited, 'kind direction is on the stop list');
				assert.match(card.autopilotWaitedAt ?? '', /^\d{4}-\d\d-\d\dT/);
				assert.match(waitedLine('Recorded one'), /\(kind direction is on the stop list\);/);
			});

			test('an old card with only the trace event uses it', () => {
				const id = ask('Traced one');
				appendTraceEvent(extraPlanDir(base, 'alpha'), { trace: 'tr_testtrace01', plan: 'alpha', actor: 'agent', session: null, action: 'autopilot.waited', target: `item:${id}`, detail: 'its Recommendation names another option (one after)' });
				assert.match(waitedLine('Traced one'), /\(its Recommendation names another option \(one after\)\);/);
			});

			test('an old card with neither shows what the card shows, else "not recorded"; nothing is guessed', () => {
				ask('Unrecorded one');
				store().addItem({ kind: 'question', title: 'Has a recommendation', body: '## Recommendation\n\nTake the first.\n', trace: 'tr_testtrace01' });
				assert.match(waitedLine('Has a recommendation'), /\(not recorded\);/);
				assert.match(waitedLine('Unrecorded one'), /\(the card has no Recommendation\);/);
			});
		});

		describe('Cards autopilot handed to you: rule, verdict and counts', () => {
			const store = () => createPendingStore({ root: extraPlanDir(base, 'alpha'), dbPath: '', useDb: false });
			const ask = (title: string) => store().addItem({ kind: 'question', title, body: 'No recommendation here.\n', trace: 'tr_testtrace01' });
			const card = () => defined((defined(run('paused'), 'the card'), summaries()[0]), 'the card').body;

			test('lists each card with its rule and verdict, counts them, and names the open items', () => {
				const necessary = ask('Needs you');
				const falseStop = ask('False stop one');
				const ticketed = ask('False stop two');
				const unsettled = ask('Unsettled one');
				store().recordWaited(necessary, 'kind direction is on the stop list', new Date(), { rule: 'stop-kind', verdict: 'necessary' });
				store().recordWaited(falseStop, 'the word "network" is on the stop list', new Date(), { rule: 'stop-word-soft', verdict: 'needs-check', matched: 'network' });
				assert.equal(store().recordVerdict(falseStop, 'harness-fail', 'the word only named the network add-on'), true);
				store().recordWaited(ticketed, 'the word "public" is on the stop list', new Date(), { rule: 'stop-word-soft', verdict: 'needs-check' });
				assert.equal(store().recordVerdict(ticketed, 'harness-fail', 'a public API name', { ticket: 'imp-9' }), true);
				store().recordWaited(unsettled, 'the word "cap" is on the stop list', new Date(), { rule: 'stop-word-soft', verdict: 'needs-check' });
				const body = card();
				assert.match(body, /## Cards autopilot handed to you\n/);
				assert.match(body, /4 cards autopilot handed to you: 1 necessary, 1 harness fail with a ticket, 1 needs-check still open, 1 harness fail with no ticket yet\./);
				assert.match(body, /\| Needs you \(`[^`]+`\) \| stop-kind \| necessary \| - \|/);
				assert.match(body, /\| False stop two \(`[^`]+`\) \| stop-word-soft \| harness-fail \| imp-9 \|/);
				assert.match(body, /\| False stop one \(`[^`]+`\) \| stop-word-soft \| harness-fail \| - \|/);
				assert.match(body, /Propose a ticket for `[^`]+`: a harness fail with no improvement ticket yet/);
				assert.match(body, /Settle `[^`]+`: its rule is needs-check/);
				assert.match(body, /Waited for you: Needs you \(kind direction is on the stop list; rule stop-kind, necessary\)/);
			});

			test('a harness-fail whose improvement task names the card as its source counts as ticketed', () => {
				const id = ask('Ticketed by source');
				store().recordWaited(id, 'the word "cap" is on the stop list', new Date(), { rule: 'stop-word-soft', verdict: 'needs-check' });
				store().recordVerdict(id, 'harness-fail', 'a false hit on cap');
				const tasks = [{ id: 'imp-1', title: 'Fix it', status: 'pending', kind: 'improvement', improvement: { ticket: 'tk-77', cause: 'c', source: id, proposedBy: { session: 's', trace: 't', repo: 'r' } } }];
				mkdirSync(projectDir(base, 'proj'), { recursive: true });
				writeFileSync(path.join(projectDir(base, 'proj'), 'plan.json'), JSON.stringify({ tasks }));
				assert.match(card(), /\| Ticketed by source \(`[^`]+`\) \| stop-word-soft \| harness-fail \| tk-77 \|/);
				assert.match(card(), /1 card autopilot handed to you: 0 necessary, 1 harness fail with a ticket, 0 needs-check still open\./);
			});

			test('a card that waited with no recorded rule is not counted', () => {
				ask('Old one');
				assert.doesNotMatch(card(), /autopilot handed to you/);
			});
		});

		describe('Waited for you: the stored kind and how the card was answered', () => {
			const store = () => createPendingStore({ root: extraPlanDir(base, 'alpha'), dbPath: '', useDb: false });
			const body = '## Options\n\n- **Remove it (recommended)**: do it.\n- **Keep it**: no.\n\n## Recommendation\n\nRemove it.\n';
			const ask = (title: string, questionKind = '', text = body) => store().addItem({ kind: 'question', title, body: text, trace: 'tr_testtrace01', ...(questionKind ? { questionKind } : {}) });
			const waitedLine = (title: string) => defined(defined(run('paused'), 'the card') && summaries()[0], 'the card').body.split('\n').find((line) => line.includes(`| Waited for you: ${title} (`)) ?? '';
			const close = (id: string, outcome: string, reason = '') => {
				store().moveToPickup(id);
				store().archiveAs(id, { outcome, reason });
			};

			test('a stop kind stored on the card gives "its kind is <kind>, a stop kind"', () => {
				const id = ask('Destroy it', 'destructive');
				assert.equal(defined(store().readItem(id), 'card').questionKind, 'destructive');
				assert.match(waitedLine('Destroy it'), /\(its kind is destructive, a stop kind\);/);
			});

			test('a non-stop kind with no recorded gate reason stays "not recorded"', () => {
				ask('Process one', 'process');
				assert.match(waitedLine('Process one'), /\(not recorded\);/);
			});

			test('the recorded reason still comes before the stored kind', () => {
				const id = ask('Both', 'direction');
				store().recordWaited(id, 'the gate said so');
				assert.match(waitedLine('Both'), /\(the gate said so\);/);
			});

			test('a card with no stored kind and no trace record has no kind to read: not recorded', () => {
				ask('Old one');
				assert.match(waitedLine('Old one'), /\(not recorded\);/);
			});

			test('Complete (user-closed) shows the bolded recommended option, or a plain line without one', () => {
				close(ask('Completed'), 'user-closed');
				close(ask('Completed plain', '', '## Recommendation\n\nGo.\n'), 'user-closed');
				assert.match(waitedLine('Completed'), /you picked the recommended option: Remove it \|/);
				assert.match(waitedLine('Completed plain'), /you completed it \(the recommended option\) \|/);
			});

			test('an answer in chat shows the words, a comment shows its first line, withdrawn shows the reason', () => {
				close(ask('Chatted'), 'answered-in-chat', 'keep it for now');
				const commented = ask('Commented');
				appendFileSync(path.join(extraPlanDir(base, 'alpha'), 'comments.jsonl'), `${JSON.stringify({ type: 'comment', id: 'c_1', trace: 'tr_testtrace01', doc: `pending:${commented}`, block: 0, quote: '', text: 'use option B\nand more', at: new Date().toISOString() })}\n`);
				close(commented, 'resolved');
				store().discard(ask('Taken back'), { outcome: 'withdrawn', reason: 'built already' });
				assert.match(waitedLine('Chatted'), /you answered: keep it for now \|/);
				assert.match(waitedLine('Commented'), /you commented: use option B \|/);
				assert.match(waitedLine('Taken back'), /withdrawn: built already \|/);
			});

			test('a card still in Pending review reads "still waiting"; a closed card with no record reads "answered, not recorded"', () => {
				ask('Pending one');
				close(ask('Closed bare'), 'resolved');
				assert.match(waitedLine('Pending one'), /still waiting for you \|/);
				assert.match(waitedLine('Closed bare'), /answered, not recorded \|/);
			});
		});

		test('the reasons in the title are capped at three, then "…"', () => {
			assert.equal(reasonsText(['paused', 'all done']), 'paused, then all done');
			assert.equal(reasonsText(['paused', 'all done', 'switch off']), 'paused, then all done, then switch off');
			assert.equal(reasonsText(['paused', 'all done', 'switch off', 'done']), 'paused, then all done, then switch off, then …');
			assert.deepEqual(reasonsOfTitle('Session summary: a (paused, then all done, then switch off, then …)'), ['paused', 'all done', 'switch off']);
			assert.equal(summaryTitle(['alpha'], ['paused', 'done']), 'Session summary: alpha (paused, then done)');
			run('paused');
			run('all done');
			run('switch off');
			run('done', { plans: ['alpha'] });
			assert.equal(defined(summaries()[0], 'the card').title, 'Session summary: alpha (paused, then all done, then switch off, then …)');
			assert.equal(summaries().length, 1);
		});
	});

});
