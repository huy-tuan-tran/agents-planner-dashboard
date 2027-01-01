// Puts the recorded id on each of the user's own messages in the Main session chat, for the page to show small beside it (storage/user-messages.ts). A chat session's
// message carries its id on a last line the route added (`[your message id m_...]`: the line is cut from the row); a terminal session's rows are read from its
// transcript, so a row is matched to the ledger by its text, in order, among the user's messages typed in the chat or the terminal in the last two days. Only the ids
// the ledger holds are shown, and the page only displays them: nothing here grants anything.

import { splitImageTokens } from '@agent-planner/core/storage/chat-paste.ts';
import { fingerprint, userMessagesSince, type UserMessage } from '@agent-planner/core/storage/user-messages.ts';
import type { ChatRow } from './types.ts';

const ENGINE_ID_LINE = /\n\n\[your message id (m_[0-9a-z]{9,16})\]$/;
const LOOKBACK_MS = 2 * 24 * 60 * 60 * 1000;

/** The rows with `msgId` set on the user's messages whose id is known. Rows with none of the user's text come back as they are. */
export function withMessageIds(runtime: string, scope: string, rows: readonly ChatRow[]): ChatRow[] {
	if (!rows.some((row) => row.kind === 'text' && row.role === 'user')) return [...rows];
	let pool: Map<string, UserMessage[]> | null = null;
	const poolOf = (): Map<string, UserMessage[]> => {
		if (pool) return pool;
		pool = new Map();
		for (const one of userMessagesSince(runtime, scope, new Date(Date.now() - LOOKBACK_MS).toISOString(), { injected: true })) {
			if (one.channel === 'comment') continue;
			const key = fingerprint(one.text);
			pool.set(key, [...(pool.get(key) ?? []), one]);
		}
		return pool;
	};
	return rows.map((original) => {
		if (original.kind !== 'text' || original.role !== 'user') return original;
		// A terminal message with pasted images ends in `[image: <path>]` tokens: they leave the text (so the ledger match below sees the words alone) and become `pasted` names.
		const split = splitImageTokens(original.text);
		const row = split.names.length ? { ...original, text: split.text, pasted: split.names } : original;
		const line = ENGINE_ID_LINE.exec(row.text);
		if (line) return { ...row, text: row.text.slice(0, line.index), msgId: line[1], msgSource: 'web' as const };
		const waiting = poolOf().get(fingerprint(row.text));
		const found = waiting?.shift();
		if (!found) return row;
		// Only the user's own words show an id; text the dashboard typed shows what typed it.
		if (found.channel === 'injected') return { ...row, msgSource: 'injected' as const, ...(found.kind && { msgKind: found.kind }) };
		return { ...row, msgId: found.id, msgSource: found.channel === 'terminal' ? ('terminal' as const) : ('web' as const) };
	});
}
