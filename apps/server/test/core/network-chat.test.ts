// The read-only network view gets no open card ids (apps/server/src/state.ts): GET /api/chat leaves them out with withoutCardIds, and a chat
// push carries them to every page but a read-only network page, on both channels. The full network view and loopback get them, to answer cards.
import assert from 'node:assert/strict';
import { describe, test } from 'bun:test';
import type { DashboardContext } from '../../src/context.ts';
import { pushChat, withoutCardIds } from '../../src/state.ts';
import type { ChatPrompt, ChatPush } from '../../src/types.ts';

const card: ChatPrompt = { kind: 'approval', id: 'f'.repeat(32), toolName: 'Bash', title: null, displayName: null, description: null, at: '2026-12-03T00:00:00Z', detail: 'ls', extraInput: null, detailClipped: false, sessionRules: [] };

describe('card ids on the read-only network view', () => {
	test('withoutCardIds blanks each id and keeps the rest of the card', () => {
		assert.deepEqual(withoutCardIds([card]), [{ ...card, id: '' }]);
	});

	test('a push reaches a read-only page (SSE and WebSocket) without the ids, every other page with them', () => {
		const written: Record<string, string[]> = { sse: [], sseReadOnly: [], ws: [], wsReadOnly: [] };
		const sse = (name: string, readOnly: boolean) => ({ planId: 'p', readOnly, write: (frame: string) => written[name]?.push(frame) });
		const ws = (name: string, readOnly: boolean) => ({ planId: 'p', readOnly, readyState: 1, send: (frame: string) => written[name]?.push(frame) });
		const ctx = { sseClients: new Set([sse('sse', false), sse('sseReadOnly', true)]), wsClients: new Set([ws('ws', false), ws('wsReadOnly', true)]) } as unknown as DashboardContext;
		const push: ChatPush = { type: 'chat', plan: 'p', session: 's', epoch: 'e', prompts: [card] };
		pushChat(ctx, push);
		for (const name of ['sse', 'ws']) assert.ok(written[name]?.[0]?.includes(card.id), `${name} keeps the id`);
		for (const name of ['sseReadOnly', 'wsReadOnly']) {
			const frame = written[name]?.[0] ?? '';
			assert.ok(frame.includes('"toolName":"Bash"'), `${name} gets the card`);
			assert.ok(!frame.includes(card.id), `${name} gets no id`);
		}
	});
});
