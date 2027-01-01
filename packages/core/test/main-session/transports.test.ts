// Terminal transports (packages/core/src/integrations/transports.ts): Orca first when the session came from Orca, then a tmux pane, then
// herdr, and the fixed argv each one types with. The server using them and `session.ts` run in e2e/main-session/transports.test.ts.
import assert from 'node:assert/strict';
import { describe, test } from 'bun:test';
import { inputText, screenState, turnAboveInput } from '@agent-planner/core/domain/screen-state.ts';
import { createHerdrTransport, createOrcaTransport, createTmuxTransport, createTransports } from '@agent-planner/core/integrations/transports.ts';
import type { HerdrPane, ResolvedTerminal, TerminalLookup, TerminalTarget, TerminalTransport, TmuxPane, TransportMode, TransportName } from '@agent-planner/core/types/sessions.ts';

const SESSION = 'abcdef12-1111-2222-3333-444444444444';
const HANDLE = 'term_9f97160c-c7ee-45b4-a12c-b7c105296922';

// Deciding the order only calls resolve; a stub that is asked to type fails the test.
const unused = async (): Promise<never> => {
	throw new Error('only resolve is called while the transport is chosen');
};
const stubOf = <Target extends TerminalTarget>(name: TransportName, target: Target, error: string | undefined): TerminalTransport<Target> => ({ name, resolve: async () => (error ? { error } : { target }), send: unused, type: unused, enter: unused, key: unused, screen: unused });
const stub = (name: 'orca' | 'herdr', error?: string) => stubOf(name, `${name}-target`, error);
const tmuxStub = (error?: string) => stubOf('tmux', { name: 'tmux-target', socket: '' }, error);
const entry = (extra: TerminalLookup): TerminalLookup => ({ sessionId: SESSION, ...extra });
const nameOf = (resolved: ResolvedTerminal) => ('error' in resolved ? `error: ${resolved.error}` : resolved.transport.name);
const reason = (resolved: { target: unknown } | { error: string }) => ('error' in resolved ? resolved.error : undefined);
// sessions.json can be edited by hand: an entry missing its target or pane must be refused like any other bad one.
const tmuxWithoutTarget = {} as TmuxPane;
const herdrWithoutPane = {} as HerdrPane;

type Recorded = { calls: string[][]; run: (args: string[]) => Promise<{ ok: boolean; stdout: string }> };

describe('resolution order', () => {
	test('auto: Orca for a session registered from Orca, tmux for a tmux-only one, tmux as the fallback', async () => {
		const t = (orcaError?: string, tmuxError?: string, mode?: TransportMode) => createTransports({ orca: stub('orca', orcaError), tmux: tmuxStub(tmuxError), mode });
		assert.equal(nameOf(await t().resolve(entry({ terminal: HANDLE }))), 'orca');
		assert.equal(nameOf(await t().resolve(entry({ terminal: HANDLE, tmux: { target: '%7' } }))), 'orca', 'both available: Orca first');
		assert.equal(nameOf(await t('orca is down').resolve(entry({ terminal: HANDLE, tmux: { target: '%7' } }))), 'tmux', 'Orca unavailable: fall back to tmux');
		assert.equal(nameOf(await t().resolve(entry({ tmux: { target: '%7' } }))), 'tmux', 'registered from tmux only: Orca is not even asked');
		assert.equal(reason(await t('orca is down').resolve(entry({ terminal: HANDLE }))), 'orca is down', 'no fallback registered: the Orca error is shown');
		assert.match(reason(await t('x', 'pane gone').resolve(entry({ terminal: HANDLE, tmux: { target: '%7' } }))) ?? 'resolved', /x; pane gone/);
		assert.match(reason(await t().resolve(entry({ sessionId: undefined }))) ?? 'resolved', /no main session/);
		assert.equal(nameOf(await t('', '', 'tmux').resolve(entry({ terminal: HANDLE, tmux: { target: '%7' } }))), 'tmux', 'DASHBOARD_TRANSPORT=tmux forces it');
		assert.equal(nameOf(await t('', '', 'orca').resolve(entry({ tmux: { target: '%7' } }))), 'orca', 'DASHBOARD_TRANSPORT=orca forces it');
	});
});

