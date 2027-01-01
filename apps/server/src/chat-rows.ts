// Claude Code transcript records (~/.claude/projects/*/<session id>.jsonl) -> chat rows (text, thinking, tool, status).
// The file format is not a public contract, so every unknown shape is skipped, never thrown.
import { isDeepStrictEqual } from 'node:util';
import { objectFields, textField } from '@agent-planner/core/storage/json-fields.ts';
import type { ChatImage, ChatPatchHunk, ChatPromptOption, ChatPromptQuestion, ChatRow, ChatStatusRow, ChatToolRow } from './types.ts';

export const TEXT_CAP = 6000;
export const TOOL_OUTPUT_CAP = 4000;
export const TOOL_OUTPUT_LINES = 200;
export const TOOL_INPUT_CAP = 300;
// How many rows a log keeps: the oldest go first, so a result for a call that was dropped shows as an orphan.
export const DEFAULT_KEEP_ROWS = 1000;
// An image's bytes go to the page (as a data: URL) only for the types a browser shows and the API takes, up to 5 MB each.
export const IMAGE_DATA_TYPES: readonly string[] = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
export const IMAGE_DATA_MAX_BYTES = 5 * 1024 * 1024;
// One reply or push carries the bytes of at most this many images, the newest, and at most this much base64 in all (twelve 5 MB images would
// pass the host socket's line cap, MAX_EVENT_LINE); the others keep only their type and size.
export const IMAGE_DATA_PER_REPLY = 12;
export const IMAGE_DATA_CHARS_PER_REPLY = 16 * 1024 * 1024;
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;
/** The id Claude Code gives a subagent: the name of its transcript file (`agent-<id>.jsonl`) and a parent result's `agentId`. */
export const AGENT_ID_RE = /^a[0-9a-f]{16}$/;

type Unstamped<Row extends ChatRow> = Omit<Row, 'rev' | 'replaces'>;
/** A row before the log stamps it: what a record says, without the source's counter. */
export type ChatRowDraft = ChatRow extends infer Row ? (Row extends ChatRow ? Unstamped<Row> : never) : never;

function unstamped<Row extends ChatRow>(row: Row): Unstamped<Row> {
	const { rev: _rev, replaces: _replaces, ...rest } = row;
	return rest;
}

/** A tool result: it updates its call's row, or stands alone when the call was never seen. */
export interface ToolResultUpdate {
	id: string;
	at: string;
	output: string;
	isError: boolean;
	clipped: boolean;
	editPatch: ChatPatchHunk[] | null;
	images: ChatImage[];
	/** The subagent an Agent call ran, from the result; absent for every other tool and for a result with none. */
	agentId?: string;
}

/** The output a local command printed, for the log to attach to the command row before it (or to stand alone when none was seen). */
export interface CommandOutputUpdate {
	id: string;
	at: string;
	text: string;
	clipped: boolean;
}

export type RecordChange = { type: 'row'; row: ChatRowDraft } | { type: 'tool-result'; result: ToolResultUpdate } | { type: 'command-output'; output: CommandOutputUpdate };

// From the Agent SDK's USAGE_LIMIT_ERROR_PREFIXES (0.3.328). Only a fallback: a usage limit is told by `quotaLimits` (Step 0a).
const USAGE_LIMIT_PREFIXES = [
	"You've hit your",
	"You've reached your",
	"You're out of usage credits",
	'Your org is out of usage · add funds to continue',
	'Your org is out of usage · contact your admin',
	"Your seat type doesn't include usage credits",
	"Your seat type doesn't include usage",
	'Your usage allocation has been disabled by your admin',
	"Your group's usage limit is set to $0",
	'Fable 5 requires usage credits',
	"You're out of extra usage",
	"Your seat type doesn't include extra usage",
];

