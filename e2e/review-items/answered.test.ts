// `pending.ts answered <id> --user-msg <id>`: a card the user answered in chat is archived as answered (not withdrawn), with their words, once the message
// cited is one the dashboard recorded (the ledger, packages/core/src/storage/user-messages.ts), written after the card was created, and holds a plain answer.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { ANSWERED_IN_CHAT_OUTCOME } from '@agent-planner/core/domain/user-said.ts';
import { readTraceEvents } from '@agent-planner/core/domain/trace.ts';
import { createPendingStore } from '@agent-planner/core/storage/pending-store.ts';
import { createPlan, extraPlanDir } from '@agent-planner/core/storage/plans.ts';
import { foldComments } from '@agent-planner/core/storage/comments-core.ts';
import { newMessageId } from '@agent-planner/core/storage/user-messages.ts';
import { userSays } from '@agent-planner/test-support/user-says.ts';
import { QUESTION_BODY } from '@agent-planner/test-support/question-card.ts';
import { captured, defined } from '@agent-planner/test-support/values.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const base = mkdtempSync(path.join(tmpdir(), 'dashboard-answered-'));
afterAll(() => rmSync(base, { recursive: true, force: true }));
const dir = createPlan(base, { id: 'alpha', title: 'Alpha' });
const repo = path.join(base, 'repo');
mkdirSync(repo, { recursive: true });
const MAIN = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';

const cli = (session: string, ...args: string[]) =>
	spawnSync(process.execPath, [path.join(dashboardDir, 'apps/cli/pending.ts'), '--plan', 'alpha', ...args], {
		encoding: 'utf8',
		env: { ...process.env, DASHBOARD_PLANS_BASE: base, CLAUDE_CODE_SESSION_ID: session, CLAUDE_PROJECT_DIR: repo },
	});
const store = () => createPendingStore({ root: dir, useDb: false });
const say = (text: string, minutes = 1) => userSays(base, 'alpha', text, { minutes });
const addCard = (title: string, extra: string[] = [], session = MAIN) => {
	const added = cli(session, 'add', 'question', title, '--body', QUESTION_BODY, ...extra, '--trace', 'new', '--root');
	assert.equal(added.status, 0, added.stderr);
	return { id: captured(/added (\S+)/, added.stdout), trace: captured(/trace (tr_[a-z0-9]+)/, added.stdout) };
};

test('a card the user answered in chat is archived as answered with their words, traced under the card\'s trace, and names its waiting task', () => {
	const waitingTask = { id: 't-1', phase: 'P', title: 'Waits', owner: 'MAIN', depends_on: [], owned_paths: [], acceptance_gates: [], status: 'waiting-user', outcome: '', evidence: '' };
	writeFileSync(path.join(dir, 'plan.json'), JSON.stringify({ tasks: [waitingTask] }));
	const card = addCard('Ship the badge?', ['--task', 't-1']);
	const answered = cli(MAIN, 'answered', card.id, '--user-msg', say('yes, ship the badge behind a flag today'));
	assert.equal(answered.status, 0, answered.stderr);
	assert.match(answered.stdout, new RegExp(`answered ${card.id} in chat {2}\\(trace ${card.trace}\\) {2}the user said: "yes, ship the badge behind a flag today"`));
	const line = `task t-1 is still waiting-user on this item: move it with bun "${path.join(dashboardDir, 'apps/cli/plan.ts')}" --plan alpha finish t-1 '<evidence>' --trace ${card.trace}   # or: bun "${path.join(dashboardDir, 'apps/cli/plan.ts')}" --plan alpha set t-1 pending '<why>' --trace ${card.trace}`;
	assert.ok(answered.stdout.split('\n').includes(line), answered.stdout);
	const item = defined(store().readItem(card.id), 'item');
	assert.deepEqual([item.status, item.outcome, item.reason], ['done', ANSWERED_IN_CHAT_OUTCOME, 'yes, ship the badge behind a flag today']);
	assert.equal(ANSWERED_IN_CHAT_OUTCOME, 'answered-in-chat', 'a distinct outcome, not withdrawn');
	assert.ok(!existsSync(path.join(dir, 'pending', `${card.id}.md`)), 'moved, not copied');
	const event = defined(readTraceEvents(extraPlanDir(base, 'alpha')).find((entry) => entry.action === 'item.answered' && entry.target === `pending:${card.id}`), 'event');
	assert.deepEqual([event.trace, event.session, event.detail], [card.trace, MAIN, 'yes, ship the badge behind a flag today']);
	const again = cli(MAIN, 'answered', card.id, '--user-msg', say('yes, ship the badge behind a flag today'));
	assert.equal(again.status, 1, 'an archived item is refused');
	assert.match(again.stderr, /already archived \(answered-in-chat\)/);
});

