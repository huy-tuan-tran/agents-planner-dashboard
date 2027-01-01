// Answering a menu from the screen view (apps/web/ui/chat/chat-view.ts, ChatSection.svelte): which keyboard keys and buttons press a key in the
// terminal, what a request carries, and that nothing is ever made from the screen's text (specs/core/terminal-and-chat.md, "Main session chat").
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, test } from 'bun:test';
import { SCREEN_KEY_BUTTONS, keyBody, keyFromKeyboard, keyResultText } from '../../ui/chat/chat-view.ts';

const press = (key: string, modifiers: Partial<{ shiftKey: boolean; ctrlKey: boolean; altKey: boolean; metaKey: boolean; isComposing: boolean }> = {}) => keyFromKeyboard({ key, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, isComposing: false, ...modifiers });

describe('the keyboard in the focused screen view', () => {
	test('the arrows, Space, Enter and 1 to 9 are keys', () => {
		assert.deepEqual(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', ' ', 'Enter'].map((key) => press(key)), ['up', 'down', 'left', 'right', 'space', 'enter']);
		assert.deepEqual(['1', '5', '9'].map((key) => press(key)), ['1', '5', '9']);
	});

	test('Tab stays the browser\'s focus key (the Tab button presses it), and Shift+Tab, 0, letters, Esc and every Ctrl, Alt or Meta chord are nothing', () => {
		for (const key of ['Tab', '0', 'y', 'n', 'Escape', 'Backspace', 'Delete', 'F5', '10', 'Unidentified', 'Dead', '']) assert.equal(press(key), null, key);
		assert.equal(press('Tab', { shiftKey: true }), null, 'Shift+Tab changes the permission mode');
		for (const modifier of ['ctrlKey', 'altKey', 'metaKey', 'shiftKey', 'isComposing'] as const) {
			for (const key of ['c', 'd', 'ArrowUp', 'Enter', '1', ' ']) assert.equal(press(key, { [modifier]: true }), null, `${modifier} ${key}`);
		}
	});
});

describe('the buttons under the view', () => {
	test('a fixed list: the arrows, Space, Tab, Enter and 1 to 9, no Shift+Tab and no 0', () => {
		assert.deepEqual(SCREEN_KEY_BUTTONS.map((button) => button.key), ['up', 'down', 'left', 'right', 'space', 'tab', 'enter', '1', '2', '3', '4', '5', '6', '7', '8', '9']);
		assert.ok(SCREEN_KEY_BUTTONS.every((button) => button.label.length > 0));
	});
});

describe('what a key request carries', () => {
	test('a screen key names the id of the screen shown, and nothing is sent without one', () => {
		assert.deepEqual(keyBody('down', 'abc123'), { key: 'down', screen: 'abc123' });
		assert.deepEqual(keyBody('7', 'abc123'), { key: '7', screen: 'abc123' });
		assert.equal(keyBody('down', ''), null);
		assert.equal(keyBody('enter', undefined), null);
	});
	test('Stop and Esc need no screen', () => {
		assert.deepEqual(keyBody('interrupt', ''), { key: 'interrupt' });
		assert.deepEqual(keyBody('escape', 'abc123'), { key: 'escape' });
	});
});

describe('a key that did not go', () => {
	test('409 says the terminal changed and that nothing was pressed, and 429 and others give the server\'s words', () => {
		assert.equal(keyResultText({ ok: false, status: 409, data: { error: 'the screen changed', lines: ['a'], id: 'f'.repeat(16) } }), 'Not sent: the terminal changed. The screen below is the new one: press the key again if it still fits.');
		assert.equal(keyResultText({ ok: false, status: 429, data: { error: 'pressing too fast: wait a moment' } }), 'Not sent: pressing too fast: wait a moment');
		assert.equal(keyResultText({ ok: true, status: 200, data: { key: 'down' } }), 'Sent down.');
	});
});

describe('nothing is made from the screen text', () => {
	const ui = path.join(import.meta.dir, '..', '..', 'ui', 'chat');
	test('the screen text is only rendered, never read by the page\'s code', () => {
		const section = readFileSync(path.join(ui, 'ChatSection.svelte'), 'utf8');
		const state = readFileSync(path.join(ui, 'chat-state.svelte.ts'), 'utf8');
		const reads = (source: string) => source.split('\n').filter((line) => /chatView\.screen(?![A-Za-z])/.test(line) && !/chatView\.screen\s*=[^=]/.test(line));
		assert.equal(reads(section).length, 1);
		assert.match(reads(section)[0] ?? '', /<div [^>]*>\{chatView\.screen\}<\/div>/);
		assert.deepEqual(reads(state), [], 'the state module only assigns the text');
	});
	test('the key handler is on the screen element itself and no key is captured on the window or document', () => {
		const section = readFileSync(path.join(ui, 'ChatSection.svelte'), 'utf8');
		const state = readFileSync(path.join(ui, 'chat-state.svelte.ts'), 'utf8');
		assert.match(section, /<div[^>]*id="chat-screen"[^>]*tabindex="0"[^>]*onkeydown=/);
		for (const source of [section, state]) assert.doesNotMatch(source, /<svelte:(window|document|body)[^>]*onkeydown|(window|document)\.addEventListener\(\s*['"]key/);
	});
});
