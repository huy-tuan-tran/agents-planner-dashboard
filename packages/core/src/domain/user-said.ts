// Did the user type these words? A pure check over records in the shape of a Claude Code transcript's (parsed JSONL lines); its one caller,
// user-words.ts, hands it a recorded message of the ledger in that shape.
// A session cannot approve its own proposal by claiming "the user said so", and only text the record marks as typed by the human counts. The rules, from the real transcript format (checked against Claude Code 2.1.x transcripts):
//
// Typed, counts (all must hold):
//   - a `user` record with origin.kind "human" and promptSource "typed" (a prompt at the start of a turn), "queued" (typed while the
//     assistant was working) or "suggestion_accepted" (a prompt suggestion the user chose to send: the user's decision of 2026-11-30, since
//     sending it is their choice even though the model wrote the text), not isMeta, not isCompactSummary, not isSidechain;
//   - an `attachment` record whose attachment is a `queued_command` with commandMode "prompt", origin.kind "human" and humanTurn true, no
//     isMeta and no reminderId (the other form a mid-turn typed message takes).
// Everything else does not count, and no field marks it "untyped": the rule is positive proof of origin.kind "human", so an unknown record
// shape fails closed. That covers tool results (a `user` record with no origin), hook output and system reminders, task notifications
// (origin.kind "task-notification"), another session's or a subagent's message (origin.kind "peer", isMeta), compact summaries,
// slash command output (`<local-command-*>`, `<command-name>`) and prompts the SDK sent (promptSource "sdk": the dashboard chat engine's send
// route is reachable by any local process, so it is not proof).
// A typed prompt can also carry injected blocks inside its own string (a pasted attachment is wrapped as <pasted_content id="x"> ...
// </pasted_content id="x">); those are cut out and only the text around them is kept. A prompt with any other injected tag, or with one that is
// nested, stray or unmatched, is dropped whole.

import { isRecord } from '../storage/json-fields.ts';
import { escapeRegExp } from './regexp.ts';

export interface UserPrompt {
	text: string;
	at: string;
}

export type UserSaidResult = { ok: true; at: string; prompt: string } | { ok: false; reason: string };

/**
 * How a question or review card the user answered in chat ends (`pending.ts answered <id> --user-msg`, which checked their words with
 * userSaid first): archived with this outcome and their words as the reason. It is not the user's answer on the page, so it raises no cap and
 * unlocks no verify task.
 */
export const ANSWERED_IN_CHAT_OUTCOME = 'answered-in-chat';

export const MIN_WORDS = 3;
export const MIN_CHARACTERS = 12;
const MAX_WORDS_CHARACTERS = 2000;
// A typed prompt longer than this is not scanned: it is a paste, and the scan must stay cheap on hostile input.
const MAX_PROMPT_CHARACTERS = 200_000;

// The one block that is cut out and read around: its content cannot know the random id that closes it.
const PASTE_TAG = 'pasted_content';
// Every other block holds text an agent, a task, a hook or a command wrote. That text could close its own tag, add words and open the tag again, so a
// prompt with one of these is dropped whole.
const DROP_TAGS = new Set([
	'system-reminder',
	'task-notification',
	'agent-message',
	'teammate-message',
	'cross-session-message',
	'local-command-stdout',
	'local-command-stderr',
	'local-command-caveat',
	'command-name',
	'command-message',
	'command-args',
	'user-prompt-submit-hook',
	'tool_result',
	'function_results',
	'tool-use-error',
	'hook-output',
]);
const INJECTED_TAGS = new Set([PASTE_TAG, ...DROP_TAGS]);

const isHuman = (origin: unknown): boolean => isRecord(origin) && origin.kind === 'human';

// A typed prompt is a string; one with a pasted image is an array of blocks, of which only the text blocks are words.
function contentText(content: unknown): string | null {
	if (typeof content === 'string') return content;
	if (!Array.isArray(content)) return null;
	const parts: string[] = [];
	for (const block of content) if (isRecord(block) && block.type === 'text' && typeof block.text === 'string') parts.push(block.text);
	return parts.length ? parts.join('\n') : null;
}

const HUMAN_PROMPT_SOURCES = new Set(['typed', 'queued', 'suggestion_accepted']);

