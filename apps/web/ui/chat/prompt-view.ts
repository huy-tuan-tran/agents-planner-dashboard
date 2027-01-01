// The prompt cards' pure logic (PromptCard.svelte draws them): what a card says, the answers it may give, and the body it posts to
// POST /api/chat/prompt. The server checks every answer against the input it captured, so this only shapes what the user picked.
// Imports no component and no DOM.

import type { ChatPrompt, ChatPromptAnswer, ChatPromptDecision, ChatPromptQuestion, ChatPromptReply } from '../lib/types.ts';
import type { PostResult } from './chat-view.ts';
import { plural } from '@agent-planner/core/domain/plural.ts';

// Characters that change how a command reads without changing what runs: controls (but newline and tab), bidi controls, zero-width
// characters and the soft hyphen. Each shows as its code point, so what the user approves is what they see.
const INVISIBLE_RE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f­؜᠎​-‏‪-‮⁠-⁩﻿]/g;

/** The text with every invisible or direction-changing character shown as ⟨U+XXXX⟩. */
export function visibleText(text: string): string {
	return text.replace(INVISIBLE_RE, (char) => `⟨U+${(char.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0')}⟩`);
}

/** The card's heading: Claude Code's own sentence for the prompt when it gave one. It may quote the command, so it is made visible too. */
export function promptHeading(prompt: ChatPrompt): string {
	return visibleText(prompt.title ?? `Claude wants to use ${prompt.toolName}`);
}

export const SESSION_RULES_LABEL = 'Allow for this session adds:';
export const OTHER_LABEL = 'Other';
export const FEEDBACK_PLACEHOLDER = 'What should change in the plan (sent with Keep planning)';

export const EXTRA_INPUT_LABEL = 'With these input fields:';
export const TOO_LARGE_TEXT = 'This input is too large to show whole, so it can only be denied here.';

/** The buttons an approval card offers, in order: Allow for this session only when Claude Code suggested a rule with a specifier; Deny alone when the input could not be shown whole. */
export function approvalChoices(prompt: Extract<ChatPrompt, { kind: 'approval' }>): { decision: ChatPromptDecision; label: string }[] {
	const deny = { decision: 'deny' as const, label: 'Deny' };
	if (prompt.detailClipped) return [deny];
	return [{ decision: 'allow', label: 'Allow' }, ...(prompt.sessionRules.length ? [{ decision: 'allow-session' as const, label: 'Allow for this session' }] : []), deny];
}

export const PLAN_TOO_LARGE_TEXT = 'This plan is too long to show whole, so it cannot be approved here: Keep planning, or approve it in a terminal.';

/** The buttons a plan card offers: Approve only when the whole plan is on the card. */
export function planChoices(prompt: Extract<ChatPrompt, { kind: 'plan' }>): { decision: ChatPromptDecision; label: string }[] {
	const keepPlanning = { decision: 'deny' as const, label: 'Keep planning' };
	return prompt.planClipped ? [keepPlanning] : [{ decision: 'plan-approve', label: 'Approve' }, keepPlanning];
}

/** One line of a command as the card draws it: the line made visible, or a marker standing for a run of blank lines. */
export type CommandLine = { kind: 'text'; text: string } | { kind: 'blank-run'; text: string };

// A run this long of blank (or whitespace-only) lines becomes one marker: blank lines could push a line out of the scrolled box unseen.
const BLANK_RUN_MIN = 3;

/** A command's lines for the card: every non-blank line kept and made visible, each run of 3 or more blank lines one "(N blank lines)" marker. */
export function commandLines(text: string): { lines: CommandLine[]; count: number } {
	const source = text.split('\n');
	const lines: CommandLine[] = [];
	for (let at = 0; at < source.length; ) {
		let end = at;
		while (end < source.length && (source[end] ?? '').trim() === '') end += 1;
		if (end - at >= BLANK_RUN_MIN) {
			lines.push({ kind: 'blank-run', text: `(${end - at} blank lines)` });
			at = end;
			continue;
		}
		lines.push({ kind: 'text', text: visibleText(source[at] ?? '') });
		at += 1;
	}
	return { lines, count: source.length };
}

export const lineCountText = (count: number): string => plural(count, 'line');

/** What the user picked for one question: option labels and an Other text (a single-choice question uses `other` only while `useOther`). */
export interface QuestionPick {
	labels: string[];
	other: string;
	useOther: boolean;
}

export const emptyPick = (): QuestionPick => ({ labels: [], other: '', useOther: false });

/** A click on an option: a single-choice question keeps only it (and leaves Other); a multi-select one toggles it. */
export function pickOption(pick: QuestionPick, question: ChatPromptQuestion, label: string): QuestionPick {
	if (!question.multiSelect) return { ...pick, labels: [label], useOther: false };
	return { ...pick, labels: pick.labels.includes(label) ? pick.labels.filter((kept) => kept !== label) : [...pick.labels, label] };
}

/** Choosing Other on a single-choice question drops its picked option. */
export function pickOther(pick: QuestionPick, question: ChatPromptQuestion): QuestionPick {
	return question.multiSelect ? { ...pick, useOther: true } : { ...pick, labels: [], useOther: true };
}

function answerOf(question: ChatPromptQuestion, pick: QuestionPick | undefined): ChatPromptAnswer | null {
	if (!pick) return null;
	const other = question.multiSelect || pick.useOther ? pick.other.trim() : '';
	const labels = question.multiSelect || !pick.useOther ? pick.labels : [];
	if (labels.length === 0 && !other) return null;
	return { ...(labels.length && { labels }), ...(other && { other }) };
}

/** The `answers` of a question card, keyed by question text, or null while a question has no answer. */
export function questionAnswers(questions: readonly ChatPromptQuestion[], picks: Readonly<Record<string, QuestionPick>>): Record<string, ChatPromptAnswer> | null {
	const answers: Record<string, ChatPromptAnswer> = {};
	for (const question of questions) {
		const answer = answerOf(question, picks[question.question]);
		if (!answer) return null;
		answers[question.question] = answer;
	}
	return answers;
}

/** What a card says after its answer was posted: nothing when it went through (the card closes), else why not. */
export function promptAnswerText(result: PostResult<ChatPromptReply>): string {
	if (result.ok) return '';
	return result.data.error ?? `Not sent (HTTP ${result.status}).`;
}