const INTERRUPT_RE = /^\[(Request interrupted by user(?: for tool use)?)\]$/;
// The dashboard's own hooks start each block they inject with "[dashboard" (apps/hooks/remind.ts, finish-check.ts, src/skill-hint.ts).
const DASHBOARD_HOOK_RE = /^\[dashboard[\] :]/m;
export const STOP_FEEDBACK_PREFIX = 'Stop hook feedback:';
// Claude Code's own line in front of a message another session (a peer or MAIN) sent this one; the rest is the message.
export const PEER_MESSAGE_PREFIX = 'Another Claude session sent a';
// The field shown for a tool call, first match wins: Bash's command before its description, an Agent's description before its prompt.
const TOOL_INPUT_FIELDS = ['command', 'file_path', 'notebook_path', 'pattern', 'url', 'query', 'description', 'skill', 'prompt'];

export function clipText(text: string, cap = TEXT_CAP): { text: string; clipped: boolean } {
	return text.length > cap ? { text: text.slice(0, cap), clipped: true } : { text, clipped: false };
}

function clipOutput(text: string): { text: string; clipped: boolean } {
	const lines = text.split('\n');
	const byLines = lines.length > TOOL_OUTPUT_LINES ? lines.slice(0, TOOL_OUTPUT_LINES).join('\n') : text;
	const byChars = clipText(byLines, TOOL_OUTPUT_CAP);
	return { text: byChars.text, clipped: byChars.clipped || byLines !== text };
}

const numberField = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) ? value : undefined);

function contentBlocks(content: unknown): Record<string, unknown>[] {
	if (!Array.isArray(content)) return [];
	return content.map(objectFields).filter((block): block is Record<string, unknown> => block !== null);
}

function imageOf(block: Record<string, unknown>): ChatImage | null {
	if (block.type !== 'image') return null;
	const source = objectFields(block.source);
	const mediaType = textField(source?.media_type) || 'image';
	const data = textField(source?.data);
	const bytes = Math.floor((data.length * 3) / 4);
	const shown = source?.type === 'base64' && IMAGE_DATA_TYPES.includes(mediaType) && bytes <= IMAGE_DATA_MAX_BYTES && BASE64_RE.test(data);
	return { mediaType, bytes, ...(shown && { data }) };
}

/**
 * Rows as they go out in one reply or push: only the newest `max` images keep their bytes (rows are oldest first), within `maxChars` of base64
 * in all (an image that does not fit is skipped, an older smaller one may still fit), so a page that reloads a long session with many
 * screenshots does not get them all at once. A row that loses bytes is a copy; the log keeps them.
 */
export function withImageDataCap(rows: readonly ChatRow[], max = IMAGE_DATA_PER_REPLY, maxChars = IMAGE_DATA_CHARS_PER_REPLY): ChatRow[] {
	let left = max;
	let charsLeft = maxChars;
	const capped: ChatRow[] = [];
	for (let index = rows.length - 1; index >= 0; index -= 1) {
		const row = rows[index];
		if (!row) continue;
		if (row.kind !== 'text' && row.kind !== 'tool') {
			capped.push(row);
			continue;
		}
		let stripped = false;
		const images = [...row.images].reverse().map((image) => {
			if (image.data === undefined) return image;
			if (left > 0 && image.data.length <= charsLeft) {
				left -= 1;
				charsLeft -= image.data.length;
				return image;
			}
			stripped = true;
			const { data: _dropped, ...note } = image;
			return note;
		});
		capped.push(stripped ? { ...row, images: images.reverse() } : row);
	}
	return capped.reverse();
}

/** The text a user typed: a string, or the text blocks of an array (a prompt with pasted images). Null when there is none (only tool results). */
export function userContentText(content: unknown): string | null {
	if (typeof content === 'string') return content;
	const texts = contentBlocks(content).filter((block) => block.type === 'text' && typeof block.text === 'string');
	return texts.length ? texts.map((block) => textField(block.text)).join('\n') : null;
}

