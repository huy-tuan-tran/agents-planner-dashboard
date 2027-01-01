// plans.ts cap end to end: the default, who may set it, raising a reached cap only on the user's answered question, and a verify task's default
// round limit. The user's Complete click on a question is stood in for by the store call the server route makes.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { createPendingStore } from '@agent-planner/core/storage/pending-store.ts';
import { ANSWERED_IN_CHAT_OUTCOME } from '@agent-planner/core/domain/user-said.ts';
import { createPlan, readPlanMeta, updatePlanMeta } from '@agent-planner/core/storage/plans.ts';
import type { ManifestTask, PlanManifest } from '@agent-planner/core/types/plans.ts';
import { parseJson } from '@agent-planner/test-support/json.ts';
import { capQuestionBody } from '@agent-planner/test-support/question-card.ts';
import { writeTestRegistry } from '@agent-planner/test-support/registry.ts';
import { defined } from '@agent-planner/test-support/values.ts';

const cliDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'apps', 'cli');
const tmp = mkdtempSync(path.join(tmpdir(), 'plan-cap-'));
const base = path.join(tmp, 'base');
const hooks = path.join(tmp, 'hooks');
const MAIN = '00000000-0000-4000-8000-0000000000c1';
const OTHER = '00000000-0000-4000-8000-0000000000c2';
const planDir = path.join(base, 'plans', 'capped');
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const cli = (script: string, session: string, ...args: string[]) =>
	spawnSync(process.execPath, [path.join(cliDir, `${script}.ts`), ...args, '--trace', 'new'], {
		encoding: 'utf8',
		env: { ...process.env, DASHBOARD_PLANS_BASE: base, DASHBOARD_HOOK_STATE_DIR: hooks, DASHBOARD_REPO_ROOT: tmp, CLAUDE_CODE_SESSION_ID: session },
	});
const plans = (...args: string[]) => cli('plans', MAIN, ...args);
const cap = () => readPlanMeta(planDir).cap;

/** A question item the user has answered: the store call behind the server's Complete click, with their note. */
function answeredQuestion(title: string, note: string, task = 'cap:eval'): string {
	const store = createPendingStore({ root: planDir, dbPath: '', useDb: false });
	const id = store.addItem({ kind: 'question', title, body: 'More eval rounds?', trace: 'tr_cap', session: MAIN, task });
	assert.equal(store.completeByUser(id, { note }).ok, true);
	store.close();
	return id;
}

beforeAll(() => {
	mkdirSync(hooks, { recursive: true });
	createPlan(base, { id: 'capped', title: 'Capped' });
	writeFileSync(path.join(planDir, 'plan.json'), '{"tasks":[]}\n');
	writeTestRegistry(hooks, { plans: { capped: { sessionId: MAIN } }, workers: [] });
});

