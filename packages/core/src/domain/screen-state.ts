// What a terminal screen says before anything is typed into a Claude Code session (specs/core/terminal-and-chat.md, "Handoff"): idle at its input
// prompt, showing a dialog, running a turn, or nothing known. Anything not recognised as idle counts as not idle, so no character and no Enter can
// answer a permission prompt, a choice menu or any other dialog. Pure: the caller reads the screen.

import type { ScreenLines } from '../types/sessions.ts';

/** What a pane shows: its idle input prompt, a dialog, a turn running, or nothing known. */
export type ScreenState = 'idle' | 'dialog' | 'busy' | 'unreadable';

// A dialog: a numbered choice with the ❯ cursor, a permission question, a y/n, or a menu's key help (the folder trust dialog has no number).
const DIALOG_RE = /❯\s*\d+\.|Do you want|Allow (this|once|always)|\(y\/n\)|Press Enter to|Enter to (confirm|select|continue)|Esc to (cancel|exit|go back)|don't ask again/i;
// A running turn: Claude Code's footer under the input box says so.
const BUSY_RE = /esc to interrupt/i;
// The line of a running turn above the input box: a spinner mark, a word and an ellipsis, or its own "esc to interrupt".
const SPINNER_RE = /^\s*[✶✳✢✻✽✺·*+]\s+\S.*(?:…|esc to interrupt)/i;
// Claude Code's input box: a rule (a named session's name is drawn near its right end), the input line ("❯ " in 2.x, "│ > " in a box before), its
// continuation lines, a rule, then the footer.
const TOP_RULE_RE = /^\s*(?:─{5,}(?: \S.* ─+)?|╭─{3,}╮)\s*$/;
const BOTTOM_RULE_RE = /^\s*(?:─{5,}|╰─{3,}╯)\s*$/;
const INPUT_LINE_RE = /^\s*(?:│\s*)?[❯>](?:\s|$)/;
const MENU_OPTION_RE = /^\s*[❯>]\s*\d+\./;
// The hints Claude Code shows in an empty input box: in a new conversation, and while a typed message waits in a busy session's queue.
const PLACEHOLDER_RE = /^(?:Try ".*"|Press up to edit queued messages)$/;
const MAX_FOOTER_LINES = 4;
const DIALOG_LINES = 12;
const SPINNER_LINES = 4;

/** The unsent text beside raw output given in place of a screen (ScreenLines in types/sessions.ts); null for a rendered screen. */
export const unrenderedDraft = (lines: readonly string[] | null): string | null => (lines as ScreenLines | null)?.unrendered?.draft ?? null;

interface InputBox {
	shown: string[];
	input: number;
	bottom: number;
}

const shownLines = (lines: readonly string[]): string[] => lines.map((line) => line.trimEnd()).filter((line) => line.trim() !== '');

/** The prompt line of the input box: the last one right under a rule, blank lines not counted; -1 for none. */
const inputLineOf = (lines: readonly string[]): number =>
	lines.findLastIndex((line, index) => INPUT_LINE_RE.test(line) && !MENU_OPTION_RE.test(line) && TOP_RULE_RE.test(lines.slice(0, index).findLast((before) => before.trim() !== '') ?? ''));

function inputBoxOf(shown: string[]): InputBox | null {
	const input = inputLineOf(shown);
	if (input === -1) return null;
	const bottom = shown.findIndex((line, index) => index > input && BOTTOM_RULE_RE.test(line));
	return { shown, input, bottom };
}

/** The session name Claude Code draws in the rule above its input box (`--name`), or null. Text elsewhere on the screen never counts. */
export function inputBoxName(lines: readonly string[] | null): string | null {
	if (!lines) return null;
	const at = inputLineOf([...lines]);
	const rule = at === -1 ? '' : (lines.slice(0, at).findLast((line) => line.trim() !== '') ?? '');
	return / (\S.*?) ─+\s*$/.exec(rule)?.[1] ?? null;
}

/**
 * The pane's state, read from what sits below the input box: the dialog and busy patterns never read the input line, its continuation
 * or the conversation above it, so text there cannot wedge a queue. With no input box, a dialog on the bottom lines is a dialog and anything
 * else is unreadable. `maxFooterLines` bounds what may sit under the box (a status line, a list of background agents).
 */
export function screenState(lines: readonly string[] | null, { maxFooterLines = MAX_FOOTER_LINES }: { maxFooterLines?: number } = {}): ScreenState {
	if (!lines) return 'unreadable';
	const shown = shownLines(lines);
	if (!shown.length) return 'unreadable';
	const dialogAtBottom = (): ScreenState => (shown.slice(-DIALOG_LINES).some((line) => DIALOG_RE.test(line)) ? 'dialog' : 'unreadable');
	if (unrenderedDraft(lines) !== null) return dialogAtBottom();
	const box = inputBoxOf(shown);
	if (!box) return dialogAtBottom();
	if (box.bottom === -1) return 'unreadable';
	const footer = shown.slice(box.bottom + 1);
	if (footer.length > maxFooterLines) return 'unreadable';
	if (footer.some((line) => DIALOG_RE.test(line))) return 'dialog';
	if (footer.some((line) => BUSY_RE.test(line))) return 'busy';
	return 'idle';
}

const PROMPT_MARK_RE = /^\s*(?:│\s*)?[❯>]/;
const promptText = (line: string): string => line.replace(/\s*│\s*$/, '').replace(PROMPT_MARK_RE, '').trim();

/**
 * The screen with `draft`, the unsent text a terminal reports beside it (Orca), put back on the empty prompt line. Without this a box that holds
 * text reads as empty, and whatever is typed next is joined to it.
 */
export function withDraft(lines: readonly string[], draft: string): string[] {
	const [first = '', ...rest] = draft.trim().split('\n');
	const at = inputLineOf(lines);
	const prompt = lines[at];
	if (!first || prompt === undefined) return [...lines];
	const shown = promptText(prompt);
	if (shown && !PLACEHOLDER_RE.test(shown)) return [...lines];
	return [...lines.slice(0, at), `${PROMPT_MARK_RE.exec(prompt)?.[0] ?? '❯'} ${first}`, ...rest.map((line) => `  ${line}`), ...lines.slice(at + 1)];
}

/** What the input box holds, its lines joined and its hint counted as nothing; null with no whole input box. */
export function inputText(lines: readonly string[] | null): string | null {
	const box = lines && unrenderedDraft(lines) === null ? inputBoxOf(shownLines(lines)) : null;
	if (!box || box.bottom === -1) return null;
	const text = box.shown
		.slice(box.input, box.bottom)
		.map((line, index) => (index === 0 ? promptText(line) : line.replace(/\s*│\s*$/, '').replace(/^\s*│?/, '').trim()))
		.filter(Boolean)
		.join(' ');
	return PLACEHOLDER_RE.test(text) ? '' : text;
}

/** Whether the lines just above the input box show a turn running (some versions say it there, not in the footer). */
export function turnAboveInput(lines: readonly string[] | null): boolean {
	const box = lines && unrenderedDraft(lines) === null ? inputBoxOf(shownLines(lines)) : null;
	return box !== null && box.shown.slice(Math.max(0, box.input - 1 - SPINNER_LINES), box.input - 1).some((line) => SPINNER_RE.test(line));
}