/** "[Request interrupted by user]" and its "for tool use" twin: Claude Code writes them as user text, but nobody typed them. */
export function isInterruptText(text: string): boolean {
	return INTERRUPT_RE.test(text.trim());
}

/** One line that says what a tool call is about: its command, path, pattern or description, else its input as JSON. */
const QUESTIONS_MAX = 4;
const OPTIONS_MAX = 6;
const QUESTION_TEXT_CAP = 600;
const OPTION_TEXT_CAP = 300;

/**
 * An AskUserQuestion call's questions, checked and capped (at most 4 questions of 6 options, each text cut): the transcript is untrusted, so a field of the
 * wrong type is dropped and a call with no valid question gives none (the row then stays a plain tool call).
 */
export function questionsOfInput(input: unknown): ChatPromptQuestion[] | undefined {
	const list = objectFields(input)?.questions;
	if (!Array.isArray(list)) return undefined;
	const questions: ChatPromptQuestion[] = [];
	for (const item of list.slice(0, QUESTIONS_MAX)) {
		const fields = objectFields(item);
		const question = typeof fields?.question === 'string' ? clipText(fields.question.trim(), QUESTION_TEXT_CAP).text : '';
		if (!fields || !question) continue;
		const options: ChatPromptOption[] = [];
		for (const option of (Array.isArray(fields.options) ? fields.options : []).slice(0, OPTIONS_MAX)) {
			const entry = objectFields(option);
			const label = typeof entry?.label === 'string' ? clipText(entry.label.trim(), OPTION_TEXT_CAP).text : '';
			if (!entry || !label) continue;
			options.push({ label, description: typeof entry.description === 'string' ? clipText(entry.description.trim(), OPTION_TEXT_CAP).text : '' });
		}
		questions.push({ question, header: typeof fields.header === 'string' ? clipText(fields.header.trim(), 60).text : '', options, multiSelect: fields.multiSelect === true });
	}
	return questions.length ? questions : undefined;
}

export function summarizeToolInput(input: unknown): string {
	const fields = objectFields(input);
	if (!fields) return '';
	const named = TOOL_INPUT_FIELDS.map((field) => fields[field]).find((value) => typeof value === 'string' && value.trim());
	return clipText(typeof named === 'string' ? named : JSON.stringify(fields), TOOL_INPUT_CAP).text;
}

function patchOf(toolUseResult: unknown): ChatPatchHunk[] | null {
	const patch = objectFields(toolUseResult)?.structuredPatch;
	if (!Array.isArray(patch)) return null;
	const hunks: ChatPatchHunk[] = [];
	for (const item of patch) {
		const hunk = objectFields(item);
		if (!hunk || !Array.isArray(hunk.lines)) continue;
		hunks.push({ oldStart: numberField(hunk.oldStart) ?? 0, oldLines: numberField(hunk.oldLines) ?? 0, newStart: numberField(hunk.newStart) ?? 0, newLines: numberField(hunk.newLines) ?? 0, lines: hunk.lines.filter((line): line is string => typeof line === 'string') });
	}
	return hunks.length ? hunks : null;
}

// A patch counts against the same line and character caps as tool output: a Write of a long file, or an edit of a minified one, must not ship it whole.
function clipPatch(hunks: ChatPatchHunk[] | null): { hunks: ChatPatchHunk[] | null; clipped: boolean } {
	if (!hunks) return { hunks, clipped: false };
	let linesLeft = TOOL_OUTPUT_LINES;
	let charsLeft = TOOL_OUTPUT_CAP;
	const kept: ChatPatchHunk[] = [];
	for (const hunk of hunks) {
		if (linesLeft <= 0 || charsLeft <= 0) return { hunks: kept, clipped: true };
		const lines: string[] = [];
		for (const line of hunk.lines) {
			if (linesLeft <= 0 || charsLeft <= 0) break;
			lines.push(line.slice(0, charsLeft));
			linesLeft -= 1;
			charsLeft -= line.length;
		}
		const whole = lines.length === hunk.lines.length && charsLeft >= 0;
		kept.push(whole ? hunk : { ...hunk, lines });
		if (!whole) return { hunks: kept, clipped: true };
	}
	return { hunks: kept, clipped: false };
}

