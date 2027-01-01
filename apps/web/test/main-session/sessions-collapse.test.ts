// The Sessions tab's folded panels (apps/web/ui/chat/collapse-view.ts): saved per dashboard and page, restored on reload, nothing saved when all are open.
import assert from 'node:assert/strict';
import { test } from 'bun:test';
import { NONE_COLLAPSED, collapseLabel, collapsedKey, parseCollapsed, readCollapsed, toggledPanel, writeCollapsed } from '../../ui/chat/collapse-view.ts';

const memory = () => {
	const data = new Map<string, string>();
	return { data, getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => void data.set(key, value), removeItem: (key: string) => void data.delete(key) };
};

test('the key is per dashboard and per page', () => {
	const key = (base: string) => `${base}@demo`;
	assert.equal(collapsedKey('project:a', key), 'dashboard.sessions-collapsed@demo:project:a');
	assert.notEqual(collapsedKey('project:a', key), collapsedKey('project:b', key));
});

test('toggling folds one panel and leaves the other; both can be folded', () => {
	const main = toggledPanel(NONE_COLLAPSED, 'main');
	assert.deepEqual(main, { main: true, ask: false });
	assert.deepEqual(toggledPanel(main, 'ask'), { main: true, ask: true });
	assert.deepEqual(toggledPanel(main, 'main'), NONE_COLLAPSED);
});

test('a saved state is restored on reload, and junk reads as nothing folded', () => {
	const storage = memory();
	writeCollapsed(storage, 'k', { main: false, ask: true });
	assert.deepEqual(readCollapsed(storage, 'k'), { main: false, ask: true });
	for (const junk of [null, '', 'not json', '[1]', '{"main":"yes"}']) assert.deepEqual(parseCollapsed(junk), NONE_COLLAPSED);
});

test('nothing is stored while every panel is open, and a refusing storage does not throw', () => {
	const storage = memory();
	writeCollapsed(storage, 'k', { main: true, ask: false });
	writeCollapsed(storage, 'k', NONE_COLLAPSED);
	assert.equal(storage.data.size, 0);
	const refusing = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('full'); }, removeItem: () => { throw new Error('denied'); } };
	assert.doesNotThrow(() => writeCollapsed(refusing, 'k', { main: true, ask: true }));
	assert.deepEqual(readCollapsed(refusing, 'k'), NONE_COLLAPSED);
});

test('the button names what it does', () => {
	assert.equal(collapseLabel('Main session', false), 'Collapse Main session');
	assert.equal(collapseLabel('Brainstorm session', true), 'Expand Brainstorm session');
});
