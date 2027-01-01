// Up and Down recall the user's sent messages (apps/web/ui/chat/input-history.ts, ChatComposer.svelte): the caret rule, the draft that is kept, the list's limits and storage,
// and that a menu's own arrows win.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'bun:test';
import { HISTORY_MAX, MessageHistory, caretOnFirstLine, caretOnLastLine, historyKey, parseHistory, type HistoryStorage } from '../../ui/chat/input-history.ts';

const key = (name: string) => ({ key: name, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false });
const up = key('ArrowUp');
const down = key('ArrowDown');
const memory = (): HistoryStorage => {
	const data = new Map<string, string>();
	return { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) };
};
const withMessages = (...messages: string[]) => {
	const history = new MessageHistory(null, 'k');
	for (const message of messages) history.add(message);
	return history;
};

describe('walking back and forward', () => {
	test('Up goes to the newest message, then older ones, and stops at the oldest', () => {
		const history = withMessages('one', 'two', 'three');
		assert.equal(history.recall(up, '', 0, 0)?.text, 'three');
		assert.equal(history.recall(up, 'three', 0, 0)?.text, 'two');
		assert.equal(history.recall(up, 'two', 0, 0)?.text, 'one');
		assert.equal(history.recall(up, 'one', 0, 0)?.text, 'one', 'the oldest stays');
	});

	test('Down walks forward and ends on the draft the user was typing, which is kept', () => {
		const history = withMessages('one', 'two');
		assert.equal(history.recall(up, 'my half-typed', 0, 0)?.text, 'two');
		assert.equal(history.recall(up, 'two', 0, 0)?.text, 'one');
		assert.equal(history.recall(down, 'one', 3, 3)?.text, 'two');
		assert.deepEqual(history.recall(down, 'two', 3, 3), { text: 'my half-typed', caret: 'end' });
		assert.equal(history.recall(down, 'my half-typed', 13, 13), null, 'at the draft Down has nothing to do');
	});

	test('the caret goes to the start after Up and to the end after Down, so the key can repeat', () => {
		const history = withMessages('a', 'b');
		assert.equal(history.recall(up, '', 0, 0)?.caret, 'start');
		assert.equal(history.recall(down, 'b', 1, 1)?.caret, 'end');
	});

	test('an edit ends the walk: the edited text is the new draft', () => {
		const history = withMessages('one', 'two');
		history.recall(up, '', 0, 0);
		assert.equal(history.recall(up, 'two edited', 0, 0)?.text, 'two', 'Up starts again from the newest');
		assert.deepEqual(history.recall(down, 'two', 3, 3), { text: 'two edited', caret: 'end' }, 'and the edited text is what Down returns to');
	});

	test('sending ends the walk, and nothing recalls with no history', () => {
		const history = withMessages('one');
		history.recall(up, '', 0, 0);
		history.add('two');
		assert.equal(history.recall(down, '', 0, 0), null, 'not walking after a send');
		assert.equal(new MessageHistory(null, 'k').recall(up, '', 0, 0), null);
	});
});

describe('the caret rule', () => {
	test('Up recalls only from the first line or an empty box; Down only from the last line', () => {
		const history = withMessages('old');
		assert.equal(history.recall(up, 'line1\nline2', 8, 8), null, 'second line: Up moves the caret');
		assert.equal(history.recall(up, 'line1\nline2', 3, 3)?.text, 'old', 'first line');
		const multi = withMessages('x\ny');
		assert.equal(multi.recall(up, '', 0, 0)?.text, 'x\ny');
		assert.equal(multi.recall(down, 'x\ny', 0, 0), null, 'first line of a recalled two-line message: Down moves the caret');
		assert.deepEqual(multi.recall(down, 'x\ny', 3, 3), { text: '', caret: 'end' }, 'last line: Down goes forward');
	});

	test('a selection keeps the arrow keys', () => {
		const history = withMessages('old');
		assert.equal(history.recall(up, 'abc', 0, 2), null);
		assert.equal(caretOnFirstLine('abc', 1, 1), true);
		assert.equal(caretOnFirstLine('a\nb', 3, 3), false);
		assert.equal(caretOnLastLine('a\nb', 0, 0), false);
		assert.equal(caretOnLastLine('a\nb', 3, 3), true);
		assert.equal(caretOnLastLine('', 0, 0), true);
	});

	test('a modified arrow, an IME composition and other keys are not recall', () => {
		const history = withMessages('old');
		for (const event of [{ ...up, shiftKey: true }, { ...up, ctrlKey: true }, { ...up, altKey: true }, { ...up, metaKey: true }, { ...up, isComposing: true }, key('ArrowLeft'), key('Enter')]) assert.equal(history.recall(event, '', 0, 0), null);
	});
});

