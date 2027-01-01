// The gate on an action only the user may order (packages/core/src/domain/user-words.ts): every refusal names what is missing, and each action has its allow path.
import assert from 'node:assert/strict';
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { isCancel, phraseProblem, recordedWordsProblem, resolveUserSaid, userWordsAllow, type UserWordsRequest } from '../../src/domain/user-words.ts';
import { typedTranscript } from '@agent-planner/test-support/user-says.ts';
import { ledgerRoot, newMessageId, recordUserMessage, type RecordInput } from '../../src/storage/user-messages.ts';

const root = mkdtempSync(path.join(tmpdir(), 'user-words-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const fresh = (): string => mkdtempSync(path.join(root, 'r-'));

const say = (rt: string, text: string, extra: Partial<RecordInput> = {}) => {
	// A terminal message counts only with Claude Code's record that a person typed it.
	const transcript = extra.channel === 'terminal' ? typedTranscript(rt, text) : undefined;
	const result = recordUserMessage(rt, { scope: 'proj', channel: 'web-chat', text, ...(transcript && { transcript }), ...extra });
	if (!result.ok) throw new Error(result.error);
	return result.message;
};
const gate = (rt: string, over: Partial<UserWordsRequest> & { msgId: string }) => userWordsAllow({ runtime: rt, scope: 'proj', action: 'ready', cardId: 'ask-1', ...over });
const reason = (result: ReturnType<typeof userWordsAllow>): string => (result.ok ? '' : result.reason);

describe('the allow paths', () => {
	test('delete: `delete <id>` in a chat message', () => {
		const rt = fresh();
		assert.equal(gate(rt, { action: 'delete', msgId: say(rt, 'ok, delete ask-1').id }).ok, true);
	});

	test('ready: `ready <id>` and `mark <id> ready`, from chat and from the terminal', () => {
		const rt = fresh();
		assert.equal(gate(rt, { msgId: say(rt, 'ready ask-1').id }).ok, true);
		assert.equal(gate(rt, { msgId: say(rt, 'Please mark ASK-1 ready.', { channel: 'terminal' }).id }).ok, true);
		assert.equal(gate(rt, { msgId: say(rt, 'ready ask-1', { channel: 'web-chat' }).id }).ok, true);
	});

	test('transform: `turn <id> into a task`', () => {
		const rt = fresh();
		assert.equal(gate(rt, { action: 'transform', msgId: say(rt, 'yes\nturn ask-1 into a task').id }).ok, true);
	});

	test('a comment on that very card may say the bare verb; a comment on another card may not', () => {
		const rt = fresh();
		const on = say(rt, 'ready', { channel: 'comment', doc: 'pending:ask-1', id: newMessageId('c') });
		assert.equal(gate(rt, { msgId: on.id, commentDoc: 'pending:ask-1' }).ok, true);
		const elsewhere = say(rt, 'ready', { channel: 'comment', doc: 'pending:ask-2', id: newMessageId('c') });
		assert.match(reason(gate(rt, { msgId: elsewhere.id, commentDoc: 'pending:ask-1' })), /does not contain `ready ask-1`/);
		const del = say(rt, 'delete', { channel: 'comment', doc: 'pending:ask-1', id: newMessageId('c') });
		assert.equal(gate(rt, { action: 'delete', msgId: del.id, commentDoc: 'pending:ask-1' }).ok, true);
		const task = say(rt, 'task', { channel: 'comment', doc: 'pending:ask-1', id: newMessageId('c') });
		assert.equal(gate(rt, { action: 'transform', msgId: task.id, commentDoc: 'pending:ask-1' }).ok, true);
		assert.equal(gate(rt, { action: 'ready', msgId: say(rt, 'ready', { channel: 'terminal' }).id, commentDoc: 'pending:ask-1' }).ok, false, 'the bare verb is for a comment only');
	});

	test('an edited comment counts as its latest revision, from the edit time', () => {
		const rt = fresh();
		const comment = say(rt, 'wait, not yet', { channel: 'comment', doc: 'pending:ask-1', id: newMessageId('c') });
		assert.equal(gate(rt, { msgId: comment.id, commentDoc: 'pending:ask-1', dryRun: true }).ok, false);
		recordUserMessage(rt, { scope: 'proj', channel: 'comment', text: 'ready', doc: 'pending:ask-1', id: comment.id });
		assert.equal(gate(rt, { msgId: comment.id, commentDoc: 'pending:ask-1' }).ok, true);
	});

	test('addons and other actions take their own check of the verified message, with no scope', () => {
		const rt = fresh();
		const said = say(rt, 'please turn library on');
		const ok = userWordsAllow({ runtime: rt, scope: null, action: 'addons', cardId: 'addon:library', msgId: said.id, accept: () => null });
		assert.equal(ok.ok, true);
		const refused = userWordsAllow({ runtime: rt, scope: null, action: 'addons', cardId: 'addon:map', msgId: said.id, accept: () => 'it does not name map' });
		assert.equal(reason(refused), 'it does not name map');
	});

	test('the autopilot\'s loose transform takes plain words that say task; without the switch it does not', () => {
		const rt = fresh();
		const said = say(rt, 'go ahead and make ask-1 a task');
		assert.match(reason(gate(rt, { action: 'transform', msgId: said.id })), /does not contain `turn ask-1 into a task`/);
		assert.equal(gate(rt, { action: 'transform', msgId: said.id, looseTransform: true }).ok, true);
		assert.equal(gate(rt, { action: 'transform', msgId: say(rt, 'go ahead but not as a task').id, looseTransform: true }).ok, false);
		assert.equal(gate(rt, { action: 'transform', msgId: say(rt, 'update task t3 please').id, looseTransform: true }).ok, false, 'plain words about tasks that do not name the card order nothing');
	});
});

describe('every refusal names what is missing', () => {
	test('a message that does not hold the phrase', () => {
		const rt = fresh();
		assert.match(reason(gate(rt, { msgId: say(rt, 'ready ask-2 please').id })), /message m_\w+ does not contain `ready ask-1` or `mark ask-1 ready`/);
		assert.match(reason(gate(rt, { action: 'delete', msgId: say(rt, 'get rid of the badge card').id })), /does not contain `delete ask-1`/);
	});

	test('wrong channel: a line of a channel that is not the user\'s, even signed by nobody, is refused', () => {
		const rt = fresh();
		const real = say(rt, 'hello there');
		assert.match(reason(gate(rt, { msgId: 'm_aaaaaaaaaaaa' })), /no message/);
		// A main-session message or a Brainstorm reply is never recorded, so it has no id to cite.
		assert.equal(recordUserMessage(rt, { scope: 'proj', channel: 'main-session' as never, text: 'ready ask-1' }).ok, false);
		assert.equal(recordUserMessage(rt, { scope: 'proj', channel: 'brainstorm-reply' as never, text: 'ready ask-1' }).ok, false);
		assert.ok(real.id);
	});

	test('forged: a line written by hand, with or without a signature, never passes', () => {
		const rt = fresh();
		const real = say(rt, 'hello there', { now: new Date() } as never);
		const file = path.join(ledgerRoot(rt), 'proj', `${new Date().toISOString().slice(0, 10)}.jsonl`);
		const id = newMessageId('m');
		const { createHash } = require('node:crypto') as typeof import('node:crypto');
		appendFileSync(file, `${JSON.stringify({ id, at: new Date().toISOString(), channel: 'web-chat', project: 'proj', text: 'ready ask-1', sha256: createHash('sha256').update('ready ask-1').digest('hex'), rev: 1, sig: 'cd'.repeat(32) })}\n`);
		assert.match(reason(gate(rt, { msgId: id })), /does not verify/);
		assert.ok(real.id);
		writeFileSync(file, '');
		assert.match(reason(gate(rt, { msgId: real.id })), /no message/);
	});

	test('stale: older than 30 minutes', () => {
		const rt = fresh();
		const old = say(rt, 'ready ask-1', { now: new Date(Date.now() - 31 * 60_000) });
		assert.match(reason(gate(rt, { msgId: old.id })), /older than 30 minutes/);
		assert.equal(gate(rt, { msgId: say(rt, 'ready ask-1', { now: new Date(Date.now() - 29 * 60_000) }).id }).ok, true);
	});

	test('before the card changed: a message older than `after` is refused', () => {
		const rt = fresh();
		const said = say(rt, 'ready ask-1', { now: new Date(Date.now() - 60_000) });
		assert.match(reason(gate(rt, { msgId: said.id, after: new Date().toISOString() })), /before the last change/);
	});

	test('claimed: one message allows one action on one card, once', () => {
		const rt = fresh();
		const said = say(rt, 'ready ask-1 and delete ask-1');
		assert.equal(gate(rt, { msgId: said.id }).ok, true);
		assert.match(reason(gate(rt, { msgId: said.id })), /already used for ready on ask-1/);
		assert.equal(gate(rt, { action: 'delete', msgId: said.id }).ok, true, 'another action is its own claim');
	});

	test('a dry run claims nothing', () => {
		const rt = fresh();
		const said = say(rt, 'ready ask-1');
		assert.equal(gate(rt, { msgId: said.id, dryRun: true }).ok, true);
		assert.equal(gate(rt, { msgId: said.id }).ok, true);
	});

	test('another card named: the order names one card', () => {
		const rt = fresh();
		const said = say(rt, 'ready ask-1 and what about ask-2');
		assert.match(reason(gate(rt, { msgId: said.id, otherIds: ['ask-2', 'ask-3'] })), /also names ask-2/);
		assert.equal(gate(rt, { msgId: say(rt, 'ready ask-1\nready ask-2').id, otherIds: ['ask-2', 'ask-3'] }).ok, true, 'two orders in one message are two orders');
		assert.equal(gate(rt, { msgId: say(rt, 'ready ask-1').id, otherIds: ['ask-2'] }).ok, true);
	});

	test('cancelled: a later `cancel <id>` voids the confirmation, another card\'s cancel does not', () => {
		const rt = fresh();
		const said = say(rt, 'delete ask-1', { now: new Date(Date.now() - 20_000) });
		say(rt, 'cancel ask-2', { now: new Date(Date.now() - 10_000) });
		assert.equal(gate(rt, { action: 'delete', msgId: said.id, dryRun: true }).ok, true);
		const cancel = say(rt, 'actually, cancel ask-1', { now: new Date(Date.now() - 5_000) });
		assert.match(reason(gate(rt, { action: 'delete', msgId: said.id })), new RegExp(`message ${cancel.id} \\(later\\) says cancel ask-1`));
	});

	test('a question, a negation and a quote are no order', () => {
		const rt = fresh();
		assert.match(reason(gate(rt, { msgId: say(rt, 'should I ready ask-1?').id })), /question/);
		assert.match(reason(gate(rt, { action: 'delete', msgId: say(rt, "don't delete ask-1").id })), /negation/);
		assert.match(reason(gate(rt, { action: 'delete', msgId: say(rt, '> delete ask-1\nthanks').id })), /does not contain/);
		assert.match(reason(gate(rt, { action: 'delete', msgId: say(rt, '```\ndelete ask-1\n```').id })), /does not contain/);
		assert.equal(gate(rt, { action: 'delete', msgId: say(rt, 'delete ask-1, thanks').id }).ok, true);
	});

	test('an id inside a longer id is not the card', () => {
		const rt = fresh();
		assert.match(reason(gate(rt, { msgId: say(rt, 'ready ask-10').id })), /does not contain/);
		assert.match(reason(gate(rt, { msgId: say(rt, 'ready my-ask-1').id })), /does not contain/);
	});

	test('a scope other than the message\'s, and a bad id', () => {
		const rt = fresh();
		const said = say(rt, 'ready ask-1');
		assert.match(reason(userWordsAllow({ runtime: rt, scope: 'other', action: 'ready', cardId: 'ask-1', msgId: said.id })), /no message/);
		assert.match(reason(gate(rt, { msgId: 'nope' })), /not a message id/);
	});

	test('a deleted comment unlocks nothing', () => {
		const rt = fresh();
		const comment = say(rt, 'ready', { channel: 'comment', doc: 'pending:ask-1', id: newMessageId('c') });
		recordUserMessage(rt, { scope: 'proj', channel: 'comment', text: '', doc: 'pending:ask-1', id: comment.id, deleted: true });
		assert.match(reason(gate(rt, { msgId: comment.id, commentDoc: 'pending:ask-1' })), /deleted/);
	});
});

describe('several orders in one message', () => {
	const ids = ['ask-1', 'ask-2', 'ask-3', 'ask-4', 'ask-5'];
	const others = (id: string) => ids.filter((one) => one !== id);
	const each = (rt: string, action: 'idea' | 'open' | 'ready' | 'delete', msgId: string) => ids.map((id) => userWordsAllow({ runtime: rt, scope: 'proj', action, cardId: id, msgId, otherIds: others(id) }));

	test('five phrases pasted on one line (the newlines lost) unlock all five cards, each once', () => {
		const rt = fresh();
		const msg = say(rt, ids.map((id) => `mark ${id} idea`).join(' '));
		assert.deepEqual(each(rt, 'idea', msg.id).map((result) => result.ok), [true, true, true, true, true]);
		assert.deepEqual(each(rt, 'idea', msg.id).map((result) => result.ok), [false, false, false, false, false], 'the claim is per message, action and card: each is used now');
	});

	test('five phrases on separate lines, and the other verbs, unlock all five', () => {
		const rt = fresh();
		assert.ok(each(rt, 'idea', say(rt, ids.map((id) => `mark ${id} idea`).join('\n')).id).every((result) => result.ok));
		assert.ok(each(rt, 'open', say(rt, ids.map((id) => `open ${id}`).join(' ')).id).every((result) => result.ok));
		assert.ok(each(rt, 'ready', say(rt, ids.map((id) => `ready ${id}`).join(' ')).id).every((result) => result.ok));
		assert.ok(each(rt, 'delete', say(rt, ids.map((id) => `delete ${id}`).join(', ')).id).every((result) => result.ok));
	});

	test('a phrase embedded in a sentence counts', () => {
		const rt = fresh();
		assert.equal(gate(rt, { action: 'idea', msgId: say(rt, 'please mark ask-1 idea now').id }).ok, true);
	});

	test('an id that only starts like the card\'s is not the card, and an order for another verb is not this verb\'s', () => {
		const rt = fresh();
		const msg = say(rt, 'mark ask-10 idea mark ask-1x idea');
		assert.match(reason(gate(rt, { action: 'idea', msgId: msg.id })), /does not contain/);
		const other = say(rt, 'mark ask-1 idea');
		assert.match(reason(gate(rt, { action: 'open', msgId: other.id })), /does not contain/);
	});

	test('a card named outside an order of the same kind is still refused, and a cancel in the message or later wins', () => {
		const rt = fresh();
		const stray = say(rt, 'mark ask-1 idea and what about ask-2');
		assert.match(reason(gate(rt, { action: 'idea', msgId: stray.id, otherIds: ['ask-2'] })), /also names ask-2/);
		const cancelled = say(rt, 'mark ask-1 idea mark ask-2 idea. cancel ask-2');
		assert.equal(gate(rt, { action: 'idea', msgId: cancelled.id, otherIds: ['ask-2'] }).ok, true, 'ask-1 is still ordered');
		assert.match(reason(gate(rt, { action: 'idea', cardId: 'ask-2', msgId: cancelled.id, otherIds: ['ask-1'] })), /cancel ask-2/);
		const first = say(rt, 'mark ask-3 idea mark ask-4 idea');
		say(rt, 'cancel ask-4', { now: new Date(Date.now() + 2000) });
		assert.equal(gate(rt, { action: 'idea', cardId: 'ask-3', msgId: first.id, otherIds: ['ask-4'] }).ok, true);
		assert.match(reason(gate(rt, { action: 'idea', cardId: 'ask-4', msgId: first.id, otherIds: ['ask-3'] })), /cancel ask-4/);
	});

	test('a negation outside the phrases still refuses, and the other cards\' ids are plain words', () => {
		const rt = fresh();
		assert.match(reason(gate(rt, { action: 'idea', msgId: say(rt, "don't mark ask-1 idea mark ask-2 idea").id, otherIds: ['ask-2'] })), /negation/);
		assert.equal(gate(rt, { action: 'idea', cardId: 'no-op', msgId: say(rt, 'mark no-op idea mark keep-alive idea').id, otherIds: ['keep-alive'] }).ok, true);
	});
});

describe('text the dashboard typed is never the user\'s words', () => {
	test('an injected message that says `delete <id>` unlocks nothing, whatever caused it', () => {
		const rt = fresh();
		for (const action of ['delete', 'ready', 'transform'] as const) {
			const phrase = action === 'delete' ? 'delete ask-1' : action === 'ready' ? 'ready ask-1' : 'turn ask-1 into a task';
			const made = recordUserMessage(rt, { scope: 'proj', channel: 'injected', kind: 'complete', trace: 'tr_abcdefgh1', text: phrase });
			if (!made.ok) throw new Error(made.error);
			const result = gate(rt, { action, msgId: made.message.id });
			assert.equal(result.ok, false, action);
			assert.match(reason(result), /typed into the session by the dashboard \(complete\), not by the user/);
		}
		assert.equal(resolveUserSaid(rt, 'proj', 'delete ask-1').ok, false, 'the deprecated words lookup never finds it either');
	});
});


describe('helpers', () => {
	test('phraseProblem and isCancel', () => {
		assert.equal(phraseProblem('turn ask-1 into a task', 'transform', 'ask-1', false), null);
		assert.equal(phraseProblem('turn ask-1 into a task', 'delete', 'ask-1', false), 'missing');
		assert.equal(isCancel('cancel ask-1.', 'ask-1'), true);
		assert.equal(isCancel('cancel ask-10', 'ask-1'), false);
	});

	test('--user-said resolves to a recorded message, never trusts the quote alone', () => {
		const rt = fresh();
		const said = say(rt, 'Yes, ready ask-1 now');
		assert.deepEqual(resolveUserSaid(rt, 'proj', 'ready ask-1'), { ok: true, id: said.id });
		assert.equal(resolveUserSaid(rt, 'proj', 'delete ask-9').ok, false);
		assert.equal(resolveUserSaid(rt, 'other', 'ready ask-1').ok, false);
	});

	test('the older word checks run on the recorded text', () => {
		const rt = fresh();
		const said = say(rt, 'please approve imp-3 now', { channel: 'terminal' });
		assert.equal(recordedWordsProblem(said, undefined, '2020-01-01T00:00:00Z', { mustName: ['imp-3'] }), null);
		assert.match(recordedWordsProblem(said, undefined, '2020-01-01T00:00:00Z', { mustName: ['imp-4'] }) ?? '', /did not name/);
		assert.ok(recordedWordsProblem(say(rt, "don't approve imp-3 yet", { channel: 'terminal' }), undefined, '2020-01-01T00:00:00Z', { mustName: ['imp-3'] }));
	});
});
