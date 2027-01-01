// The keys a transport presses (packages/core/src/integrations/transports.ts): every key name has a constant argument in each transport's
// table, and a name missing from a table is refused, never pressed as Enter (specs/core/routes-and-security.md, "Type into a terminal session").
import assert from 'node:assert/strict';
import { describe, test } from 'bun:test';
import { KEY_NAMES, createHerdrTransport, createOrcaTransport, createTmuxTransport, isKeyName } from '@agent-planner/core/integrations/transports.ts';
import type { KeyName } from '@agent-planner/core/types/sessions.ts';

const HANDLE = 'term_9f97160c-c7ee-45b4-a12c-b7c105296922';
const TMUX = { name: '%7', socket: '' };
const PANE = 'w7:p8';
const DIGITS = ['1', '2', '3', '4', '5', '6', '7', '8', '9'] as const;
const NAVIGATION = ['up', 'down', 'left', 'right', 'space', 'tab'] as const;

const recorder = () => {
	const calls: string[][] = [];
	return { calls, run: async (args: string[]) => (calls.push(args), { ok: true, stdout: '{}' }) };
};
const notAKey = (name: string) => name as KeyName;

test('the key names are Stop, Esc, Enter, the arrows, Space, Tab and 1 to 9, and nothing else', () => {
	assert.deepEqual([...KEY_NAMES].sort(), ['interrupt', 'escape', 'enter', ...NAVIGATION, ...DIGITS].sort());
	for (const refused of ['shift+tab', 'btab', '0', 'ctrl+d', 'C-d', 'rm -rf', '__proto__', 'constructor', '', 'Enter']) assert.equal(isKeyName(refused), false, refused);
	assert.equal(isKeyName(1), false);
});

describe('Orca: constant raw bytes through --text, never built from the request', () => {
	const expected: Record<KeyName, string[]> = {
		interrupt: ['--interrupt'], escape: ['--text', '\u001b'], enter: ['--enter'],
		up: ['--text', '\u001b[A'], down: ['--text', '\u001b[B'], right: ['--text', '\u001b[C'], left: ['--text', '\u001b[D'], tab: ['--text', '\t'], space: ['--text', ' '],
		1: ['--text', '1'], 2: ['--text', '2'], 3: ['--text', '3'], 4: ['--text', '4'], 5: ['--text', '5'], 6: ['--text', '6'], 7: ['--text', '7'], 8: ['--text', '8'], 9: ['--text', '9'],
	};
	test('each key name sends its own argv', async () => {
		for (const name of KEY_NAMES) {
			const { calls, run } = recorder();
			assert.equal((await createOrcaTransport(run).key(HANDLE, name)).ok, true, name);
			assert.deepEqual(calls, [['terminal', 'send', '--terminal', HANDLE, ...expected[name], '--json']], name);
		}
	});
	test('an unknown name is refused and runs nothing', async () => {
		for (const name of ['shift+tab', '0', 'rm -rf', '__proto__', 'toString', '']) {
			const { calls, run } = recorder();
			assert.equal((await createOrcaTransport(run).key(HANDLE, notAKey(name))).ok, false, name);
			assert.deepEqual(calls, [], name);
		}
	});
});

describe('tmux: fixed key names, digits typed literally', () => {
	test('each key name sends its own argv', async () => {
		const named: Partial<Record<KeyName, string>> = { interrupt: 'C-c', escape: 'Escape', enter: 'Enter', up: 'Up', down: 'Down', left: 'Left', right: 'Right', space: 'Space', tab: 'Tab' };
		for (const name of KEY_NAMES) {
			const { calls, run } = recorder();
			assert.equal((await createTmuxTransport(run).key(TMUX, name)).ok, true, name);
			const keyName = named[name];
			assert.deepEqual(calls, [['send-keys', '-t', '%7', ...(keyName ? [keyName] : ['-l', '--', name])]], name);
		}
	});
	test('an unknown name is refused and runs nothing', async () => {
		for (const name of ['shift+tab', 'BTab', '0', 'C-d', '__proto__', 'toString', '']) {
			const { calls, run } = recorder();
			assert.equal((await createTmuxTransport(run).key(TMUX, notAKey(name))).ok, false, name);
			assert.deepEqual(calls, [], name);
		}
	});
});

describe('herdr: its own key names (unverified against a real herdr)', () => {
	test('each key name sends its own argv', async () => {
		const named: Record<KeyName, string> = {
			interrupt: 'ctrl+c', escape: 'esc', enter: 'enter', up: 'up', down: 'down', left: 'left', right: 'right', space: 'space', tab: 'tab',
			1: '1', 2: '2', 3: '3', 4: '4', 5: '5', 6: '6', 7: '7', 8: '8', 9: '9',
		};
		for (const name of KEY_NAMES) {
			const { calls, run } = recorder();
			assert.equal((await createHerdrTransport(run).key(PANE, name)).ok, true, name);
			assert.deepEqual(calls, [['pane', 'send-keys', PANE, named[name]]], name);
		}
	});
	test('an unknown name is refused and runs nothing', async () => {
		for (const name of ['shift+tab', 'btab', '0', 'ctrl+d', '__proto__', 'toString', '']) {
			const { calls, run } = recorder();
			assert.equal((await createHerdrTransport(run).key(PANE, notAKey(name))).ok, false, name);
			assert.deepEqual(calls, [], name);
		}
	});
});
