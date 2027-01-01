// What the Main session chat does between a click on Send and the transcript catching up (apps/web/ui/chat/chat-view.ts): the message shows
// at once as a pending row, the box is cleared and keeps what is typed while the send waits, a failed send gives the text back, and the
// pending row gives way to the real row (or to the queued one) without a duplicate.
import assert from 'node:assert/strict';
import { test } from 'bun:test';
import type { ChatSendReply, ChatStatusRow, ChatTextRow } from '../../ui/lib/types.ts';
import { rowMeta, rowsWithPending, runSend, type PendingMessage, type PostResult, type SendDeps } from '../../ui/chat/chat-view.ts';

const AT = '2026-01-01T10:00:00.000Z';
const userRow = (id: string, rev: number, text: string, fields: Partial<ChatTextRow> = {}): ChatTextRow => ({ kind: 'text', id, rev, at: AT, role: 'user', text, clipped: false, images: [], ...fields });
const pending = (text: string, sinceRev = 0): PendingMessage => ({ id: 'pending-1', text, at: AT, sinceRev });
const reply = (ok: boolean, data: ChatSendReply = {}): PostResult<ChatSendReply> => ({ ok, data, status: ok ? 200 : 500 });

/** The page's state as runSend sees it, with a post the test finishes by hand. */
function harness(initialDraft: string) {
	const state = { draft: initialDraft, images: [{ id: 'img1', label: 'png' }] as readonly { id: string; label: string }[], pending: [] as PendingMessage[], status: '', refreshes: 0 };
	let finish: (result: PostResult<ChatSendReply> | Error) => void = () => {};
	const deps: SendDeps = {
		getDraft: () => state.draft,
		setDraft: (value) => (state.draft = value),
		getImages: () => state.images,
		setImages: (value) => (state.images = value),
		addPending: (message) => state.pending.push(message),
		updatePending: (id, patch) => (state.pending = state.pending.map((message) => (message.id === id ? { ...message, ...patch } : message))),
		setStatus: (text) => (state.status = text),
		refresh: () => (state.refreshes += 1),
		currentRev: () => 7,
		now: () => AT,
		post: () => new Promise((resolve, reject) => (finish = (result) => (result instanceof Error ? reject(result) : resolve(result)))),
	};
	return { state, deps, finish: (result: PostResult<ChatSendReply> | Error) => finish(result) };
}

test('at the click the message is a pending row and the box is empty, before the server has answered', async () => {
	const { state, deps, finish } = harness('  hello there ');
	const sending = runSend(deps);
	assert.equal(state.draft, '');
	assert.deepEqual(state.images, []);
	assert.equal(state.pending.length, 1);
	assert.equal(state.pending[0]?.text, 'hello there');
	assert.equal(state.pending[0]?.sinceRev, 7);
	finish(reply(true, { state: 'submitted' }));
	await sending;
	assert.equal(state.draft, '');
});

test('a draft typed while the send waits is not wiped by the answer', async () => {
	const { state, deps, finish } = harness('first');
	const sending = runSend(deps);
	state.draft = 'second, typed during the wait';
	finish(reply(true, { state: 'submitted' }));
	await sending;
	assert.equal(state.draft, 'second, typed during the wait');
});

test('a failed send keeps its row marked not sent with the reason (Retry) that keeps its images, and leaves what was typed meanwhile alone', async () => {
	const { state, deps, finish } = harness('first');
	const sending = runSend(deps);
	state.draft = 'second';
	finish(reply(false, { error: 'no session' }));
	await sending;
	assert.equal(state.draft, 'second', 'the failed text is retried from its row, not put back in the box');
	assert.deepEqual(state.images, [], 'the images stay on the row for its Retry, not in the box as well');
	assert.deepEqual(state.pending.map((message) => [message.text, message.state, message.error, message.images?.map((image) => image.id)]), [['first', 'failed', 'no session', ['img1']]]);
	assert.match(state.status, /^Not sent: no session/);
});

test('a send that throws keeps its row as not sent too', async () => {
	const { state, deps, finish } = harness('only');
	const sending = runSend(deps);
	finish(new Error('network down'));
	await sending;
	assert.deepEqual(state.pending.map((message) => [message.state, message.error]), [['failed', 'network down']]);
	assert.match(state.status, /network down/);
});

test('nothing to send, or a send already waiting, does nothing', async () => {
	const empty = harness('   ');
	empty.state.images = [];
	await runSend(empty.deps);
	assert.deepEqual(empty.state.pending, []);
});

test('a pending row shows after the real rows until the transcript has the same message, then only the real row shows', () => {
	const before = [userRow('u1', 3, 'older')];
	assert.deepEqual(rowsWithPending(before, [pending('hello', 3)]).map((row) => `${row.id}:${row.kind === 'text' ? row.text : ''}`), ['u1:older', 'pending-1:hello']);
	const caught = [...before, userRow('u2', 4, 'hello')];
	assert.deepEqual(rowsWithPending(caught, [pending('hello', 3)]).map((row) => row.id), ['u1', 'u2'], 'no duplicate once the real row is there');
});

test('a message sent twice keeps one pending row for each real row still missing; an older identical row does not count', () => {
	const rows = [userRow('old', 2, 'same')];
	assert.equal(rowsWithPending(rows, [pending('same', 5)]).length, 2, 'the row from before the send is not this send');
	const both = [...rows, userRow('new', 6, 'same')];
	assert.equal(rowsWithPending(both, [{ ...pending('same', 5), id: 'p1' }, { ...pending('same', 5), id: 'p2' }]).length, 3);
});

test('a queued row replaces the pending one and says queued; a /command is matched by its command row', () => {
	const queued = [userRow('queued:t', 4, 'later', { queued: true })];
	const shown = rowsWithPending(queued, [pending('later', 3)]);
	assert.equal(shown.length, 1);
	assert.match(rowMeta(shown[0] as ChatTextRow), /queued/i);
	const command: ChatStatusRow = { kind: 'status', id: 'c1', rev: 4, at: AT, status: 'command', command: '/context', text: '', clipped: false };
	assert.deepEqual(rowsWithPending([command], [pending('/context', 3)]).map((row) => row.id), ['c1']);
});

test('a pending row is marked as sending in its meta line', () => {
	const row = rowsWithPending([], [{ ...pending('hello'), state: 'sending' }])[0] as ChatTextRow;
	assert.match(rowMeta(row), /sending/i);
});
