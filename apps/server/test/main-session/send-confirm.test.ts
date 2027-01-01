// sendAndConfirm against a busy session: Claude Code queues a prompt typed mid-turn and writes a queue entry to the transcript at once, so the
// send is confirmed as queued right away, with no second Enter; a session that takes it into the turn confirms it as submitted.
import assert from 'node:assert/strict';
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, test } from 'bun:test';
import type { TerminalTarget, TerminalTransport } from '@agent-planner/core/types/sessions.ts';
import { isMenuCommandText } from '@agent-planner/core/domain/slash-commands.ts';
import * as sendIo from '../../src/main-session-io.ts';
import { sendAndConfirm } from '../../src/main-session-io.ts';

const dir = mkdtempSync(path.join(tmpdir(), 'dashboard-send-confirm-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** A terminal whose session writes `line(text)` to the transcript when the text is typed; it counts the extra Enter presses. */
function fakeTerminal(transcript: string, line: (text: string) => string | null, screen: string[] | null = ['⏺ Done.', '─'.repeat(40), '❯ ', '─'.repeat(40)]) {
	const pressed = { enter: 0 };
	const transport = {
		name: 'tmux',
		resolve: async () => ({ error: 'unused' }),
		send: async (_target: TerminalTarget, text: string) => {
			const written = line(text);
			if (written) appendFileSync(transcript, `${written}\n`);
			return { ok: true };
		},
		enter: async () => {
			pressed.enter += 1;
			return { ok: true };
		},
		key: async () => ({ ok: true }),
		screen: async () => screen,
	} as unknown as TerminalTransport;
	return { transport, pressed };
}

const target = { transport: 'tmux', target: '%1' } as unknown as TerminalTarget;

test('a busy session queues the note: confirmed as queued at once, no second Enter', async () => {
	const transcript = path.join(dir, 'busy.jsonl');
	writeFileSync(transcript, '');
	const { transport, pressed } = fakeTerminal(transcript, (text) => JSON.stringify({ type: 'queue-operation', operation: 'enqueue', timestamp: 't', content: text }));
	const started = Date.now();
	const outcome = await sendAndConfirm({ transport, target, text: 'Direct note [direct:abc123]', needle: '[direct:abc123]', transcriptFile: transcript, confirmMs: 3000, pollMs: 50 });
	assert.equal(outcome.state, 'queued');
	assert.equal(outcome.verifiedBy, 'transcript');
	assert.equal(pressed.enter, 0, 'Enter is not pressed again for a queued note');
	assert.ok(Date.now() - started < 1000, `confirmed in ${Date.now() - started} ms, not after the confirm windows`);
});

test('a session that takes the note into its turn (queued_command) is submitted', async () => {
	const transcript = path.join(dir, 'taken.jsonl');
	writeFileSync(transcript, '');
	const { transport } = fakeTerminal(transcript, (text) => JSON.stringify({ type: 'attachment', uuid: 'q', timestamp: 't', attachment: { type: 'queued_command', prompt: text } }));
	const outcome = await sendAndConfirm({ transport, target, text: 'Direct note [direct:def456]', needle: '[direct:def456]', transcriptFile: transcript, confirmMs: 3000, pollMs: 50 });
	assert.equal(outcome.state, 'submitted');
});

test('nothing in the transcript: Enter is pressed again and the screen decides, as before', async () => {
	const transcript = path.join(dir, 'silent.jsonl');
	writeFileSync(transcript, '');
	const { transport, pressed } = fakeTerminal(transcript, () => null);
	const outcome = await sendAndConfirm({ transport, target, text: 'x [direct:000000]', needle: '[direct:000000]', transcriptFile: transcript, confirmMs: 100, pollMs: 20 });
	assert.equal(pressed.enter, 1);
	assert.equal(outcome.state, 'unknown');
});

test('a menu command gets no bare Enter after the confirmation window: it would pick the open menu\'s highlighted option', async () => {
	const transcript = path.join(dir, 'menu.jsonl');
	writeFileSync(transcript, '');
	const { transport, pressed } = fakeTerminal(transcript, () => null);
	const outcome = await sendAndConfirm({ transport, target, text: '/model', needle: '/model', transcriptFile: transcript, confirmMs: 100, pollMs: 20, menu: true });
	assert.equal(pressed.enter, 0);
	assert.equal(outcome.state, 'menu-open');
	assert.equal(outcome.enterRepeated, false);
});

test('a menu command whose command record shows is submitted as any other', async () => {
	const transcript = path.join(dir, 'menu-seen.jsonl');
	writeFileSync(transcript, '');
	const { transport, pressed } = fakeTerminal(transcript, (text) => JSON.stringify({ type: 'system', subtype: 'local_command', uuid: 'm', timestamp: 't', content: `<command-name>${text}</command-name>` }));
	const outcome = await sendAndConfirm({ transport, target, text: '/model', needle: '/model', transcriptFile: transcript, confirmMs: 1000, pollMs: 20, menu: true });
	assert.equal(pressed.enter, 0);
	assert.equal(outcome.state, 'submitted');
});

test('which commands are menu ones comes from core\'s list, not the page', () => {
	assert.equal(isMenuCommandText('/model'), true);
	assert.equal(isMenuCommandText('  /Config now'), true);
	assert.equal(isMenuCommandText('/cost'), false);
	assert.equal(isMenuCommandText('/clear'), false);
	assert.equal(isMenuCommandText('tell me about /model'), false);
	assert.equal(isMenuCommandText('/my-skill'), false);
});

test('the check looks about every 100 ms, so a prompt the session takes at once is confirmed at once (default interval)', async () => {
	const transcript = path.join(dir, 'fast.jsonl');
	writeFileSync(transcript, '');
	const { transport } = fakeTerminal(transcript, () => null);
	setTimeout(() => appendFileSync(transcript, `${JSON.stringify({ type: 'user', uuid: 'u', timestamp: 't', message: { role: 'user', content: 'quick [direct:fa57fa]' } })}\n`), 150);
	const started = Date.now();
	const outcome = await sendAndConfirm({ transport, target, text: 'quick [direct:fa57fa]', needle: '[direct:fa57fa]', transcriptFile: transcript });
	assert.equal(outcome.state, 'submitted');
	assert.ok(Date.now() - started < 400, `confirmed in ${Date.now() - started} ms; a 500 ms check cannot do that`);
});

test('the confirmation window stays 6 s and the check interval is 100 ms', () => {
	assert.equal((sendIo as Record<string, unknown>).CONFIRM_WINDOW_MS, 6000);
	assert.equal((sendIo as Record<string, unknown>).CONFIRM_POLL_MS, 100);
});

test('a multi-line prompt is found in the transcript by its first line, its newlines kept in the user line', async () => {
	const transcript = path.join(dir, 'multiline.jsonl');
	writeFileSync(transcript, '');
	const typed = 'update status\nand the build\n\nplease';
	const { transport, pressed } = fakeTerminal(transcript, (text) => JSON.stringify({ type: 'user', uuid: 'u1', timestamp: 't', message: { role: 'user', content: text } }));
	const needle = sendIo.messageNeedle(typed);
	const outcome = await sendAndConfirm({ transport, target, text: typed, needle, transcriptFile: transcript, confirmMs: 3000, pollMs: 50 });
	assert.equal(needle, 'update status');
	assert.equal(outcome.state, 'submitted');
	assert.equal(pressed.enter, 0);
});

const RULE = '─'.repeat(40);
const box = (text: string): string[] => ['⏺ Done.', RULE, `❯ ${text}`, RULE, '  ? for shortcuts'];
const DIALOG = ['Do you want to proceed?', '❯ 1. Yes', '  2. No'];

/** A terminal that shows `screens.before` until text is typed and `screens.after` from then on; its session never writes the prompt. */
function screenedTerminal(screens: { before: string[]; after: (text: string) => string[] }) {
	const keys: string[] = [];
	let typed: string | null = null;
	const transport = {
		name: 'tmux',
		send: async (_target: TerminalTarget, text: string) => {
			keys.push('send');
			typed = text;
			return { ok: true };
		},
		enter: async () => {
			keys.push('enter');
			return { ok: true };
		},
		screen: async () => (typed === null ? screens.before : screens.after(typed)),
	} as unknown as TerminalTransport;
	return { transport, keys };
}

const NOTE = 'Direct note on the plan, a long enough line [direct:5c4ee7]';
const sendTo = (screens: Parameters<typeof screenedTerminal>[0]) => {
	const terminal = screenedTerminal(screens);
	const transcript = path.join(dir, 'screened.jsonl');
	writeFileSync(transcript, '');
	return sendAndConfirm({ transport: terminal.transport, target, text: NOTE, needle: '[direct:5c4ee7]', transcriptFile: transcript, confirmMs: 100, pollMs: 20 }).then((outcome) => ({ outcome, keys: terminal.keys }));
};

test('nothing is typed over a question, a permission prompt or unsent text, and the outcome says why', async () => {
	for (const [before, why] of [[DIALOG, sendIo.QUESTION_OPEN], [box('rm -rf the'), sendIo.UNSENT_TEXT]] as const) {
		const { outcome, keys } = await sendTo({ before, after: () => box('') });
		assert.deepEqual(keys, []);
		assert.equal(outcome.state, 'failed');
		assert.equal(outcome.blocked, why);
	}
});

test('no second Enter on a question that opened, nor on text the user added to the box', async () => {
	const asked = await sendTo({ before: box(''), after: () => DIALOG });
	assert.deepEqual(asked.keys, ['send']);
	assert.equal(asked.outcome.state, 'waiting-on-prompt');
	const mixed = await sendTo({ before: box(''), after: (text) => box(`${text} and my own words`) });
	assert.deepEqual(mixed.keys, ['send']);
});

test('the second Enter is still pressed while the box holds only the sent text, wrapped or not', async () => {
	for (const after of [(text: string) => box(text), (text: string) => ['⏺ Done.', RULE, `❯ ${text.slice(0, 30)}`, `  ${text.slice(30)}`, RULE], () => box('')]) {
		assert.deepEqual((await sendTo({ before: box(''), after })).keys, ['send', 'enter']);
	}
});

test('a screen that cannot be read lets the first send through, and gets no second Enter', async () => {
	for (const [name, screen] of [['unreadable', null], ['blank', ['', ' ']]] as const) {
		const transcript = path.join(dir, `${name}.jsonl`);
		writeFileSync(transcript, '');
		const { transport, pressed } = fakeTerminal(transcript, () => null, screen === null ? null : [...screen]);
		const outcome = await sendAndConfirm({ transport, target, text: 'x [direct:000000]', needle: '[direct:000000]', transcriptFile: transcript, confirmMs: 100, pollMs: 20 });
		assert.deepEqual([outcome.blocked, pressed.enter, outcome.enterRepeated], [undefined, 0, false], name);
	}
});

test('a paste placeholder counts as ours only when what was sent is long enough to have been folded', async () => {
	const terminal = screenedTerminal({ before: box(''), after: () => box('[Pasted text #1 +3 lines]') });
	const transcript = path.join(dir, 'short-paste.jsonl');
	writeFileSync(transcript, '');
	await sendAndConfirm({ transport: terminal.transport, target, text: NOTE, needle: '[direct:5c4ee7]', transcriptFile: transcript, confirmMs: 100, pollMs: 20 });
	assert.deepEqual(terminal.keys, ['send'], 'a short note is never folded: the placeholder is the user\'s paste');
});

test('a long send folded into a paste placeholder is entered only when the placeholder counts its lines', async () => {
	const long = `${'long note '.repeat(100)}[direct:5c4ee7]`;
	for (const [text, shown, keys] of [
		[long, '[Pasted text #1]', ['send', 'enter']],
		[long, '[Pasted text #1 +3 lines]', ['send']],
		[`one\ntwo\nthree\n${long}`, '[Pasted text #1 +3 lines]', ['send', 'enter']],
		[`one\ntwo\nthree\n${long}`, '[Pasted text #1 +40 lines]', ['send']],
	] as const) {
		const terminal = screenedTerminal({ before: box(''), after: () => box(shown) });
		const transcript = path.join(dir, 'long-paste.jsonl');
		writeFileSync(transcript, '');
		await sendAndConfirm({ transport: terminal.transport, target, text, needle: '[direct:5c4ee7]', transcriptFile: transcript, confirmMs: 100, pollMs: 20 });
		assert.deepEqual(terminal.keys, [...keys], shown);
	}
});
