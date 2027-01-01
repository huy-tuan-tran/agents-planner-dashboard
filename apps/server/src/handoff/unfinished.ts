// Why a session that looks idle has not finished, read from its transcript: an idle screen looks the same after Esc, after a usage limit, with a
// question asked in plain words and with a background agent still out, and ending that conversation would lose the work. So would ending one whose
// agent reported after its handoff text was filed, as that text cannot hold the report.

import { PEER_MESSAGE_PREFIX, STOP_FEEDBACK_PREFIX, isInterruptText, userContentText } from '../chat-rows.ts';

interface TranscriptRecord {
	type?: unknown;
	subtype?: unknown;
	isCompactSummary?: unknown;
	timestamp?: unknown;
	isMeta?: unknown;
	isApiErrorMessage?: unknown;
	pendingBackgroundAgentCount?: unknown;
	content?: unknown;
	message?: { content?: unknown };
	attachment?: { type?: unknown; prompt?: unknown };
	toolUseResult?: { status?: unknown; agentId?: unknown; task_id?: unknown; message?: unknown };
}

export interface Unfinished {
	/** What was found, and what the user does about it: both go on the failed card. */
	doubt: string;
	next: string;
}

const TASK_ID_RE = /<task-id>([^<]+)<\/task-id>/g;
// A full-width or Arabic question mark needs no space after it.
const QUESTION_RE = /[？؟]|\?(?=$|[\s"'”’)\]*_`])/;
// "Tell me which of A or B you want." asks with no question mark. "Let me know if ..." is an ordinary closing sentence and does not count.
const REQUEST_RE = /(?:^|[.!:]\s+|\n\s*)(?:please\s+)?(?:tell me|let me know)\s+(?:which|whether)\b/i;
const LIST_RE = /^\s*(?:[-*+•]|\**(?:\d{1,2}|[A-Z])[.)]\**)\s/;
const CLOSING_PARAGRAPHS = 3;
// An opening fence with no closing one does not match, so what follows it is still read.
const FENCED_CODE_RE = /^[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?^[ \t]*\1[`~]*[ \t]*$/gm;
const INLINE_CODE_RE = /(`+)(?!`)[^\n]*?[^`\n]\1(?!`)/g;
const ASK_AGAIN = 'Press Complete on this card to ask it again';

function parse(line: string): TranscriptRecord | null {
	try {
		return JSON.parse(line) as TranscriptRecord | null;
	} catch {
		return null; // a line cut by the read cap
	}
}

const promptOf = (record: TranscriptRecord): string | null => {
	if (record.type === 'user') return userContentText(record.message?.content);
	const queued = record.type === 'attachment' && record.attachment?.type === 'queued_command' ? record.attachment.prompt : null;
	return typeof queued === 'string' ? queued : null;
};

const launchedAgent = (record: TranscriptRecord): string | null => {
	const result = record.toolUseResult;
	return result?.status === 'async_launched' && typeof result.agentId === 'string' ? result.agentId : null;
};

/** The tasks a record reports on. A notification arrives as a prompt, a queued one or a queue entry. */
function notifiedTasks(record: TranscriptRecord): string[] {
	const text = promptOf(record) ?? (typeof record.content === 'string' ? record.content : null);
	return text?.includes('<task-notification>') ? [...text.matchAll(TASK_ID_RE)].map((match) => match[1] ?? '') : [];
}

/**
 * Whether a background agent's report reached the session after `filedAt`. A report queued while the session was busy keeps the time it was
 * queued on the record that delivers it, so a record counts as no older than the ones written before it.
 */
function reportedSince(records: readonly TranscriptRecord[], after: readonly TranscriptRecord[], filedAt: string): boolean {
	const agents = new Set(records.flatMap((record) => launchedAgent(record) ?? []));
	const filed = Date.parse(filedAt);
	let written = 0;
	return after.some((record) => {
		const at = typeof record.timestamp === 'string' ? Date.parse(record.timestamp) : Number.NaN;
		if (at > written) written = at;
		return written > filed && notifiedTasks(record).some((task) => agents.has(task));
	});
}

/** Whether an agent launched in the background has not reported: by the launches and notifications read, and by the count Claude Code wrote at the last turn's end. */
function agentsOut(records: readonly TranscriptRecord[]): boolean {
	const launched = new Set<string>();
	let counted = 0;
	for (const record of records) {
		const result = record.toolUseResult;
		const agent = launchedAgent(record);
		if (agent) launched.add(agent);
		// TaskStop reports in its own result: a stopped agent sends no notification.
		if (typeof result?.task_id === 'string' && typeof result.message === 'string' && result.message.startsWith('Successfully stopped')) launched.delete(result.task_id);
		if (record.type === 'system' && record.subtype === 'turn_duration') {
			counted = typeof record.pendingBackgroundAgentCount === 'number' ? record.pendingBackgroundAgentCount : 0;
			if (!counted) launched.clear();
		}
		for (const task of notifiedTasks(record)) launched.delete(task);
	}
	return counted > 0 || launched.size > 0;
}

/** Whether the record starts another turn, so the reply before it closed one. */
function startsTurn(record: TranscriptRecord): boolean {
	const text = record.isCompactSummary || record.toolUseResult ? null : promptOf(record);
	if (text === null) return false;
	// Other meta records (a skill's text) arrive in the middle of a turn.
	return !record.isMeta || text.startsWith(STOP_FEEDBACK_PREFIX) || text.startsWith(PEER_MESSAGE_PREFIX);
}

/**
 * The last reply of every turn. A question is not answered because the session said something else afterwards, to a Stop hook or to a
 * worker's report; the user's answer asks the session again, and only what follows that ask is read.
 */
function turnReplies(records: readonly TranscriptRecord[]): string[] {
	const replies: string[] = [];
	let latest = '';
	for (const record of records) {
		if (record.type === 'assistant') latest = userContentText(record.message?.content) ?? latest;
		else if (startsTurn(record)) {
			replies.push(latest);
			latest = '';
		}
	}
	return [...replies, latest];
}

/** A question is often followed by a line or two and by its options, so the last paragraphs are read, and lists among them are not counted. */
function asksYou(reply: string): boolean {
	let counted = 0;
	// A `?` in code asks nothing. The stand-in keeps a code block counted as a paragraph.
	const prose = reply.replace(FENCED_CODE_RE, 'code').replace(INLINE_CODE_RE, 'code');
	for (const paragraph of prose.trim().split(/\n\s*\n/).reverse()) {
		if (QUESTION_RE.test(paragraph) || REQUEST_RE.test(paragraph)) return true;
		if (!LIST_RE.test(paragraph)) counted += 1;
		if (counted === CLOSING_PARAGRAPHS) break;
	}
	return false;
}

/**
 * Why the session may not be taken as finished, or null. `needle` is the dashboard's message to it: what came before that is over. The caller
 * has seen that the message arrived, so a `needle` that is not in the lines means they all came after it. `filedAt` is when the session filed
 * its handoff text, if it did.
 */
export function unfinished(lines: readonly string[], needle: string, filedAt = ''): Unfinished | null {
	const records = lines.flatMap((line) => parse(line) ?? []);
	if (!records.length) return { doubt: 'its transcript cannot be read', next: ASK_AGAIN };
	const asked = records.findLastIndex((record) => !record.isCompactSummary && promptOf(record)?.includes(needle));
	const after = records.slice(asked + 1);
	if (after.some((record) => record.type === 'user' && isInterruptText(userContentText(record.message?.content) ?? ''))) return { doubt: 'it was interrupted (Esc) after it was asked', next: ASK_AGAIN };
	const last = after.findLast((record) => record.type === 'assistant' && userContentText(record.message?.content));
	if (last?.isApiErrorMessage === true) return { doubt: 'it ended on a usage limit or an API error', next: 'Once it answers again, press Complete on this card' };
	if (turnReplies(after).some(asksYou)) return { doubt: 'its reply asks you something', next: 'Answer it in the session, then press Complete on this card' };
	if (agentsOut(records)) return { doubt: 'it still waits for a background agent', next: 'Once that has reported, press Complete on this card' };
	return filedAt && reportedSince(records, after, filedAt) ? { doubt: 'a background agent reported after it filed its text', next: ASK_AGAIN } : null;
}
