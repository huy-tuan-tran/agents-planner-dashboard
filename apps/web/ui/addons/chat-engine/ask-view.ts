// The Brainstorm session's control in the Brainstorm header (specs/addons/chat-engine.md, "The Brainstorm session"): the reply of GET /api/ask and the words the
// control shows. No DOM; AskSessionBar.svelte renders what these return and ask-state.svelte.ts polls the route.

import type { AskSkill } from '@agent-planner/core/domain/slash-commands.ts';
import { withoutAnswerStyle, withoutSkillExpansion } from '@agent-planner/core/domain/ask-prompt.ts';
import type { AskSettings } from '@agent-planner/core/domain/ask-settings.ts';
import type { AskAnswering } from '../../review/ask-answer-view.ts';
import type { ServerChat } from '../../chat/pending-rows.ts';
import type { ChatHostState, ChatHostStatus, ChatRow } from '../../lib/types.ts';

/** GET /api/ask?plan=<id>|project=<id>. */
export interface AskReply {
	project: string;
	startable: { available: boolean; reason: string | null };
	status: ChatHostStatus | null;
	/** The project's saved model and effort (used by every Start and Restart) and the lists the server accepts. */
	settings: AskSettings;
	choices: { models: readonly string[]; efforts: readonly string[] };
	/** The asks the session is answering, or failed to. */
	answering: AskAnswering[];
	/** The user's chat messages the server has not finished with, by message id (queued behind another job, delivered, failed): the pending rows' truth. */
	chats?: ServerChat[];
	/** The skills the `/` menu lists after the built-in commands (only when the request asked: `skills=1`). */
	skills?: AskSkill[];
}

const RUNNING: readonly ChatHostState[] = ['starting', 'working', 'waiting', 'idle'];

/** Whether the Brainstorm session runs (Stop and Restart show). */
export const askRunning = (status: ChatHostStatus | null): boolean => status !== null && RUNNING.includes(status.state);

/** The control's one line: what the session is doing, or why it cannot start. */
export function askStatusLine(reply: Pick<AskReply, 'status' | 'startable'> | null): string {
	if (!reply) return 'Brainstorm session: loading...';
	const { status, startable } = reply;
	if (askRunning(status)) return status?.state === 'working' || status?.state === 'starting' ? 'Brainstorm session: answering...' : 'Brainstorm session: ready';
	if (status?.state === 'crashed') return `Brainstorm session stopped: ${status.reason ?? 'claude exited'}`;
	return startable.available ? 'Brainstorm session: not running (an ask starts it)' : `Brainstorm session cannot start: ${startable.reason ?? 'the chat engine is off'}`;
}

/** The control's hover text: what the session is. */
export const ASK_NOTE = 'One session per project: it reads anywhere, writes only in its Brainstorm workspace and to ask cards, and never messages the main session.';

/** GET /api/ask?...&rows=1: the status reply plus the running session's chat rows (a reset replaces what the page had). */
export interface AskRowsReply extends AskReply {
	epoch: string;
	reset: boolean;
	rows: ChatRow[];
}

/** The area's status word: ready, answering or stopped. */
export function askLogState(status: ChatHostStatus | null): 'ready' | 'answering' | 'stopped' {
	if (!askRunning(status)) return 'stopped';
	return status?.state === 'working' || status?.state === 'starting' ? 'answering' : 'ready';
}

/** The ask card a prompt names: the Brainstorm question `(ask <id>)` or the follow-up `Brainstorm ask <id>.`, else null. */
export function askCardIdOf(prompt: string): string | null {
	if (prompt.startsWith("A message from the project's main session (not the user).")) return null;
	return /\(ask ([A-Za-z0-9_-]+)\)/.exec(prompt)?.[1] ?? /Brainstorm ask ([A-Za-z0-9_-]+)\./.exec(prompt)?.[1] ?? null;
}

/** Each text row's card id: a prompt names its card, and the session's replies after it belong to that card. */
export function askCardLinks(rows: readonly ChatRow[]): Map<string, string> {
	const links = new Map<string, string>();
	let current: string | null = null;
	for (const row of rows) {
		if (row.kind !== 'text') continue;
		if (row.role === 'user') current = askCardIdOf(row.text);
		if (current) links.set(row.id, current);
	}
	return links;
}

/** Whether the composer can take a question: the session runs, or an ask would start it. */
export const askComposerOn = (reply: Pick<AskReply, 'status' | 'startable'> | null): boolean => reply !== null && (askRunning(reply.status) || reply.startable.available);


const MAIN_MESSAGE = /^A message from the project's main session \(not the user\)\. [^\n]*\n\n([\s\S]*)$/;

