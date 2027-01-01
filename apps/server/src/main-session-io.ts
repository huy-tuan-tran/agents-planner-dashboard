// Talking to a plan's main session through a terminal transport (packages/core/src/integrations/transports.ts), and checking that
// it listened. Nothing here takes a command from a request.
import { createHash } from 'node:crypto';
import { inputText, screenState, unrenderedDraft } from '@agent-planner/core/domain/screen-state.ts';
import { sleepAsync as sleep } from '@agent-planner/core/storage/fs-safe.ts';
import { promptArrival, transcriptSize } from './transcript.ts';
import type { TerminalTarget, TerminalTransport } from '@agent-planner/core/types/sessions.ts';
import type { DeliveryState, SendOutcome } from './types.ts';

// How long a sent prompt is waited for before the one bare Enter, and how often the transcript is looked at in that time. The window stays
// long because an Enter fired early can answer a permission prompt; only the look is frequent, so a prompt taken at once is confirmed at once.
export const CONFIRM_WINDOW_MS = 6000;
export const CONFIRM_POLL_MS = 100;

const CONTROL_RE = /[\u0000-\u0008\u000b-\u001f\u007f]/g;

/** A main session's footer holds a status line, the permission mode and a list of background agents. */
export const MAX_FOOTER_LINES = 12;
export const QUESTION_OPEN = 'the terminal shows a question or a permission prompt: answer it there';
export const NO_PROMPT = 'the terminal does not show an input prompt';
export const UNSENT_TEXT = 'there is unsent text in the input box of the terminal: send or clear it';

/**
 * Why a notice may not be typed into this screen, or null. Its Enter would answer an open question, or submit the unsent text together with the
 * notice, and a screen that shows something else may be a menu. A working session queues it. With no screen at all it is sent: the transcript then
 * says whether it arrived. Raw output in place of a screen is refused too; only its dialog at the bottom and Orca's draft say why.
 */
export function noticeBlocker(lines: readonly string[] | null): string | null {
	const draft = unrenderedDraft(lines);
	if (draft !== null) {
		if (screenState(lines) === 'dialog') return QUESTION_OPEN;
		return draft.trim() ? UNSENT_TEXT : NO_PROMPT;
	}
	if (!lines?.some((line) => line.trim())) return null;
	const state = screenState(lines, { maxFooterLines: MAX_FOOTER_LINES });
	if (state === 'dialog') return QUESTION_OPEN;
	if (inputText(lines)) return UNSENT_TEXT;
	return state === 'unreadable' ? NO_PROMPT : null;
}

/** noticeBlocker for what the user types or clicks to send: raw output with no question and no draft says nothing against it, so it goes. */
export function userBlocker(lines: readonly string[] | null): string | null {
	const blocked = noticeBlocker(lines);
	return blocked === NO_PROMPT && unrenderedDraft(lines) !== null ? null : blocked;
}

