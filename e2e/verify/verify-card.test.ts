// A verify task from the command line, end to end: plan.ts run as a process against a throwaway git repo and the preload's data folder.
// The user's click on a question (the server's Complete) is stood in for by the store call the server route makes.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { readPlanMeta } from '@agent-planner/core/storage/plans.ts';
import { createPendingStore } from '@agent-planner/core/storage/pending-store.ts';
import { ANSWERED_IN_CHAT_OUTCOME } from '@agent-planner/core/domain/user-said.ts';
import type { ManifestTask, PlanManifest, VerifyCard } from '@agent-planner/core/types/plans.ts';
import { parseJson } from '@agent-planner/test-support/json.ts';
import { defined } from '@agent-planner/test-support/values.ts';

const cliDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'apps', 'cli');
const repo = mkdtempSync(path.join(tmpdir(), 'verify-card-repo-'));
// Results are saved outside the project, as the brief says: a file in it would count as a change to the work.
const outside = mkdtempSync(path.join(tmpdir(), 'verify-card-results-'));
// packages/test-support/setup.ts gives every test process its own data folder with one plan, "tera".
const planDir = path.join(defined(process.env.AGENT_PLANNER_DATA, 'the data folder from the preload'), 'plans', 'tera');
afterAll(() => {
	rmSync(repo, { recursive: true, force: true });
	rmSync(outside, { recursive: true, force: true });
});