/**
 * Whether a prompt the server sent into the session is the main session's message. Only a user-role row (what the server wrote into the session) can be one:
 * the session's own replies are assistant rows, so a reply that quotes the wrapper words is never marked.
 */
export function askIsMainMessage(sent: string): boolean {
	const marked = sent.startsWith('Orientation (the dashboard gives it again') ? sent.indexOf('ask-cards-data>>>') : -1;
	return MAIN_MESSAGE.test(marked === -1 ? sent : sent.slice(marked + 'ask-cards-data>>>'.length).replace(/^\s+/, ''));
}

/** The dashboard's own message of a handoff (`brainstormHead`, apps/server/src/handoff/messages.ts): the card and which half of the swap it is. */
const HANDOFF_MESSAGE = /^\[dashboard handoff ([A-Za-z0-9_-]+) (write|take over) [^\]\n]+\]\n/;

/** That message in one line: its rules and the handed-over text are on the card. Null for any other prompt. */
function askHandoffLine(sent: string): string | null {
	const [, card, part] = HANDOFF_MESSAGE.exec(sent) ?? [];
	if (!card) return null;
	return part === 'write' ? `Write where this talk stands, for handoff card ${card}.` : `Take over from handoff card ${card}.`;
}

/** The line the server puts first in a chat prompt: the id it recorded for the user's message. */
const MESSAGE_ID_LINE = /^\[message id (m_[0-9a-z]{9,16})\]\n/;

/** The id the server recorded for a chat message of the user's, read from the prompt it sent (null for any other prompt). */
export function askMessageIdOf(sent: string): string | null {
	const marked = sent.startsWith('Orientation (the dashboard gives it again') ? sent.indexOf('ask-cards-data>>>') : -1;
	const prompt = marked === -1 ? sent : sent.slice(marked + 'ask-cards-data>>>'.length).replace(/^\s+/, '');
	const chat = /^A message from the user in the Brainstorm session chat \(nothing is saved to a card unless they save it\):\n\n([\s\S]*)$/.exec(prompt)?.[1];
	return chat === undefined ? null : (MESSAGE_ID_LINE.exec(chat)?.[1] ?? null);
}

/** A prompt as the Ask chat shows it: the user's question (or follow-up comment) without the wrapper words the session is given; any other text as it is. */
export function askShownText(sent: string): string {
	// After a /compact the dashboard puts an orientation block (tools, rules, the live cards) in front of the next message: it is not what the user typed.
	const marked = sent.startsWith('Orientation (the dashboard gives it again') ? sent.indexOf('ask-cards-data>>>') : -1;
	const prompt = marked === -1 ? sent : sent.slice(marked + 'ask-cards-data>>>'.length).replace(/^\s+/, '');
	// The project's main session's message (brainstorm.ts send): its text without the wrapper; askShownRows gives the row its own sender.
	const main = MAIN_MESSAGE.exec(prompt)?.[1];
	if (main !== undefined) return withoutAnswerStyle(main).trim();
	const chat = /^A message from the user in the Brainstorm session chat \(nothing is saved to a card unless they save it\):\n\n([\s\S]*)$/.exec(prompt)?.[1];
	if (chat !== undefined) return withoutSkillExpansion(withoutAnswerStyle(chat.replace(MESSAGE_ID_LINE, ''))).trim();
	const question = /^A question from the user's Brainstorm \(ask [A-Za-z0-9_-]+\):\n\n([\s\S]*)$/.exec(prompt)?.[1];
	if (question !== undefined) return withoutAnswerStyle(question).trim();
	const comment = /^Follow-up from the user on the Brainstorm ask [A-Za-z0-9_-]+\.[\s\S]*\n\nTheir comment:\n([\s\S]*)$/.exec(prompt)?.[1];
	return comment === undefined ? prompt : withoutAnswerStyle(comment).trim();
}

/** The rows with each user prompt cut to what the user asked (the session still gets the whole prompt). */
export const askShownRows = (rows: readonly ChatRow[]): ChatRow[] =>
	rows.map((row) => {
		if (row.kind !== 'text' || row.role !== 'user') return row;
		const handoff = askHandoffLine(row.text);
		if (handoff) return { ...row, text: handoff, msgSource: 'injected' as const, msgKind: 'handoff' };
		const msgId = askMessageIdOf(row.text);
		return { ...row, text: askShownText(row.text), ...(askIsMainMessage(row.text) ? { sender: 'main-session' as const } : {}), ...(msgId ? { msgId, msgSource: 'web' as const } : {}) };
	});

/** The bar's words for the saved choice: `model default, effort high`. */
export const askSettingsLine = (settings: AskSettings): string => `model ${settings.model}, effort ${settings.effort}`;
