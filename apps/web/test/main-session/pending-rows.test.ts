// The pending rows both chats share (apps/web/ui/chat/pending-rows.ts): a message stays as a row until the transcript holds it, however long the session works;
// it says queued while the session is busy, becomes the quiet "not seen" note only after the session was idle for a while, and a failed send offers Retry.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'bun:test';
import type { ChatSendReply, ChatTextRow } from '../../ui/lib/types.ts';
import { retrySend, runSend, type PostResult, type SendDeps } from '../../ui/chat/chat-view.ts';
import { IDLE_NOT_SEEN_MS, NOT_SEEN_NOTE, QUEUED_NOTE, pendingNote, rowsWithPending, unheldPending, withServerChats, type PendingMessage } from '../../ui/chat/pending-rows.ts';

const AT = '2026-01-01T10:00:00.000Z';
const sent = (text: string, fields: Partial<PendingMessage> = {}): PendingMessage => ({ id: 'pending-1', text, at: AT, sinceRev: 0, state: 'sent', ...fields });
const userRow = (id: string, rev: number, text: string, fields: Partial<ChatTextRow> = {}): ChatTextRow => ({ kind: 'text', id, rev, at: AT, role: 'user', text, clipped: false, images: [], ...fields });
const note = (rows: readonly { kind: string }[]): string | undefined => (rows.at(-1) as ChatTextRow | undefined)?.pendingNote;

test('a row stays while the session works, however long: there is no timer that drops it, and it says queued', () => {
	const working = { working: true, idleForMs: 0 };
	for (const _minutes of [0, 1, 10, 60]) {
		const rows = rowsWithPending([userRow('u0', 1, 'earlier')], [sent('later', { sinceRev: 1 })], working);
		assert.equal(rows.length, 2, 'the pending row is still there');
		assert.equal(note(rows), QUEUED_NOTE);
	}
	assert.equal(QUEUED_NOTE, 'Queued: the session is busy, it reads this next');
});

test('queued, then matched: the transcript row replaces the pending one and the page lets the message go', () => {
	const message = sent('later', { sinceRev: 1 });
	const before = [userRow('u0', 1, 'earlier')];
	assert.equal(note(rowsWithPending(before, [message], { working: true, idleForMs: 0 })), QUEUED_NOTE);
	const after = [...before, userRow('u1', 5, 'later')];
	assert.deepEqual(rowsWithPending(after, [message], { working: false, idleForMs: 0 }).map((row) => row.id), ['u0', 'u1']);
	assert.deepEqual(unheldPending(after, [message]), []);
	assert.deepEqual(unheldPending(before, [message]), [message]);
});

test('idle for a while and never seen: a quiet note stays, it is not removed; shortly after the send it only says sent', () => {
	const message = sent('[image only]');
	assert.equal(pendingNote(message, { working: false, idleForMs: 1000 }).text, 'sent');
	assert.equal(pendingNote(message, { working: false, idleForMs: IDLE_NOT_SEEN_MS }).text, NOT_SEEN_NOTE);
	const rows = rowsWithPending([], [message], { working: false, idleForMs: IDLE_NOT_SEEN_MS * 10 });
	assert.equal(rows.length, 1, 'still shown');
	assert.equal(note(rows), 'Sent, but not seen in the conversation');
});

test('the server says queued: a message queued behind another job is queued even when the host looks idle, and delivered or failed follow the payload', () => {
	const message = sent('hello', { serverId: 'm_1' });
	const queued = withServerChats([message], [{ id: 'm_1', state: 'queued', error: '' }]);
	assert.equal(note(rowsWithPending([], queued, { working: false, idleForMs: 0 })), QUEUED_NOTE);
	const delivered = withServerChats(queued, [{ id: 'm_1', state: 'answering', error: '' }]);
	assert.equal(delivered[0]?.serverQueued, false);
	assert.equal(note(rowsWithPending([], delivered, { working: false, idleForMs: 0 })), 'sent');
	const failed = withServerChats(queued, [{ id: 'm_1', state: 'failed', error: 'the Brainstorm session is not running' }]);
	assert.equal(failed[0]?.state, 'failed');
	assert.equal(note(rowsWithPending([], failed)), 'Not sent: the Brainstorm session is not running');
	assert.equal(withServerChats([message], [])[0], message, 'a message the server lists nowhere is unchanged');
});