/** The text of a record the human sent, or null when the record is anything else. */
function typedText(record: Record<string, unknown>): string | null {
	if (record.type === 'user') {
		if (record.isMeta === true || record.isCompactSummary === true || record.isSidechain === true) return null;
		if (!isHuman(record.origin)) return null;
		if (!HUMAN_PROMPT_SOURCES.has(String(record.promptSource))) return null;
		return isRecord(record.message) ? contentText(record.message.content) : null;
	}
	if (record.type === 'attachment') {
		const attachment = record.attachment;
		if (!isRecord(attachment) || attachment.type !== 'queued_command') return null;
		if (attachment.commandMode !== 'prompt' || !isHuman(attachment.origin) || attachment.humanTurn !== true) return null;
		if (attachment.isMeta === true || attachment.reminderId != null) return null;
		return contentText(attachment.prompt);
	}
	return null;
}

function recordTime(record: Record<string, unknown>): string | null {
	const attachment = isRecord(record.attachment) ? record.attachment : {};
	for (const candidate of [record.timestamp, attachment.timestamp]) {
		if (typeof candidate === 'string' && Number.isFinite(Date.parse(candidate))) return candidate;
	}
	return null;
}

// The text of any record that put a prompt in the conversation, whoever wrote it.
function promptText(record: Record<string, unknown>): string | null {
	if (record.type === 'user') return isRecord(record.message) ? contentText(record.message.content) : null;
	if (record.type !== 'attachment' || !isRecord(record.attachment) || record.attachment.type !== 'queued_command') return null;
	return contentText(record.attachment.prompt);
}

// How far a prompt's record may sit from the hook that saw it: a message queued in a busy session is written when its turn takes it.
export const SAME_PROMPT_MS = 5 * 60 * 1000;

/**
 * True when the transcript shows that a person typed the prompt `text`, seen at `at`. Of the records that hold the text around then, the nearest
 * one decides, so a prompt the model scheduled cannot borrow the record of the same words typed earlier. No record at all is no proof.
 * `maxText` is the length the recorded text was cut to.
 */
export function typedByPerson(records: unknown[], text: string, at: number, maxText: number): boolean {
	const key = (raw: string): string => normalizeWords((stripInjectedBlocks(raw) ?? raw).trim().slice(0, maxText));
	const wanted = key(text);
	let nearest: { away: number; human: boolean } | null = null;
	for (const record of records) {
		if (!isRecord(record)) continue;
		const raw = promptText(record);
		const written = recordTime(record);
		if (raw === null || written === null) continue;
		const away = Math.abs(Date.parse(written) - at);
		if (away > SAME_PROMPT_MS || (nearest && away >= nearest.away) || key(raw) !== wanted) continue;
		nearest = { away, human: typedText(record) !== null };
	}
	return nearest?.human === true;
}

/**
 * Cuts the pastes out of a string, keeping the text around them, or returns null when the string cannot be trusted: any tag of
 * DROP_TAGS, a paste with no id, a nested injected tag, a closing tag with no opening, a closing tag whose id differs from its opening's, or a block that never closes.
 * A paste is wrapped as <pasted_content id="x"> ... </pasted_content id="x"> (the same id on both tags; no structural field such as a
 * pastedContents list exists in the real records), so a closing tag is matched to its opening by name and id, never by the first closing tag
 * seen. Linear scan.
 */
