// The ledger of the user's words (packages/core/src/storage/user-messages.ts): ids, signatures, a tampered line, day routing, retention, the cap, concurrent appends,
// the page's idempotency key, comment revisions and tombstones, and the page-then-hook dedup of a message typed into a terminal.
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import {
	DAY_FILE_MAX_BYTES,
	MESSAGE_ID_RE,
	claimMessage,
	findUserMessage,
	fingerprint,
	isClaimed,
	ledgerReadable,
	ledgerRoot,
	ledgerScopeOf,
	messageIdTime,
	userMessagesSince,
	newMessageId,
	pruneUserMessages,
	readUserMessage,
	recordUserMessage,
	registerSend,
	takeSend,
} from '../../src/storage/user-messages.ts';

const runtime = mkdtempSync(path.join(tmpdir(), 'user-messages-'));
afterAll(() => rmSync(runtime, { recursive: true, force: true }));
const fresh = (): string => mkdtempSync(path.join(runtime, 'r-'));
const day = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
const must = <T>(result: { ok: true } & T | { ok: false; error: string }): T => {
	assert.equal(result.ok, true, 'ok' in result && !result.ok ? result.error : '');
	return result as T;
};

describe('ids', () => {
	test('a message id is m_ or c_ with its time in base36, and the time reads back', () => {
		const now = Date.UTC(2026, 11, 9, 10, 0, 0);
		const id = newMessageId('m', now);
		assert.match(id, MESSAGE_ID_RE);
		assert.ok(id.startsWith('m_'));
		assert.equal(messageIdTime(id), now);
		assert.ok(newMessageId('c', now).startsWith('c_'));
		assert.equal(messageIdTime('not-an-id'), null);
		assert.notEqual(newMessageId('m', now), newMessageId('m', now));
	});
});

describe('record and read', () => {
	test('a message is one signed line in the day file of its id, and reads back exactly', () => {
		const rt = fresh();
		const now = new Date('2026-12-09T10:00:00Z');
		const { message } = must(recordUserMessage(rt, { scope: 'proj', channel: 'web-chat', text: 'ready ask-1', now }));
		assert.match(message.id, /^m_/);
		const file = path.join(ledgerRoot(rt), 'proj', '2026-12-09.jsonl');
		assert.equal(readFileSync(file, 'utf8').trim().split('\n').length, 1);
		const read = readUserMessage(rt, 'proj', message.id);
		assert.equal(read.ok && read.message.text, 'ready ask-1');
		assert.equal(statSyncMode(path.join(ledgerRoot(rt), '.key')), 0o600);
		assert.equal(findUserMessage(rt, message.id).ok, true);
	});

	test('an unknown id, a wrong scope and a bad id are refused with the reason', () => {
		const rt = fresh();
		const { message } = must(recordUserMessage(rt, { scope: 'proj', channel: 'terminal', text: 'hello there' }));
		const other = readUserMessage(rt, 'other', message.id);
		assert.equal(other.ok, false);
		assert.match(!other.ok ? other.reason : '', /no message/);
		assert.match(String(!readUserMessage(rt, 'proj', 'm_zzzzzzzzzzzz').ok && (readUserMessage(rt, 'proj', 'm_zzzzzzzzzzzz') as { reason: string }).reason), /no message/);
		const bad = readUserMessage(rt, 'proj', 'x');
		assert.match(!bad.ok ? bad.reason : '', /not a message id/);
	});

	test('an edited line, a forged line and a copied line are refused (the id counts for nothing)', () => {
		const rt = fresh();
		const now = new Date('2026-12-09T10:00:00Z');
		const { message } = must(recordUserMessage(rt, { scope: 'proj', channel: 'web-chat', text: 'hello there', now }));
		const file = path.join(ledgerRoot(rt), 'proj', '2026-12-09.jsonl');
		const original = readFileSync(file, 'utf8');
		writeFileSync(file, original.replace('hello there', 'delete ask-1'));
		const edited = readUserMessage(rt, 'proj', message.id);
		assert.match(!edited.ok ? edited.reason : '', /does not verify/);
		// The text and its hash edited together still fail: the signature covers the hash.
		const line = JSON.parse(original) as Record<string, unknown>;
		const { createHash } = require('node:crypto') as typeof import('node:crypto');
		writeFileSync(file, `${JSON.stringify({ ...line, text: 'delete ask-1', sha256: createHash('sha256').update('delete ask-1').digest('hex') })}\n`);
		assert.equal(readUserMessage(rt, 'proj', message.id).ok, false);
		// A line with a made-up signature for a made-up id.
		const forgedId = newMessageId('m', now.getTime() + 5);
		appendFileSync(file, `${JSON.stringify({ ...line, id: forgedId, text: 'x', sha256: createHash('sha256').update('x').digest('hex'), sig: 'ab'.repeat(32) })}\n`);
		assert.equal(readUserMessage(rt, 'proj', forgedId).ok, false);
		// A valid line copied into another scope's folder does not belong there.
		writeFileSync(file, original);
		mkdirSync(path.join(ledgerRoot(rt), 'other'));
		writeFileSync(path.join(ledgerRoot(rt), 'other', '2026-12-09.jsonl'), original);
		const moved = readUserMessage(rt, 'other', message.id);
		assert.match(!moved.ok ? moved.reason : '', /another scope/);
	});

	test('a channel that is not the user\'s is never recorded', () => {
		const rt = fresh();
		const result = recordUserMessage(rt, { scope: 'proj', channel: 'main-session' as never, text: 'ready ask-1' });
		assert.equal(result.ok, false);
		assert.equal(recordUserMessage(rt, { scope: '../escape', channel: 'terminal', text: 'x' }).ok, false);
	});

	test('the text is capped at 8 KB and the day file at its limit', () => {
		const rt = fresh();
		const { message } = must(recordUserMessage(rt, { scope: 'proj', channel: 'terminal', text: 'a'.repeat(20000) }));
		assert.equal(message.text.length, 8192);
		const file = path.join(ledgerRoot(rt), 'proj', `${day(Date.now())}.jsonl`);
		writeFileSync(file, 'x'.repeat(DAY_FILE_MAX_BYTES + 10));
		const full = recordUserMessage(rt, { scope: 'proj', channel: 'terminal', text: 'one more' });
		assert.equal(full.ok, false);
	});

	test('concurrent appends all land as whole lines', async () => {
		const rt = fresh();
		await Promise.all(Array.from({ length: 40 }, async (_, at) => recordUserMessage(rt, { scope: 'proj', channel: 'terminal', text: `message number ${at} `.repeat(30) })));
		const lines = readFileSync(path.join(ledgerRoot(rt), 'proj', `${day(Date.now())}.jsonl`), 'utf8').trim().split('\n');
		assert.equal(lines.length, 40);
		for (const line of lines) assert.doesNotThrow(() => JSON.parse(line));
		assert.equal(new Set(lines.map((line) => (JSON.parse(line) as { id: string }).id)).size, 40);
	});
});

