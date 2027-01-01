// Brainstorm asks through the CLIs (`ask.ts`, and the guards in `plan.ts`, `merge.ts`, `close.ts`, `pending.ts pickup`): add, answer, transform, close,
// the read-only rule while an ask is live, and the lift after transform. Run as subprocesses against a throwaway data folder and git repo.
import { findArchivedCard } from '@agent-planner/core/storage/archive-index.ts';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { ASK_CLOSED_OUTCOME, ASK_TRANSFORMED_OUTCOME, askState } from '@agent-planner/core/domain/ask.ts';
import { appendTraceEvent, readTraceEvents } from '@agent-planner/core/domain/trace.ts';
import { createPendingStore } from '@agent-planner/core/storage/pending-store.ts';
import { createPlan, extraPlanDir, updatePlanMeta } from '@agent-planner/core/storage/plans.ts';
import { projectDir } from '@agent-planner/core/storage/locations.ts';
import { readAutopilotSwitch } from '@agent-planner/core/storage/autopilot-switch.ts';
import { createProject } from '@agent-planner/core/storage/projects.ts';
import { ledgerRoot, newMessageId } from '@agent-planner/core/storage/user-messages.ts';
import { ledgerRuntimeOf, userSays } from '@agent-planner/test-support/user-says.ts';
import type { PlanManifest } from '@agent-planner/core/types/plans.ts';
import { parseJson } from '@agent-planner/test-support/json.ts';
import { PNG } from '@agent-planner/test-support/png.ts';
import { captured, defined } from '@agent-planner/test-support/values.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const base = mkdtempSync(path.join(tmpdir(), 'dashboard-ask-'));
afterAll(() => rmSync(base, { recursive: true, force: true }));
const planDir = createPlan(base, { id: 'alpha', title: 'Alpha' });
createProject(base, { id: 'proj', title: 'Project', session: 'sess-0', trace: 'tr_abcdefgh1' });
updatePlanMeta(extraPlanDir(base, 'alpha'), { project: 'proj' });
const repo = path.join(base, 'repo');
mkdirSync(repo, { recursive: true });
const git = (...args: string[]) => spawnSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' });
git('init', '-q');
writeFileSync(path.join(repo, 'a.txt'), 'one\n');
git('add', '.');
git('commit', '-q', '-m', 'init');
const MAIN = '11111111-1111-4111-8111-111111111111';

const cli = (name: string, scope: string[], ...args: string[]) =>
	spawnSync(process.execPath, [path.join(dashboardDir, 'apps/cli', `${name}.ts`), ...scope, ...args], {
		encoding: 'utf8',
		env: { ...process.env, DASHBOARD_PLANS_BASE: base, AGENT_PLANNER_DATA: base, CLAUDE_CODE_SESSION_ID: MAIN, CLAUDE_PROJECT_DIR: repo, DASHBOARD_REPO_ROOT: repo },
	});
const PLAN = ['--plan', 'alpha'];
const ask = (...args: string[]) => cli('ask', PLAN, ...args);
const store = () => createPendingStore({ root: planDir, useDb: false });
const ASK_BODY = '## Question\n\nShould the badge move into the header?\n\n## Context\n\nIt sits in the sidebar now and the design review is unclear.\n';
const bodyFile = (text: string) => {
	const file = path.join(base, `body-${Math.random().toString(36).slice(2)}.md`);
	writeFileSync(file, text);
	return file;
};
// What the user says is recorded in the ledger of the dashboard (packages/core/src/storage/user-messages.ts), under the project the ask belongs to. `typedAt` names a
// message and when (minutes from now); `transcript` records each one the user says (`say` keeps the id of the last, for --user-msg); the commands cite them either with
// --user-msg or, the deprecated way, with --user-said words that are resolved to a recorded message.
const typedAt = (text: string, minutes = 1) => ({ text, minutes });
const said: string[] = [];
const transcript = (records: { text: string; minutes: number }[]) => {
	// Like a new transcript, this replaces what the user said before (the ledger of the project starts empty).
	rmSync(path.join(ledgerRoot(ledgerRuntimeOf(base)), 'proj'), { recursive: true, force: true });
	said.length = 0;
	for (const record of records) said.push(userSays(base, 'proj', record.text, { minutes: record.minutes }));
};
let counter = 0;
const addAsk = (title = `Badge question ${++counter}`) => {
	const added = ask('add', title, '--body-file', bodyFile(ASK_BODY), '--trace', 'new', '--root');
	assert.equal(added.status, 0, added.stderr);
	return { id: captured(/added ask (\S+)/, added.stdout), trace: captured(/trace (tr_[a-z0-9]+)/, added.stdout) };
};
const pickup = (id: string) => {
	const picked = cli('pending', PLAN, 'pickup', id, '--note', 'reading');
	assert.equal(picked.status, 0, picked.stderr);
};
const answer = (id: string, text: string) => ask('answer', id, '--body-file', bodyFile(text));
const projectPlanFile = () => path.join(projectDir(base, 'proj'), 'plan.json');
const projectPlan = () => (existsSync(projectPlanFile()) ? parseJson<PlanManifest>(readFileSync(projectPlanFile(), 'utf8')) : { tasks: [] });

