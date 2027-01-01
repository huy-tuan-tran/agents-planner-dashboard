// The Main session chat's decisions, with no DOM: what the status line and a send result say, whether sending is on, how the row list
// follows a reply, how rows group into folded tool runs, what a fold header, a status row and a diff line say.

import { pageQueryOf } from '../lib/page-ref.ts';
import { endedStatusText, engineStatusText, runningHost } from './engine-view.ts';
import type { KeyName } from '@agent-planner/core/types/sessions.ts';
import type { ChatImage, ChatKeyReply, ChatPatchHunk, ChatReply, ChatRow, ChatScreenReply, ChatSendReply, ChatStatusRow, ChatTextRow, ChatToolRow } from '../lib/types.ts';
import { url } from '../lib/base.ts';
import { errorMessage } from '../lib/format.ts';
import type { PendingMessage } from './pending-rows.ts';
import { plural } from '@agent-planner/core/domain/plural.ts';

/** Within this many pixels of the end, the log counts as followed: new messages scroll it to the end. */
const FOLLOW_SLACK_PX = 80;

const DELIVERY: Record<string, string> = {
	submitted: 'Delivered: it appears in the main session transcript.',
	'stuck-in-input': 'Typed, but it looks stuck in the input box: press Enter in that terminal.',
	'waiting-on-prompt': 'Typed, but the main session is waiting on a prompt (permission or menu): answer it in the terminal.',
	unknown: 'Typed, but I could not confirm the main session received it.',
	'menu-open': 'Sent. It opens a menu: finish it in the terminal or the screen view (no Enter was pressed for it).',
	delivered: 'Delivered: the chat session took it.',
	queued: 'Queued: the chat session takes it after its current turn.',
};

/** A POST's outcome as the chat reads it: the reply body is whatever JSON came back (an empty object when none did). */
export interface PostResult<Reply> {
	ok: boolean;
	status: number;
	data: Reply;
}

export const chatUrl = (plan: string, since: number, epoch: string): string => url(`/api/chat?${pageQueryOf(plan)}&since=${since}&epoch=${encodeURIComponent(epoch)}`);

export const screenUrl = (plan: string): string => url(`/api/chat/screen?${pageQueryOf(plan)}`);