describe('the page\'s idempotency key', () => {
	test('a repeat with the same key returns the same id and writes no line; a repeat without a key is a new id', () => {
		const rt = fresh();
		const first = must(recordUserMessage(rt, { scope: 'proj', channel: 'web-chat', text: 'ready ask-1', key: 'client-key-0001' }));
		const again = must(recordUserMessage(rt, { scope: 'proj', channel: 'web-chat', text: 'ready ask-1', key: 'client-key-0001' }));
		assert.equal(again.message.id, first.message.id);
		assert.equal(again.duplicate, true);
		const later = must(recordUserMessage(rt, { scope: 'proj', channel: 'web-chat', text: 'ready ask-1' }));
		assert.notEqual(later.message.id, first.message.id);
		assert.equal(readFileSync(path.join(ledgerRoot(rt), 'proj', `${day(Date.now())}.jsonl`), 'utf8').trim().split('\n').length, 2);
		assert.equal(recordUserMessage(rt, { scope: 'proj', channel: 'web-chat', text: 'x', key: 'bad key!' }).ok, false);
	});
});

describe('comment revisions', () => {
	test('an edit appends rev 2 with the later time; a deletion is a tombstone that reads as refused', () => {
		const rt = fresh();
		const made = must(recordUserMessage(rt, { scope: 'proj', channel: 'comment', text: 'wait', doc: 'pending:ask-1', id: newMessageId('c') }));
		assert.equal(made.message.rev, 1);
		assert.equal(recordUserMessage(rt, { scope: 'proj', channel: 'comment', text: 'x', id: newMessageId('c', Date.now() - 10 * 86_400_000) }).ok, false, 'an id made long ago is no comment of today');
		const edit = must(recordUserMessage(rt, { scope: 'proj', channel: 'comment', text: 'ready', doc: 'pending:ask-1', id: made.message.id, now: new Date(Date.now() + 5000) }));
		assert.equal(edit.message.rev, 2);
		const read = readUserMessage(rt, 'proj', made.message.id);
		assert.equal(read.ok && read.message.text, 'ready');
		assert.equal(read.ok && read.message.rev, 2);
		assert.ok(read.ok && Date.parse(read.message.at) > Date.parse(made.message.at));
		must(recordUserMessage(rt, { scope: 'proj', channel: 'comment', text: '', doc: 'pending:ask-1', id: made.message.id, deleted: true, now: new Date(Date.now() + 9000) }));
		const gone = readUserMessage(rt, 'proj', made.message.id);
		assert.match(!gone.ok ? gone.reason : '', /deleted/);
		assert.equal(userMessagesSince(rt, 'proj', new Date(Date.now() - 3600_000).toISOString()).some((one) => one.id === made.message.id), false);
	});
});

