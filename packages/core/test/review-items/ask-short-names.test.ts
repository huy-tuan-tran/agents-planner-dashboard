// A card's short id is what the user types to name it, so a negation, a hedge or a common word must never be one on its own, and must never be stripped out of a message before its negation check.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { phraseProblem, refMatches, userWordsAllow } from '../../src/domain/user-words.ts';
import { isUnsafeShortName } from '../../src/storage/hedge-words.ts';
import { makeItemId } from '../../src/storage/pending-core.ts';
import { createPendingStore } from '../../src/storage/pending-store.ts';
import { ledgerRuntimeFor, recordUserMessage } from '../../src/storage/user-messages.ts';

const root = mkdtempSync(path.join(tmpdir(), 'ask-short-names-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const BAD = ['not', 'never', 'dont', 'maybe', 'later', 'the', 'all', 'idea', 'ready', 'cancel', 'keep'];

describe('an ask is never made with a negation, a hedge or a common word as its whole short id', () => {
	test('makeItemId extends the slug with -card for an ask, and leaves other kinds and good slugs alone', () => {
		const now = new Date('2026-12-09T10:00:00Z');
		for (const word of BAD) assert.equal(makeItemId({ kind: 'ask', title: word, now }), `20261209-ask-${word}-card`, word);
		assert.equal(makeItemId({ kind: 'ask', title: 'Not now!', now }), '20261209-ask-not-now', 'a longer slug is a name');
		assert.equal(makeItemId({ kind: 'ask', title: 'W1 idea', now }), '20261209-ask-w1-idea');
		assert.equal(makeItemId({ kind: 'review', title: 'later', now }), '20261209-review-later');
		assert.ok(BAD.every((word) => isUnsafeShortName(word)));
		assert.equal(isUnsafeShortName('w1'), false);
		assert.equal(isUnsafeShortName('keep-alive'), false);
	});

	test('every way to add an ask goes through the store, so a card titled "Not" or "Later" gets a safe id', () => {
		const store = createPendingStore({ root: mkdtempSync(path.join(root, 's-')), useDb: false });
		for (const title of ['Not', 'Later', 'The']) {
			const id = store.addItem({ kind: 'ask', title, body: '## Question\nq\n## Context\nc', trace: 'tr_abcdefgh1', session: 'dashboard-server' });
			assert.match(id, new RegExp(`-ask-${title.toLowerCase()}-card$`));
		}
	});
});

describe('a name that is a negation or a hedge neither names a card nor hides a negation', () => {
	const rt = (): string => ledgerRuntimeFor(mkdtempSync(path.join(root, 'd-')));
	const say = (runtime: string, text: string) => {
		const result = recordUserMessage(runtime, { scope: 'proj', channel: 'web-chat', text });
		if (!result.ok) throw new Error(result.error);
		return result.message;
	};

	test('refMatches refuses a bare negation or hedge before the whole-short-id match and the prefix match', () => {
		const live = ['20261209-ask-not', '20261209-ask-later', '20261209-ask-never-again', '20261209-ask-w1-x'];
		assert.deepEqual(refMatches('not', 'idea', live), [], 'a legacy card whose whole short id is `not`');
		assert.deepEqual(refMatches('later', 'idea', live), []);
		assert.deepEqual(refMatches('never', 'idea', live), [], 'and no prefix of never-again');
		assert.deepEqual(refMatches('never-again', 'idea', live), ['20261209-ask-never-again'], 'the whole hyphenated short id is a name');
		assert.deepEqual(refMatches('20261209-ask-not', 'idea', live), ['20261209-ask-not'], 'the full id still works');
	});

	test('a card whose short id is `not` or `dont` does not hide a negation in the message', () => {
		const runtime = rt();
		const others = ['20261209-ask-not', '20261209-ask-dont'];
		for (const text of ['do not mark w1 idea', "dont mark w1 idea", 'mark w1 idea but not now']) {
			const problem = phraseProblem(text, 'idea', '20261209-ask-w1-x', false, others);
			assert.match(problem ?? '', /negation|missing/, text);
			const result = userWordsAllow({ runtime, scope: 'proj', action: 'idea', cardId: '20261209-ask-w1-x', msgId: say(runtime, text).id, otherIds: others, plain: true });
			assert.equal(result.ok, false, text);
		}
		const ok = userWordsAllow({ runtime, scope: 'proj', action: 'idea', cardId: '20261209-ask-w1-x', msgId: say(runtime, 'mark w1 idea').id, otherIds: others });
		assert.equal(ok.ok, true);
	});

	test('ids with a hyphen or a digit stay plain words (keep-alive, ...-in-the-...), so a message naming them is no negation', () => {
		const runtime = rt();
		const live = ['20261209-ask-keep-alive', '20261209-ask-w1-idea-gap-in-the-context-'];
		const msg = say(runtime, 'mark keep-alive w1 idea');
		assert.equal(userWordsAllow({ runtime, scope: 'proj', action: 'idea', cardId: live[0] as string, msgId: msg.id, otherIds: [live[1] as string] }).ok, true);
		assert.equal(userWordsAllow({ runtime, scope: 'proj', action: 'idea', cardId: live[1] as string, msgId: msg.id, otherIds: [live[0] as string] }).ok, true);
	});
});
