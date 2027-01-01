// The temporary "working" row under a chat's last message (the terminal's "Thinking... 12s" line), with no DOM: what the session is doing and
// since when, read from the rows the page already has and, for a chat session, the host's state. Reading only; nothing is sent anywhere.

import type { ChatRow, ChatToolRow } from '../lib/types.ts';
import { toolName } from './chat-view.ts';

export interface WorkingStatus {
	text: string;
	/** When the turn began (ms since epoch): the last user message's time; null when no row says. */
	since: number | null;
}

export interface WorkingInput {
	rows: readonly ChatRow[];
	/** A chat session's host says whether it works (working or starting); null for a terminal session, which the rows decide. */
	hostWorking: boolean | null;
	/** A permission prompt waits on the user. */
	waiting: boolean;
	now: number;
}

// A terminal session whose last row is older than this has been cut off (an interrupt, a closed terminal), not still working.
export const STALE_AFTER_MS = 30 * 60 * 1000;
const DETAIL_CHARS = 60;
// Trailing rows that say nothing about whether the turn runs.
const NEUTRAL_STATUSES: readonly string[] = ['dashboard-check', 'peer-message', 'command', 'compacted'];

export const WAITING_TEXT = 'Waiting for your permission';
export const THINKING_TEXT = 'Thinking…';

/** One line of untrusted text for the row: whitespace folded, cut to `limit` characters with an ellipsis. */
export function shortText(text: string, limit = DETAIL_CHARS): string {
	const flat = text.replace(/\s+/g, ' ').trim();
	return flat.length > limit ? `${flat.slice(0, limit - 1).trimEnd()}…` : flat;
}

/** "12s", "1m 05s", "1h 02m". */
export function elapsedText(ms: number): string {
	const total = Math.max(0, Math.floor(ms / 1000));
	if (total < 60) return `${total}s`;
	const minutes = Math.floor(total / 60);
	if (minutes < 60) return `${minutes}m ${String(total % 60).padStart(2, '0')}s`;
	return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`;
}

function toolText(tool: ChatToolRow): string {
	const detail = shortText(tool.input);
	const label = tool.name === 'Agent' || tool.name === 'Task' ? 'agent' : toolName(tool);
	return detail ? `Running ${label}: ${detail}` : `Running ${label}`;
}

function lastUserIndex(rows: readonly ChatRow[]): number {
	for (let index = rows.length - 1; index >= 0; index -= 1) {
		const row = rows[index];
		if (row?.kind === 'text' && row.role === 'user') return index;
	}
	return -1;
}

/** Whether a terminal session's transcript tail is mid-turn: a user message, thinking or a tool with no reply text after it. */
function midTurn(rows: readonly ChatRow[], now: number): boolean {
	const last = [...rows].reverse().find((row) => !(row.kind === 'status' && NEUTRAL_STATUSES.includes(row.status)));
	if (!last || last.kind === 'status') return false;
	if (last.kind === 'text' && last.role === 'assistant') return false;
	const at = Date.parse(last.at);
	return Number.isNaN(at) || now - at <= STALE_AFTER_MS;
}

/** The row to show under the last message, or null when the session is idle. */
export function workingStatus({ rows, hostWorking, waiting, now }: WorkingInput): WorkingStatus | null {
	const userAt = lastUserIndex(rows);
	const startedAt = userAt >= 0 ? Date.parse(rows[userAt]?.at ?? '') : Number.NaN;
	const since = Number.isNaN(startedAt) ? null : startedAt;
	if (waiting) return { text: WAITING_TEXT, since };
	if (hostWorking === false) return null;
	if (hostWorking === null && !midTurn(rows, now)) return null;
	const open = rows.findLast((row, index): row is ChatToolRow => index > userAt && row.kind === 'tool' && !row.done && !row.orphan);
	return { text: open ? toolText(open) : THINKING_TEXT, since };
}