describe('claims and retention', () => {
	test('a message is claimed once per action and card, and a claim is its own for each pair', () => {
		const rt = fresh();
		const { message } = must(recordUserMessage(rt, { scope: 'proj', channel: 'terminal', text: 'x y z' }));
		assert.equal(claimMessage(rt, 'proj', message, 'ready', 'a'), true);
		assert.equal(claimMessage(rt, 'proj', message, 'ready', 'a'), false);
		assert.equal(claimMessage(rt, 'proj', message, 'ready', 'b'), true);
		assert.equal(claimMessage(rt, 'proj', message, 'delete', 'a'), true);
		assert.equal(isClaimed(rt, 'proj', message, 'ready', 'a'), true);
	});

	test('day files and claim folders older than 30 days are deleted, newer ones stay', () => {
		const rt = fresh();
		const now = new Date('2026-12-09T10:00:00Z');
		const old = must(recordUserMessage(rt, { scope: 'proj', channel: 'terminal', text: 'old words', now: new Date('2026-10-01T10:00:00Z') }));
		const recent = must(recordUserMessage(rt, { scope: 'proj', channel: 'terminal', text: 'recent words', now: new Date('2026-12-01T10:00:00Z') }));
		claimMessage(rt, 'proj', old.message, 'ready', 'a');
		assert.ok(pruneUserMessages(rt, now) >= 2);
		const left = readdirSync(path.join(ledgerRoot(rt), 'proj'));
		assert.deepEqual(left.filter((name) => name.endsWith('.jsonl')), ['2026-12-01.jsonl']);
		assert.equal(existsSync(path.join(ledgerRoot(rt), 'proj', '.claims', '2026-10-01')), false);
		assert.equal(readUserMessage(rt, 'proj', recent.message.id).ok, true);
	});
});