describe('what is kept', () => {
	test('the last 50 sent messages, no blanks, no repeat of the last one', () => {
		const history = new MessageHistory(null, 'k');
		for (let n = 0; n < 60; n += 1) history.add(`message ${n}`);
		history.add('message 59');
		history.add('   ');
		assert.equal(history.entries.length, HISTORY_MAX);
		assert.equal(history.entries[0], 'message 10');
		assert.equal(history.entries[HISTORY_MAX - 1], 'message 59');
	});

	test('it is saved and read back, per key', () => {
		const storage = memory();
		const keyOf = (page: string, box: string, dashboard: string) => historyKey(page, box, (k) => `${k}@${dashboard}`);
		new MessageHistory(storage, keyOf('project:apd', 'ask-log', 'dash')).add('hello');
		assert.deepEqual(new MessageHistory(storage, keyOf('project:apd', 'ask-log', 'dash')).entries, ['hello']);
		assert.deepEqual(new MessageHistory(storage, keyOf('project:apd', 'main', 'dash')).entries, [], 'another box has its own');
		assert.deepEqual(new MessageHistory(storage, keyOf('project:apd', 'ask-log', 'other')).entries, [], 'another dashboard has its own');
		assert.deepEqual(new MessageHistory(storage, keyOf('other', 'ask-log', 'dash')).entries, [], 'another page has its own');
	});

	test('a damaged stored list reads as empty or filtered, and a refusing storage does not break sending', () => {
		assert.deepEqual(parseHistory('{nope'), []);
		assert.deepEqual(parseHistory('{"a":1}'), []);
		assert.deepEqual(parseHistory(JSON.stringify(['ok', 3, '', '  ', null, 'fine'])), ['ok', 'fine']);
		const refusing: HistoryStorage = {
			getItem: () => null,
			setItem: () => {
				throw new Error('full');
			},
		};
		const history = new MessageHistory(refusing, 'k');
		history.add('still kept in memory');
		assert.deepEqual(history.entries, ['still kept in memory']);
	});
});

describe('the boxes', () => {
	const composer = readFileSync(new URL('../../ui/chat/ChatComposer.svelte', import.meta.url), 'utf8');
	const section = readFileSync(new URL('../../ui/chat/ChatSection.svelte', import.meta.url), 'utf8');
	const ask = readFileSync(new URL('../../ui/review/AskComposer.svelte', import.meta.url), 'utf8');

	test('the mount handler runs first and a key it handled (the hints arrows, Enter) is never recall; an open menu turns recall off', () => {
		assert.match(composer, /onkeydown\(event\);\s*if \(event\.defaultPrevented \|\| !history \|\| historyOff \|\| disabled \|\| !field\) return;/);
		assert.match(section, /historyOff=\{hintsOpen\}/, 'the Main session box: its / menu');
		assert.match(section, /if \(hintsOpen\) \{\s*if \(event\.key === 'ArrowDown' \|\| event\.key === 'ArrowUp'\) \{\s*event\.preventDefault\(\);/, 'the / menu arrows still move through the hints');
		assert.match(ask, /historyOff=\{hints\.length > 0\}/, 'the Brainstorm box: its / menu');
	});

	test('each box records what the user sends, and the terminal screen view keeps its own arrows', () => {
		assert.equal((section.match(/history\.add\(chatView\.draft\)/g) ?? []).length, 2, 'Enter and the Send button');
		assert.match(ask, /if \(sending\) return;\s*history\.add\(box\.draft\);/);
		assert.doesNotMatch(composer, /keyFromKeyboard/, 'the screen view (chat-view.ts ARROW_KEYS) is another element: the composer never sends terminal keys');
	});
});
