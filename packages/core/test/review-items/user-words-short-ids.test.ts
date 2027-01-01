// Short ids, several cards in one line, and the user's plain typed words (2026-12-09: "mark W1 to W3 and all in backlog as idea"; "just update the 5 idea for me";
// "take my idea and convert to cli command yourself, can confirm if you not confidence"): the gate in packages/core/src/domain/user-words.ts.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { refMatches, shortId, userWordsAllow, type PhraseAction, type UserWordsRequest } from '../../src/domain/user-words.ts';
import { ledgerRootFor, ledgerRuntimeFor, recordUserMessage, type RecordInput } from '../../src/storage/user-messages.ts';

const W1 = '20261209-ask-w1-idea-vietnamese-retrieval-gap-in-the-context-';
const W2 = '20261209-ask-w2-idea-qdrant-backend-for-vectorstore';
const W3 = '20261209-ask-w3-idea-local-reranker-for-the-context-library';
const V1 = '20261209-ask-v1-fold-today-s-features-into-one-version-then-o';
const CHANGELOG = '20261209-ask-changelog-from-the-version-after-v1';
const FIVE = [W1, W2, W3, V1, CHANGELOG];

const root = mkdtempSync(path.join(tmpdir(), 'user-words-short-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
// A data folder of its own: the ledger is `<data folder>/.runtime/user-messages` and nothing else.
const fresh = (): string => ledgerRuntimeFor(mkdtempSync(path.join(root, 'd-')));

const say = (rt: string, text: string, extra: Partial<RecordInput> = {}) => {
	const result = recordUserMessage(rt, { scope: 'proj', channel: 'web-chat', text, ...extra });
	if (!result.ok) throw new Error(result.error);
	return result.message;
};
const allow = (rt: string, action: PhraseAction, cardId: string, msgId: string, over: Partial<UserWordsRequest> = {}) =>
	userWordsAllow({ runtime: rt, scope: 'proj', action, cardId, msgId, otherIds: FIVE.filter((id) => id !== cardId), ...over });
const each = (rt: string, action: PhraseAction, msgId: string, over: Partial<UserWordsRequest> = {}) => FIVE.map((id) => allow(rt, action, id, msgId, over).ok);
const reason = (result: ReturnType<typeof userWordsAllow>): string => (result.ok ? '' : result.reason);

describe('short ids', () => {
	test('the short id drops the date and `ask-`', () => {
		assert.equal(shortId(W1), 'w1-idea-vietnamese-retrieval-gap-in-the-context-');
		assert.equal(shortId('ask-1'), 'ask-1');
	});

	test('w1, v1 and changelog name their cards; a prefix not at a hyphen, a short or common word, and a name that fits two cards name none', () => {
		assert.deepEqual(refMatches('w1', 'idea', FIVE), [W1]);
		assert.deepEqual(refMatches('v1', 'idea', FIVE), [V1]);
		assert.deepEqual(refMatches('changelog', 'idea', FIVE), [CHANGELOG]);
		assert.deepEqual(refMatches('w', 'idea', FIVE), [], '`w` is not at a hyphen boundary of w1-...');
		assert.deepEqual(refMatches('w1-idea-viet', 'idea', FIVE), [], 'nor is the middle of a word');
		assert.deepEqual(refMatches('w1-idea', 'idea', FIVE), [W1], 'a prefix that ends at a hyphen does');
		assert.deepEqual(refMatches('w', 'idea', ['20261209-ask-w-one', '20261209-ask-w-two']), [], 'a one-letter prefix with a hyphen id is no name');
		assert.equal(refMatches('w-one', 'idea', ['20261209-ask-w-one-a', '20261209-ask-w-one-b']).length, 2, 'an ambiguous name fits both');
		assert.deepEqual(refMatches(W1, 'idea', FIVE), [W1], 'the full id still works');
		for (const word of ['the', 'it', 'this', 'all', 'them', 'idea', 'open', 'ready', 'task', 'delete', 'mark', 'card']) {
			assert.deepEqual(refMatches(word, 'idea', [`20261209-ask-${word}-thing`, '20261209-ask-other-x']), [], `"${word}" is never a name`);
		}
		assert.deepEqual(refMatches('plan', 'idea', ['20261209-ask-plan-b1']), [], 'a short word with no digit or hyphen is no prefix name');
		assert.deepEqual(refMatches('retrieval', 'idea', ['20261209-ask-retrieval-gap']), ['20261209-ask-retrieval-gap'], 'six characters or more is');
	});

	test('`mark w1 w2 w3 v1 changelog idea` orders each of the five cards, each once', () => {
		const rt = fresh();
		const msg = say(rt, 'mark w1 w2 w3 v1 changelog idea');
		assert.deepEqual(each(rt, 'idea', msg.id), [true, true, true, true, true]);
		assert.deepEqual(each(rt, 'idea', msg.id), [false, false, false, false, false]);
		assert.match(reason(allow(rt, 'idea', W1, msg.id)), /already used for idea on /, 'the claim is per message, action and card');
	});

	test('a list line works for open, ready and with commas, and the full id still works', () => {
		const rt = fresh();
		assert.deepEqual(each(rt, 'open', say(rt, 'open w1, w2, w3 and v1 and changelog').id), [true, true, true, true, true]);
		assert.deepEqual(each(rt, 'ready', say(rt, 'mark w1 w2 ready').id), [true, true, false, false, false]);
		assert.equal(allow(rt, 'idea', W2, say(rt, `mark ${W2} idea`).id).ok, true);
		assert.deepEqual(each(rt, 'idea', say(rt, `mark ${W1} idea. mark w3 idea`).id), [true, false, true, false, false]);
	});

	test('an ambiguous name counts for none of the cards and the refusal lists the matches', () => {
		const rt = fresh();
		const live = ['20261209-ask-w1-one', '20261209-ask-w1-two', W2];
		const refused = reason(allow(rt, 'idea', live[0] as string, say(rt, 'mark w1 idea').id, { otherIds: live.slice(1) }));
		assert.match(refused, /"w1" fits more than one card \(20261209-ask-w1-one, 20261209-ask-w1-two\)/);
		assert.equal(allow(rt, 'idea', W2, say(rt, 'mark w1 w2 idea').id, { otherIds: live.slice(0, 2) }).ok, true, 'the other name in the same line still counts');
	});

	test('a name that fits no card voids a `mark ... idea` line and is named in the refusal', () => {
		const rt = fresh();
		const refused = reason(allow(rt, 'idea', W1, say(rt, 'mark w1 w9 idea').id));
		assert.match(refused, /no live card is named by "w9"/);
	});

	test('a prefix that is not at a hyphen boundary orders nothing', () => {
		const rt = fresh();
		assert.equal(allow(rt, 'idea', W1, say(rt, 'mark w idea').id).ok, false);
		assert.equal(allow(rt, 'idea', W1, say(rt, 'mark w1-idea-viet idea').id).ok, false);
	});

	test('a negation, a question and a quoted phrase order nothing', () => {
		const rt = fresh();
		assert.match(reason(allow(rt, 'idea', W1, say(rt, "don't mark w1 idea").id)), /negation/);
		assert.match(reason(allow(rt, 'idea', W1, say(rt, 'should I mark w1 idea?').id)), /question/);
		assert.equal(allow(rt, 'idea', W1, say(rt, 'the phrase "mark w1 idea" is what I will type').id).ok, false);
		assert.equal(allow(rt, 'idea', W1, say(rt, 'use `mark w1 idea` later').id).ok, false);
		assert.equal(allow(rt, 'idea', W1, say(rt, 'mark w1 idea but keep w2').id).ok, false);
	});

	test('a message that is injected, or a paste the hook never records, orders nothing', () => {
		const rt = fresh();
		assert.match(reason(allow(rt, 'idea', W1, say(rt, 'mark w1 idea', { channel: 'injected', kind: 'notice' }).id)), /never their words/);
	});

	test('delete takes only the full id or the WHOLE short id: no prefix, no common word', () => {
		const rt = fresh();
		assert.equal(allow(rt, 'delete', W2, say(rt, `delete ${W2}`).id).ok, true, 'the full id');
		assert.equal(allow(rt, 'delete', W3, say(rt, `delete ${shortId(W3)}`).id).ok, true, 'the whole short id');
		assert.equal(allow(rt, 'delete', V1, say(rt, `delete ${shortId(V1)} ${shortId(CHANGELOG)}`).id).ok, true, 'a list line of whole short ids');
		assert.equal(allow(rt, 'delete', W1, say(rt, 'delete w1').id).ok, false, 'a prefix is not enough for a delete');
		assert.equal(allow(rt, 'delete', CHANGELOG, say(rt, 'delete changelog').id).ok, false);
		assert.equal(allow(rt, 'delete', 'x1-card', say(rt, 'delete x').id, { otherIds: [] }).ok, false);
		assert.equal(allow(rt, 'delete', 'the-card', say(rt, 'delete the').id, { otherIds: [] }).ok, false, 'a common word never names a card');
		assert.match(reason(allow(rt, 'delete', W1, say(rt, 'delete w1').id)), /does not contain/);
	});
});

describe('plain typed words', () => {
	const plain = { plain: true } as const;

	test('"just update the 5 idea for me" moves each card the session names, once each', () => {
		const rt = fresh();
		const msg = say(rt, 'just update the 5 idea for me');
		assert.deepEqual(each(rt, 'idea', msg.id, plain), [true, true, true, true, true]);
		assert.deepEqual(each(rt, 'idea', msg.id, plain), [false, false, false, false, false], 'a second claim is refused');
		assert.equal(allow(rt, 'idea', W1, msg.id, plain).ok, false);
	});

	test('the gate says how the words allowed it', () => {
		const rt = fresh();
		const typed = allow(rt, 'idea', W1, say(rt, 'mark w1 idea').id, plain);
		assert.equal(typed.ok && typed.via, 'phrase');
		const said = allow(rt, 'idea', W2, say(rt, 'put those in the wishlist as idea').id, plain);
		assert.equal(said.ok && said.via, 'plain');
	});

	test('open undoes idea on plain words the same way', () => {
		const rt = fresh();
		assert.equal(allow(rt, 'idea', W1, say(rt, 'park these as ideas, update them to idea').id, plain).ok, true);
		assert.equal(allow(rt, 'open', W1, say(rt, 'ok, move them back to open').id, plain).ok, true);
	});

	test('idea and open (reversible) let the session pick the cards; ready, transform and delete must name the card, one card per plain message', () => {
		const rt = fresh();
		assert.equal(allow(rt, 'idea', W3, say(rt, 'park those as idea').id, plain).ok, true, 'idea: unnamed words are enough');
		assert.equal(allow(rt, 'open', W3, say(rt, 'open them again').id, plain).ok, true, 'open: unnamed words are enough');
		assert.match(reason(allow(rt, 'ready', W1, say(rt, 'those are settled, mark them ready').id, plain)), /does not name/, 'ready: unnamed words are refused');
		assert.equal(allow(rt, 'ready', W1, say(rt, 'w1 is settled, mark it as ready').id, plain).ok, true);
		const two = say(rt, `${W2} and ${W3} are settled, mark them as ready`);
		assert.match(reason(allow(rt, 'ready', W2, two.id, plain)), /also names/, 'two full ids in a plain message: the phrase list form is the way');
		assert.match(reason(allow(rt, 'transform', W2, say(rt, 'turn the others into a task').id, plain)), /does not name/);
	});

	test('a negation, a question, a quote, an injected message and a stale one are refused', () => {
		const rt = fresh();
		for (const action of ['idea', 'open', 'ready'] as const) {
			assert.match(reason(allow(rt, action, W1, say(rt, `don't mark them ${action}`).id, plain)), /negation/, action);
			assert.match(reason(allow(rt, action, W1, say(rt, `should we mark them ${action}?`).id, plain)), /question/, action);
			assert.match(reason(allow(rt, action, W1, say(rt, `the word "${action}" is a status`).id, plain)), /quotation marks/, action);
			assert.match(reason(allow(rt, action, W1, say(rt, `mark them ${action}`, { channel: 'injected', kind: 'nudge' }).id, plain)), /never their words/, action);
			assert.match(reason(allow(rt, action, W1, say(rt, `mark them ${action}`, { now: new Date(Date.now() - 31 * 60_000) }).id, plain)), /stale/, action);
		}
	});

	test('transform and delete in plain words need the word and the full id or the WHOLE short id; ready also takes a short name or the title; else the card\'s own button is the way', () => {
		const rt = fresh();
		assert.equal(allow(rt, 'transform', W2, say(rt, `please make ${shortId(W2)} a task`).id, plain).ok, true);
		assert.equal(allow(rt, 'delete', W1, say(rt, `get rid of ${W1}`).id, plain).ok, true);
		assert.match(reason(allow(rt, 'delete', W3, say(rt, 'get rid of w3').id, plain)), /does not name .* whole short id/, 'a prefix does not name a card for a delete');
		assert.match(reason(allow(rt, 'transform', W3, say(rt, 'make w3 a task').id, plain)), /does not name/, 'nor for a transform');
		assert.match(reason(allow(rt, 'delete', V1, say(rt, 'remove the version card v1').id, plain)), /does not name/);
		const title = 'Local reranker for the context library';
		assert.match(reason(allow(rt, 'delete', W3, say(rt, 'delete local reranker for the context library').id, { ...plain, title })), /does not name/, 'a title never names a card for a delete');
		assert.match(reason(allow(rt, 'transform', W3, say(rt, 'make local reranker for the context library a task').id, { ...plain, title })), /does not name/, 'nor for a transform');
		assert.equal(allow(rt, 'ready', W3, say(rt, 'local reranker for the context library is settled, mark it ready').id, { ...plain, title }).ok, true, 'ready: a title as a whole phrase');
		assert.match(reason(allow(rt, 'ready', W1, say(rt, 'settled, mark it ready').id, { ...plain, title: 'Vietnamese retrieval gap in the context' })), /does not name/);
		const unnamed = reason(allow(rt, 'delete', W3, say(rt, 'delete the old ones').id, plain));
		assert.match(unnamed, /does not name/);
		assert.match(unnamed, /Delete requested on the card waits for the user's Confirm delete click/);
		assert.match(reason(allow(rt, 'transform', W3, say(rt, `${shortId(W3)} looks good`).id, plain)), /does not say task/);
		assert.match(reason(allow(rt, 'delete', W3, say(rt, `don't delete ${shortId(W3)}`).id, plain)), /negation/);
		assert.match(reason(allow(rt, 'delete', W3, say(rt, `delete ${shortId(W3)}`, { channel: 'injected', kind: 'notice' }).id, plain)), /never their words/);
		const once = say(rt, `remove ${shortId(CHANGELOG)}`);
		assert.equal(allow(rt, 'delete', CHANGELOG, once.id, plain).ok, true);
		assert.match(reason(allow(rt, 'delete', CHANGELOG, once.id, plain)), /already used for delete/, 'a second claim is refused');
	});

	test('a delete in plain words that names a card by a hedge word, or by a name that fits two cards, does not count', () => {
		const rt = fresh();
		assert.equal(allow(rt, 'delete', W1, say(rt, 'delete the card about vietnamese').id, plain).ok, false);
		assert.equal(allow(rt, 'delete', 'w-one', say(rt, 'delete w').id, { ...plain, otherIds: ['w-two'] }).ok, false);
	});
});

describe('where the ledger is read', () => {
	test('DASHBOARD_HOOK_STATE_DIR never moves the ledger: a forged key and message in that folder are refused', () => {
		const data = mkdtempSync(path.join(root, 'real-'));
		const forgedState = mkdtempSync(path.join(root, 'forged-'));
		// A session that points the state dir at a folder of its own and writes a message there with its own key.
		const forged = say(forgedState, 'mark w1 idea');
		const saved = process.env.DASHBOARD_HOOK_STATE_DIR;
		process.env.DASHBOARD_HOOK_STATE_DIR = forgedState;
		try {
			// Every gate reads the ledger of the data folder (`ledgerRuntimeFor`), so the forged id is not there.
			const result = userWordsAllow({ runtime: ledgerRuntimeFor(data), scope: 'proj', action: 'idea', cardId: W1, msgId: forged.id, plain: true });
			assert.equal(result.ok, false);
			assert.match(reason(result), /has not recorded any message of the user's yet/);
		} finally {
			if (saved === undefined) delete process.env.DASHBOARD_HOOK_STATE_DIR;
			else process.env.DASHBOARD_HOOK_STATE_DIR = saved;
		}
		assert.equal(ledgerRootFor(data), path.join(data, '.runtime', 'user-messages'));
	});
});
