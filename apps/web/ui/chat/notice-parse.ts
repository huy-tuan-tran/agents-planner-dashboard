// The harness blocks that arrive inside a prompt's text, cut out as typed segments so the chat can draw them as notices instead of as the
// user's words: a background task notification, a system reminder, hook output, an agent hand-back, a system notification and a local
// command with its output. Pure and tolerant: an unknown tag stays text, an unclosed known tag runs to the end of the text, a tag nested in
// another of its own name is kept inside it, and the work is bounded (the input is cut, the segment count is capped). The result is only
// text: nothing here builds markup, and the components draw every field as {...} text.

/** The parser reads at most this many characters; the rest is one text segment. */
export const NOTICE_MAX_INPUT = 200_000;
/** At most this many wrappers are cut out of one text; the rest stays text. */
export const NOTICE_MAX_SEGMENTS = 60;

export type TaskStatus = 'completed' | 'failed' | 'running' | 'other';

export interface TaskNotice {
	kind: 'task';
	taskId: string;
	status: TaskStatus;
	/** The status word as written, for the title attribute. */
	statusText: string;
	summary: string;
	/** A security review's notification reads as a warning. */
	security: boolean;
	durationMs: number | null;
	result: string;
	usage: string;
	worktree: string;
}

export type NoticeSegment =
	| { kind: 'text'; text: string }
	| TaskNotice
	| { kind: 'reminder'; text: string }
	| { kind: 'hook'; name: string; text: string }
	| { kind: 'agent-message'; from: string; body: string }
	| { kind: 'system-notification'; text: string }
	| { kind: 'command'; name: string; args: string; output: string; caveat: boolean };

const KNOWN_TAGS = ['task-notification', 'system-reminder', 'agent-message', 'local-command-caveat', 'command-name', 'command-message', 'command-args', 'local-command-stdout', 'local-command-stderr'] as const;
type KnownTag = (typeof KNOWN_TAGS)[number];

const OPEN_RE = new RegExp(`<(${KNOWN_TAGS.join('|')})((?:\\s[^<>]{0,300})?)>`, 'g');
const SYSTEM_NOTIFICATION_RE = /^\[SYSTEM NOTIFICATION[^\]\n]*\]/;
const HOOK_LINE_RE = /^([A-Za-z]+) hook (?:success|succeeded|error|failed|blocking error|additional context)\b[^\n]*/;
const HARNESS_LINE_RE = /^(?:\[dashboard sync|AUTOPILOT IS ON|AUTOPILOT IS OFF)/;
const ANSI_RE = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;

/** The inner text of `<tag>...</tag>`, or of an unclosed `<tag>` to the end; null when the tag is absent. */
function inner(body: string, tag: string): string | null {
	const open = body.indexOf(`<${tag}>`);
	if (open < 0) return null;
	const start = open + tag.length + 2;
	const close = body.indexOf(`</${tag}>`, start);
	return (close < 0 ? body.slice(start) : body.slice(start, close)).trim();
}

function statusOf(word: string): TaskStatus {
	const normal = word.trim().toLowerCase();
	if (['completed', 'complete', 'done', 'success', 'succeeded'].includes(normal)) return 'completed';
	if (['failed', 'failure', 'error', 'errored', 'killed', 'cancelled', 'canceled', 'stopped'].includes(normal)) return 'failed';
	if (['running', 'started', 'in_progress', 'in-progress', 'pending'].includes(normal)) return 'running';
	return 'other';
}

function durationOf(usage: string): number | null {
	const match = /duration_ms\D{0,3}(\d{1,12})/.exec(usage);
	return match?.[1] ? Number(match[1]) : null;
}

function taskOf(body: string): TaskNotice {
	const summary = inner(body, 'summary') ?? '';
	const statusText = inner(body, 'status') ?? '';
	const usage = inner(body, 'usage') ?? '';
	return {
		kind: 'task',
		taskId: inner(body, 'task-id') ?? '',
		status: statusOf(statusText),
		statusText,
		summary,
		security: /security/i.test(summary),
		durationMs: durationOf(usage),
		result: inner(body, 'result') ?? '',
		usage,
		worktree: inner(body, 'worktree') ?? '',
	};
}

/** The body of the wrapper that opens just before `from`: the text to its matching close, counting same-named nesting, and where to resume. */
function wrapperBody(text: string, tag: string, from: number): { body: string; end: number } {
	const open = `<${tag}`;
	const close = `</${tag}>`;
	let depth = 1;
	let at = from;
	while (depth > 0) {
		const nextClose = text.indexOf(close, at);
		if (nextClose < 0) return { body: text.slice(from), end: text.length };
		const nextOpen = text.indexOf(open, at);
		if (nextOpen >= 0 && nextOpen < nextClose && /[\s>]/.test(text.charAt(nextOpen + open.length))) {
			depth += 1;
			at = nextOpen + open.length;
		} else {
			depth -= 1;
			at = nextClose + close.length;
			if (depth === 0) return { body: text.slice(from, nextClose), end: at };
		}
	}
	return { body: text.slice(from), end: text.length };
}

const EMPTY_COMMAND = { kind: 'command', name: '', args: '', output: '', caveat: false } as const;

function segmentOf(tag: KnownTag, attributes: string, body: string): NoticeSegment {
	switch (tag) {
		case 'task-notification':
			return taskOf(body);
		case 'system-reminder':
			return { kind: 'reminder', text: body.trim() };
		case 'agent-message':
			return { kind: 'agent-message', from: /\bfrom="([^"]{0,200})"/.exec(attributes)?.[1] ?? '', body: body.trim() };
		case 'local-command-caveat':
			return { ...EMPTY_COMMAND, caveat: true };
		case 'command-name':
			return { ...EMPTY_COMMAND, name: body.trim() };
		case 'command-message':
			return { ...EMPTY_COMMAND };
		case 'command-args':
			return { ...EMPTY_COMMAND, args: body.trim() };
		case 'local-command-stdout':
		case 'local-command-stderr':
			return { ...EMPTY_COMMAND, output: body.replace(ANSI_RE, '').trim() };
	}
}