describe('the tmux transport', () => {
	const recorder = (ok = true, stdout = ''): Recorded => {
		const calls: string[][] = [];
		return { calls, run: async (args) => (calls.push(args), { ok, stdout }) };
	};
	test('types literally (-l, --), then Enter; keys and screen use fixed arguments; a socket is passed with -S', async () => {
		const { calls, run } = recorder(true, 'line 1\n\u001b[31mline 2\u001b[0m\n');
		const tmux = createTmuxTransport(run);
		const target = { name: '%7', socket: '/tmp/tmux-501/default' };
		await tmux.send(target, '-rf $(x) ; echo');
		await tmux.enter(target);
		await tmux.key(target, 'interrupt');
		await tmux.key(target, 'escape');
		assert.deepEqual(calls, [
			['-S', '/tmp/tmux-501/default', 'send-keys', '-t', '%7', '-l', '--', '-rf $(x) ; echo'],
			['-S', '/tmp/tmux-501/default', 'send-keys', '-t', '%7', 'Enter'],
			['-S', '/tmp/tmux-501/default', 'send-keys', '-t', '%7', 'Enter'],
			['-S', '/tmp/tmux-501/default', 'send-keys', '-t', '%7', 'C-c'],
			['-S', '/tmp/tmux-501/default', 'send-keys', '-t', '%7', 'Escape'],
		]);
		assert.deepEqual(await tmux.screen(target), ['line 1', 'line 2'], 'escape sequences are stripped');
	});
	test('a target or socket that does not match the allowlist is never used', async () => {
		const { calls, run } = recorder();
		const tmux = createTmuxTransport(run);
		for (const bad of [{ target: 'x; rm -rf /' }, { target: '%7', socket: 'relative/sock' }, { target: '%7', socket: '/tmp/a b' }, { target: '-t' }, tmuxWithoutTarget]) assert.match(reason(await tmux.resolve({ tmux: bad })) ?? 'resolved', /no usable tmux target/, JSON.stringify(bad));
		assert.equal(reason(await tmux.resolve({})), 'no usable tmux target is registered for the main session');
		assert.deepEqual(calls, []);
	});
	test('a pane that is gone is reported with the way back', async () => {
		const found = await createTmuxTransport(recorder(false).run).resolve({ tmux: { target: 'dashboard-tera' } });
		assert.match(reason(found) ?? 'resolved', /not running \(start it with session\.ts start\)/);
	});
});

describe('resolution order with herdr', () => {
	test('auto: orca, then tmux, then herdr; a herdr-only session never asks the others; forcing works', async () => {
		const t = (errors: { orca?: string; tmux?: string; herdr?: string } = {}, mode?: TransportMode) => createTransports({ orca: stub('orca', errors.orca), tmux: tmuxStub(errors.tmux), herdr: stub('herdr', errors.herdr), mode });
		const both = entry({ tmux: { target: '%7' }, herdr: { pane: 'w7:p8' } });
		assert.equal(nameOf(await t({ tmux: 'gone' }).resolve(both)), 'herdr', 'tmux unavailable: herdr takes over');
		assert.equal(nameOf(await t().resolve(both)), 'tmux', 'tmux before herdr');
		assert.equal(nameOf(await t({ orca: 'down', tmux: 'gone' }).resolve(entry({ terminal: HANDLE, tmux: { target: '%7' }, herdr: { pane: 'w7:p8' } }))), 'herdr');
		assert.equal(nameOf(await t().resolve(entry({ herdr: { pane: 'w7:p8' } }))), 'herdr');
		assert.equal(reason(await t({ orca: 'must not be asked' }).resolve(entry({ herdr: { pane: 'w7:p8' } }))), undefined, 'a herdr-only session never asks Orca');
		assert.equal(nameOf(await t({}, 'herdr').resolve(entry({ terminal: HANDLE, tmux: { target: '%7' }, herdr: { pane: 'w7:p8' } }))), 'herdr', 'DASHBOARD_TRANSPORT=herdr forces it');
		assert.match(reason(await t({ tmux: 'a', herdr: 'b' }).resolve(both)) ?? 'resolved', /a; b/);
	});
});

describe('the herdr transport', () => {
	const recorder = (ok = true, stdout = ''): Recorded => {
		const calls: string[][] = [];
		return { calls, run: async (args) => (calls.push(args), { ok, stdout }) };
	};
	test('types with send-text then enter; keys use herdr names; a pane id that does not match is never used', async () => {
		const { calls, run } = recorder();
		const herdr = createHerdrTransport(run);
		await herdr.send('w7:p8', '-rf $(x) ; echo');
		await herdr.enter('w7:p8');
		await herdr.key('w7:p8', 'interrupt');
		await herdr.key('w7:p8', 'escape');
		assert.deepEqual(calls, [['pane', 'send-text', 'w7:p8', '-rf $(x) ; echo'], ['pane', 'send-keys', 'w7:p8', 'enter'], ['pane', 'send-keys', 'w7:p8', 'enter'], ['pane', 'send-keys', 'w7:p8', 'ctrl+c'], ['pane', 'send-keys', 'w7:p8', 'esc']]);
		const probe = recorder();
		for (const bad of [{ pane: 'w7;p8' }, { pane: '--help' }, { pane: 'w7:p8 x' }, herdrWithoutPane, undefined]) assert.match(reason(await createHerdrTransport(probe.run).resolve({ herdr: bad })) ?? 'resolved', /no usable herdr pane/);
		assert.deepEqual(probe.calls, []);
		assert.match(reason(await createHerdrTransport(recorder(false).run).resolve({ herdr: { pane: 'w7:p8' } })) ?? 'resolved', /not available \(is herdr running\?\)/);
	});
	test('reading finds the text whatever the JSON shape, or takes plain text', async () => {
		for (const out of [JSON.stringify({ result: { read: { text: 'one\ntwo\n' } } }), JSON.stringify({ result: { lines: ['one', 'two'] } }), JSON.stringify({ text: 'one\ntwo' }), 'one\ntwo\n']) assert.deepEqual(await createHerdrTransport(recorder(true, out).run).screen('w7:p8'), ['one', 'two'], out);
		assert.equal(await createHerdrTransport(recorder(false).run).screen('w7:p8'), null);
	});
});