describe('a message typed into a terminal by the server', () => {
	const session = '11111111-1111-4111-8111-111111111111';

	test('the user\'s page message is recorded once: the hook reuses its id when it sees the same text within seconds, once', () => {
		const rt = fresh();
		const { message } = must(recordUserMessage(rt, { scope: 'proj', channel: 'web-chat', text: 'ready ask-1' }));
		registerSend(rt, session, 'ready ask-1', message.id);
		assert.deepEqual(takeSend(rt, session, 'ready   ask-1\n'), { id: message.id });
		assert.equal(takeSend(rt, session, 'ready ask-1'), null, 'one registration answers one prompt');
	});

	test('the same text typed later in the terminal is a new message; another session, other text and a late prompt borrow nothing', () => {
		const rt = fresh();
		registerSend(rt, session, 'ready ask-1', 'm_aaaaaaaaaaaa');
		assert.equal(takeSend(rt, '22222222-2222-4222-8222-222222222222', 'ready ask-1'), null);
		assert.equal(takeSend(rt, session, 'ready ask-2'), null);
		assert.equal(takeSend(rt, session, 'ready ask-1', new Date(Date.now() + 60_000)), null);
		assert.deepEqual(takeSend(rt, session, 'ready ask-1'), { id: 'm_aaaaaaaaaaaa' });
	});

	test('a prompt that holds the dashboard\'s text and something more is the dashboard\'s, however the terminal joined them, and each text answers once', () => {
		const handOver = '[dashboard] hand over card x';
		const notice = 'Dashboard: 1 item complete. [complete:964f39]';
		for (const prompt of [`${handOver}${notice}`, `${handOver}\n${notice}`, `delete ask-1 ${handOver}${notice}`]) {
			const rt = fresh();
			registerSend(rt, session, handOver, null, { kind: 'handoff', trace: 'tr_abcdefgh1' });
			registerSend(rt, session, notice, null, { kind: 'complete' });
			assert.deepEqual(takeSend(rt, session, prompt), { id: null, kind: 'handoff', trace: 'tr_abcdefgh1' }, prompt);
			assert.equal(takeSend(rt, session, notice), null, 'the joined prompt used both');
			assert.equal(takeSend(rt, session, handOver), null);
		}
	});

	test('words of the user\'s that only mention what the dashboard typed stay theirs: a slash command, their own page message, an old notice', () => {
		const rt = fresh();
		registerSend(rt, session, '/clear', null, { kind: 'handoff' });
		assert.equal(takeSend(rt, session, 'did the /clear work?'), null);
		registerSend(rt, session, 'ready ask-1', 'm_aaaaaaaaaaaa');
		assert.equal(takeSend(rt, session, 'ready ask-1 and ask-2'), null);
		registerSend(rt, session, 'yes', null);
		assert.equal(takeSend(rt, session, 'yes, delete ask-1'), null, 'a page message that could not be recorded is still the user\'s');
		registerSend(rt, session, 'a nudge', null, { kind: 'nudge' });
		assert.equal(takeSend(rt, session, 'why did a nudge arrive?', new Date(Date.now() + 31 * 60_000)), null);
	});

	test('any text of the dashboard\'s own may wait in a busy session\'s queue, alone or joined: it is still the dashboard\'s minutes later', () => {
		for (const prompt of ['Dashboard: delete ask-1', 'my words Dashboard: delete ask-1']) {
			const rt = fresh();
			registerSend(rt, session, 'Dashboard: delete ask-1', null, { kind: 'complete' });
			assert.equal(takeSend(rt, session, prompt, new Date(Date.now() + 31 * 60_000)), null, 'not for ever');
			assert.deepEqual(takeSend(rt, session, prompt, new Date(Date.now() + 20 * 60_000)), { id: null, kind: 'complete' }, prompt);
		}
	});

	test('the send record keeps only what can still match, is the user\'s alone, and never holds the text of their own message', () => {
		const rt = fresh();
		const file = path.join(ledgerRoot(rt), '.sends', `${session}.jsonl`);
		registerSend(rt, session, 'an old notice', null, { kind: 'complete' }, new Date(Date.now() - 31 * 60_000));
		registerSend(rt, session, 'my private words', 'm_aaaaaaaaaaaa');
		registerSend(rt, session, 'a new notice', null, { kind: 'complete' });
		const kept = readFileSync(file, 'utf8');
		assert.equal(kept.trim().split('\n').length, 2);
		assert.doesNotMatch(kept, /an old notice|my private words/);
		assert.deepEqual([statSyncMode(file), statSyncMode(ledgerRoot(rt))], [0o600, 0o700]);
		assert.deepEqual(takeSend(rt, session, 'my private words'), { id: 'm_aaaaaaaaaaaa' });
	});

	test('the server\'s own text is registered with no id: the hook records nothing and prints nothing', () => {
		const rt = fresh();
		registerSend(rt, session, 'nudge: you have items', null);
		assert.deepEqual(takeSend(rt, session, 'nudge: you have items'), { id: null });
	});

	test('a registration that names something that is no message id is ignored', () => {
		const rt = fresh();
		mkdirSync(path.join(ledgerRoot(rt), '.sends'), { recursive: true });
		appendFileSync(path.join(ledgerRoot(rt), '.sends', `${session}.jsonl`), `${JSON.stringify({ fp: fingerprint('ready x'), id: '../../etc', at: Date.now() })}\n`);
		assert.equal(takeSend(rt, session, 'ready x'), null);
	});
});