describe('add and answer', () => {
	test('an ask needs ## Question and ## Context, starts its own trace, and is not a question card', () => {
		const thin = ask('add', 'Thin one', '--body', '## Question\n\nWhy?\n', '--trace', 'new', '--root');
		assert.equal(thin.status, 2);
		assert.match(thin.stderr, /## Context: missing or empty/);
		assert.doesNotMatch(thin.stderr, /## (Options|Recommendation):/, 'no Options or Recommendation section is asked for');
		const added = addAsk('Where should the badge live?');
		const item = defined(store().readItem(added.id), 'ask');
		assert.deepEqual([item.kind, item.status, item.trace, askState(item)], ['ask', 'pending', added.trace, 'open']);
		const event = defined(readTraceEvents(planDir).find((entry) => entry.action === 'item.add' && entry.target === `pending:${added.id}`), 'creation event');
		assert.deepEqual([event.trace, event.session], [added.trace, MAIN]);
		const card = cli('pending', PLAN, 'add', 'ask', 'Via pending', '--body', ASK_BODY, '--trace', 'new', '--root');
		assert.equal(card.status, 2);
		assert.match(card.stderr, /an ask is added with ask\.ts/);
	});

	test('an answer works from the baseline recorded at add, is appended and counted, and earlier text is never edited', () => {
		const { id } = addAsk();
		assert.match(defined(store().readItem(id), 'ask').askBaseline ?? '', /^[0-9a-f]{40} [0-9a-f]{16}$/, 'ask.ts add records the baseline');
		pickup(id);
		assert.equal(answer(id, 'Keep it in the sidebar: the header is full.').status, 0);
		const first = defined(store().readItem(id), 'ask').body;
		assert.equal(answer(id, 'Second thought: a header badge reads better on mobile.').status, 0);
		const item = defined(store().readItem(id), 'ask');
		assert.equal(item.answers, 2);
		assert.ok(item.body.startsWith(first.trimEnd()), 'the first answer is unchanged, the second follows it');
		assert.match(item.body, /## Answer 1 \(.*session 11111111\)\n\nKeep it in the sidebar/);
		assert.match(item.body, /## Answer 2 \(/);
		assert.equal(askState(item), 'open');
		const event = defined(readTraceEvents(planDir).find((entry) => entry.action === 'ask.answer' && entry.target === `pending:${id}`), 'answer event');
		assert.equal(event.trace, item.trace, 'the answer is on the ask\'s own trace');
	});

	test('an answer and a pickup are refused once the repo changed since the add, and the answer works again when it matches', () => {
		const { id } = addAsk();
		writeFileSync(path.join(repo, 'b.txt'), 'edited by the session\n');
		const refusedPickup = cli('pending', PLAN, 'pickup', id, '--note', 'reading');
		assert.equal(refusedPickup.status, 1);
		assert.match(refusedPickup.stderr, /the repo changed since this ask was added.*working tree/);
		const refused = answer(id, 'A late answer.');
		assert.equal(refused.status, 1);
		assert.match(refused.stderr, /the repo changed since this ask was added.*working tree/);
		assert.equal(defined(store().readItem(id), 'ask').answers, undefined, 'nothing was written');
		rmSync(path.join(repo, 'b.txt'));
		pickup(id);
		assert.equal(answer(id, 'Back to the same state.').status, 0);
		writeFileSync(path.join(repo, 'a.txt'), 'two\n');
		git('commit', '-q', '-am', 'a commit after the add');
		const committed = answer(id, 'After a commit.');
		assert.equal(committed.status, 1);
		assert.match(committed.stderr, /HEAD [0-9a-f]{9} -> [0-9a-f]{9}/);
	});

	test('an ask that names a repo missing on disk records nothing to compare: pickup and answer refuse, with no fallback to the home repo', () => {
		const ghost = store().addItem({ kind: 'ask', title: 'Ghost repo', body: 'Q', trace: 'tr_ghostrepo1', session: MAIN, repo: 'ghost' });
		store().recordAsk(ghost, { baseline: 'missing-repo' });
		const picked = cli('pending', PLAN, 'pickup', ghost, '--note', 'reading');
		assert.equal(picked.status, 1);
		assert.match(picked.stderr, /repo this ask names is not on disk/);
		const answered = answer(ghost, 'Cannot.');
		assert.equal(answered.status, 1);
		assert.match(answered.stderr, /not on disk/);
	});

	test('a HEAD-only baseline (from the page) needs the first pickup, which adds the working tree; a moved HEAD refuses the pickup', () => {
		const headNow = git('rev-parse', 'HEAD').stdout.trim();
		const fromPage = store().addItem({ kind: 'ask', title: 'From the page', body: 'Q', trace: 'tr_pagebase01', session: 'dashboard-server' });
		store().recordAsk(fromPage, { baseline: `${headNow} unknown` });
		const early = answer(fromPage, 'Too early.');
		assert.equal(early.status, 1);
		assert.match(early.stderr, /holds only HEAD.*pending\.ts pickup/);
		pickup(fromPage);
		assert.match(defined(store().readItem(fromPage), 'ask').askBaseline ?? '', new RegExp(`^${headNow} [0-9a-f]{16}$`), 'the pickup completed it');
		assert.equal(answer(fromPage, 'Now it works.').status, 0);
		const stale = store().addItem({ kind: 'ask', title: 'Stale page ask', body: 'Q', trace: 'tr_pagebase02', session: 'dashboard-server' });
		store().recordAsk(stale, { baseline: `${'a'.repeat(40)} unknown` });
		const refused = cli('pending', PLAN, 'pickup', stale, '--note', 'reading');
		assert.equal(refused.status, 1);
		assert.match(refused.stderr, /the repo changed since this ask was added \(HEAD aaaaaaaaa/);
		assert.equal(defined(store().readItem(stale), 'ask').askBaseline, `${'a'.repeat(40)} unknown`, 'nothing was completed');
	});

	test('an ask can be edited with --note: body and title change, one changelog comment is added, and it is a record nothing waits on', () => {
		const { id, trace } = addAsk('Badge in the header?');
		const refused = cli('pending', PLAN, 'edit', id, '--body', 'rewritten question');
		assert.equal(refused.status, 2);
		assert.match(refused.stderr, /an edit needs --note/);
		assert.match(defined(store().readItem(id), 'ask').body, /Should the badge move into the header\?/, 'nothing changed without a note');
		const edited = cli('pending', PLAN, 'edit', id, '--title', 'Badge in the footer?', '--body', '## Question\n\nShould the badge move to the footer?\n\n## Context\n\nThe header is full now.\n', '--note', 'the header is full, the footer is the new candidate', '--trace', 'new');
		assert.equal(edited.status, 0, edited.stderr);
		const item = defined(store().readItem(id), 'ask');
		assert.deepEqual([item.title, item.trace, item.kind], ['Badge in the footer?', trace, 'ask']);
		assert.match(item.body, /move to the footer/);
		assert.notEqual(item.edited, '', 'the edited stamp is set');
		const logged = defined(readTraceEvents(planDir).find((entry) => entry.action === 'item.edit' && entry.target === `pending:${id}`), 'item.edit event');
		assert.equal(logged.trace, trace);
		const records = readFileSync(path.join(planDir, 'comments.jsonl'), 'utf8').split('\n').filter(Boolean).map((line) => parseJson<{ kind?: string; doc: string; trace: string; by: string; text: string }>(line)).filter((record) => record.doc === `pending:${id}`);
		assert.equal(records.length, 1, 'exactly one changelog comment');
		assert.deepEqual([records[0]?.kind, records[0]?.trace, records[0]?.by], ['changelog', trace, MAIN]);
		assert.match(records[0]?.text ?? '', /title "Badge in the header\?" -> "Badge in the footer\?", body changed\. the header is full/);
		const comments = cli('comments', PLAN, 'list');
		assert.match(comments.stdout, /No open comments/, 'a changelog comment is never open');
		pickup(id);
		assert.equal(answer(id, 'The footer works.').status, 0);
		const done = cli('close', PLAN, 'done', id);
		assert.equal(done.status, 0, `a changelog comment does not block close.ts done: ${done.stderr}`);
	});

	test('a question moved to Brainstorm is answerable although a plan write ran under its trace before the move; a write after the move is still refused', async () => {
		const trace = 'tr_movedq0001';
		const questionId = store().addItem({ kind: 'question', title: 'Which letter?', body: ASK_BODY, trace, session: MAIN });
		appendTraceEvent(planDir, { trace, plan: 'alpha', actor: 'agent', session: MAIN, action: 'plan.set', target: 'state:tasks:apd-ui-taste', detail: 'tasks' });
		await new Promise((resolve) => setTimeout(resolve, 15));
		assert.equal(store().convertToAsk(questionId).ok, true);
		const donor = addAsk().id;
		store().recordAsk(questionId, { baseline: defined(store().readItem(donor), 'ask').askBaseline ?? '' });
		appendTraceEvent(planDir, { trace, plan: 'alpha', actor: 'user', session: null, action: 'item.brainstorm', target: `pending:${questionId}`, detail: 'moved' });
		assert.match(defined(store().readItem(questionId), 'ask').becameAskAt ?? '', /^\d{4}-/, 'the move records when it became an ask');
		pickup(questionId);
		const answered = answer(questionId, 'The first two letters.');
		assert.equal(answered.status, 0, answered.stderr);
		appendTraceEvent(planDir, { trace, plan: 'alpha', actor: 'agent', session: MAIN, action: 'plan.set', target: 'state:tasks:apd-ui-taste', detail: 'after the move' });
		const refused = answer(questionId, 'Another answer.');
		assert.equal(refused.status, 1);
		assert.match(refused.stderr, /a plan write ran under this ask's trace \(plan\.set state:tasks:apd-ui-taste\)/);
	});

	test('an answer is refused when a plan.ts write ran under the ask\'s trace', () => {
		const { id, trace } = addAsk();
		pickup(id);
		appendTraceEvent(planDir, { trace, plan: 'alpha', actor: 'agent', session: MAIN, action: 'plan.set', target: 'state:tasks:1-1', detail: 'ready -> running' });
		const refused = answer(id, 'Answer after a plan write.');
		assert.equal(refused.status, 1);
		assert.match(refused.stderr, /a plan write ran under this ask's trace \(plan\.set state:tasks:1-1\)/);
	});
});

describe('the read-only rule', () => {
	test('plan.ts start|set|finish|task add and merge.ts refuse under a live ask\'s trace, with the way to a task; log and comments stay allowed', () => {
		writeFileSync(path.join(planDir, 'plan.json'), JSON.stringify({ tasks: [{ id: 't-1', phase: 'P', title: 'T', owner: 'MAIN', depends_on: [], owned_paths: [], acceptance_gates: [], status: 'pending', outcome: '', evidence: '' }] }));
		const { id, trace } = addAsk();
		const under = (...args: string[]) => cli('plan', PLAN, ...args, '--trace', trace);
		for (const args of [['start', 't-1'], ['set', 't-1', 'ready', 'ok'], ['finish', 't-1', 'done it'], ['task', 'add', '--id', 't-2', '--phase', 'P', '--title', 'New']]) {
			const result = under(...args);
			assert.equal(result.status, 1, `${args.join(' ')}: ${result.stderr}`);
			assert.match(result.stderr, new RegExp(`the ask ${id} .*read only while it is in Brainstorm.*ask\\.ts" --plan alpha transform ${id} --task <new id> --phase <phase> --title "<title>" \\[--user-msg`));
		}
		assert.equal(parseJson<PlanManifest>(readFileSync(path.join(planDir, 'plan.json'), 'utf8')).tasks.length, 1, 'nothing was written');
		const merge = cli('merge', PLAN, 't-1', '--branch', 'x', '--title', 'T', '--summary', 'S', '--eval', 'not needed', '--stop-kinds', 'none', '--beyond', 'none', '--repo-dir', repo, '--trace', trace);
		assert.equal(merge.status, 1);
		assert.match(merge.stderr, /merge\.ts would change work under trace .*read only while it is in Brainstorm/);
		const log = under('log', 'decision', 'the badge stays where it is');
		assert.equal(log.status, 0, log.stderr);
		assert.equal(cli('plan', PLAN, 'start', 't-1', '--trace', 'new').status, 0, 'another trace is not held back');
		// Picked up in the user's click: the ask is still read only.
		assert.equal(createPendingStore({ root: planDir, useDb: false }).moveToPickup(id).ok, true);
		assert.equal(under('finish', 't-1', 'done it').status, 1);
	});

	test('close.ts done on an ask is refused until it is answered, and its comments close one by one', () => {
		const { id, trace } = addAsk();
		const open = cli('close', PLAN, 'done', id);
		assert.equal(open.status, 1);
		assert.match(open.stderr, /not answered yet.*ask\.ts" --plan alpha answer/);
		appendFileSync(path.join(planDir, 'comments.jsonl'), `${JSON.stringify({ type: 'comment', id: 'c_ask1', trace, doc: `pending:${id}`, block: 0, quote: '', whole: true, text: 'Why not the footer?', at: new Date().toISOString() })}\n`);
		const shortcut = cli('close', PLAN, 'resolve', id, 'all done');
		assert.equal(shortcut.status, 1);
		assert.match(shortcut.stderr, /is an ask: close its comments one by one/);
		assert.equal(cli('close', PLAN, 'resolve', 'c_ask1', 'footer is out of view').status, 0, 'a comment on an ask closes as on any card');
		pickup(id);
		assert.equal(answer(id, 'The footer is out of view on small screens.').status, 0);
		const done = cli('close', PLAN, 'done', id);
		assert.equal(done.status, 0, done.stderr);
		// Closing an ask with no task deletes it for good (only a transform archives one): no card, no archive file, its comments gone, one trace line.
		assert.equal(store().readItem(id), null);
		assert.ok(!existsSync((findArchivedCard(path.join(planDir, 'done'), id) ?? 'no-card')), 'nothing is archived');
		assert.doesNotMatch(readFileSync(path.join(planDir, 'comments.jsonl'), 'utf8'), new RegExp(`pending:${id}`));
		assert.ok(readTraceEvents(planDir).some((event) => event.action === 'item.delete' && event.target === `pending:${id}`), 'a trace line keeps the record');
	});
});

describe('transform and close', () => {
	test('transform is refused without the user\'s words, creates the task on the same trace after them, and lifts the read-only rule', () => {
		const { id, trace } = addAsk('Make the badge a task?');
		pickup(id);
		assert.equal(answer(id, 'It is a small change to the header component.').status, 0);
		appendFileSync(path.join(planDir, 'comments.jsonl'), `${JSON.stringify({ type: 'comment', id: 'c_tr1', trace, doc: `pending:${id}`, block: 0, quote: '', whole: true, text: 'Mind the dark theme.', at: new Date().toISOString() })}\n`);
		assert.equal(cli('close', PLAN, 'resolve', 'c_tr1', 'dark theme checked').status, 0);
		const flags = ['--task', 'badge-header', '--phase', 'UI', '--title', 'Move the badge to the header'];
		const bare = ask('transform', id, ...flags);
		assert.equal(bare.status, 2);
		assert.match(bare.stderr, /ask \S+ is open: it becomes a task only once the user marks it ready/);
		transcript([typedAt('what is the weather in the header today')]);
		const unsaid = ask('transform', id, ...flags, '--user-said', 'turn the badge ask into a task');
		assert.equal(unsaid.status, 1, 'words the user never typed');
		assert.match(unsaid.stderr, /no message of the user in the last 30 minutes holds those words/);
		const toolText = ask('transform', id, ...flags, '--user-said', 'yes make it a task now');
		assert.equal(toolText.status, 1);
		assert.equal(defined(store().readItem(id), 'ask').status, 'pending', 'still a live ask');
		assert.deepEqual(projectPlan().tasks.map((task) => task.id), [], 'no task was made');
		transcript([typedAt('turn it into the task badge-header now please')]);
		const unnamed = ask('transform', id, ...flags, '--user-said', 'turn it into the task badge-header');
		assert.equal(unnamed.status, 1, 'the task id the agent chose does not count: the words must hold the ask id');
		assert.match(unnamed.stderr, new RegExp(`turn ${id} into a task`));
		transcript([typedAt(`yes
turn ${id} into a task`)]);
		const done = ask('transform', id, ...flags, '--user-said', `turn ${id} into a task`);
		assert.equal(done.status, 0, done.stderr);
		assert.match(done.stdout, new RegExp(`transformed ${id} into task badge-header on project proj {2}\\(trace ${trace}, the ask's own\\)`));
		const created = defined(projectPlan().tasks.find((task) => task.id === 'badge-header'), 'task on the project');
		assert.deepEqual([created.phase, created.title], ['UI', 'Move the badge to the header']);
		const history = readFileSync(path.join(projectDir(base, 'proj'), 'history.jsonl'), 'utf8');
		assert.match(history, new RegExp(trace), 'the task\'s history is on the ask\'s trace');
		const spec = readFileSync(path.join(projectDir(base, 'proj'), 'docs', 'ask-badge-header.md'), 'utf8');
		assert.match(created.outcome ?? '', /project doc ask-badge-header\.md/);
		assert.match(spec, /Should the badge move into the header\?/);
		assert.match(spec, /## Answer 1 \(/);
		assert.match(spec, /small change to the header component/);
		assert.match(spec, /c_tr1.*Mind the dark theme\.\n {2}resolved: dark theme checked/);
		const item = defined(store().readItem(id), 'ask');
		assert.deepEqual([item.status, item.outcome, item.reason, askState(item)], ['done', ASK_TRANSFORMED_OUTCOME, 'badge-header', 'transformed']);
		const events = readTraceEvents(planDir).filter((entry) => entry.trace === trace).map((entry) => entry.action);
		assert.ok(events.includes('ask.transform'), events.join(','));
		// From now on plan.ts and merge.ts work under that trace.
		const start = cli('plan', ['--project', 'proj'], 'start', 'badge-header', '--trace', trace);
		assert.equal(start.status, 0, start.stderr);
		assert.equal(cli('plan', PLAN, 'log', 'decision', 'later', '--trace', trace).status, 0);
		const merge = cli('merge', ['--project', 'proj'], 'badge-header', '--branch', 'x', '--title', 'T', '--summary', 'S', '--eval', 'not needed', '--stop-kinds', 'none', '--beyond', 'none', '--repo-dir', repo, '--trace', trace);
		assert.doesNotMatch(merge.stderr, /read only while it is in Brainstorm/);
		const again = ask('transform', id, ...flags, '--user-said', `turn ${id} into a task`);
		assert.equal(again.status, 1, 'an archived ask is not transformed twice');
		assert.match(again.stderr, /already archived \(transformed\)/);
	});

	test('the user\'s Turn into a task button is enough: the stamp plus the server\'s user trace line, with no --user-said; a stamp alone, or an agent\'s trace line, is not', () => {
		const { id, trace } = addAsk('Button ask?');
		pickup(id);
		transcript([typedAt('nothing about a task here')]);
		const flags = ['--task', 'from-click', '--phase', 'UI', '--title', 'From the click'];
		assert.equal(ask('transform', id, ...flags).status, 2, 'no click and no words: refused');
		const stamped = store().requestAskTransform(id);
		assert.equal(stamped.ok, true);
		const at = defined(store().readItem(id), 'ask').askTransformRequested ?? '';
		const alone = ask('transform', id, ...flags);
		assert.equal(alone.status, 2, 'the stamp alone (no user trace line) is not a click');
		assert.match(alone.stderr, /presses Turn into a task/);
		appendTraceEvent(planDir, { trace, plan: 'alpha', actor: 'agent', session: 'sess-x', action: 'ask.transform.request', target: `pending:${id}`, detail: `${at} Button ask?` });
		assert.equal(ask('transform', id, ...flags).status, 2, 'an agent-actor line does not back the stamp');
		appendTraceEvent(planDir, { trace, plan: 'alpha', actor: 'user', session: null, action: 'ask.transform.request', target: `pending:${id}`, detail: `${at} Button ask?` });
		const done = ask('transform', id, ...flags);
		assert.equal(done.status, 0, done.stderr);
		assert.match(done.stdout, new RegExp(`transformed ${id} into task from-click on project proj .*pressed Turn into a task on the page at ${at}`));
		const item = defined(store().readItem(id), 'ask');
		assert.deepEqual([item.status, item.outcome, item.reason], ['done', ASK_TRANSFORMED_OUTCOME, 'from-click']);
		assert.ok(readTraceEvents(planDir).some((entry) => entry.action === 'ask.transform' && entry.actor === 'agent'));
	});

	test('a withdrawn click is refused: Move to review clears the stamp, a restored archived ask has none, and a stamp left on a card outside pickup is not a click', () => {
		const { id, trace } = addAsk('Withdrawn ask?');
		pickup(id);
		transcript([typedAt('nothing about a task here')]);
		const flags = ['--task', 'withdrawn', '--phase', 'UI', '--title', 'Withdrawn'];
		assert.equal(store().requestAskTransform(id).ok, true);
		const at = defined(store().readItem(id), 'ask').askTransformRequested ?? '';
		appendTraceEvent(planDir, { trace, plan: 'alpha', actor: 'user', session: null, action: 'ask.transform.request', target: `pending:${id}`, detail: `${at} Withdrawn ask?` });
		assert.equal(store().moveToReview(id).ok, true);
		assert.equal(defined(store().readItem(id), 'ask').askTransformRequested, undefined, 'back in Pending review the click is gone');
		assert.equal(store().moveToPickup(id).ok, true);
		const again = ask('transform', id, ...flags);
		assert.equal(again.status, 2, 'the old trace line backs nothing once the stamp is cleared');
		// A stamp forced onto a card that waits in Pending review is not a click either.
		assert.equal(store().moveToReview(id).ok, true);
		const file = path.join(planDir, 'pending', `${id}.md`);
		writeFileSync(file, readFileSync(file, 'utf8').replace('\n---\n', `\naskTransformRequested: ${at}\n---\n`));
		assert.equal(defined(store().readItem(id), 'ask').askTransformRequested, at);
		assert.equal(ask('transform', id, ...flags).status, 2, 'not in pickup: not a click');
		// Archiving clears the stamp too.
		assert.equal(store().moveToPickup(id).ok, true);
		assert.equal(store().archiveAsk(id, { outcome: 'answered, no task', reason: '' }).ok, true);
		assert.equal(readFileSync((findArchivedCard(path.join(planDir, 'done'), id) ?? 'no-card'), 'utf8').includes('askTransformRequested'), false);
	});

	test('transform refuses an ask with an open comment, and leaves it read only when plan.ts refuses the task', () => {
		const { id, trace } = addAsk();
		appendFileSync(path.join(planDir, 'comments.jsonl'), `${JSON.stringify({ type: 'comment', id: 'c_tr2', trace, doc: `pending:${id}`, block: 0, quote: '', whole: true, text: 'Still open', at: new Date().toISOString() })}\n`);
		transcript([typedAt(`yes
turn ${id} into a task`)]);
		const flags = ['--task', 'open-one', '--phase', 'UI', '--title', 'Open one', '--user-said', `turn ${id} into a task`];
		const refused = ask('transform', id, ...flags);
		assert.equal(refused.status, 1);
		assert.match(refused.stderr, /1 comment is still open.*c_tr2/);
		assert.equal(cli('close', PLAN, 'reject', 'c_tr2', '--reason', 'not needed').status, 0);
		transcript([typedAt(`yes
turn ${id} into a task`)]);
		assert.equal(ask('transform', id, '--task', 'badge-header', '--phase', 'UI', '--title', 'Duplicate', '--user-said', `turn ${id} into a task`).status, 1, 'a task id that exists is refused by plan.ts');
		const item = defined(store().readItem(id), 'ask');
		assert.deepEqual([item.status, item.askTransform ?? ''], ['pending', ''], 'the ask is unchanged');
		assert.equal(cli('plan', PLAN, 'start', 't-1', '--trace', trace).status, 1, 'still read only');
	});

	test('close deletes an answered ask (no task, nothing archived), and refuses an unanswered one', () => {
		const { id } = addAsk();
		const unanswered = ask('close', id);
		assert.equal(unanswered.status, 1);
		assert.match(unanswered.stderr, /not answered yet/);
		pickup(id);
		assert.equal(answer(id, 'No change needed.').status, 0);
		const closed = ask('close', id, 'nothing to build');
		assert.equal(closed.status, 0, closed.stderr);
		assert.equal(store().readItem(id), null, 'closed with no task: deleted, not archived');
		assert.ok(!existsSync((findArchivedCard(path.join(planDir, 'done'), id) ?? 'no-card')));
		const event = readTraceEvents(planDir).find((one) => one.action === 'item.delete' && one.target === `pending:${id}`);
		assert.match(event?.detail ?? '', /answered, no task.*nothing to build/);
		assert.doesNotMatch(ask('list').stdout, new RegExp(id), 'a deleted ask is not listed');
	});
});

describe('transform: words, session and doc', () => {
	test('the exact phrase must be said in a sentence of its own: not the bare id, a question, a negation, a quote or a code fence; a longer sentence that holds it counts', () => {
		const { id } = addAsk('Phrase check');
		const flags = ['--task', 'phrase-check', '--phase', 'UI', '--title', 'Phrase check'];
		const words = `turn ${id} into a task`;
		const refused = (prompt: string) => {
			transcript([typedAt(prompt)]);
			const run = ask('transform', id, ...flags, '--user-said', words);
			assert.equal(run.status, 1, `refused: ${prompt}`);
			assert.equal(defined(store().readItem(id), 'ask').status, 'pending');
			return run.stderr;
		};
		transcript([typedAt(`the ask ${id} looks fine to me, thanks`)]);
		const bare = ask('transform', id, ...flags, '--user-said', `${id} looks fine to me`);
		assert.equal(bare.status, 1, 'the id alone is not enough');
		assert.match(bare.stderr, /does not order transform on .* in the user's typed words \(it does not say task\)/);
		refused(`Should I turn ${id} into a task?`);
		refused(`don't turn ${id} into a task`);
		refused(`${words}?`);
		refused(`> ${words}`);
		refused(`"${words}"`);
		refused(`like this:\n\`\`\`\n${words}\n\`\`\``);
		transcript([typedAt(`Yes: ok, TURN  ${id.toUpperCase()}   INTO A  Task. thanks`)]);
		const loud = ask('transform', id, ...flags, '--user-said', words);
		assert.equal(loud.status, 0, loud.stderr);
	});

	test('a common word as the task id does not satisfy the words check: they must hold the ask id', () => {
		const { id } = addAsk('Please check');
		transcript([typedAt('please do it, thanks a lot')]);
		const run = ask('transform', id, '--task', 'please', '--phase', 'UI', '--title', 'Please', '--user-said', 'please do it, thanks a lot');
		assert.equal(run.status, 1);
		assert.equal(defined(store().readItem(id), 'ask').status, 'pending');
	});

	test('the message id is what counts, not the session that runs the command', () => {
		const { id } = addAsk('Name check');
		const msg = userSays(base, 'proj', `yes\nturn ${id} into a task`);
		const flags = ['--task', 'name-check', '--phase', 'UI', '--title', 'Name check', '--user-msg', msg];
		const other = ask('transform', id, ...flags, '--session', '22222222-2222-4222-8222-222222222222');
		assert.equal(other.status, 0, other.stderr);
		assert.equal(defined(store().readItem(id), 'ask').outcome, ASK_TRANSFORMED_OUTCOME);
		const replay = ask('transform', id, ...flags);
		assert.equal(replay.status, 1, 'an archived ask is not transformed twice');
	});

	test('a message used for one ask cannot transform another, and one used once is claimed', () => {
		const first = addAsk('Claim one');
		const second = addAsk('Claim two');
		const msg = userSays(base, 'proj', `turn ${first.id} into a task`);
		const refused = ask('transform', second.id, '--task', 'claim-two', '--phase', 'UI', '--title', 'Claim two', '--user-msg', msg);
		assert.equal(refused.status, 1);
		assert.match(refused.stderr, new RegExp(`message ${msg} does not order transform on ${second.id} in the user's typed words \\(it does not name ${second.id}`));
		const done = ask('transform', first.id, '--task', 'claim-one', '--phase', 'UI', '--title', 'Claim one', '--user-msg', msg);
		assert.equal(done.status, 0, done.stderr);
	});

	test('the project doc is written after the task and is never overwritten (no --force)', () => {
		const { id } = addAsk('Doc order');
		mkdirSync(path.join(projectDir(base, 'proj'), 'docs'), { recursive: true });
		const docFile = path.join(projectDir(base, 'proj'), 'docs', 'ask-doc-order.md');
		writeFileSync(docFile, 'an earlier doc of the same name\n');
		transcript([typedAt(`yes
turn ${id} into a task`)]);
		const done = ask('transform', id, '--task', 'doc-order', '--phase', 'UI', '--title', 'Doc order', '--user-said', `turn ${id} into a task`);
		assert.equal(done.status, 0, done.stderr);
		assert.match(done.stdout, /warning: the task doc-order was created, but its doc ask-doc-order\.md was not written/);
		assert.equal(readFileSync(docFile, 'utf8'), 'an earlier doc of the same name\n', 'the earlier doc is untouched');
		assert.ok(projectPlan().tasks.some((task) => task.id === 'doc-order'), 'the task exists');
	});
});

describe('a plan with no project', () => {
	test('transform makes a plan task, with the question and answers as its spec file, on the ask\'s trace', () => {
		const betaDir = createPlan(base, { id: 'beta', title: 'Beta' });
		const BETA = ['--plan', 'beta'];
		const added = cli('ask', BETA, 'add', 'Plain plan ask', '--body-file', bodyFile(ASK_BODY), '--trace', 'new', '--root');
		assert.equal(added.status, 0, added.stderr);
		const id = captured(/added ask (\S+)/, added.stdout);
		const trace = captured(/trace (tr_[a-z0-9]+)/, added.stdout);
		userSays(base, 'beta', `yes
turn ${id} into a task`);
		const done = cli('ask', BETA, 'transform', id, '--task', 'plain-task', '--phase', 'P', '--title', 'Plain task', '--user-said', `turn ${id} into a task`);
		assert.equal(done.status, 0, done.stderr);
		assert.match(done.stdout, /into task plain-task on plan beta/);
		const plan = parseJson<PlanManifest>(readFileSync(path.join(betaDir, 'plan.json'), 'utf8'));
		assert.ok(plan.tasks.some((task) => task.id === 'plain-task'));
		assert.match(readFileSync(path.join(betaDir, 'specs', 'plain-task.md'), 'utf8'), /Should the badge move into the header\?/);
		assert.match(readFileSync(path.join(betaDir, 'history.jsonl'), 'utf8'), new RegExp(trace));
		assert.equal(createPendingStore({ root: betaDir, useDb: false }).readItem(id)?.outcome, ASK_TRANSFORMED_OUTCOME);
	});
});

describe('transform on plain words while the autopilot switch is on', () => {
	const NONCE = 'abcdef0123456789abcdef0123456789';
	const switchOn = (on: boolean) => {
		const at = new Date().toISOString();
		const file = path.join(base, '.runtime', 'autopilot', 'proj.json');
		mkdirSync(path.dirname(file), { recursive: true });
		if (on) {
			writeFileSync(file, JSON.stringify({ v: 1, on: true, since: at, nonce: NONCE, plan: '', takes: [] }));
			appendFileSync(path.join(projectDir(base, 'proj'), 'trace.jsonl'), `${JSON.stringify({ at, trace: 'tr_abcdefgh1', plan: null, actor: 'user', session: null, action: 'autopilot.on', target: 'project:proj', detail: `nonce ${NONCE}` })}\n`);
		} else rmSync(file, { force: true });
	};
	const takes = () => readAutopilotSwitch(path.join(base, '.runtime'), 'proj')?.takes ?? [];
	const words = (id: string): string => `can you make ${id} a task, transform it to task`;

	test('autopilot off: plain words that name the card and say task are the user\'s typed words (no autopilot take); words that do not name it are refused', () => {
		switchOn(false);
		const { id } = addAsk('Plain words off?');
		transcript([typedAt('please make a task of it, transform it to task')]);
		const unnamed = ask('transform', id, '--task', 'plain-off', '--phase', 'UI', '--title', 'Plain off', '--user-said', 'make a task of it');
		assert.equal(unnamed.status, 1);
		assert.match(unnamed.stderr, /does not name/);
		assert.match(unnamed.stderr, /Turn into a task button/);
		assert.equal(defined(store().readItem(id), 'ask').status, 'pending');
		transcript([typedAt(words(id))]);
		const done = ask('transform', id, '--task', 'plain-off', '--phase', 'UI', '--title', 'Plain off', '--user-said', words(id));
		assert.equal(done.status, 0, done.stderr);
		assert.equal(takes().some((entry) => entry.item === id), false, 'the user\'s own words, not an autopilot take');
	});

	test('autopilot on: the words in a typed message are accepted, recorded as an ask-transform take, and Move back reopens it', () => {
		switchOn(true);
		const { id, trace } = addAsk('Plain words on?');
		transcript([typedAt(`please ${words(id)}`)]);
		const noTask = ask('transform', id, '--task', 'plain-on', '--phase', 'UI', '--title', 'Plain on', '--user-msg', userSays(base, 'proj', 'please go ahead and continue now'));
		assert.equal(noTask.status, 1, noTask.stderr);
		assert.match(noTask.stderr, /does not order transform/);
		const done = ask('transform', id, '--task', 'plain-on', '--phase', 'UI', '--title', 'Plain on', '--user-said', words(id));
		assert.equal(done.status, 0, done.stderr);
		assert.ok(projectPlan().tasks.some((task) => task.id === 'plain-on'));
		const [take] = takes().filter((entry) => entry.item === id);
		assert.deepEqual([take?.kind, take?.task, take?.plan], ['ask-transform', 'plain-on', 'proj']);
		const item = defined(store().readItem(id), 'ask');
		assert.deepEqual([item.status, item.outcome], ['done', 'autopilot'], 'archived as an autopilot take, so Move back to review is offered');
		const line = readTraceEvents(planDir).find((entry) => entry.trace === trace && entry.action === 'item.autopilot');
		assert.match(line?.detail ?? '', new RegExp(`taken by autopilot: ask ${id} .*task plain-on .*the user said`));
		// The user's undo: Move back to review (the server marks the take reopened) returns the ask to Brainstorm.
		assert.equal(store().moveToReview(id).ok, true);
		const back = defined(store().readItem(id), 'ask');
		assert.deepEqual([back.kind, back.status, back.outcome], ['ask', 'pending', '']);
	});

	test('autopilot on: words that no typed message holds are refused, and so is a transform with no words', () => {
		switchOn(true);
		const { id } = addAsk('Plain words absent?');
		transcript([typedAt('what is the weather today')]);
		const absent = ask('transform', id, '--task', 'plain-absent', '--phase', 'UI', '--title', 'Absent', '--user-said', words(id));
		assert.equal(absent.status, 1);
		assert.match(absent.stderr, /no message of the user in the last 30 minutes holds those words/);
		assert.equal(ask('transform', id, '--task', 'plain-absent', '--phase', 'UI', '--title', 'Absent').status, 2);
		assert.equal(takes().some((entry) => entry.item === id), false);
		switchOn(false);
	});

	test('autopilot on: when the take cannot be recorded nothing is created and the ask is not archived', () => {
		switchOn(true);
		const { id } = addAsk('Plain words unrecorded?');
		transcript([typedAt(`please ${words(id)}`)]);
		const folder = path.join(base, '.runtime', 'autopilot');
		chmodSync(folder, 0o555);
		try {
			const refused = ask('transform', id, '--task', 'plain-unrecorded', '--phase', 'UI', '--title', 'Unrecorded', '--user-said', words(id));
			assert.equal(refused.status, 1, refused.stdout);
			assert.match(refused.stderr, /could not record this transform/);
		} finally {
			chmodSync(folder, 0o755);
		}
		assert.equal(projectPlan().tasks.some((task) => task.id === 'plain-unrecorded'), false, 'no task');
		assert.equal(defined(store().readItem(id), 'ask').status, 'pending', 'still a live ask');
		switchOn(false);
	});

	test('autopilot on: after Move back the ask refuses plain words, and the exact phrase still works', () => {
		switchOn(true);
		const { id } = addAsk('Plain words reopened?');
		transcript([typedAt(`please ${words(id)}`)]);
		assert.equal(ask('transform', id, '--task', 'plain-reopen', '--phase', 'UI', '--title', 'Reopen', '--user-said', words(id)).status, 0);
		assert.equal(store().moveToReview(id).ok, true);
		transcript([typedAt(`please ${words(id)}`)]);
		const again = ask('transform', id, '--task', 'plain-reopen-2', '--phase', 'UI', '--title', 'Reopen 2', '--user-said', words(id));
		assert.equal(again.status, 1, again.stdout);
		assert.match(again.stderr, new RegExp(`turn ${id} into a task`));
		transcript([typedAt(`ok\nturn ${id} into a task`)]);
		const phrase = ask('transform', id, '--task', 'plain-reopen-2', '--phase', 'UI', '--title', 'Reopen 2', '--user-said', `turn ${id} into a task`);
		assert.equal(phrase.status, 0, phrase.stderr);
		assert.equal(defined(store().readItem(id), 'ask').outcome, ASK_TRANSFORMED_OUTCOME);
		switchOn(false);
	});
});

describe('status: open or ready to task (the user\'s click or words only)', () => {
	const MARK = /only the user's click or typed words mark a card ready/;
	const chatSays = (text: string) => userSays(base, 'proj', text, { channel: 'web-chat', minutes: 0.01 });
	const flags = (task: string) => ['--task', task, '--phase', 'UI', '--title', `Task ${task}`];

	test('every ask is open by default, whatever its answers; list shows the status', () => {
		const { id } = addAsk();
		pickup(id);
		assert.equal(answer(id, 'An answer is content.').status, 0);
		assert.equal(askState(defined(store().readItem(id), 'ask')), 'open');
		assert.match(ask('list').stdout, new RegExp(`\\[open\\] ${id}`));
	});

	test('ready is refused without the user\'s words: no words, a main-session style message, a message that does not name the card', () => {
		const { id } = addAsk();
		const refused = ask('ready', id);
		assert.equal(refused.status, 2, 'no message cited');
		assert.match(refused.stderr, MARK);
		assert.match(ask('ready', id, '--user-msg', chatSays('please look at the card again, it seems fine')).stderr, /it does not say ready/);
		assert.match(ask('ready', id, '--user-msg', chatSays(`do not mark ${id} ready`)).stderr, /negation/, 'a negation never allows it');
		assert.match(ask('ready', id, '--user-msg', chatSays(`Should I mark ${id} ready?`)).stderr, /question/);
		assert.equal(askState(defined(store().readItem(id), 'ask')), 'open');
		assert.equal(readTraceEvents(planDir).filter((event) => event.action === 'ask.ready' && event.target === `pending:${id}`).length, 0);
	});

	test('the user\'s Brainstorm chat words allow ready once: the claim is used, traced and noted in the card\'s history; a second card needs a new message', () => {
		const first = addAsk();
		const second = addAsk();
		const firstMsg = chatSays(`ready ${first.id}`);
		const done = ask('ready', first.id, '--user-msg', firstMsg);
		assert.equal(done.status, 0, done.stderr);
		const item = defined(store().readItem(first.id), 'ask');
		assert.deepEqual([askState(item), item.askStatus, item.askStatusBy], ['ready', 'ready', 'user']);
		assert.ok(item.askStatusAt);
		assert.match(ask('list').stdout, new RegExp(`\\[ready\\] ${first.id}`));
		const event = readTraceEvents(planDir).find((one) => one.action === 'ask.ready' && one.target === `pending:${first.id}`);
		assert.equal(event?.actor, 'agent');
		assert.match(readFileSync(path.join(planDir, 'comments.jsonl'), 'utf8'), new RegExp(`pending:${first.id}[^\\n]*Marked ready to task|Marked ready to task[^\\n]*pending:${first.id}`));
		const secondMsg = chatSays(`ready ${second.id}`);
		assert.equal(ask('ready', first.id, '--user-msg', secondMsg).status, 0, 'already ready: nothing to do');
		assert.equal(ask('ready', second.id, '--user-msg', secondMsg).status, 0, 'the message was not used for the already ready card');
		assert.equal(ask('reopen', first.id).status, 0);
		assert.match(ask('ready', first.id, '--user-msg', firstMsg).stderr, /already used for ready/, 'the claim is used up: a replay cannot undo the user\'s Reopen');
		assert.equal(ask('ready', first.id, '--user-msg', chatSays(`ready ${first.id}`)).status, 0, 'a new message allows it again');
		assert.match(ask('reopen', first.id).stdout, /now open/);
	});

	test('a terminal message or a comment on the card with `mark <id> ready` allows ready; other words do not; the deprecated --user-said resolves to the recorded message', () => {
		const { id } = addAsk();
		assert.match(ask('ready', id, '--user-msg', userSays(base, 'proj', 'not yet, wait')).stderr, MARK);
		const done = ask('ready', id, '--user-msg', userSays(base, 'proj', `ok\nmark ${id} ready`));
		assert.equal(done.status, 0, done.stderr);
		assert.equal(askState(defined(store().readItem(id), 'ask')), 'ready');
		assert.equal(ask('reopen', id).status, 0);
		// A comment on that very card may say the bare verb; a comment on another card may not.
		const other = addAsk();
		assert.match(ask('ready', id, '--user-msg', userSays(base, 'proj', 'ready', { channel: 'comment', doc: `pending:${other.id}`, id: newMessageId('c') })).stderr, MARK);
		const bare = ask('ready', id, '--user-msg', userSays(base, 'proj', 'ready', { channel: 'comment', doc: `pending:${id}`, id: newMessageId('c') }));
		assert.equal(bare.status, 0, bare.stderr);
		assert.equal(ask('reopen', id).status, 0);
		userSays(base, 'proj', `please mark ${id} ready now`);
		const viaAlias = ask('ready', id, '--user-said', `mark ${id} ready`);
		assert.equal(viaAlias.status, 0, viaAlias.stderr);
		assert.match(viaAlias.stderr, /--user-said is deprecated: it was resolved to the recorded message m_/);
	});

	test('a later `cancel <id>` from the user voids a confirmation not yet used', () => {
		const { id } = addAsk();
		const msg = userSays(base, 'proj', `ready ${id}`, { minutes: 0.01 });
		userSays(base, 'proj', `wait, cancel ${id}`, { minutes: 0.02 });
		const refused = ask('ready', id, '--user-msg', msg);
		assert.equal(refused.status, 1);
		assert.match(refused.stderr, new RegExp(`says cancel ${id}`));
		assert.equal(askState(defined(store().readItem(id), 'ask')), 'open');
	});

	test('reopen is allowed to anyone and traced; ready and reopen refuse a non-ask, an archived ask and an ask in pickup', () => {
		const { id } = addAsk();
		assert.equal(ask('ready', id, '--user-msg', chatSays(`ready ${id}`)).status, 0);
		const reopened = ask('reopen', id);
		assert.equal(reopened.status, 0, reopened.stderr);
		assert.equal(askState(defined(store().readItem(id), 'ask')), 'open');
		assert.ok(readTraceEvents(planDir).some((event) => event.action === 'ask.reopen' && event.target === `pending:${id}`));
		const qid = store().addItem({ kind: 'question', title: 'Plain question', body: '## Question\n\nq?\n\n## Context\n\nc\n', trace: 'tr_q0000009', session: 'sess-q' });
		assert.match(ask('ready', qid, '--user-msg', chatSays(`ready ${qid}`)).stderr, /not an ask/);
		assert.match(ask('reopen', qid).stderr, /not an ask/);
		const waiting = addAsk();
		const waitingMsg = chatSays(`ready ${waiting.id}`);
		assert.equal(store().requestAskTransform(waiting.id).ok, true);
		const inPickup = ask('ready', waiting.id, '--user-msg', waitingMsg);
		assert.match(`${inPickup.status} ${inPickup.stdout} ${inPickup.stderr}`, /in pickup/);
		assert.equal(askState(defined(store().readItem(waiting.id), 'ask')), 'open');
	});

	test('an open card becomes a task only with the user\'s click or words; a ready card goes through; every other guard stays', () => {
		const open = addAsk();
		pickup(open.id);
		transcript([typedAt('nothing about it')]);
		const bare = ask('transform', open.id, ...flags('open-bare'));
		assert.equal(bare.status, 2);
		assert.match(bare.stderr, /is open: it becomes a task only once the user marks it ready/);
		assert.equal(ask('transform', open.id, ...flags('open-bare'), '--user-said', 'turn it into a task').status, 1, 'words the user never typed');
		assert.equal(ask('transform', open.id, ...flags('open-bare'), '--user-msg', 'm_zzzzzzzzzzzz').status, 1, 'a message that was never recorded');
		// words
		transcript([typedAt(`turn ${open.id} into a task`)]);
		assert.equal(ask('transform', open.id, ...flags('open-words'), '--user-said', `turn ${open.id} into a task`).status, 0);
		// click
		const clicked = addAsk();
		pickup(clicked.id);
		assert.equal(store().requestAskTransform(clicked.id).ok, true);
		const at = defined(store().readItem(clicked.id), 'ask').askTransformRequested ?? '';
		appendTraceEvent(planDir, { trace: clicked.trace, plan: 'alpha', actor: 'user', session: null, action: 'ask.transform.request', target: `pending:${clicked.id}`, detail: `${at} click` });
		assert.equal(ask('transform', clicked.id, ...flags('open-click')).status, 0);
		// ready: no words needed
		const ready = addAsk();
		assert.equal(ask('ready', ready.id, '--user-msg', chatSays(`ready ${ready.id}`)).status, 0);
		const done = ask('transform', ready.id, ...flags('from-ready'));
		assert.equal(done.status, 0, done.stderr);
		assert.match(done.stdout, /ready to task \(marked user at /);
		const item = defined(store().readItem(ready.id), 'ask');
		assert.deepEqual([item.status, item.outcome, item.reason], ['done', ASK_TRANSFORMED_OUTCOME, 'from-ready']);
		// a ready card keeps the other guards: an open comment still refuses
		const guarded = addAsk();
		assert.equal(ask('ready', guarded.id, '--user-msg', chatSays(`ready ${guarded.id}`)).status, 0);
		appendFileSync(path.join(planDir, 'comments.jsonl'), `${JSON.stringify({ type: 'comment', id: 'c_rdy1', trace: guarded.trace, doc: `pending:${guarded.id}`, block: 0, quote: '', whole: true, text: 'wait', at: new Date().toISOString() })}\n`);
		assert.match(ask('transform', guarded.id, ...flags('guarded')).stderr, /still open on/);
	});

	test('idea: only the user\'s words move a card to idea and back; an idea is never ready or a task', () => {
		const { id } = addAsk();
		const IDEA = /only the user's typed words move a card to idea/;
		assert.match(ask('idea', id).stderr, IDEA, 'no words');
		assert.equal(askState(defined(store().readItem(id), 'ask')), 'open');
		const parked = ask('idea', id, '--user-msg', chatSays(`mark ${id} idea`));
		assert.equal(parked.status, 0, parked.stderr);
		assert.equal(askState(defined(store().readItem(id), 'ask')), 'idea');
		assert.match(ask('list').stdout, new RegExp(`\\[idea\\] ${id}`));
		assert.ok(readTraceEvents(planDir).some((event) => event.action === 'ask.idea' && event.target === `pending:${id}`));
		// never ready, never a task, and reopen is not the way out
		const readyWords = chatSays(`ready ${id}`);
		assert.match(ask('ready', id, '--user-msg', readyWords).stderr, /is an idea .* ask\.ts open /);
		assert.match(ask('transform', id, ...flags('idea-task')).stderr, /is an idea .* ask\.ts open /);
		assert.match(ask('reopen', id).stderr, /only the user's typed words move a card from idea/);
		assert.equal(store().requestAskTransform(id).ok, false, 'the Turn into a task route refuses it');
		assert.equal(store().setAskStatus(id, { status: 'open', by: 'user' }).ok, false, 'no route moves it without the user\'s words');
		// an edit or an answer keeps it an idea
		assert.equal(store().editPending(id, { body: `${ASK_BODY}\nMore.` }).ok, true);
		assert.equal(askState(defined(store().readItem(id), 'ask')), 'idea');
		// back to open on the user's words, then ready works again
		assert.equal(ask('open', id, '--user-msg', chatSays(`open ${id}`)).status, 0);
		assert.equal(askState(defined(store().readItem(id), 'ask')), 'open');
		assert.ok(readTraceEvents(planDir).some((event) => event.action === 'ask.open' && event.target === `pending:${id}`));
		assert.equal(ask('ready', id, '--user-msg', chatSays(`ready ${id}`)).status, 0);
		assert.match(ask('idea', id, '--user-msg', chatSays(`mark ${id} idea`)).stderr, /ready to task: reopen it first/);
	});

	test('short ids and plain typed words: `mark w1 w2 idea` and "just update the 5 idea for me" move cards, once each; open undoes it; the card shows the quote', () => {
		const w1 = addAsk('W1 idea first');
		const w2 = addAsk('W2 idea second');
		const short = (id: string) => id.replace(/^\d{8}-ask-/, '');
		const line = chatSays(`mark ${short(w1.id)} ${short(w2.id)} idea`);
		assert.equal(ask('idea', w1.id, '--user-msg', line).status, 0);
		assert.equal(ask('idea', w2.id, '--user-msg', line).status, 0);
		assert.match(ask('idea', w1.id, '--user-msg', line).stdout, /already idea/);
		assert.equal(askState(defined(store().readItem(w1.id), 'ask')), 'idea');
		const note = readFileSync(path.join(planDir, 'comments.jsonl'), 'utf8');
		assert.match(note, /Marked idea on your words/);
		assert.match(note, /Your words \(m_\w+, phrase\): \\"mark /);
		const back = chatSays('please move them back to open');
		assert.equal(ask('open', w1.id, '--user-msg', back).status, 0, 'open undoes idea on plain words');
		assert.equal(askState(defined(store().readItem(w1.id), 'ask')), 'open');
		const plain = chatSays('just update the 2 idea for me');
		const parked = ask('idea', w1.id, '--user-msg', plain);
		assert.equal(parked.status, 0, parked.stderr);
		assert.match(readFileSync(path.join(planDir, 'comments.jsonl'), 'utf8'), /plain\): \\"just update the 2 idea for me/);
		const fresh = addAsk('Negated idea');
		assert.match(ask('idea', fresh.id, '--user-msg', chatSays("don't mark them idea")).stderr, /negation/);
		assert.equal(askState(defined(store().readItem(fresh.id), 'ask')), 'open');
		assert.match(ask('open', w2.id, '--user-msg', chatSays("don't open them")).stderr, /negation/);
	});

	test('delete: the user\'s words name the card (full id or whole short id); words that do not leave the Delete requested for the user\'s click', () => {
		const a = addAsk('Delete a card quickly');
		const b = addAsk('Delete b');
		const short = (id: string) => id.replace(/^\d{8}-ask-/, '');
		assert.match(ask('delete', a.id).stderr, /no message of the user is cited/);
		assert.equal(defined(store().readItem(a.id), 'ask').askStatus, 'delete-requested', 'no words: the request waits for the click');
		const vague = ask('delete', b.id, '--user-msg', chatSays('delete the old ones'));
		assert.equal(vague.status, 1);
		assert.match(vague.stderr, /does not name[\s\S]*Delete requested now waits on the card for the user's Confirm delete click/);
		assert.equal(defined(store().readItem(b.id), 'ask').askStatus, 'delete-requested');
		assert.equal(ask('confirm', 'delete', b.id).status, 2, 'there is no free-text confirm command');
		const named = ask('delete', a.id, '--user-msg', chatSays(`delete ${short(a.id)}`));
		assert.equal(named.status, 0, named.stderr);
		assert.equal(store().readItem(a.id), null, 'deleted, not archived');
		assert.ok(readTraceEvents(planDir).some((event) => event.action === 'item.delete' && /on the user's words \(m_\w+, phrase\)/.test(event.detail ?? '')));
		const c = addAsk('Quarterly planning notes extra');
		const byTitle = ask('delete', c.id, '--user-msg', chatSays('please remove quarterly planning notes extra'));
		assert.equal(byTitle.status, 1, 'a title never names a card for a delete');
		assert.equal(defined(store().readItem(c.id), 'ask').askStatus, 'delete-requested');
		const prefix = addAsk('Prefix only card');
		assert.equal(ask('delete', prefix.id, '--user-msg', chatSays('delete prefix-only')).status, 1, 'a prefix is not the whole short id');
	});
});

describe('pictures in an ask body', () => {
	const shots = path.join(base, 'shots');
	mkdirSync(shots, { recursive: true });
	const shot = (name: string) => {
		writeFileSync(path.join(shots, name), PNG);
		return `![](${path.join(shots, name)})`;
	};
	const pictures = (from: number, count: number, prefix: string) => Array.from({ length: count }, (_, n) => shot(`${prefix}-${from + n}.png`)).join('\n\n');
	const attachmentNames = (id: string) => readdirSync(path.join(planDir, 'attachments', id)).sort();

	test('ask.ts add copies a local png into attachments/<id>/ and rewrites the line', () => {
		const added = ask('add', 'With a picture', '--body-file', bodyFile(`${ASK_BODY}\n![Badge](${shot('badge.png').slice(4, -1)})\n`), '--trace', 'new', '--root');
		assert.equal(added.status, 0, added.stderr);
		assert.match(added.stdout, /1 image\(s\) embedded/);
		const id = defined(/added ask (\S+)/.exec(added.stdout)?.[1], 'the ask id');
		assert.deepEqual(attachmentNames(id), ['badge.png']);
		assert.match(defined(store().readItem(id), 'ask').body, /!\[Badge\]\(attachments\/badge\.png\)/);
		const missing = ask('add', 'Bad picture', '--body', `${ASK_BODY}\n![x](missing.png)\n`, '--trace', 'new', '--root');
		assert.equal(missing.status, 2);
		assert.match(missing.stderr, /cannot embed/);
	});

	test('an edit that replaces 30 pictures with 41 new ones is accepted with --drop-images; kept plus new over 60 is refused', () => {
		const added = ask('add', 'Many pictures', '--body-file', bodyFile(`${ASK_BODY}\n${pictures(0, 30, 'old')}\n`), '--trace', 'new', '--root');
		assert.equal(added.status, 0, added.stderr);
		const id = defined(/added ask (\S+)/.exec(added.stdout)?.[1], 'the ask id');
		assert.equal(attachmentNames(id).length, 30);
		const edit = (body: string, ...extra: string[]) => cli('pending', PLAN, 'edit', id, '--body-file', bodyFile(body), '--note', 'replace the pictures', ...extra);
		const replaced = edit(`${ASK_BODY}\n${pictures(0, 41, 'new')}\n`, '--drop-images');
		assert.equal(replaced.status, 0, replaced.stderr);
		assert.equal(attachmentNames(id).length, 41);
		assert.ok(attachmentNames(id).every((name) => name.startsWith('new-')));
		// 41 kept by reference plus 20 new is 61: refused, and nothing changes.
		const kept = Array.from({ length: 41 }, (_, n) => `![](attachments/new-${n}.png)`).join('\n\n');
		const over = edit(`${ASK_BODY}\n${kept}\n\n${pictures(0, 20, 'extra')}\n`);
		assert.equal(over.status, 2);
		assert.match(over.stderr, /too many images \(max 60/);
		assert.equal(attachmentNames(id).length, 41);
		const fits = edit(`${ASK_BODY}\n${kept}\n\n${pictures(0, 19, 'extra')}\n`);
		assert.equal(fits.status, 0, fits.stderr);
		assert.equal(attachmentNames(id).length, 60);
	});
});