const SCREEN_LINES = 60;
const PASTE_PLACEHOLDER_RE = /^\[Pasted text #\d+(?: \+(\d+) lines?)?\]$/;
// A shorter piece of the sent text in the box could as well be the user's own.
const OWN_PIECE_MIN = 40;
// Claude Code folds a paste into a placeholder only past about this size: a shorter send was never folded, so a placeholder is the user's paste.
const FOLDED_CHARACTERS = 800;
const FOLDED_LINES = 4;

/**
 * Why the second Enter may not be pressed: as noticeBlocker, but the screen must be readable, and a box that holds only what was just typed is not
 * the user's unsent text.
 */
function retryBlocker(lines: readonly string[] | null, text: string): string | null {
	const blocked = noticeBlocker(lines);
	if (screenState(lines, { maxFooterLines: MAX_FOOTER_LINES }) === 'unreadable') return blocked ?? NO_PROMPT;
	if (blocked !== UNSENT_TEXT) return blocked;
	const shown = inputText(lines) ?? '';
	const bare = (value: string): string => value.replace(/\s+/g, '');
	const folded = text.length > FOLDED_CHARACTERS || text.split('\n').length >= FOLDED_LINES;
	const placeholder = PASTE_PLACEHOLDER_RE.exec(shown);
	// The placeholder counts the line breaks it folded: another count is another text.
	const ours = folded && placeholder !== null && Number(placeholder[1] ?? 0) === text.split('\n').length - 1;
	const own = ours || bare(text) === bare(shown) || (bare(shown).length >= OWN_PIECE_MIN && bare(text).includes(bare(shown)));
	return own ? null : blocked;
}

// What the terminal screen says about why a prompt did not land. Only a hint, shown next to the lines.
export function classifyScreen(lines: readonly string[], needle: string): Extract<DeliveryState, 'waiting-on-prompt' | 'stuck-in-input' | 'unknown'> {
	const tail = lines.filter((line) => line.trim()).slice(-8);
	const joined = tail.join('\n');
	if (/Do you want|Allow (this|once|always)|\(y\/n\)|❯\s*1\.|Press Enter to/i.test(joined)) return 'waiting-on-prompt';
	if (needle && tail.some((line) => line.includes(needle)) && !/esc to interrupt|Thinking|Running/i.test(joined)) return 'stuck-in-input';
	return 'unknown';
}

// Looks at the screen first (`blocker`: noticeBlocker, or userBlocker for the user's own send), then types `text` + Enter into the terminal and proves it was submitted: a user prompt containing
// `needle` shows up in the session transcript only after Enter. No transcript line after `confirmMs`:
// one bare Enter (only on a screen that can be read and shows no prompt or other text), then another wait; still nothing: read the screen to say why.
// A `menu` command (one that opens a menu in the terminal) gets no bare Enter: an open menu would take it as picking its highlighted option. It
// is confirmed from the transcript when its command record shows, else reported as `menu-open` with the screen, to be finished in the terminal.
// -> { state: 'submitted'|'queued'|'stuck-in-input'|'waiting-on-prompt'|'unknown'|'failed', verifiedBy, enterRepeated, screenTail }
export async function sendAndConfirm({ transport, target, text, needle, transcriptFile, confirmMs = CONFIRM_WINDOW_MS, pollMs = CONFIRM_POLL_MS, menu = false, beforeSend, blocker = noticeBlocker }: { transport: TerminalTransport; target: TerminalTarget; text: string; needle: string; transcriptFile: string | null; confirmMs?: number; pollMs?: number; menu?: boolean; beforeSend?: () => void; blocker?: typeof noticeBlocker }): Promise<SendOutcome> {
	const blocked = blocker(await transport.screen(target, SCREEN_LINES));
	if (blocked) return { state: 'failed', verifiedBy: null, enterRepeated: false, blocked };
	beforeSend?.();
	const offset = transcriptFile ? transcriptSize(transcriptFile) : 0;
	const sent = await transport.send(target, text);
	if (!sent.ok) return { state: 'failed', verifiedBy: null, enterRepeated: false };

	// A busy session queues the prompt and writes a queue entry at once: that is confirmation (queued), with no second Enter.
	const arrival = async (): Promise<'submitted' | 'queued' | null> => {
		if (!transcriptFile) return null;
		for (let waited = 0; waited < confirmMs; waited += pollMs) {
			const found = promptArrival(transcriptFile, needle, offset);
			if (found) return found;
			await sleep(pollMs);
		}
		return promptArrival(transcriptFile, needle, offset);
	};

	const first = await arrival();
	if (first) return { state: first, verifiedBy: 'transcript', enterRepeated: false };
	if (menu) {
		const lines = await transport.screen(target);
		return { state: 'menu-open', verifiedBy: lines ? 'terminal' : null, enterRepeated: false, ...(lines ? { screenTail: lines.filter((line) => line.trim()).slice(-15) } : {}) };
	}
	const enterRepeated = !retryBlocker(await transport.screen(target, SCREEN_LINES), text) && (await transport.enter(target)).ok;
	const second = enterRepeated ? await arrival() : null;
	if (second) return { state: second, verifiedBy: 'transcript', enterRepeated };

	const lines = await transport.screen(target);
	if (!lines) return { state: 'unknown', verifiedBy: null, enterRepeated };
	return { state: classifyScreen(lines, needle), verifiedBy: 'terminal', enterRepeated, screenTail: lines.filter((line) => line.trim()).slice(-15) };
}

// One line, no control characters, bounded: what the chat box may type.
export function cleanChatText(text: unknown, max = 4000): string {
	if (typeof text !== 'string') return '';
	return text.replace(/[\r\n\t]+/g, ' ').replace(CONTROL_RE, '').replace(/\s+/g, ' ').trim().slice(0, max);
}

const CHAT_MESSAGE_MAX_LINES = 200;

// What the chat box types into a terminal: the lines kept (CRLF to LF, a tab to a space, control characters dropped, trailing spaces of a line cut, at most
// one blank line in a row, at most 200 lines), then no trailing backslash or space at the very end. Claude Code reads a backslash right before Enter as
// "new line in the input box", so "update status\" would sit unsubmitted and the next message would be typed after it. Done here, before the text is
// recorded and typed, so the recorded words, the needle and what the terminal gets are the same text.
export function cleanChatMessage(text: unknown, max = 4000): string {
	if (typeof text !== 'string') return '';
	const lines = text.replace(/\r\n?/g, '\n').replace(/\t/g, ' ').replace(CONTROL_RE, '').split('\n').map((line) => line.trimEnd());
	return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim().split('\n').slice(0, CHAT_MESSAGE_MAX_LINES).join('\n').slice(0, max).replace(/[\s\\]+$/, '');
}

// What to look for in the transcript for a sent message: its first line (at most 200 characters). A transcript line holds the newlines of a prompt
// escaped, so a needle spanning lines would never match it.
export function messageNeedle(text: string): string {
	return (text.split('\n').find((line) => line.trim()) ?? '').slice(0, 200);
}

// A status or timer line ticks while the terminal waits for nothing the user does: Claude Code's "(12s · esc to interrupt)" above the input box.
// Counting it would make every key against a screen with a running timer a 409, so it is left out of the id; a menu line that changes still changes the id.
const TICKING_LINE_RE = /\besc to interrupt\b|\(\s*\d+\s*[smh]\b/i;

/** The id of a terminal screen as the page showed it: a hash of its lines but the ticking status lines. A key is pressed only against the screen it names. */
export function screenId(lines: readonly string[]): string {
	return createHash('sha256').update(JSON.stringify(lines.filter((line) => !TICKING_LINE_RE.test(line)))).digest('hex').slice(0, 16);
}