function toolResultOf(block: Record<string, unknown>, at: string, toolUseResult: unknown): ToolResultUpdate | null {
	const id = textField(block.tool_use_id);
	if (!id) return null;
	const texts: string[] = [];
	const images: ChatImage[] = [];
	if (typeof block.content === 'string') texts.push(block.content);
	for (const item of contentBlocks(block.content)) {
		if (item.type === 'text' && typeof item.text === 'string') texts.push(item.text);
		const image = imageOf(item);
		if (image) images.push(image);
	}
	const output = clipOutput(texts.join('\n'));
	const patch = clipPatch(patchOf(toolUseResult));
	const agentId = textField(objectFields(toolUseResult)?.agentId);
	return { id, at, output: output.text, isError: block.is_error === true, clipped: output.clipped || patch.clipped, editPatch: patch.hunks, images, ...(AGENT_ID_RE.test(agentId) && { agentId }) };
}

function apiErrorRow(entry: Record<string, unknown>, id: string, at: string, text: string): ChatRowDraft {
	const quota = objectFields(entry.quotaLimits);
	const clipped = clipText(text);
	const byQuota = entry.error === 'rate_limit' && quota?.status === 'rejected';
	const byPrefix = !quota && USAGE_LIMIT_PREFIXES.some((prefix) => text.startsWith(prefix));
	if (byQuota || byPrefix) {
		const resetsAt = numberField(quota?.resetsAt);
		const limitType = textField(quota?.rateLimitType);
		return { kind: 'status', id, at, status: 'usage-limit', text: clipped.text, clipped: clipped.clipped, ...(resetsAt !== undefined && { resetsAt }), ...(limitType && { limitType }) };
	}
	const error = textField(entry.error);
	const apiErrorStatus = numberField(entry.apiErrorStatus);
	return { kind: 'status', id, at, status: 'api-error', text: clipped.text, clipped: clipped.clipped, ...(error && { error }), ...(apiErrorStatus !== undefined && { apiErrorStatus }) };
}