describe('one scope for every reader', () => {
	test('a chat message recorded under a project id is found by the lookup, the listing, the log check and the gate', () => {
		const rt = fresh();
		const { message } = must(recordUserMessage(rt, { scope: 'proj', channel: 'web-chat', text: 'ready ask-1' }));
		assert.equal(readUserMessage(rt, 'proj', message.id).ok, true);
		assert.equal(findUserMessage(rt, message.id).ok, true);
		assert.deepEqual(userMessagesSince(rt, 'proj', new Date(Date.now() - 60_000).toISOString()).map((one) => one.id), [message.id]);
		assert.equal(ledgerReadable(rt, 'proj'), true);
		assert.equal(ledgerScopeOf('/nowhere', { kind: 'project', id: 'proj' }), 'proj');
	});

	test('a scope that is not a folder name is refused on every side (a project:<id> page name is no scope)', () => {
		const rt = fresh();
		assert.equal(recordUserMessage(rt, { scope: 'project:proj', channel: 'web-chat', text: 'x y z' }).ok, false);
		assert.equal(readUserMessage(rt, 'project:proj', 'm_aaaaaaaaaaaa').ok, false);
		assert.equal(ledgerReadable(rt, 'project:proj'), false);
		assert.deepEqual(userMessagesSince(rt, 'project:proj', new Date(0).toISOString()), []);
	});

	test('the log of a scope is unreadable when its folder exists but the key is gone (fail closed), and fine when nothing was ever recorded', () => {
		const rt = fresh();
		assert.equal(ledgerReadable(rt, 'proj'), true, 'nothing recorded yet');
		must(recordUserMessage(rt, { scope: 'proj', channel: 'terminal', text: 'hello there' }));
		rmSync(path.join(ledgerRoot(rt), '.key'));
		assert.equal(ledgerReadable(rt, 'proj'), false);
	});

	test('the Brainstorm route records and reads under the project id, never the page name', () => {
		const source = readFileSync(new URL('../../../../apps/server/src/addons/chat-engine/routes/ask.ts', import.meta.url), 'utf8');
		assert.match(source, /recordUserMessage\(ledgerRuntimeFor\(ctx\.dataDir\), \{ scope: projectId, channel: 'web-chat'/);
		assert.match(source, /userMessagesSince\(ledgerRuntimeFor\(ctx\.dataDir\), projectId,/);
		assert.match(source, /ledgerReadable\(ledgerRuntimeFor\(ctx\.dataDir\), projectId\)/);
	});
});

describe('the source of a message', () => {
	test('an injected message needs a kind, no other message may have one, and it is signed with it', () => {
		const rt = fresh();
		assert.equal(recordUserMessage(rt, { scope: 'proj', channel: 'injected', text: 'Dashboard: 1 item waits' }).ok, false);
		assert.equal(recordUserMessage(rt, { scope: 'proj', channel: 'web-chat', text: 'hello there', kind: 'nudge' }).ok, false);
		assert.equal(recordUserMessage(rt, { scope: 'proj', channel: 'injected', kind: 'Bad Kind!', text: 'x' }).ok, false);
		const made = must(recordUserMessage(rt, { scope: 'proj', channel: 'injected', kind: 'nudge', trace: 'tr_abcdefgh1', text: 'Dashboard: 1 item waits' }));
		const read = readUserMessage(rt, 'proj', made.message.id);
		assert.deepEqual(read.ok && [read.message.channel, read.message.kind, read.message.trace], ['injected', 'nudge', 'tr_abcdefgh1']);
		const file = path.join(ledgerRoot(rt), 'proj', `${day(Date.now())}.jsonl`);
		writeFileSync(file, readFileSync(file, 'utf8').replace('"kind":"nudge"', '"kind":"complete"'));
		assert.equal(readUserMessage(rt, 'proj', made.message.id).ok, false, 'the kind is signed');
	});

	test('the user\'s messages are listed without the injected ones unless asked', () => {
		const rt = fresh();
		must(recordUserMessage(rt, { scope: 'proj', channel: 'injected', kind: 'nudge', text: 'cancel ask-1' }));
		const typed = must(recordUserMessage(rt, { scope: 'proj', channel: 'terminal', text: 'hello there' }));
		const since = new Date(Date.now() - 60_000).toISOString();
		assert.deepEqual(userMessagesSince(rt, 'proj', since).map((one) => one.id), [typed.message.id]);
		assert.equal(userMessagesSince(rt, 'proj', since, { injected: true }).length, 2);
	});

	test('a send registered with a kind and a trace is handed back with them, once', () => {
		const rt = fresh();
		const session = '11111111-1111-4111-8111-111111111111';
		registerSend(rt, session, 'Dashboard: marked complete', null, { kind: 'complete', trace: 'tr_abcdefgh1' });
		assert.deepEqual(takeSend(rt, session, 'Dashboard: marked complete'), { id: null, kind: 'complete', trace: 'tr_abcdefgh1' });
		assert.equal(takeSend(rt, session, 'Dashboard: marked complete'), null);
	});
});

function statSyncMode(file: string): number {
	return statSync(file).mode & 0o777;
}