describe('the Orca transport keeps its argv', () => {
	test('send, bare Enter and keys', async () => {
		const calls: string[][] = [];
		const orca = createOrcaTransport(async (args) => (calls.push(args), { ok: true, stdout: '{}' }));
		await orca.send(HANDLE, 'hi');
		await orca.enter(HANDLE);
		await orca.key(HANDLE, 'interrupt');
		assert.deepEqual(calls, [['terminal', 'send', '--terminal', HANDLE, '--text', 'hi', '--enter', '--json'], ['terminal', 'send', '--terminal', HANDLE, '--enter', '--json'], ['terminal', 'send', '--terminal', HANDLE, '--interrupt', '--json']]);
	});
});

describe('a multi-line message is typed line by line with a backslash and Enter between lines (Claude Code keeps that as a new line)', () => {
	test('tmux', async () => {
		const calls: string[][] = [];
		const tmux = createTmuxTransport(async (args) => (calls.push(args), { ok: true, stdout: '' }));
		await tmux.send({ name: '%7', socket: '' }, 'one\n\nthree');
		const keys = (...rest: string[]) => ['send-keys', '-t', '%7', ...rest];
		assert.deepEqual(calls, [keys('-l', '--', 'one'), keys('-l', '--', '\\'), keys('Enter'), keys('-l', '--', '\\'), keys('Enter'), keys('-l', '--', 'three'), keys('Enter')]);
	});

	test('herdr', async () => {
		const calls: string[][] = [];
		const herdr = createHerdrTransport(async (args) => (calls.push(args), { ok: true, stdout: '' }));
		await herdr.send('w7:p8', 'one\ntwo');
		assert.deepEqual(calls, [['pane', 'send-text', 'w7:p8', 'one'], ['pane', 'send-text', 'w7:p8', '\\'], ['pane', 'send-keys', 'w7:p8', 'enter'], ['pane', 'send-text', 'w7:p8', 'two'], ['pane', 'send-keys', 'w7:p8', 'enter']]);
	});

	test('orca', async () => {
		const calls: string[][] = [];
		const orca = createOrcaTransport(async (args) => (calls.push(args), { ok: true, stdout: '{}' }));
		await orca.send('term_abc', 'one\ntwo');
		const send = (...rest: string[]) => ['terminal', 'send', '--terminal', 'term_abc', ...rest, '--json'];
		assert.deepEqual(calls, [send('--text', 'one'), send('--text', '\\'), send('--enter'), send('--text', 'two'), send('--enter')]);
	});

	test('a failed line stops the message before anything is submitted', async () => {
		const calls: string[][] = [];
		const tmux = createTmuxTransport(async (args) => (calls.push(args), { ok: calls.length < 2, stdout: '' }));
		const result = await tmux.send({ name: '%7', socket: '' }, 'one\ntwo');
		assert.equal(result.ok, false);
		assert.equal(calls.length, 2);
	});
});

describe('the Orca transport', () => {
	test('unsent text, which Orca reports beside the screen and not on it, is on the prompt line of the screen it returns', async () => {
		const rule = '─'.repeat(40);
		const read = (terminal: Record<string, unknown>) => createOrcaTransport(async () => ({ ok: true, stdout: JSON.stringify({ result: { terminal } }) })).screen(HANDLE);
		assert.deepEqual(await read({ tail: ['⏺ Done.', rule, '❯', rule], draft: 'rm -rf\u0007 the' }), ['⏺ Done.', rule, '❯ rm -rf the', rule]);
		assert.deepEqual(await read({ tail: ['⏺ Done.', rule, '❯', rule] }), ['⏺ Done.', rule, '❯', rule]);
		assert.deepEqual(await read({ tail: ['⏺ Done.', rule, '❯', rule], draft: 7 }), ['⏺ Done.', rule, '❯', rule]);
	});

	test('raw output given in place of a screen is kept as it is, marked, its draft apart: only a dialog at its bottom is read from it', async () => {
		const read = (terminal: Record<string, unknown>) => createOrcaTransport(async () => ({ ok: true, stdout: JSON.stringify({ result: { terminal } }) })).screen(HANDLE);
		const rule = '─'.repeat(40);
		for (const source of ['screen-unavailable', 'stream']) {
			const lines = await read({ source, tail: [rule, '❯', rule], draft: 'rm -rf the' });
			assert.deepEqual([...(lines ?? [])], [rule, '❯', rule], 'no line is added or changed');
			assert.deepEqual(lines?.unrendered, { draft: 'rm -rf the' });
			assert.deepEqual([screenState(lines), inputText(lines), turnAboveInput(lines)], ['unreadable', null, false]);
			assert.equal(screenState(await read({ source, tail: ['Do you want to proceed?', '❯ 1. Yes'] })), 'dialog');
		}
		for (const source of ['screen', undefined]) assert.equal((await read({ source, tail: ['⏺ Done.'] }))?.unrendered, undefined);
	});
});
