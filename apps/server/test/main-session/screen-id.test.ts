// The id of a terminal screen (apps/server/src/main-session-io.ts, screenId): a key against a menu is pressed only while the screen still hashes to the id the page showed.
import assert from 'node:assert/strict';
import { test } from 'bun:test';
import { screenId } from '../../src/main-session-io.ts';

const MENU = ['Do you want to proceed?', '❯ 1. Yes', '  2. No'];

test('the same lines give the same id and a changed line gives another', () => {
	assert.equal(screenId(MENU), screenId([...MENU]));
	assert.match(screenId(MENU), /^[0-9a-f]{16}$/);
	assert.notEqual(screenId(MENU), screenId(['Do you want to proceed?', '  1. Yes', '❯ 2. No']));
	assert.notEqual(screenId(MENU), screenId(MENU.slice(0, 2)));
	assert.notEqual(screenId(['a', 'b']), screenId(['a\nb']), 'line breaks are part of the hash, not a way to merge two lines');
});

test('a ticking status or timer line does not change the id', () => {
	const at = (seconds: number) => [...MENU, `✻ Thinking… (${seconds}s · ↓ ${seconds * 10} tokens · esc to interrupt)`];
	assert.equal(screenId(at(12)), screenId(at(13)));
	assert.equal(screenId([...MENU, '✢ Working… (1m 3s · esc to interrupt)']), screenId([...MENU, '✢ Working… (1m 4s · esc to interrupt)']));
	assert.equal(screenId(at(5)), screenId(MENU), 'with no status line at all it is the same screen');
});

test('a changed menu line next to a status line still changes the id', () => {
	const status = '✻ Thinking… (12s · esc to interrupt)';
	assert.notEqual(screenId([...MENU, status]), screenId([MENU[0] ?? '', '  1. Yes', '❯ 2. No', status]));
});