/** Plain-text harness lines (hook output, a dashboard sync, a system notification) inside a text: one starts at its line and runs to the end of the text. */
function splitPlainNotice(text: string): NoticeSegment[] {
	const lines = text.split('\n');
	for (let index = 0; index < lines.length; index += 1) {
		const line = lines[index] ?? '';
		const hook = HOOK_LINE_RE.exec(line);
		const kind = hook ? 'hook' : SYSTEM_NOTIFICATION_RE.test(line) ? 'system' : HARNESS_LINE_RE.test(line) ? 'harness' : null;
		if (!kind) continue;
		const before = lines.slice(0, index).join('\n');
		const rest = lines.slice(index).join('\n');
		const out: NoticeSegment[] = [];
		if (before.trim()) out.push({ kind: 'text', text: before });
		if (kind === 'hook') out.push({ kind: 'hook', name: hook?.[1] ?? '', text: rest.trim() });
		else if (kind === 'system') out.push({ kind: 'system-notification', text: rest.replace(SYSTEM_NOTIFICATION_RE, '').trim() });
		else out.push({ kind: 'hook', name: line.startsWith('AUTOPILOT') ? 'Autopilot' : 'Dashboard sync', text: rest.trim() });
		return out;
	}
	return text.trim() ? [{ kind: 'text', text }] : [];
}

/** Command pieces that follow each other (caveat, name, message, args, output) are one command. */
function mergeCommands(segments: NoticeSegment[]): NoticeSegment[] {
	const out: NoticeSegment[] = [];
	for (const segment of segments) {
		const last = out.at(-1);
		if (segment.kind === 'command' && last?.kind === 'command' && !(last.name && segment.name) && !(last.output && segment.output)) {
			out[out.length - 1] = { kind: 'command', name: last.name || segment.name, args: last.args || segment.args, output: last.output || segment.output, caveat: last.caveat && segment.caveat };
		} else if (segment.kind === 'text' && !segment.text.trim()) continue;
		else out.push(segment);
	}
	return out;
}

/** `input` cut into its text and its harness blocks, in order. A text with no wrapper is one text segment. */
export function parseNotices(input: string): NoticeSegment[] {
	const text = input.slice(0, NOTICE_MAX_INPUT);
	const raw: NoticeSegment[] = [];
	let cursor = 0;
	let wrappers = 0;
	while (wrappers < NOTICE_MAX_SEGMENTS) {
		OPEN_RE.lastIndex = cursor;
		const match = OPEN_RE.exec(text);
		if (!match) break;
		const tag = match[1] as KnownTag;
		const before = text.slice(cursor, match.index);
		if (before) raw.push(...splitPlainNotice(before));
		const { body, end } = wrapperBody(text, tag, match.index + match[0].length);
		raw.push(segmentOf(tag, match[2] ?? '', body));
		wrappers += 1;
		cursor = end;
	}
	const rest = text.slice(cursor) + input.slice(NOTICE_MAX_INPUT);
	if (rest) raw.push(...(wrappers < NOTICE_MAX_SEGMENTS ? splitPlainNotice(rest) : [{ kind: 'text' as const, text: rest }]));
	return mergeCommands(raw);
}

/** Whether the text may hold more than the user's own words: the cheap check before the parse. */
export const mayHoldNotice = (text: string): boolean => text.includes('<') || text.includes('[SYSTEM NOTIFICATION') || text.includes(' hook ') || /(?:^|\n)(?:\[dashboard sync|AUTOPILOT IS)/.test(text);

/** A task's duration as a short label: "850 ms", "12 s", "4m 05s". */
export function durationLabel(ms: number): string {
	if (ms < 1000) return `${ms} ms`;
	const seconds = ms / 1000;
	if (seconds < 60) return `${seconds < 10 ? seconds.toFixed(1) : Math.round(seconds)} s`;
	const minutes = Math.floor(seconds / 60);
	return `${minutes}m ${String(Math.round(seconds % 60)).padStart(2, '0')}s`;
}

/** The id as a short label (the first 8 characters). */
export const shortId = (id: string): string => (id.length > 8 ? id.slice(0, 8) : id);