describe('plans.ts cap', () => {
	test('a plan with no cap has 3 eval rounds and 3 verify rounds, none used', () => {
		const out = plans('cap', 'capped');
		assert.equal(out.status, 0, out.stderr);
		assert.match(out.stdout, /eval rounds: 0 of 3 used/);
		assert.match(out.stdout, /new verify tasks start with a limit of 3/);
		assert.deepEqual(cap(), { evalRounds: 3, verifyRounds: 3, evalRoundsUsed: 0, answeredItems: [] });
	});

	test('only the session that handles the plan sets it', () => {
		const refused = cli('plans', OTHER, 'cap', 'capped', '--eval-rounds', '9');
		assert.equal(refused.status, 1);
		assert.match(refused.stderr, /only the session that handles plan capped sets its cap/);
		assert.equal(cap().evalRounds, 3);
		const set = plans('cap', 'capped', '--eval-rounds', '2', '--verify-rounds', '4');
		assert.equal(set.status, 0, set.stderr);
		assert.deepEqual([cap().evalRounds, cap().verifyRounds], [2, 4]);
		const history = readFileSync(path.join(planDir, 'history.jsonl'), 'utf8');
		assert.match(history, /"op":"plan.cap"/);
		assert.match(readFileSync(path.join(planDir, 'trace.jsonl'), 'utf8'), /"action":"plan.cap"/);
	});

	test('a cap that is reached is raised only with the user\'s answered question, once', () => {
		updatePlanMeta(planDir, { cap: { ...cap(), evalRoundsUsed: 2 } });
		const bare = plans('cap', 'capped', '--eval-rounds', '3');
		assert.equal(bare.status, 1);
		assert.match(bare.stderr, /already reached/);

		const unanswered = createPendingStore({ root: planDir, dbPath: '', useDb: false });
		const waiting = unanswered.addItem({ kind: 'question', title: 'More rounds?', body: 'b', trace: 'tr_cap', session: MAIN });
		unanswered.close();
		const stillWaiting = plans('cap', 'capped', '--eval-rounds', '3', '--item', waiting);
		assert.equal(stillWaiting.status, 1);
		assert.match(stillWaiting.stderr, /still in Pending review/);

		// The session's record of an answer in chat (pending.ts answered) is not the user's answer on the page.
		const inChatStore = createPendingStore({ root: planDir, dbPath: '', useDb: false });
		const inChatItem = inChatStore.addItem({ kind: 'question', title: 'More rounds?', body: 'b', trace: 'tr_cap', session: MAIN, task: 'cap:eval' });
		assert.equal(inChatStore.discard(inChatItem, { outcome: ANSWERED_IN_CHAT_OUTCOME, reason: 'yes, one more round' }).ok, true);
		inChatStore.close();
		const inChat = plans('cap', 'capped', '--eval-rounds', '3', '--item', inChatItem);
		assert.equal(inChat.status, 1);
		assert.match(inChat.stderr, /was answered in chat, not on the page: ask the user to answer it on the page/);

		const refusedWords = plans('cap', 'capped', '--eval-rounds', '3', '--item', answeredQuestion('No', 'no, stop here'));
		assert.equal(refusedWords.status, 1);
		assert.match(refusedWords.stderr, /does not name "rounds"/);
		assert.equal(cap().evalRounds, 2);

		const item = answeredQuestion('More rounds?', 'yes, one more round');
		const raised = plans('cap', 'capped', '--eval-rounds', '3', '--item', item);
		assert.equal(raised.status, 0, raised.stderr);
		assert.equal(cap().evalRounds, 3);
		assert.deepEqual(cap().answeredItems, [item]);

		updatePlanMeta(planDir, { cap: { ...cap(), evalRoundsUsed: 3 } });
		const reused = plans('cap', 'capped', '--eval-rounds', '4', '--item', item);
		assert.equal(reused.status, 1, reused.stderr);
		assert.match(reused.stderr, /already raised/);
	});

	test('a question asked for a verify task cannot raise the cap; a cap question raises it once and then cannot answer a card', () => {
		updatePlanMeta(planDir, { cap: { ...cap(), evalRounds: 2, evalRoundsUsed: 2, answeredItems: [] } });
		const cardQuestion = answeredQuestion('Verify task v-1 stopped: what next?', 'yes, one more round', 'v-1');
		const replayed = plans('cap', 'capped', '--eval-rounds', '3', '--item', cardQuestion);
		assert.equal(replayed.status, 1);
		assert.match(replayed.stderr, /was not asked for this cap[\s\S]*--task cap:eval/);
		assert.equal(cap().evalRounds, 2);
		const unmarked = plans('cap', 'capped', '--eval-rounds', '3', '--item', answeredQuestion('More rounds?', 'yes, one more round', ''));
		assert.equal(unmarked.status, 1);
		assert.match(unmarked.stderr, /was not asked for this cap/);
		const wrongKind = plans('cap', 'capped', '--eval-rounds', '3', '--item', answeredQuestion('More rounds?', 'yes, one more round', 'cap:verify'));
		assert.equal(wrongKind.status, 1, 'a cap:verify question does not raise eval rounds');

		const capQuestion = answeredQuestion('More eval rounds?', 'yes, one more round');
		const raised = plans('cap', 'capped', '--eval-rounds', '3', '--item', capQuestion);
		assert.equal(raised.status, 0, raised.stderr);
		assert.deepEqual(cap().answeredItems, [capQuestion]);

		const card = { id: 'v-9', phase: 'P1', title: 'v-9', owner: 'main', status: 'waiting-user', kind: 'verify', depends_on: ['1-1'], verify: { checks: ['1-1'], state: 'waiting-user', round: 1, max_rounds: 3, question: capQuestion } };
		writeFileSync(path.join(planDir, 'plan.json'), JSON.stringify({ tasks: [{ id: '1-1', phase: 'P1', title: 'one', owner: 'main', status: 'done' }, card] }));
		const reused = cli('plan', MAIN, '--plan', 'capped', 'verify', 'v-9', '--rounds', '+1', '--item', capQuestion, '--unrelated');
		assert.equal(reused.status, 1, reused.stderr);
		assert.match(reused.stderr, /already raised the plan's cap/);
		writeFileSync(path.join(planDir, 'plan.json'), '{"tasks":[]}\n');
	});

	test('a cap question is refused at creation unless its recommended option names one round count; a Complete with no note then gives that count', () => {
		updatePlanMeta(planDir, { cap: { ...cap(), evalRounds: 3, evalRoundsUsed: 3, answeredItems: [] } });
		// --root: the earlier tests' answered questions wait in pickup, and these cards are unrelated to them.
		const pending = (...args: string[]) => cli('pending', MAIN, '--plan', 'capped', ...args, ...(args[0] === 'add' ? ['--root'] : []));
		const noCount = pending('add', 'question', 'Raise the cap?', '--body', capQuestionBody('- **Raise the cap (recommended):** the stop cases get their runs, at the cost of the sessions they take.'), '--task', 'cap:eval');
		assert.equal(noCount.status, 2, noCount.stdout);
		assert.match(noCount.stderr, /names no round count/);
		const twoCounts = pending('add', 'question', 'Raise the cap?', '--body', capQuestionBody('- **Raise from 3 to 6 (recommended):** the stop cases get their runs, at the cost of the sessions they take.'), '--task', 'cap:verify');
		assert.equal(twoCounts.status, 2, twoCounts.stdout);
		assert.match(twoCounts.stderr, /more than one number/);
		const plain = pending('add', 'question', 'Raise the cap?', '--body', capQuestionBody('- **Raise the cap (recommended):** the stop cases get their runs, at the cost of the sessions they take.'));
		assert.equal(plain.status, 0, 'a question not marked for the cap needs no count');

		const added = pending('add', 'question', 'Eval cap reached: raise capped to 6 rounds', '--body', capQuestionBody(), '--task', 'cap:eval');
		assert.equal(added.status, 0, added.stderr);
		const item = defined(/added (\S+)/.exec(added.stdout)?.[1], 'the new item id');
		const edited = pending('edit', item, '--body', capQuestionBody('- **Raise the cap (recommended):** the stop cases get their runs, at the cost of the sessions they take.'));
		assert.equal(edited.status, 2, 'an edit of a cap question keeps the rule');
		const store = createPendingStore({ root: planDir, dbPath: '', useDb: false });
		assert.equal(store.completeByUser(item, { note: '' }).ok, true);
		store.close();

		const other = plans('cap', 'capped', '--eval-rounds', '4', '--item', item);
		assert.equal(other.status, 1);
		assert.match(other.stderr, /recommended option[\s\S]*--eval-rounds 6/);
		assert.equal(cap().evalRounds, 3);
		const raised = plans('cap', 'capped', '--item', item);
		assert.equal(raised.status, 0, raised.stderr);
		assert.match(raised.stdout, /eval rounds: 3 -> 6/);
		assert.equal(cap().evalRounds, 6);
		assert.deepEqual(cap().answeredItems, [item]);
		updatePlanMeta(planDir, { cap: { ...cap(), evalRoundsUsed: 6 } });
		const reused = plans('cap', 'capped', '--eval-rounds', '7', '--item', item);
		assert.equal(reused.status, 1, 'one item raises the cap once');
		assert.match(reused.stderr, /already raised/);
		assert.equal(plans('cap', 'capped', '--item', item).status, 0, 'asking again for the count it gave is no raise');
		assert.equal(cap().evalRounds, 6);

		const commented = answeredQuestion('More rounds?', 'make it 8, two more rounds');
		const byComment = plans('cap', 'capped', '--item', commented);
		assert.equal(byComment.status, 1, 'with the user\'s own words the session names the count');
		assert.match(byComment.stderr, /--eval-rounds N/);
		const wins = plans('cap', 'capped', '--eval-rounds', '8', '--item', commented);
		assert.equal(wins.status, 0, wins.stderr);
		assert.equal(cap().evalRounds, 8);
	});

	test('a cap card whose recommended line hides a number in a link, an image, a URL or an HTML tag is refused when written and when a Complete is read', () => {
		updatePlanMeta(planDir, { cap: { ...cap(), evalRounds: 3, evalRoundsUsed: 3, answeredItems: [] } });
		const hidden = [
			'- **Raise the cap to [6](x) rounds (recommended):** the stop cases get their runs, at the cost of the sessions they take.',
			'- **Raise the cap to rounds (recommended):** ![](u?r=9) the stop cases get their runs, at the cost of the sessions they take.',
			'- **Raise the cap to <span>9</span> rounds (recommended):** the stop cases get their runs, at the cost of the sessions they take.',
			'- **Raise the cap (recommended):** the stop cases get their runs, see http://example.test/r9 for the cost of the sessions.',
			'- **Raise the cap (recommended):** the stop cases get their runs, see www.example.test/r9 for the cost of the sessions.',
		];
		for (const recommended of hidden) {
			const added = cli('pending', MAIN, '--plan', 'capped', 'add', 'question', 'Raise the cap?', '--body', capQuestionBody(recommended), '--task', 'cap:eval', '--root');
			assert.equal(added.status, 2, `${recommended}\n${added.stdout}`);
			assert.match(added.stderr, /link, an image, a URL or an HTML tag/, recommended);

			// A card written before the check (or by hand) reaches plans.ts cap --item after the user's Complete: the count it hides is not given.
			const store = createPendingStore({ root: planDir, dbPath: '', useDb: false });
			const item = store.addItem({ kind: 'question', title: 'Raise the cap?', body: capQuestionBody(recommended), trace: 'tr_cap', session: MAIN, task: 'cap:eval' });
			assert.equal(store.completeByUser(item, { note: '' }).ok, true);
			store.close();
			for (const rounds of [[], ['--eval-rounds', '6'], ['--eval-rounds', '9']]) {
				const raised = plans('cap', 'capped', ...rounds, '--item', item);
				assert.equal(raised.status, 1, `${recommended} ${rounds.join(' ')}\n${raised.stdout}`);
				assert.match(raised.stderr, /link, an image, a URL or an HTML tag/, recommended);
			}
			assert.equal(cap().evalRounds, 3);
		}
	});

	test('a new verify task takes the plan\'s verify rounds as its limit; --rounds still wins', () => {
		const add = (id: string, ...extra: string[]) => {
			const out = cli('plan', MAIN, '--plan', 'capped', 'task', 'add', '--id', id, '--phase', 'P1', '--title', id, '--owner', 'main', '--unrelated', ...extra);
			assert.equal(out.status, 0, out.stderr);
		};
		const roundsOf = (id: string): number | undefined => {
			const manifest = parseJson<PlanManifest>(readFileSync(path.join(planDir, 'plan.json'), 'utf8'));
			return defined(manifest.tasks.find((entry): entry is ManifestTask => entry.id === id), `task ${id}`).verify?.max_rounds;
		};
		const set = plans('cap', 'capped', '--verify-rounds', '5');
		assert.equal(set.status, 0, set.stderr);
		add('1-1');
		add('v-1', '--verify', '1-1');
		add('v-2', '--verify', '1-1', '--rounds', '2');
		assert.equal(roundsOf('v-1'), 5);
		assert.equal(roundsOf('v-2'), 2);
	});
});