export function clock(iso: string): string {
	const date = new Date(iso);
	return Number.isNaN(date.getTime()) ? '' : date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

/** What typed a text the dashboard or a CLI put into a session, in words (the `kind` the sender registered). */
const INJECTED_KIND_LABEL: Readonly<Record<string, string>> = { nudge: 'pickup nudge', complete: 'Complete', approve: 'Approve', transform: 'Turn into a task', 'send-now': 'Send to agent now', 'library-ask': 'library ask', handoff: 'Refresh and handoff', dashboard: 'notice' };

/** Who a user-role row is, from where its text came: the user in a chat box of the page or in the terminal, or the dashboard itself; unknown when nothing recorded it. Text only. */
export function promptSource(row: Pick<ChatTextRow, 'msgSource' | 'msgKind'>, fallback: string): string {
	if (row.msgSource === 'web') return 'You (web)';
	if (row.msgSource === 'terminal') return 'You (terminal)';
	if (row.msgSource === 'injected') return `Dashboard: ${INJECTED_KIND_LABEL[row.msgKind ?? ''] ?? row.msgKind ?? 'notice'}`;
	return fallback;
}

/** `speaker` names who replies: the main session here, a peer in the Sub chats tab. */
export const rowMeta = (row: ChatTextRow, speaker = 'Main session', promptSpeaker = 'You or a session'): string => `${row.sender === 'main-session' ? 'Main session' : row.role === 'user' ? promptSource(row, promptSpeaker) : speaker}  ${clock(row.at)}${row.pendingNote ? `  ${row.pendingNote}` : row.pending ? '  sending...' : row.queued ? '  queued: the session takes it after its current step' : ''}`;

/** The line above the log. With no session it stays short because the header chip says it in full. */
export function statusText(data: ChatReply): string {
	if (!data.enabled) return 'Chat sending is switched off on this server (DASHBOARD_CHAT=off). You can still read the conversation.';
	if (!data.session) return 'none registered';
	const host = runningHost(data.engine);
	if (host) return engineStatusText(host);
	if (data.engine?.engine === 'chat') return endedStatusText(data.engine, data.session);
	if (data.state === 'alive') return `Main session ${data.session}: alive${data.transport && data.transport !== 'auto' ? ` (terminal: ${data.transport} only)` : ''}.`;
	return `Main session ${data.session}: no recent activity, so sending is off until it is back.`;
}

export const canSend = (data: ChatReply): boolean => data.enabled && data.state === 'alive';

/** With nothing to chat with, the log, the box and the terminal fold away instead of showing disabled controls. */
export const isIdle = (data: ChatReply): boolean => !data.session;

/** What an empty log says; decided when the list is replaced, since a log only empties then. */
export const emptyText = (data: ChatReply): string => (data.session ? 'No messages yet.' : 'No main session registered.');

/**
 * The rows after a reply or a push: a reset replaces them (the page's copy came from another session or server run). Otherwise each row
 * replaces the one with its id when its rev is newer (keeping its place), a final row drops the draft it `replaces`, and new rows are
 * appended. No news keeps the same list so nothing redraws.
 */
export function nextRows(current: readonly ChatRow[], data: { reset: boolean; rows: readonly ChatRow[] }): readonly ChatRow[] {
	if (data.reset) return data.rows;
	const byId = new Map(current.map((row) => [row.id, row]));
	let changed = false;
	for (const row of data.rows) {
		if (row.replaces && row.replaces !== row.id && byId.delete(row.replaces)) changed = true;
		const known = byId.get(row.id);
		if (known && known.rev >= row.rev) continue;
		byId.set(row.id, row);
		changed = true;
	}
	return changed ? [...byId.values()] : current;
}

/** The highest rev the page has seen: the next request's `since`. */
export const highestRev = (rows: readonly ChatRow[]): number => rows.reduce((highest, row) => Math.max(highest, row.rev), 0);

/** What the log draws: a row, or a run of tool rows in a row folded into one (keyed by its first tool, which never changes). */
export type ChatItem = { type: 'row'; key: string; row: Exclude<ChatRow, ChatToolRow> } | { type: 'tools'; key: string; tools: ChatToolRow[] } | { type: 'question'; key: string; tool: ChatToolRow };

export function groupRows(rows: readonly ChatRow[]): ChatItem[] {
	const items: ChatItem[] = [];
	for (const row of rows) {
		const last = items.at(-1);
		if (row.kind !== 'tool') items.push({ type: 'row', key: row.id, row });
		// An AskUserQuestion call is its own block (the question, its options and the answer), never folded into a run of tools.
		else if (row.questions?.length) items.push({ type: 'question', key: row.id, tool: row });
		else if (last?.type === 'tools') last.tools.push(row);
		else items.push({ type: 'tools', key: row.id, tools: [row] });
	}
	return items;
}

// How a fold header counts each tool: a verb and the thing counted. Tools not listed are counted by name ("Used Skill ×2").
const TOOL_COUNTS: Record<string, { verb: string; one: string; many: string }> = {
	Bash: { verb: 'Ran', one: 'command', many: 'commands' },
	Edit: { verb: 'Edited', one: 'file', many: 'files' },
	MultiEdit: { verb: 'Edited', one: 'file', many: 'files' },
	Write: { verb: 'Edited', one: 'file', many: 'files' },
	NotebookEdit: { verb: 'Edited', one: 'file', many: 'files' },
	Read: { verb: 'Read', one: 'file', many: 'files' },
	Grep: { verb: 'Searched', one: 'time', many: 'times' },
	Glob: { verb: 'Searched', one: 'time', many: 'times' },
	Agent: { verb: 'Ran', one: 'agent', many: 'agents' },
	Task: { verb: 'Ran', one: 'agent', many: 'agents' },
};

// Words that say nothing about which server it is: left out of an MCP server's short label.
const GENERIC_SERVER_WORDS = new Set(['mcp', 'server', 'devtools', 'tools', 'api']);

/**
 * An MCP tool's short label, `mcp__<server>__<tool>` -> "<Server>: <tool words>": the server without its plugin or claude.ai prefix and its
 * generic words (`plugin_chrome-devtools-mcp_chrome-devtools` -> "Chrome"), the tool's underscores as spaces. null for any other name.
 */
export function mcpToolLabel(name: string): string | null {
	const match = /^mcp__(.+?)__(.+)$/.exec(name);
	if (!match?.[1] || !match[2]) return null;
	let server = match[1];
	// A plugin's server is `plugin_<plugin>_<server>`; a claude.ai connector's is `claude_ai_<name>`.
	if (server.startsWith('plugin_')) server = server.slice(server.lastIndexOf('_') + 1);
	else if (server.startsWith('claude_ai_')) server = server.slice('claude_ai_'.length);
	const words = server.split(/[-_]+/).filter((word) => word && !GENERIC_SERVER_WORDS.has(word.toLowerCase()));
	const short = (words.length ? words : [server]).join(' ');
	return `${short.charAt(0).toUpperCase()}${short.slice(1)}: ${match[2].replaceAll('_', ' ').trim()}`;
}

/** A tool's name as the page shows it: an MCP tool's short label, a built-in tool's own name; a result whose call was never seen has none. */
export const toolName = (tool: ChatToolRow): string => (tool.name ? (mcpToolLabel(tool.name) ?? tool.name) : 'Tool result');
/** The row's title: the tool's raw name, so a shortened label can still be read in full. */
export const toolTitle = (tool: ChatToolRow): string => tool.name || 'A result whose call was not seen';

/**
 * The header of a folded tool run, such as "Ran 3 commands · Edited 2 files", then how many failed and whether one still runs. Only the last item
 * of the log can still run: a call with no result before anything else was cut off (an interrupt), so `live` is false there.
 */
export function runHeader(tools: readonly ChatToolRow[], live: boolean): string {
	const counts = new Map<string, { verb: string; one: string; many: string; count: number }>();
	for (const tool of tools) {
		const known = TOOL_COUNTS[tool.name];
		const key = known ? `${known.verb} ${known.many}` : toolName(tool);
		const entry = counts.get(key) ?? { ...(known ?? { verb: 'Used', one: toolName(tool), many: toolName(tool) }), count: 0 };
		entry.count += 1;
		counts.set(key, entry);
	}
	const parts = [...counts.values()].map((entry) => (entry.one === entry.many ? `${entry.verb} ${entry.one}${entry.count > 1 ? ` ×${entry.count}` : ''}` : `${entry.verb} ${plural(entry.count, entry.one, entry.many)}`));
	const failed = tools.filter((tool) => tool.isError).length;
	if (failed) parts.push(`${failed} failed`);
	if (live && tools.some((tool) => !tool.done)) parts.push('running');
	return parts.join(' · ');
}

/** One line of a diff as drawn: a hunk header, an added, a removed or an unchanged line (its marker dropped). */
export interface DiffLine {
	kind: 'hunk' | 'add' | 'del' | 'same';
	text: string;
}

export function diffLines(hunks: readonly ChatPatchHunk[]): DiffLine[] {
	const lines: DiffLine[] = [];
	for (const hunk of hunks) {
		const unnumbered = hunk.oldStart === 0 && hunk.oldLines === 0 && hunk.newStart === 0 && hunk.newLines === 0;
		if (!unnumbered) lines.push({ kind: 'hunk', text: `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@` });
		for (const line of hunk.lines) {
			const marker = line.charAt(0);
			if (marker === '@') {
				lines.push({ kind: 'hunk', text: line });
				continue;
			}
			lines.push({ kind: marker === '+' ? 'add' : marker === '-' ? 'del' : 'same', text: line.slice(1) });
		}
	}
	return lines;
}

/** What a status row says on its line; a Dashboard check, a message from another session and a command's output show their text under it (`isFoldedStatus`). */
export function statusLabel(row: ChatStatusRow): string {
	if (row.status === 'usage-limit') {
		const resets = row.resetsAt === undefined ? '' : shortClock(row.resetsAt * 1000);
		return `Usage limit reached${resets ? `, resets ${resets}` : ''}`;
	}
	if (row.status === 'dashboard-check') return 'Dashboard check';
	if (row.status === 'peer-message') return 'Message from another session';
	if (row.status === 'command') return row.command || 'Command output';
	if (row.status === 'api-error') return row.text || `API error${row.apiErrorStatus ? ` ${row.apiErrorStatus}` : ''}`;
	return row.text;
}

export const isFoldedStatus = (row: ChatStatusRow): boolean => row.status === 'dashboard-check' || row.status === 'peer-message' || (row.status === 'command' && row.text !== '');

function shortClock(ms: number): string {
	const date = new Date(ms);
	return Number.isNaN(date.getTime()) ? '' : date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

/** An image by its type and size: its name in the chat, and all it shows when the reply carries no bytes for it. */
export function imageLabel(image: ChatImage): string {
	const size = image.bytes >= 1024 * 1024 ? `${(image.bytes / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(image.bytes / 1024))} KB`;
	return `Image (${image.mediaType}, ${size})`;
}

/** Shown after text, thinking or output that the server cut to its caps. */
export const CLIPPED_MARK = '(clipped)';

/** An Edit's output only repeats that the file changed: with a diff to show, the output is shown only when it reports an error. */
export const showsToolOutput = (tool: ChatToolRow): boolean => tool.output.trim() !== '' && (!tool.editPatch || tool.isError);

export const isNearEnd = (log: { scrollHeight: number; scrollTop: number; clientHeight: number }): boolean => log.scrollHeight - log.scrollTop - log.clientHeight < FOLLOW_SLACK_PX;

/** How many rows of `after` the reader has not seen in `before`; a final row that replaces a draft they saw is not news. */
export function addedRowCount(before: readonly ChatRow[], after: readonly ChatRow[]): number {
	const known = new Set(before.map((row) => row.id));
	return after.filter((row) => !known.has(row.id) && !(row.replaces && known.has(row.replaces))).length;
}

export const newBelowLabel = (count: number): string => `${count} new`;

/** Enter sends; Shift+Enter (or a backslash before Enter, see backslashNewline) adds a line, and an Enter that ends an IME composition only confirms it. */
export const isSendKey = (event: { key: string; shiftKey: boolean; isComposing: boolean }): boolean => event.key === 'Enter' && !event.shiftKey && !event.isComposing;

/**
 * Claude Code's own rule: a backslash right before the caret when Enter is pressed is replaced by a new line, and nothing is sent.
 * -> the new text and caret, or null when the key is not that (Shift+Enter, an IME Enter or a selection keep the browser's own behaviour).
 */
export function backslashNewline(event: { key: string; shiftKey: boolean; isComposing: boolean }, text: string, selectionStart: number, selectionEnd: number): { text: string; caret: number } | null {
	if (!isSendKey(event) || selectionStart !== selectionEnd || selectionStart < 1 || text[selectionStart - 1] !== '\\') return null;
	return { text: `${text.slice(0, selectionStart - 1)}\n${text.slice(selectionStart)}`, caret: selectionStart };
}

export const notSent = (detail: string): string => `Not sent: ${detail}`;

const failure = (result: PostResult<{ error?: string }>): string => notSent(result.data.error || `HTTP ${result.status}`);

export function sendResultText(result: PostResult<ChatSendReply>): string {
	if (!result.ok) return failure(result);
	// A terminal session that is busy queues the message (it shows in its transcript as a queue entry) and takes it after its current step.
	if (result.data.state === 'queued' && result.data.via && result.data.via !== 'chat') return `Queued: the main session is busy and takes it after its current step. (via ${result.data.via})`;
	return `${DELIVERY[result.data.state ?? ''] ?? 'Sent.'}${result.data.via ? ` (via ${result.data.via})` : ''}`;
}

export function keyResultText(result: PostResult<ChatKeyReply>): string {
	if (result.ok) return `Sent ${result.data.key}.`;
	if (result.status === 409 && result.data.lines) return notSent('the terminal changed. The screen below is the new one: press the key again if it still fits.');
	return failure(result);
}

// --- answering a menu from the screen view ---------------------------------------------------------------------------------
// The keys are a fixed list (specs/core/routes-and-security.md, "Type into a terminal session"); nothing here reads the screen's text.

/** The buttons under the screen view, in order. Shift+Tab is not offered: it changes the permission mode. */
export const SCREEN_KEY_BUTTONS: readonly { key: KeyName; label: string }[] = [
	{ key: 'up', label: 'Up' }, { key: 'down', label: 'Down' }, { key: 'left', label: 'Left' }, { key: 'right', label: 'Right' },
	{ key: 'space', label: 'Space' }, { key: 'tab', label: 'Tab' }, { key: 'enter', label: 'Enter' },
	{ key: '1', label: '1' }, { key: '2', label: '2' }, { key: '3', label: '3' }, { key: '4', label: '4' }, { key: '5', label: '5' }, { key: '6', label: '6' }, { key: '7', label: '7' }, { key: '8', label: '8' }, { key: '9', label: '9' },
];

const ARROW_KEYS: Record<string, KeyName> = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right', ' ': 'space', Enter: 'enter' };

/**
 * The key a keystroke in the focused screen view presses, or null. Tab is left to the browser (so the focus can leave the view; its button presses it),
 * and a keystroke with Shift, Ctrl, Alt or Meta is never a key.
 */
export function keyFromKeyboard(event: { key: string; shiftKey: boolean; ctrlKey: boolean; altKey: boolean; metaKey: boolean; isComposing: boolean }): KeyName | null {
	if (event.shiftKey || event.ctrlKey || event.altKey || event.metaKey || event.isComposing) return null;
	if (Object.hasOwn(ARROW_KEYS, event.key)) return ARROW_KEYS[event.key] ?? null;
	return SCREEN_KEY_BUTTONS.find((button) => button.key === event.key && /^[1-9]$/.test(button.key))?.key ?? null;
}

/** The body of a key request: Stop and Esc alone, every other key with the id of the screen shown; null (nothing to send) when there is no id. */
export function keyBody(key: KeyName, screenId: string | undefined): { key: KeyName; screen?: string } | null {
	if (key === 'interrupt' || key === 'escape') return { key };
	return screenId ? { key, screen: screenId } : null;
}

export const screenText = (result: PostResult<ChatScreenReply>): string => (result.ok ? result.data.lines.join('\n') : `(${result.data.error || `HTTP ${result.status}`})`);

// --- a message between the click and the transcript ------------------------------------------------------------------------

export { rowsWithPending, type PendingMessage } from './pending-rows.ts';

/** An image waiting for the next message. */
export interface SendImage {
	id: string;
	label: string;
	/** A data: URL for the pending row's thumbnail (a pasted image of a terminal session). */
	preview?: string;
}

/** What the send flow reads and changes on the page; chat-state.svelte.ts wires it to the page's state. */
export interface SendDeps {
	getDraft(): string;
	setDraft(value: string): void;
	getImages(): readonly SendImage[];
	setImages(images: readonly SendImage[]): void;
	addPending(message: PendingMessage): void;
	/** Changes a pending row (sent, or failed with its reason): the row stays until the transcript holds the message, however long that takes (pending-rows.ts). */
	updatePending(id: string, patch: Partial<PendingMessage>): void;
	setStatus(text: string): void;
	refresh(): void;
	currentRev(): number;
	now(): string;
	post(text: string, imageIds: string[]): Promise<PostResult<ChatSendReply>>;
	/** The status line after a send; the Main session's delivery words when absent (the Brainstorm chat words its own). */
	statusOf?(result: PostResult<ChatSendReply>): string;
}

let pendingCount = 0;

/** What the Update status button sends: the user's own words, as if typed. */
export const STATUS_UPDATE_TEXT = 'update status';

/** The same send with the text fixed to STATUS_UPDATE_TEXT: what is in the box (and any images) stays where it is. */
export function statusUpdateDeps(deps: SendDeps): SendDeps {
	return { ...deps, getDraft: () => STATUS_UPDATE_TEXT, setDraft: () => {}, getImages: () => [], setImages: () => {} };
}

/**
 * Send: the message shows as a pending row and the box clears at the click, so typing can go on while the server checks the delivery. A send that fails
 * keeps its row (with its images), marked not sent with the reason and a Retry (`retrySend`).
 */
export async function runSend(deps: SendDeps): Promise<void> {
	const text = deps.getDraft().trim();
	const images = deps.getImages();
	if (!text && images.length === 0) return;
	deps.setDraft('');
	deps.setImages([]);
	await sendText(deps, text, images);
}

/** Retry on a failed row: the same text goes out again as a new pending row, the failed one is let go. */
export async function retrySend(deps: SendDeps, failed: PendingMessage): Promise<void> {
	deps.updatePending(failed.id, { state: 'sending', error: '' });
	await sendText(deps, failed.text, failed.images ?? [], failed.id);
}

async function sendText(deps: SendDeps, text: string, images: readonly SendImage[], reuse?: string): Promise<void> {
	const message: PendingMessage = { id: reuse ?? `pending-${++pendingCount}`, text, at: deps.now(), sinceRev: deps.currentRev(), state: 'sending', ...(images.length && { images }) };
	if (reuse) deps.updatePending(reuse, { sinceRev: message.sinceRev, at: message.at, state: 'sending', error: '' });
	else if (text || images.length) deps.addPending(message);
	deps.setStatus('Sending...');
	const failed = (error: string): void => {
		// The row keeps the images for its Retry, so they do not go back to the box as well.
		deps.updatePending(message.id, { state: 'failed', error });
	};
	try {
		const result = await deps.post(text, images.map((image) => image.id));
		deps.setStatus((deps.statusOf ?? sendResultText)(result));
		if (result.ok) deps.updatePending(message.id, { state: 'sent', ...(result.data.id && { serverId: result.data.id }) });
		else failed(result.data.error || `HTTP ${result.status}`);
	} catch (err) {
		deps.setStatus(notSent(errorMessage(err)));
		failed(errorMessage(err));
	}
	deps.refresh();
}

// --- AskUserQuestion in the chat -----------------------------------------------------------------------------------------

/**
 * The answers an AskUserQuestion result holds (`User has answered your questions: "<question>"="<answer>", ...`): question -> answer. Best effort on text
 * the session wrote: an empty map when the output is not that shape (the block then shows the output as it is).
 */
export function questionAnswers(output: string): Map<string, string> {
	const answers = new Map<string, string>();
	for (const match of output.matchAll(/"((?:[^"\\]|\\.)*)"="((?:[^"\\]|\\.)*)"/g)) answers.set(match[1] ?? '', match[2] ?? '');
	return answers;
}

/** The chosen labels of a question: the answer split at commas for a multi-select one, whole for a single choice; empty with no answer. */
export function chosenLabels(answer: string | undefined, multiSelect: boolean): string[] {
	if (!answer) return [];
	return multiSelect ? answer.split(',').map((part) => part.trim()).filter(Boolean) : [answer.trim()];
}

/** What a question block says about the call: waiting, answered, or not answered (refused or interrupted). */
export function questionState(tool: Pick<ChatToolRow, 'done' | 'isError'>): 'waiting' | 'answered' | 'not-answered' {
	return !tool.done ? 'waiting' : tool.isError ? 'not-answered' : 'answered';
}

/** The answer to a question: by its text, or, for a question the server cut short (600 characters), by the answer key that starts with the cut text. */
export function answerFor(answers: ReadonlyMap<string, string>, question: string): string | undefined {
	const exact = answers.get(question);
	if (exact !== undefined || question.length < 600) return exact;
	for (const [key, answer] of answers) if (key.startsWith(question)) return answer;
	return undefined;
}