const COMMAND_NAME_RE = /<command-name>([\s\S]*?)<\/command-name>/;
const COMMAND_ARGS_RE = /<command-args>([\s\S]*?)<\/command-args>/;
const COMMAND_OUTPUT_RE = /<local-command-(?:stdout|stderr)>([\s\S]*?)<\/local-command-(?:stdout|stderr)>/;
// The colour and cursor codes a local command's output carries (a /context grid is full of them); a terminal shows them, a chat row would not.
const ANSI_RE = /\u001b\[[0-9;?]*[ -\/]*[@-~]/g;

/** The command a record's text names (`/context`, or `/review 12` with its arguments), or null when the text is not a command line. */
export function localCommandLine(text: string): string | null {
	const name = COMMAND_NAME_RE.exec(text)?.[1]?.trim();
	if (!name) return null;
	const args = COMMAND_ARGS_RE.exec(text)?.[1]?.trim();
	return args ? `${name} ${args}` : name;
}

/**
 * A local command's two records become one row: Claude Code 2.1.332 writes them as `system` records of subtype `local_command` (the
 * command line, then the output), versions before as `user` records holding the same tags. The command line makes the row, the output
 * is attached to it by the log.
 */
function localCommandChanges(uuid: string, at: string, text: string): RecordChange[] {
	const command = localCommandLine(text);
	if (command !== null) return [{ type: 'row', row: { kind: 'status', id: uuid, at, status: 'command', command, text: '', clipped: false } }];
	const printed = COMMAND_OUTPUT_RE.exec(text);
	if (!printed) return [];
	const clipped = clipText((printed[1] ?? '').replace(ANSI_RE, '').trim());
	return [{ type: 'command-output', output: { id: uuid, at, text: clipped.text, clipped: clipped.clipped } }];
}

function statusRow(status: ChatStatusRow['status'], id: string, at: string, text: string): RecordChange {
	const clipped = clipText(text);
	return { type: 'row', row: { kind: 'status', id, at, status, text: clipped.text, clipped: clipped.clipped } };
}

function assistantChanges(entry: Record<string, unknown>, uuid: string, at: string, content: unknown): RecordChange[] {
	if (entry.isApiErrorMessage === true) return [{ type: 'row', row: apiErrorRow(entry, uuid, at, userContentText(content) ?? '') }];
	const changes: RecordChange[] = [];
	// One record usually holds one block; when it holds more, the first text or thinking row keeps the record uuid as its id.
	let textRows = 0;
	const nextTextId = () => (textRows++ === 0 ? uuid : `${uuid}:${textRows - 1}`);
	for (const block of contentBlocks(content)) {
		if (block.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
			const clipped = clipText(block.text);
			changes.push({ type: 'row', row: { kind: 'text', id: nextTextId(), at, role: 'assistant', text: clipped.text, clipped: clipped.clipped, images: [] } });
		} else if (block.type === 'thinking' && typeof block.thinking === 'string' && block.thinking.trim()) {
			const clipped = clipText(block.thinking);
			changes.push({ type: 'row', row: { kind: 'thinking', id: nextTextId(), at, text: clipped.text, clipped: clipped.clipped } });
		} else if (block.type === 'tool_use' && typeof block.id === 'string' && block.id) {
			const questions = block.name === 'AskUserQuestion' ? questionsOfInput(block.input) : undefined;
			changes.push({ type: 'row', row: { kind: 'tool', id: block.id, at, name: textField(block.name), input: summarizeToolInput(block.input), output: '', isError: false, done: false, orphan: false, clipped: false, editPatch: null, images: [], ...(questions && { questions }) } });
		}
	}
	return changes;
}

function userChanges(entry: Record<string, unknown>, uuid: string, at: string, content: unknown): RecordChange[] {
	// The summary that opens a compacted conversation is shown in the terminal only; the compact boundary row stands for it.
	if (entry.isCompactSummary === true) return [];
	if (entry.isMeta === true) {
		const text = userContentText(content) ?? '';
		if (text.startsWith(STOP_FEEDBACK_PREFIX) && DASHBOARD_HOOK_RE.test(text)) return [statusRow('dashboard-check', uuid, at, text.slice(STOP_FEEDBACK_PREFIX.length).trim())];
		// The status label says who sent it, so the prefix line is dropped. Every other meta record (skill bodies, command caveats) is skipped.
		if (text.startsWith(PEER_MESSAGE_PREFIX)) return [statusRow('peer-message', uuid, at, text.slice(text.indexOf('\n') + 1 || text.length).trim())];
		return [];
	}
	const changes: RecordChange[] = [];
	const toolUseResult = entry.toolUseResult;
	for (const block of contentBlocks(content)) {
		if (block.type !== 'tool_result') continue;
		const result = toolResultOf(block, at, toolUseResult);
		if (result) changes.push({ type: 'tool-result', result });
	}
	const typed = userContentText(content);
	if (typed !== null && (typed.includes('<command-name>') || typed.includes('<local-command-std'))) return [...changes, ...localCommandChanges(uuid, at, typed)];
	if (typed !== null && typed.trim()) {
		const interrupt = INTERRUPT_RE.exec(typed.trim());
		if (interrupt?.[1]) changes.push(statusRow('interrupted', uuid, at, interrupt[1]));
		else {
			const clipped = clipText(typed);
			const images = contentBlocks(content).map(imageOf).filter((image): image is ChatImage => image !== null);
			changes.push({ type: 'row', row: { kind: 'text', id: uuid, at, role: 'user', text: clipped.text, clipped: clipped.clipped, images } });
		}
	}
	return changes;
}

// What Claude Code queues besides the user's own typing: background task and system notices, which the chat has never shown.
const MACHINE_NOTICE_RE = /^\s*<(?:task-notification|system-reminder|agent-message|command-name|local-command-)/;

/** The user's own prompt as a row; a machine notice is not one. */
function promptRow(id: string, at: string, text: string, queued: boolean): RecordChange[] {
	if (!text.trim() || MACHINE_NOTICE_RE.test(text) || text.startsWith(PEER_MESSAGE_PREFIX) || text.startsWith(STOP_FEEDBACK_PREFIX)) return [];
	const clipped = clipText(text);
	return [{ type: 'row', row: { kind: 'text', id, at, role: 'user', text: clipped.text, clipped: clipped.clipped, images: [], ...(queued && { queued: true }) } }];
}

function hookContextText(attachment: Record<string, unknown>): string {
	const content = attachment.content;
	if (typeof content === 'string') return content;
	return Array.isArray(content) ? content.filter((part): part is string => typeof part === 'string').join('\n') : '';
}

/**
 * What one parsed transcript record adds or changes. Sidechain (subagent) records add nothing from a session's own transcript: a subagent shows
 * only as its Agent call there. A subagent's own file is read with `sidechain: true`, where every record is one.
 */
export function recordChanges(record: unknown, { sidechain = false }: { sidechain?: boolean } = {}): RecordChange[] {
	const entry = objectFields(record);
	if (!entry || (entry.isSidechain === true && !sidechain)) return [];
	const at = textField(entry.timestamp);
	// A prompt typed while the session is busy: the enqueue record (it has no uuid) is the queued row; the queued_command attachment below is
	// the prompt taken into the turn. A remove record changes nothing here: it also follows a take, and a hidden row cannot be told to a page.
	if (entry.type === 'queue-operation') return entry.operation === 'enqueue' && typeof entry.content === 'string' ? promptRow(`queued:${at}`, at, entry.content, true) : [];
	const uuid = textField(entry.uuid);
	if (!uuid) return [];
	const content = objectFields(entry.message)?.content;
	switch (entry.type) {
		case 'assistant':
			return assistantChanges(entry, uuid, at, content);
		case 'user':
			return userChanges(entry, uuid, at, content);
		case 'system':
			if (entry.subtype === 'local_command') return localCommandChanges(uuid, at, textField(entry.content));
			return entry.subtype === 'compact_boundary' ? [statusRow('compacted', uuid, at, textField(entry.content) || 'Conversation compacted')] : [];
		case 'attachment': {
			const attachment = objectFields(entry.attachment);
			if (attachment?.type === 'queued_command') return promptRow(uuid, at, textField(attachment.prompt), false);
			if (attachment?.type !== 'hook_additional_context') return [];
			const text = hookContextText(attachment);
			return DASHBOARD_HOOK_RE.test(text) ? [statusRow('dashboard-check', uuid, at, text.trim())] : [];
		}
		default:
			return [];
	}
}

/**
 * The rows of one chat source (one transcript file, or one chat-engine host run). It keeps one counter: every insert or update stamps the row
 * with the next `rev`, a change that leaves a row as it was stamps nothing, and `since(rev)` returns what the page has not seen.
 */
export class ChatRowLog {
	readonly #rows = new Map<string, ChatRow>();
	readonly #keep: number;
	readonly #sidechain: boolean;
	#rev = 0;
	// The command row still waiting for its output, which is the next local-command record.
	#openCommandId: string | null = null;

	constructor(keep = DEFAULT_KEEP_ROWS, { sidechain = false }: { sidechain?: boolean } = {}) {
		this.#keep = keep;
		this.#sidechain = sidechain;
	}

	/** The highest `rev` stamped so far. */
	get rev(): number {
		return this.#rev;
	}

	ingestLine(line: string): void {
		let parsed: unknown;
		try {
			parsed = JSON.parse(line);
		} catch {
			return;
		}
		this.ingestRecord(parsed);
	}

	ingestRecord(record: unknown): void {
		for (const change of recordChanges(record, { sidechain: this.#sidechain })) {
			if (change.type === 'tool-result') this.#applyToolResult(change.result);
			else if (change.type === 'command-output') this.#applyCommandOutput(change.output);
			else if (change.row.kind === 'tool') this.#applyToolCall(change.row);
			else if (change.row.kind === 'text' && change.row.role === 'user' && !change.row.queued) this.put(change.row, { replaces: this.#queuedIdOf(change.row.text) });
			else {
				this.put(change.row);
				if (change.row.kind === 'status' && change.row.status === 'command') this.#openCommandId = change.row.id;
			}
		}
	}

	/**
	 * Inserts or updates a row. With `replaces`, the streaming draft of that id is dropped and the row says which draft it took the place of.
	 * An update without `replaces` keeps the mark the row already has, so a page catching up from below the replacing rev still drops the draft.
	 */
	put(draft: ChatRowDraft, options: { replaces?: string } = {}): ChatRow {
		const replacing = options.replaces && options.replaces !== draft.id ? options.replaces : undefined;
		const existing = this.#rows.get(draft.id);
		if (existing && !replacing && isDeepStrictEqual(unstamped(existing), draft)) return existing;
		if (replacing) this.#rows.delete(replacing);
		const replaces = replacing ?? existing?.replaces;
		this.#rev += 1;
		const row = { ...draft, rev: this.#rev, ...(replaces && { replaces }) } as ChatRow;
		this.#rows.set(row.id, row);
		while (this.#rows.size > this.#keep) {
			const oldest = this.#rows.keys().next().value;
			if (oldest === undefined) break;
			this.#rows.delete(oldest);
		}
		return row;
	}

	/** Rows stamped after `rev`, in the order they first appeared. */
	since(rev: number): ChatRow[] {
		return [...this.#rows.values()].filter((row) => row.rev > rev);
	}

	rows(): ChatRow[] {
		return [...this.#rows.values()];
	}

	// The oldest queued row holding this text: the prompt that was taken is the one that was queued first.
	#queuedIdOf(text: string): string | undefined {
		for (const row of this.#rows.values()) if (row.kind === 'text' && row.queued && row.text === text) return row.id;
		return undefined;
	}

	// A call seen after its result (or seen again) keeps the result it already has.
	#applyToolCall(call: Unstamped<ChatToolRow>): void {
		const existing = this.#rows.get(call.id);
		if (existing?.kind !== 'tool') {
			this.put(call);
			return;
		}
		this.put({ ...unstamped(existing), name: call.name, input: call.input, orphan: false });
	}

	#applyCommandOutput(output: CommandOutputUpdate): void {
		const existing = this.#openCommandId === null ? undefined : this.#rows.get(this.#openCommandId);
		this.#openCommandId = null;
		if (existing?.kind === 'status' && existing.status === 'command') this.put({ ...unstamped(existing), text: output.text, clipped: output.clipped });
		else this.put({ kind: 'status', id: output.id, at: output.at, status: 'command', command: '', text: output.text, clipped: output.clipped });
	}

	#applyToolResult(result: ToolResultUpdate): void {
		const existing = this.#rows.get(result.id);
		const fields = { output: result.output, isError: result.isError, clipped: result.clipped, editPatch: result.editPatch, images: result.images, done: true, ...(result.agentId && { agentId: result.agentId }) };
		if (existing?.kind === 'tool') {
			this.put({ ...unstamped(existing), ...fields });
			return;
		}
		this.put({ kind: 'tool', id: result.id, at: result.at, name: '', input: '', orphan: true, ...fields });
	}
}