test('a failed send shows Not sent: <reason> with a Retry on its row, and the Retry sends the same text again', async () => {
	const state = { pending: [] as PendingMessage[], answers: [{ ok: false, status: 429, data: { error: 'sending too fast' } }, { ok: true, status: 202, data: { state: 'queued', id: 'm_9' } }] as PostResult<ChatSendReply>[], posted: [] as string[], draft: 'hello' };
	const deps: SendDeps = {
		getDraft: () => state.draft,
		setDraft: (value) => (state.draft = value),
		getImages: () => [],
		setImages: () => {},
		addPending: (message) => state.pending.push(message),
		updatePending: (id, patch) => (state.pending = state.pending.map((message) => (message.id === id ? { ...message, ...patch } : message))),
		setStatus: () => {},
		refresh: () => {},
		currentRev: () => 0,
		now: () => AT,
		post: async (text) => {
			state.posted.push(text);
			return state.answers.shift() ?? { ok: false, status: 500, data: {} };
		},
	};
	const sending = runSend(deps);
	assert.equal(state.pending.length, 1, 'the row is there synchronously, before the server answered');
	assert.equal(state.pending[0]?.state, 'sending');
	assert.equal(state.draft, '');
	await sending;
	const rows = rowsWithPending([], state.pending);
	const row = rows[0] as ChatTextRow;
	assert.equal(row.pendingNote, 'Not sent: sending too fast');
	assert.equal(row.retryId, state.pending[0]?.id);
	await retrySend(deps, state.pending[0] as PendingMessage);
	assert.deepEqual(state.posted, ['hello', 'hello']);
	assert.equal(state.pending.length, 1, 'the same row, not a second one');
	assert.equal(state.pending[0]?.state, 'sent');
	assert.equal(state.pending[0]?.serverId, 'm_9');
});

test('both chats use the one module: the Main session chat and the Brainstorm chat draw rowsWithPending, keep no timer, and offer Retry', () => {
	const read = (file: string) => readFileSync(new URL(`../../ui/${file}`, import.meta.url), 'utf8');
	assert.match(read('chat/ChatSection.svelte'), /rowsWithPending\(chatView\.rows, chatView\.pending, \{ working: workingNow/);
	assert.match(read('addons/chat-engine/AskLogSection.svelte'), /rowsWithPending\(askShownRows\(askLog\.rows\), brainstorm\.pendingChats, \{ working: busy/);
	assert.doesNotMatch(read('chat/chat-state.svelte.ts'), /PENDING_GRACE_MS/);
	assert.match(read('chat/ChatSection.svelte'), /onretry=\{\(id\) => void retryPending\(id\)\}/);
	assert.match(read('addons/chat-engine/AskLogSection.svelte'), /onretry=\{\(id\) => void retryChat\(id\)\}/);
	assert.match(read('review/brainstorm-state.svelte.ts'), /await runSend\(chatDeps\(box\)\)/, 'the Brainstorm box and chat send through the same flow');
});

test('an image-only message shows its thumbnails with the quiet note and stays; the transcript row of image tokens holds it', () => {
	const png = 'data:image/png;base64,iVBORw0KGgo=';
	const message = sent('', { images: [{ id: 'local-1', label: 'png', preview: png }] });
	const idle = { working: false, idleForMs: IDLE_NOT_SEEN_MS };
	const rows = rowsWithPending([], [message], idle);
	const row = rows[0] as ChatTextRow;
	assert.equal(row.pendingNote, NOT_SEEN_NOTE);
	assert.equal(row.images.length, 1);
	assert.equal(row.images[0]?.mediaType, 'image/png');
	assert.equal(row.images[0]?.data, 'iVBORw0KGgo=');
	assert.equal(note(rowsWithPending([], [message], { working: true, idleForMs: 0 })), QUEUED_NOTE);
	const held = [userRow('u1', 3, '[image: /tmp/shot.png]')];
	assert.deepEqual(rowsWithPending(held, [message], idle).map((r) => r.id), ['u1'], 'the real row replaces it');
	assert.deepEqual(unheldPending([userRow('u2', 3, 'some text')], [message]), [message], 'an unrelated row does not hold it');
});
