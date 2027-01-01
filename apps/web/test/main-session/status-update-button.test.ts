// The Update status button in the Main session chat's composer (specs/core/terminal-and-chat.md, "Main session chat"): it sends the user's own
// "update status" through the same send as Send, leaves the box alone, and is only there in the Main session chat, never in the Brainstorm session.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, test } from 'bun:test';
import type { ChatSendReply } from '../../ui/lib/types.ts';
import { STATUS_UPDATE_TEXT, runSend, statusUpdateDeps, type PendingMessage, type SendDeps } from '../../ui/chat/chat-view.ts';

const ui = path.join(import.meta.dir, '..', '..', 'ui');
const read = (file: string) => readFileSync(path.join(ui, file), 'utf8');

function harness(draft: string) {
	const state = { draft, images: [{ id: 'img1', label: 'png' }] as readonly { id: string; label: string }[], pending: [] as PendingMessage[], posted: [] as { text: string; images: string[] }[] };
	const deps: SendDeps = {
		getDraft: () => state.draft,
		setDraft: (value) => (state.draft = value),
		getImages: () => state.images,
		setImages: (value) => (state.images = value),
		addPending: (message) => state.pending.push(message),
		updatePending: () => {},
		setStatus: () => {},
		refresh: () => {},
		currentRev: () => 0,
		now: () => '2026-01-01T10:00:00.000Z',
		post: async (text, images) => {
			state.posted.push({ text, images });
			return { ok: true, status: 200, data: { state: 'submitted' } as ChatSendReply };
		},
	};
	return { state, deps };
}

describe('what the button sends', () => {
	test('"update status" goes through the same post as Send, as a pending row, with no image', async () => {
		const { state, deps } = harness('');
		await runSend(statusUpdateDeps(deps));
		assert.deepEqual(state.posted, [{ text: 'update status', images: [] }]);
		assert.equal(state.pending[0]?.text, STATUS_UPDATE_TEXT);
	});
	test('text and images already in the box stay untouched and are not sent', async () => {
		const { state, deps } = harness('half a thought');
		await runSend(statusUpdateDeps(deps));
		assert.equal(state.draft, 'half a thought');
		assert.deepEqual(state.images, [{ id: 'img1', label: 'png' }]);
		assert.equal(state.posted[0]?.text, 'update status');
	});
});

describe('where the button is', () => {
	test('the Main session chat passes it, next to Send, off while a send is under way like Send, with the tooltip', () => {
		const composer = read('chat/ChatComposer.svelte');
		assert.match(composer, /\{#if onstatusupdate\}\s*<button[^>]*disabled=\{disabled \|\| sendDisabled\}[^>]*title="Ask the main session for a status update"[^>]*>Update status<\/button>/);
		assert.match(read('chat/ChatSection.svelte'), /onstatusupdate=\{\(\) => void sendStatusUpdate\(\)\}/);
	});
	test('the Brainstorm session control has no such button', () => {
		assert.doesNotMatch(read('addons/chat-engine/AskSessionBar.svelte'), /onstatusupdate|Update status/);
	});
	test('the state function reuses the busy flag and the one send route', () => {
		const state = read('chat/chat-state.svelte.ts');
		assert.match(state, /export async function sendStatusUpdate\(\)[\s\S]*?if \(chatView\.busy\) return;[\s\S]*?runSend\(statusUpdateDeps\(sendDeps\(\)\)\)/);
		assert.equal(state.match(/\/api\/chat\/send/g)?.length, 1);
	});
});