export function stripInjectedBlocks(text: string): string | null {
	const tag = /<(\/?)([a-zA-Z][\w-]*)([^<>]*)>/g;
	let kept = '';
	let cursor = 0;
	let open: { name: string; id: string } | null = null;
	for (let match = tag.exec(text); match; match = tag.exec(text)) {
		const name = match[2]!.toLowerCase();
		if (DROP_TAGS.has(name)) return null;
		if (name !== PASTE_TAG) continue;
		const id = /\bid\s*=\s*["']?([\w-]+)/i.exec(match[3]!)?.[1];
		if (!id) return null;
		if (match[1] === '') {
			if (open) return null;
			kept += text.slice(cursor, match.index) + ' ';
			open = { name, id };
		} else {
			if (!open || open.name !== name || open.id !== id) return null;
			open = null;
			cursor = match.index + match[0].length;
		}
	}
	return open ? null : kept + text.slice(cursor);
}

/**
 * Only text the user typed, in transcript order. A prompt with a nested, stray or unmatched injected tag is dropped whole. Records with no
 * valid timestamp are skipped. Not a record, or a record of another shape, is skipped without error, so a transcript with garbage lines
 * still yields its typed prompts.
 */
export function userPrompts(records: unknown[]): UserPrompt[] {
	const prompts: UserPrompt[] = [];
	for (const { raw, at } of typedPrompts(records)) {
		const stripped = stripInjectedBlocks(raw);
		const text = stripped === null ? '' : stripped.trim();
		if (text) prompts.push({ text, at });
	}
	return prompts;
}

// The typed records' own text, untouched, in transcript order.
function typedPrompts(records: unknown[]): { raw: string; at: string }[] {
	const prompts: { raw: string; at: string }[] = [];
	for (const record of records) {
		if (!isRecord(record)) continue;
		const raw = typedText(record);
		const at = recordTime(record);
		if (raw === null || at === null || raw.length > MAX_PROMPT_CHARACTERS) continue;
		prompts.push({ raw, at });
	}
	return prompts;
}

/** True when the text holds any tag of INJECTED_TAGS, opening or closing, matched or not. */
export function hasInjectedTag(text: string): boolean {
	const tag = /<\/?([a-zA-Z][\w-]*)[^<>]*>/g;
	for (let match = tag.exec(text); match; match = tag.exec(text)) if (INJECTED_TAGS.has(match[1]!.toLowerCase())) return true;
	return false;
}

/**
 * Case-folded, whitespace collapsed, compatibility characters folded (NFKC: full-width letters and ligatures become plain ones), and every
 * invisible format character removed (zero-width spaces and joiners, bidi marks), so words cannot be hidden or forged with them. Letters of
 * another script that only look alike (a Cyrillic "a") are NOT folded: they differ from the typed text, so the match fails closed.
 */
export function normalizeWords(text: string): string {
	return text
		.normalize('NFKC')
		.replace(/\p{Cf}/gu, '')
		.toLowerCase()
		.replace(/\s+/gu, ' ')
		.trim();
}

const SURROUNDING_PUNCTUATION = /^[\p{P}\p{S}\s]+|[\p{P}\p{S}\s]+$/gu;

// Words and numbers, keeping an apostrophe inside a word ("don't") so a contraction stays one token.
const tokenize = (normalized: string): string[] => normalized.replace(/’/gu, "'").match(/[\p{L}\p{N}]+(?:'[\p{L}\p{N}]+)*/gu) ?? [];

// Contractions without their apostrophe ("dont") are listed; any token ending in n't is a negation too.
const NEGATIONS = new Set(['not', 'no', 'never', 'cannot', 'neither', 'nor', 'dont', 'doesnt', 'wont', 'shouldnt', 'cant', 'didnt', 'isnt', 'arent', 'wouldnt']);

const isNegation = (token: string): boolean => NEGATIONS.has(token) || token.endsWith("n't");

/** Start indexes of every contiguous run of `run` inside `tokens`: whole tokens, so never from the middle of a word. */
function runStarts(tokens: string[], run: string[]): number[] {
	const starts: number[] = [];
	if (!run.length) return starts;
	for (let start = 0; start + run.length <= tokens.length; start++) {
		if (run.every((token, offset) => tokens[start + offset] === token)) starts.push(start);
	}
	return starts;
}

// Any negation anywhere in the prompt: "approve it, but not now" and "don't ... approve it" are not approvals, and no distance is safe.
const hasNegation = (tokens: string[]): boolean => tokens.some(isNegation);

// An id as one hyphenated unit: "imp-3" is in "approve imp-3 please" and "imp-3.", not in "imp-30", "fooimp-3" or "imp-3-b".
const namesId = (normalizedPrompt: string, normalizedId: string): boolean => new RegExp(`(?<![a-z0-9-])${escapeRegExp(normalizedId)}(?![a-z0-9-])`).test(normalizedPrompt);

/**
 * True when `phrase` stands on a line of its own in the typed prompt (or is the whole prompt), case-insensitive with whitespace collapsed, with an
 * optional final period. A line that goes on ("...?", "please ..."), a line in a `>` quote or in quotation marks, and a line inside a code fence do
 * not count: the phrase must be said, not mentioned.
 */
export function phraseOnOwnLine(prompt: string, phrase: string): boolean {
	const wanted = normalizeWords(phrase);
	let fenced = false;
	for (const raw of prompt.split(/\r?\n/u)) {
		const line = raw.trim();
		if (line.startsWith('```') || line.startsWith('~~~')) {
			fenced = !fenced;
			continue;
		}
		if (fenced || line.startsWith('>')) continue;
		if (normalizeWords(line).replace(/\.$/u, '').trim() === wanted) return true;
	}
	return false;
}

export interface UserSaidOptions {
	/** Ids (task id, ticket id): the matching prompt must contain at least one as a whole hyphenated unit, so the words say WHICH improvement. */
	mustName?: string[];
	/** What the words answer, as the refusals name it: 'ticket' (the default) or 'card'. */
	subject?: string;
	/** A further check of the matching prompt (its raw text): null accepts it, a reason skips it (that reason is the refusal when no other prompt passes). */
	accept?: (prompt: string) => string | null;
}

/**
 * True when the words appear, as a contiguous run of whole tokens, inside ONE typed prompt written after `after`. The words are trimmed of
 * surrounding quotes and punctuation; words shorter than MIN_WORDS words or MIN_CHARACTERS characters are refused because a short phrase is
 * too easy to match by chance. A prompt that holds ANY negation token ("not", "don't", ...) or ANY injected tag (a paste, a system reminder,
 * matched or not) never counts: paste boundaries are not rebuilt for approval. With `mustName`, the prompt must also contain one of those
 * ids as a whole hyphenated unit.
 */
export function userSaid(records: unknown[], words: string, after: string, options: UserSaidOptions = {}): UserSaidResult {
	if (typeof words !== 'string') return { ok: false, reason: 'the words are not text' };
	if (words.length > MAX_WORDS_CHARACTERS) return { ok: false, reason: `the words are longer than ${MAX_WORDS_CHARACTERS} characters` };
	const afterMs = Date.parse(after);
	if (!Number.isFinite(afterMs)) return { ok: false, reason: `"after" is not an ISO time: ${String(after).slice(0, 40)}` };
	const needle = normalizeWords(words).replace(SURROUNDING_PUNCTUATION, '');
	const needleTokens = tokenize(needle);
	if (needleTokens.length < MIN_WORDS || needle.length < MIN_CHARACTERS) {
		return { ok: false, reason: `the words are too short to prove anything: quote at least ${MIN_WORDS} words and ${MIN_CHARACTERS} characters of what the user wrote` };
	}
	let names: string[] | null = null;
	if (options.mustName) {
		names = options.mustName.filter((name) => typeof name === 'string').map((name) => normalizeWords(name)).filter((name) => name.length > 0);
		if (!names.length) return { ok: false, reason: 'no id to name was given, so the words cannot be tied to one improvement' };
	}
	let sawPromptBefore = false;
	let sawNegated = false;
	let negationWords: string[] = [];
	let sawUnnamed = false;
	let sawInjected = false;
	let notAccepted: string | null = null;
	for (const prompt of typedPrompts(records)) {
		const normalized = normalizeWords(prompt.raw);
		const tokens = tokenize(normalized);
		if (!runStarts(tokens, needleTokens).length) continue;
		if (hasInjectedTag(prompt.raw)) {
			sawInjected = true;
			continue;
		}
		if (hasNegation(tokens)) {
			sawNegated = true;
			negationWords = tokens.filter(isNegation);
			continue;
		}
		if (names && !names.some((name) => namesId(normalized, name))) {
			sawUnnamed = true;
			continue;
		}
		if (Date.parse(prompt.at) <= afterMs) {
			sawPromptBefore = true;
			continue;
		}
		const refusal = options.accept?.(prompt.raw) ?? null;
		if (refusal === null) return { ok: true, at: prompt.at, prompt: prompt.raw };
		notAccepted = refusal;
	}
	let reason = "no prompt the user typed in this session contains those words (tool results, hook text, task notifications, other sessions' messages and pasted blocks do not count)";
	if (notAccepted) reason = notAccepted;
	else if (sawPromptBefore) reason = `the user typed those words, but before the ${options.subject ?? 'ticket'} was created: ask the user to say it again now`;
	else if (sawUnnamed) reason = `the user typed those words but did not name the improvement: the prompt must contain one of ${(options.mustName ?? []).join(', ')}`;
	else if (sawNegated) reason = `the prompt with those words holds a negation (${[...new Set(negationWords)].map((word) => `"${word}"`).join(', ')}), and any negation makes it no approval, even when it is about something else (for example "shouldn't be blocked"): ask the user to type the approval again in a prompt with no negation word, for example the words ${JSON.stringify(words.trim())} on their own`;
	else if (sawInjected) reason = 'the prompt with those words holds a paste or other injected block, which is never accepted as an approval: ask the user to type it plainly';
	return { ok: false, reason };
}