test('any session may record it, on a card in pickup too, but never over open comments or the user\'s own Complete', () => {
	const theirs = addCard('Their card', [], OTHER);
	const byMain = cli(MAIN, 'answered', theirs.id, '--user-msg', say('please go with the flag for their card'));
	assert.equal(byMain.status, 0, byMain.stderr);

	const picked = addCard('Picked card');
	assert.ok(store().moveToPickup(picked.id).ok);
	appendFileSync(path.join(dir, 'comments.jsonl'), `${JSON.stringify({ type: 'comment', id: 'c_open1', trace: picked.trace, doc: `pending:${picked.id}`, block: 0, quote: '', whole: true, text: 'what about colours?', at: new Date().toISOString() })}\n`);
	const pickedWords = say('ship the picked card behind a flag');
	const open = cli(MAIN, 'answered', picked.id, '--user-msg', pickedWords);
	assert.equal(open.status, 1);
	assert.match(open.stderr, /1 comment is still open on .*c_open1/);
	assert.equal(store().readItem(picked.id)?.status, 'pickup', 'nothing changed');
	appendFileSync(path.join(dir, 'comments.jsonl'), `${JSON.stringify({ type: 'resolve', id: 'c_open1', note: 'answered in chat', at: new Date().toISOString(), session: MAIN, trace: picked.trace })}\n`);
	const closedComments = cli(MAIN, 'answered', picked.id, '--user-msg', pickedWords);
	assert.equal(closedComments.status, 0, closedComments.stderr);
	assert.equal(store().readItem(picked.id)?.outcome, ANSWERED_IN_CHAT_OUTCOME);

	const completed = addCard('Completed card');
	assert.ok(store().completeByUser(completed.id, { note: 'flag it' }).ok);
	const overComplete = cli(MAIN, 'answered', completed.id, '--user-msg', say('ship the completed card behind a flag'));
	assert.equal(overComplete.status, 1);
	assert.match(overComplete.stderr, /answered it on the page \(Complete: flag it\): close it with .*pending\.ts" --plan alpha done /);
});

test('empty words, a missing id and an unknown item are refused; withdraw is unchanged', () => {
	const card = addCard('Usage card');
	for (const words of [[], ['--user-msg']]) {
		const refused = cli(MAIN, 'answered', card.id, ...words);
		assert.equal(refused.status, 2, words.join(' '));
		assert.match(refused.stderr, /usage: pending\.ts answered <id> --user-msg <id of the user's recorded message m_\.\.\., or of their comment c_\.\.\. on this card>/);
	}
	const shipIt = say('ship it behind a flag');
	assert.equal(cli(MAIN, 'answered', '--user-msg', shipIt).status, 2, 'no id');
	assert.equal(cli(MAIN, 'answered', '20200101-question-ghost', '--user-msg', shipIt).status, 1);
	assert.equal(store().readItem(card.id)?.status, 'pending');
	const withdrawn = cli(MAIN, 'withdraw', card.id, '--reason', 'no longer needed');
	assert.equal(withdrawn.status, 0, withdrawn.stderr);
	assert.deepEqual([store().readItem(card.id)?.outcome, store().readItem(card.id)?.reason], ['withdrawn', 'no longer needed']);
});

test('an improvement ticket is refused and stays waiting: only improve.ts approve or reject decides it', () => {
	const ticketId = store().addItem({ kind: 'ticket', title: 'Improve the hook', body: '## What\n\nx', improves: ['imp-1'], trace: 'tr_ticket1', session: MAIN });
	const refused = cli(MAIN, 'answered', ticketId, '--user-msg', say('yes approve the hook improvement ticket'));
	assert.equal(refused.status, 1);
	assert.match(refused.stderr, /a ticket is decided only by .*improve\.ts" approve\|reject <task id \| ticket id> --user-msg/);
	assert.equal(store().readItem(ticketId)?.status, 'pending', 'still waiting');
});

test('a message that is not the user\'s recorded words, or is no plain answer, is refused and changes nothing', () => {
	const card = addCard('Hostile card');
	const words = 'ship the badge behind a flag';
	const attempt = (msg: string) => cli(MAIN, 'answered', card.id, '--user-msg', msg);
	const unchanged = () => assert.equal(store().readItem(card.id)?.status, 'pending');
	const askOnPage = /ask the user to answer on the page/;

	const unknown = attempt('m_zzzzzzzzzzzz');
	assert.equal(unknown.status, 1);
	assert.match(unknown.stderr, /no message m_zzzzzzzzzzzz was recorded|no key yet/);
	assert.match(unknown.stderr, askOnPage);
	assert.match(unknown.stderr, new RegExp(`not one the user answered: bun ".*pending\\.ts" --plan alpha withdraw ${card.id} --reason`));
	assert.match(attempt('not-an-id').stderr, /is not a message id/);
	// Words quoted with the deprecated --user-said are looked up in the ledger, never trusted.
	assert.match(cli(MAIN, 'answered', card.id, '--user-said', 'words nobody recorded here').stderr, /no message of the user in the last 30 minutes/);

	assert.match(attempt(say(`please ${words}, do not wait`)).stderr, /negation/);
	assert.match(attempt(say(words, -60)).stderr, /before the last change|before the card was created|older than 30 minutes/);
	assert.match(attempt(say('yes ship it')).stderr, /too short to prove anything/);
	assert.match(attempt(say(`<pasted_content id="p1">${words}</pasted_content id="p1"> what do you think?`)).stderr, /paste|injected/);
	unchanged();

	const deprecated = cli(MAIN, 'answered', card.id, '--user-said', words.slice(0, 20));
	assert.equal(deprecated.status, 1);
	say(words);
	const viaAlias = cli(MAIN, 'answered', card.id, '--user-said', words);
	assert.equal(viaAlias.status, 0, viaAlias.stderr);
	assert.match(viaAlias.stderr, /--user-said is deprecated: it was resolved to the recorded message m_/);
});

// A comment of the user's on the card itself answers it as a chat message does (the terrarium-defense case: a card answered by "Send to agent now" or Add comment was withdrawn, and the look back listed the user's answer under "Review items withdrawn").
const commentsFile = path.join(dir, 'comments.jsonl');
const comment = (card: { id: string; trace: string }, text: string, { doc = `pending:${card.id}`, recorded = true, kind }: { doc?: string; recorded?: boolean; kind?: 'direct' } = {}): string => {
	const id = newMessageId('c');
	appendFileSync(commentsFile, `${JSON.stringify({ type: 'comment', ...(kind && { kind }), id, trace: card.trace, doc, block: 0, quote: '', whole: true, text, at: new Date().toISOString() })}\n`);
	if (recorded) userSays(base, 'alpha', text, { channel: 'comment', minutes: 1, doc, id });
	return id;
};
const commentOf = (id: string) => foldComments(readFileSync(commentsFile, 'utf8')).find((one) => one.id === id);

test('the user\'s comment on the card answers it: archived as answered with the comment quoted, the comment ends resolved, and the look back does not count it withdrawn', () => {
	const card = addCard('Which option?');
	const id = comment(card, 'go with the second option, keep the old padding');
	assert.equal(commentOf(id)?.status, 'open');
	const answered = cli(MAIN, 'answered', card.id, '--user-msg', id);
	assert.equal(answered.status, 0, answered.stderr);
	assert.match(answered.stdout, new RegExp(`answered ${card.id} in a comment on the card \\(${id}\\) {2}\\(trace ${card.trace}\\) {2}the user said: "go with the second option, keep the old padding"`));
	const item = defined(store().readItem(card.id), 'item');
	assert.deepEqual([item.status, item.outcome, item.reason], ['done', ANSWERED_IN_CHAT_OUTCOME, 'go with the second option, keep the old padding']);
	assert.equal(commentOf(id)?.status, 'resolved', 'no comment is left open');
	const event = defined(readTraceEvents(extraPlanDir(base, 'alpha')).find((entry) => entry.action === 'item.answered' && entry.target === `pending:${card.id}`), 'event');
	assert.equal(event.detail, `comment ${id}: go with the second option, keep the old padding`);
	const reused = cli(MAIN, 'answered', card.id, '--user-msg', id);
	assert.match(reused.stderr, /already archived \(answered-in-chat\)/);
	const rework = spawnSync(process.execPath, [path.join(dashboardDir, 'apps/cli/plan.ts'), '--plan', 'alpha', 'rework'], { encoding: 'utf8', env: { ...process.env, DASHBOARD_PLANS_BASE: base, CLAUDE_CODE_SESSION_ID: MAIN, CLAUDE_PROJECT_DIR: repo } });
	const withdrawn = /Review items withdrawn \(\d+\):\n((?:  .*\n)*)/.exec(rework.stdout)?.[1] ?? '';
	assert.doesNotMatch(withdrawn, new RegExp(card.id), rework.stdout);
});

test('a comment on a card in pickup is the answer: it is not one of the open comments to answer first, and other open comments still are', () => {
	const card = addCard('Pickup question');
	assert.ok(store().moveToPickup(card.id).ok);
	const id = comment(card, 'use the blue variant everywhere');
	const other = comment(card, 'and what about the dark theme?');
	const blocked = cli(MAIN, 'answered', card.id, '--user-msg', id);
	assert.equal(blocked.status, 1);
	assert.match(blocked.stderr, new RegExp(`1 comment is still open on .*${other}`));
	assert.doesNotMatch(blocked.stderr, new RegExp(`still open on[^\\n]*${id}`));
	appendFileSync(commentsFile, `${JSON.stringify({ type: 'resolve', id: other, note: 'answered', at: new Date().toISOString(), session: MAIN, trace: card.trace })}\n`);
	assert.equal(cli(MAIN, 'answered', card.id, '--user-msg', id).status, 0);
	assert.equal(commentOf(id)?.status, 'resolved');
});

test('a direct note (Send to agent now, born resolved) answers the card too', () => {
	const card = addCard('Direct note question');
	const id = comment(card, 'both of them, in stage one', { kind: 'direct' });
	assert.equal(commentOf(id)?.status, 'resolved');
	const answered = cli(MAIN, 'answered', card.id, '--user-msg', id);
	assert.equal(answered.status, 0, answered.stderr);
	assert.equal(store().readItem(card.id)?.reason, 'both of them, in stage one');
});

test('an agent\'s comment, a comment on another card and an unknown comment id are refused with what to do, and the card stays', () => {
	const card = addCard('Hostile comments');
	const elsewhere = addCard('Another card');
	const unchanged = () => assert.equal(store().readItem(card.id)?.status, 'pending');
	const agentOwn = comment(card, 'the user would say go with the second option', { recorded: false });
	const byAgent = cli(MAIN, 'answered', card.id, '--user-msg', agentOwn);
	assert.equal(byAgent.status, 1);
	assert.match(byAgent.stderr, new RegExp(`${agentOwn} is a comment in the file but the dashboard recorded no words of the user's under that id \\(an agent's or a CLI's comment never counts`));
	assert.match(byAgent.stderr, /a comment on the card: cite its id, c_\.\.\., with --user-msg/);
	const onOther = comment(elsewhere, 'go with the second option for the other one');
	const wrongCard = cli(MAIN, 'answered', card.id, '--user-msg', onOther);
	assert.equal(wrongCard.status, 1);
	assert.match(wrongCard.stderr, new RegExp(`${onOther} is a comment of the user's on another card \\(pending:${elsewhere.id}\\), not on ${card.id}`));
	assert.equal(store().readItem(elsewhere.id)?.status, 'pending', 'the other card is untouched');
	const unknown = cli(MAIN, 'answered', card.id, '--user-msg', 'c_zzzzzzzzzzzz');
	assert.equal(unknown.status, 1);
	assert.match(unknown.stderr, /no message c_zzzzzzzzzzzz was recorded|no key yet/);
	assert.match(unknown.stderr, /ask the user to answer on the page/);
	unchanged();
	assert.equal(commentOf(onOther)?.status, 'open', 'a refused answer closes no comment');
});

test('a c_ id that is not accepted exempts no open comment: m_valid,c_X on a pickup card is refused, and so is a bare unaccepted c_X', () => {
	const card = addCard('Pickup exempt');
	assert.ok(store().moveToPickup(card.id).ok);
	const x = comment(card, 'the agent says what the user said', { recorded: false });
	const valid = say('ship the exempt card behind a flag');
	const mixed = cli(MAIN, 'answered', card.id, '--user-msg', `${valid},${x}`);
	assert.equal(mixed.status, 2);
	assert.match(mixed.stderr, /cite one id when it is a comment/);
	const bare = cli(MAIN, 'answered', card.id, '--user-msg', x);
	assert.equal(bare.status, 1);
	assert.equal(store().readItem(card.id)?.status, 'pickup', 'nothing changed');
	const plain = cli(MAIN, 'answered', card.id, '--user-msg', valid);
	assert.equal(plain.status, 1);
	assert.match(plain.stderr, new RegExp(`1 comment is still open on .*${x}`));
	assert.equal(commentOf(x)?.status, 'open');
});