// The user's own git config (commit signing, hooks) never applies here: a signing prompt would hang the commit.
const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: path.join(outside, 'no-gitconfig'), GIT_CONFIG_NOSYSTEM: '1' };
const git = (...args: string[]) => assert.equal(spawnSync('git', ['-C', repo, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { env: gitEnv }).status, 0, args.join(' '));
const run = (cli: string, ...args: string[]) =>
	spawnSync(process.execPath, [path.join(cliDir, `${cli}.ts`), ...args], {
		env: { ...gitEnv, DASHBOARD_REPO_ROOT: repo, DASHBOARD_HOOK_STATE_DIR: path.join(repo, '.hooks'), CLAUDE_CODE_SESSION_ID: '00000000-0000-4000-8000-0000000000e2' },
		encoding: 'utf8',
	});
const plan = (...args: string[]) => run('plan', ...args);
const manifest = () => parseJson<PlanManifest>(readFileSync(path.join(planDir, 'plan.json'), 'utf8'));
const task = (id: string): ManifestTask => defined(manifest().tasks.find((entry) => entry.id === id), `task ${id}`);
const verifyOf = (id: string): VerifyCard => defined(task(id).verify, `the verify state of ${id}`);
const results = (name: string, verdicts: Record<string, 'pass' | 'fail' | 'unsure'>): string => {
	const file = path.join(outside, `${name}.json`);
	writeFileSync(file, JSON.stringify({ results: Object.entries(verdicts).map(([gate, verdict]) => ({ gate, verdict, evidence: [`checked ${gate}`] })) }));
	return file;
};
const pendingQuestions = () => readdirSync(path.join(planDir, 'pending')).filter((name) => name.includes('verify-task')).map((name) => name.replace(/\.md$/, ''));
/** The user's Complete click on a question, with their note: what the server's route does. */
const userCompletes = (item: string, note: string) => {
	const store = createPendingStore({ root: planDir, dbPath: '', useDb: false });
	assert.equal(store.completeByUser(item, { note }).ok, true);
	store.close();
};
const traceOf = (item: string) => defined(/^trace: (\S+)$/m.exec(readFileSync(path.join(planDir, 'pickup', `${item}.md`), 'utf8'))?.[1], `the trace of ${item}`);

beforeAll(() => {
	writeFileSync(path.join(planDir, 'plan.json'), '{"tasks":[]}\n');
	writeFileSync(path.join(repo, 'a.txt'), 'start\n');
	git('init', '-q');
	git('add', '.');
	git('commit', '-qm', 'start');
	for (const args of [
		['task', 'add', '--id', '1-1', '--phase', 'P1', '--title', 'Cart', '--owner', 'main', '--gate', '`test -f b.txt`'],
		['task', 'add', '--id', 'v-1', '--phase', 'P1', '--title', 'Verify the cart', '--owner', 'main', '--verify', '1-1', '--gate', 'the README says hello'],
		['finish', '1-1', 'built it'],
	]) {
		const result = plan(...args, '--trace', 'new');
		assert.equal(result.status, 0, `${args.join(' ')}: ${result.stderr}`);
	}
	// Five CLI processes and a git repo: slow when the whole suite runs in parallel.
}, 30_000);

test('a card is made with its checks in depends_on and refuses every status change but start and verify', () => {
	assert.equal(task('v-1').kind, 'verify');
	assert.deepEqual(task('v-1').depends_on, ['1-1']);
	for (const args of [['finish', 'v-1', 'x'], ['set', 'v-1', 'done', 'x'], ['task', 'edit', 'v-1', '--status', 'done']]) {
		const refused = plan(...args, '--trace', 'new');
		assert.equal(refused.status, 2, args.join(' '));
		assert.match(refused.stderr, /v-1 is a verify task: its status changes only through/);
	}
	const main = plan('start', 'v-1', '--main', '--trace', 'new');
	assert.equal(main.status, 2);
	assert.match(main.stderr, /a verify task runs in a fresh subagent/);
	assert.equal(task('v-1').status, 'pending');
});

test('start snapshots the card for a fresh subagent and spec prints its brief', () => {
	const started = plan('start', 'v-1', '--agent', 'checker', '--trace', 'new');
	assert.equal(started.status, 0, started.stderr);
	assert.match(started.stdout, /verify round 1 of 3 by subagent checker/);
	assert.equal(task('v-1').status, 'running');
	assert.equal(verifyOf('v-1').state, 'running');
	assert.ok(verifyOf('v-1').snapshot?.code, 'the code fingerprint of the git repo');
	const brief = plan('spec', 'v-1');
	assert.match(brief.stdout, /- g1 \[task 1-1\] `test -f b.txt`\n {2}Run `test -f b.txt`/);
	assert.match(brief.stdout, /- g2 \[task v-1\] the README says hello/);
});

test('results saved inside the project are refused', () => {
	const inside = path.join(repo, 'results.json');
	writeFileSync(inside, '{"results":[]}');
	const refused = plan('verify', 'v-1', '--results', inside, '--trace', 'new');
	rmSync(inside);
	assert.equal(refused.status, 2);
	assert.match(refused.stderr, /save the results outside the project/);
});

test('results that miss a gate are refused and leave the card running', () => {
	const refused = plan('verify', 'v-1', '--results', results('partial', { g1: 'pass' }), '--trace', 'new');
	assert.equal(refused.status, 2);
	assert.match(refused.stderr, /no result for g2/);
	assert.equal(verifyOf('v-1').state, 'running');
});

test('a failing round sends the task back to needs-rerun and locks the gates', () => {
	const recorded = plan('verify', 'v-1', '--results', results('fail', { g1: 'fail', g2: 'pass' }), '--trace', 'new');
	assert.equal(recorded.status, 0, recorded.stderr);
	assert.match(recorded.stdout, /round 1 of 3: fail/);
	assert.equal(task('1-1').status, 'needs-rerun');
	assert.equal(task('1-1').verified_by, undefined, 'a failed round verifies nothing');
	assert.deepEqual(verifyOf('v-1').last_results?.map((entry) => `${entry.gate} ${entry.verdict}`), ['g1 fail', 'g2 pass']);
	assert.match(readFileSync(path.join(planDir, 'verify-log.md'), 'utf8'), /\| v-1 \| round 1 \| fail \| failing g1; unsure none \|/);
	assert.match(task('1-1').evidence ?? '', /^failed verification \(card v-1, round 1 of 3\): g1 `test -f b.txt`: checked g1/);
	assert.equal(task('v-1').status, 'pending');
	assert.equal(verifyOf('v-1').round, 1);
	const weakened = plan('task', 'edit', '1-1', '--gate', '`true`', '--trace', 'new');
	assert.equal(weakened.status, 2);
	assert.match(weakened.stderr, /gates are locked; only the user unlocks them/);
});

test('finishing again with nothing changed stops the card and asks the user once', () => {
	assert.equal(plan('finish', '1-1', 'tried again', '--trace', 'new').status, 0);
	const stopped = plan('start', 'v-1', '--agent', 'checker', '--trace', 'new');
	assert.equal(stopped.status, 1);
	assert.match(stopped.stdout, /stopped before round 2: nothing changed since round 1/);
	assert.equal(task('v-1').status, 'waiting-user');
	const questions = pendingQuestions();
	assert.equal(questions.length, 1);
	const question = defined(questions[0], 'the question');
	assert.equal(verifyOf('v-1').question, question);
	const body = readFileSync(path.join(planDir, 'pending', `${question}.md`), 'utf8');
	assert.match(body, /^task: v-1$/m);
	assert.match(body, /verify v-1 --rounds \+1 --item /);
	const again = plan('start', 'v-1', '--agent', 'checker', '--trace', 'new');
	assert.equal(again.status, 1);
	assert.match(again.stderr, /waits on the user/);
	assert.equal(pendingQuestions().length, 1, 'no second question');
});

test('only the user\'s answer reopens the card, and only the option their words name', () => {
	const question = defined(verifyOf('v-1').question, 'the question');
	const early = plan('verify', 'v-1', '--rounds', '+1', '--item', question, '--trace', 'new');
	assert.equal(early.status, 1);
	assert.match(early.stderr, /still in Pending review: the user has not answered it yet/);

	// The session's record of an answer in chat (pending.ts answered, outcome answered-in-chat) is not the user's answer on the page.
	const store = createPendingStore({ root: planDir, dbPath: '', useDb: false });
	assert.equal(store.discard(question, { outcome: ANSWERED_IN_CHAT_OUTCOME, reason: 'one more round please' }).ok, true);
	const inChat = plan('verify', 'v-1', '--rounds', '+1', '--item', question, '--trace', 'new');
	assert.equal(inChat.status, 1);
	assert.match(inChat.stderr, /was answered in chat, not on the page: ask the user to answer it on the page/);
	assert.equal(verifyOf('v-1').max_rounds, 3);
	assert.equal(store.moveToReview(question).ok, true, 'the user brings it back to answer it on the page');
	store.close();

	userCompletes(question, 'one more round, I added b.txt');
	const trace = traceOf(question);
	const wrong = plan('verify', 'v-1', '--accept', 'looks fine', '--item', question, '--trace', trace);
	assert.equal(wrong.status, 1);
	assert.match(wrong.stderr, /does not name "accept"/);
	const answered = plan('verify', 'v-1', '--rounds', '+1', '--item', question, '--trace', trace);
	assert.equal(answered.status, 0, answered.stderr);
	assert.equal(verifyOf('v-1').max_rounds, 4);
	assert.ok(readPlanMeta(planDir).cap.answeredItems.includes(question), 'the answer is recorded as used, so it cannot also raise a cap');
	assert.equal(task('v-1').status, 'pending');
	assert.match(task('v-1').evidence ?? '', /the user's words: "one more round, I added b.txt"/);

	writeFileSync(path.join(repo, 'b.txt'), 'now it exists\n');
	assert.equal(plan('start', 'v-1', '--agent', 'checker-2', '--trace', trace).status, 0);
	const passed = plan('verify', 'v-1', '--results', results('pass', { g1: 'pass', g2: 'pass' }), '--trace', trace);
	assert.equal(passed.status, 0, passed.stderr);
	assert.equal(task('v-1').status, 'done');
	assert.equal(verifyOf('v-1').state, 'passed');
	assert.equal(task('1-1').verified_by, 'v-1 round 2', 'the checked task says which card and round verified it');
	assert.match(plan('show', '1-1').stdout, /"verified_by": "v-1 round 2"/);
	assert.match(readFileSync(path.join(planDir, 'verify-log.md'), 'utf8'), /\| v-1 \| round 2 \| pass \| failing none; unsure none \|/);
	const reopened = plan('set', '1-1', 'needs-rerun', 'reopened', '--trace', trace);
	assert.equal(reopened.status, 0, reopened.stderr);
	assert.equal(task('1-1').verified_by, undefined, 'a task sent back is no longer verified');
	assert.equal(plan('finish', '1-1', 'done again', '--trace', trace).status, 0);
	const history = readFileSync(path.join(planDir, 'history.jsonl'), 'utf8');
	for (const op of ['verify.start', 'verify.result', 'verify.escalate', 'verify.answer']) assert.ok(history.includes(`"op":"${op}"`), op);
	const closed = run('pending', 'done', question);
	assert.equal(closed.status, 0, closed.stderr);
});

test('a round whose code changed while it ran counts as unsure', () => {
	for (const args of [
		['task', 'add', '--id', '2-1', '--phase', 'P2', '--title', 'Docs', '--owner', 'main', '--gate', 'the guide explains it'],
		['task', 'add', '--id', 'v-2', '--phase', 'P2', '--title', 'Verify the docs', '--owner', 'main', '--verify', '2-1'],
		['finish', '2-1', 'wrote it'],
		['start', 'v-2', '--agent', 'checker'],
	]) assert.equal(plan(...args, '--trace', 'new').status, 0, args.join(' '));
	writeFileSync(path.join(repo, 'a.txt'), 'changed during the round\n');
	const recorded = plan('verify', 'v-2', '--results', results('docs', { g1: 'pass' }), '--trace', 'new');
	assert.equal(recorded.status, 0, recorded.stderr);
	assert.match(recorded.stdout, /round 1 of 3: unsure/);
	assert.equal(task('v-2').status, 'pending');
	assert.equal(task('2-1').status, 'done', 'an unsure round sends no task back');
});
