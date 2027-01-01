// The chat session's prompt cards, held in the host. Each `canUseTool` call the SDK makes becomes one card: approve a tool call, answer an
// AskUserQuestion, or approve a plan (ExitPlanMode). A card has a 128-bit random id that is good once, in this host run (its epoch) of this
// root plan: the first answer wins, any later or stale one is refused. A card closes when the SDK aborts its signal. There is no timeout.
//
// The answer `claude` gets is built here from the input the card captured: a request names a decision and, for a question, the options it
// picked, never an `updatedInput` or a rule. Allow for this session adds only the rules Claude Code suggested that allow one tool with a
// specifier (never a bare `Bash`), each for this session only.

import { randomBytes } from 'node:crypto';
import { objectFields } from '@agent-planner/core/storage/json-fields.ts';
import { clipText } from '../../../chat-rows.ts';
import type { ChatPrompt, ChatPromptAnswer, ChatPromptDecision, ChatPromptQuestion } from '../../../types.ts';
import type { SdkPermissionRequest, SdkPermissionResult, SdkPermissionRule } from './sdk.ts';

export const DENY_MESSAGE = 'The user denied this in the dashboard.';
export const PROMPT_ID_RE = /^[0-9a-f]{32}$/;
// What a card approves is shown whole. Only an input (or a plan) past this size is cut, and such a card can then only be denied (a plan
// card: only Keep planning). Plan files run long, so the plan's cap is generous too.
export const DETAIL_CAP = 1024 * 1024;
export const PLAN_CAP = 200_000;
export const PLAN_TOO_LARGE_ERROR = 'this plan is too long to show whole, so it cannot be approved here: Keep planning, or approve it in a terminal';
export const OTHER_CAP = 1000;
export const FEEDBACK_CAP = 4000;
const RULE_TOOL_RE = /^[A-Za-z0-9_.:-]{1,100}$/;
const RULE_CONTENT_MAX = 1000;
// C0 and C1 controls but newline and tab, and the bidi and zero-width format characters: none belongs in an answer.
const CONTROL_RE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f​-‏‪-‮⁠-⁩﻿؜᠎]/g;

/** Why an answer was refused: `settled` (answered, closed, or never this host run's card: the route answers 409) or `invalid` (400). */
export type PromptRefusal = { ok: false; code: 'settled' | 'invalid'; error: string };
export type PromptOutcome = { ok: true; decision: ChatPromptDecision; toolName: string } | PromptRefusal;

/** An answer as the server forwards it: the card, the plan and host run it is for, and what the user chose. */
export interface PromptAnswerRequest {
	promptId: string;
	plan: string;
	epoch: string;
	decision: ChatPromptDecision;
	answers?: Record<string, ChatPromptAnswer>;
	feedback?: string;
}

interface OpenPrompt {
	card: ChatPrompt;
	input: Record<string, unknown>;
	sessionRules: SdkPermissionRule[];
	settle: (result: SdkPermissionResult) => void;
}

export const SETTLED_ERROR = 'this prompt was already answered (or closed)';
const settled = (): PromptRefusal => ({ ok: false, code: 'settled', error: SETTLED_ERROR });
const invalid = (error: string): PromptRefusal => ({ ok: false, code: 'invalid', error });
const stringOrNull = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value : null);

/** Text from the user made plain: controls and invisible format characters removed, one line unless `lines`, trimmed and capped. */
export function plainText(value: string, cap: number, { lines = false } = {}): string {
	const flat = lines ? value.replace(/\r\n?/g, '\n') : value.replace(/\s+/g, ' ');
	return flat.replace(CONTROL_RE, '').trim().slice(0, cap);
}

const WILDCARD_ONLY_RE = /^[\s*:/.]*$/;

/** The rules Allow for this session may add: suggested `addRules` that allow, each rule with a specifier that names something, all moved to this session. */
export function sessionRulesFrom(suggestions: readonly unknown[] | undefined): SdkPermissionRule[] {
	const rules: SdkPermissionRule[] = [];
	for (const suggestion of suggestions ?? []) {
		const update = objectFields(suggestion);
		if (update?.type !== 'addRules' || update.behavior !== 'allow' || !Array.isArray(update.rules)) continue;
		for (const item of update.rules) {
			const rule = objectFields(item);
			const toolName = rule?.toolName;
			const ruleContent = rule?.ruleContent;
			if (typeof toolName !== 'string' || !RULE_TOOL_RE.test(toolName) || typeof ruleContent !== 'string' || !ruleContent.trim() || ruleContent.length > RULE_CONTENT_MAX) continue;
			// `Bash(*)`, `Bash(:*)` or `Read(**)` names nothing in particular: it allows the whole tool, like a rule with no specifier.
			if (WILDCARD_ONLY_RE.test(ruleContent)) continue;
			if (!rules.some((kept) => kept.toolName === toolName && kept.ruleContent === ruleContent)) rules.push({ toolName, ruleContent });
		}
	}
	return rules;
}

export const ruleText = (rule: SdkPermissionRule): string => `${rule.toolName}(${rule.ruleContent})`;

/** AskUserQuestion's questions, or null when the input is not that shape (the card is then a plain approval). */
export function questionsOf(input: Record<string, unknown>): ChatPromptQuestion[] | null {
	if (!Array.isArray(input.questions) || input.questions.length === 0) return null;
	const questions: ChatPromptQuestion[] = [];
	for (const item of input.questions) {
		const fields = objectFields(item);
		if (typeof fields?.question !== 'string' || !fields.question || !Array.isArray(fields.options)) return null;
		const options = fields.options.flatMap((option) => {
			const choice = objectFields(option);
			return typeof choice?.label === 'string' && choice.label ? [{ label: choice.label, description: typeof choice.description === 'string' ? choice.description : '' }] : [];
		});
		if (options.length === 0 || questions.some((asked) => asked.question === fields.question)) return null;
		questions.push({ question: fields.question, header: typeof fields.header === 'string' ? fields.header : '', options, multiSelect: fields.multiSelect === true });
	}
	return questions;
}

/** The card for one `canUseTool` call, and the rules Allow for this session would add. */
export function cardFor(id: string, toolName: string, input: Record<string, unknown>, request: SdkPermissionRequest, at: string): { card: ChatPrompt; sessionRules: SdkPermissionRule[] } {
	const base = { id, toolName, title: stringOrNull(request.title), displayName: stringOrNull(request.displayName), description: stringOrNull(request.description), at };
	if (toolName === 'AskUserQuestion') {
		const questions = questionsOf(input);
		if (questions) return { card: { ...base, kind: 'question', questions }, sessionRules: [] };
	}
	if (toolName === 'ExitPlanMode') {
		const plan = clipText(typeof input.plan === 'string' ? input.plan : '', PLAN_CAP);
		return { card: { ...base, kind: 'plan', plan: plan.text, planClipped: plan.clipped, planFilePath: stringOrNull(input.planFilePath) }, sessionRules: [] };
	}
	// What is approved is what runs, so every input field is on the card: a Bash command as the detail, its other fields (a sandbox switch,
	// a background run) beside it; any other tool's whole input as JSON.
	const { command, ...otherFields } = input;
	const bash = toolName === 'Bash' && typeof command === 'string';
	const detail = clipText(bash ? command : (JSON.stringify(input, null, 2) ?? ''), DETAIL_CAP);
	const extra = bash && Object.keys(otherFields).length ? clipText(JSON.stringify(otherFields, null, 2), DETAIL_CAP) : null;
	const sessionRules = sessionRulesFrom(request.suggestions);
	const card: ChatPrompt = { ...base, kind: 'approval', detail: detail.text, extraInput: extra?.text ?? null, detailClipped: detail.clipped || extra?.clipped === true, sessionRules: sessionRules.map(ruleText) };
	return { card, sessionRules };
}

/** The `answers` AskUserQuestion takes (question text -> answer, multi-select answers comma-separated), each checked against the card. */
export function questionAnswers(questions: readonly ChatPromptQuestion[], answers: Record<string, ChatPromptAnswer> | undefined): { ok: true; answers: Record<string, string> } | PromptRefusal {
	if (!answers) return invalid('answer every question');
	const known = new Set(questions.map((question) => question.question));
	const unknown = Object.keys(answers).find((key) => !known.has(key));
	if (unknown !== undefined) return invalid('an answer names a question this card does not ask');
	const built: Record<string, string> = {};
	for (const question of questions) {
		const answer = answers[question.question];
		if (!answer) return invalid(`answer every question ("${question.header || question.question}" has none)`);
		const labels = answer.labels ?? [];
		if (labels.some((label) => !question.options.some((option) => option.label === label))) return invalid('an answer picks an option the question does not offer');
		if (new Set(labels).size !== labels.length) return invalid('an answer picks one option twice');
		const other = typeof answer.other === 'string' ? plainText(answer.other, OTHER_CAP) : '';
		const parts = [...labels, ...(other ? [other] : [])];
		if (parts.length === 0) return invalid(`answer every question ("${question.header || question.question}" has none)`);
		if (!question.multiSelect && parts.length > 1) return invalid('a single-choice question takes one answer');
		built[question.question] = parts.join(', ');
	}
	return { ok: true, answers: built };
}

export const PROMPT_DECISIONS: readonly ChatPromptDecision[] = ['allow', 'allow-session', 'deny', 'answer', 'plan-approve'];
export const isPromptDecision = (value: unknown): value is ChatPromptDecision => PROMPT_DECISIONS.some((decision) => decision === value);
// A card asks at most 4 questions of at most 4 options (AskUserQuestion's limits); the shape check allows some slack and no more.
const MAX_ANSWERED_QUESTIONS = 8;
const MAX_LABELS = 8;
const MAX_KEY = 2000;

/** `answers` from a request, checked for shape only (the card checks the rest), or null when it is not that shape. */
export function parseAnswers(value: unknown): Record<string, ChatPromptAnswer> | null {
	const fields = objectFields(value);
	if (!fields || Array.isArray(value)) return null;
	const entries = Object.entries(fields);
	if (entries.length > MAX_ANSWERED_QUESTIONS) return null;
	const answers: Record<string, ChatPromptAnswer> = {};
	for (const [question, raw] of entries) {
		const answer = objectFields(raw);
		if (!answer || question.length > MAX_KEY) return null;
		const { labels, other } = answer;
		if (labels !== undefined && !(Array.isArray(labels) && labels.length <= MAX_LABELS && labels.every((label) => typeof label === 'string' && label.length <= MAX_KEY))) return null;
		if (other !== undefined && !(typeof other === 'string' && other.length <= OTHER_CAP * 4)) return null;
		answers[question] = { ...(Array.isArray(labels) && { labels: labels.filter((label): label is string => typeof label === 'string') }), ...(typeof other === 'string' && { other }) };
	}
	return answers;
}

/** The open cards of one host run. `onChange` runs whenever a card opens or closes. */
export class PromptRegistry {
	readonly #plan: string;
	readonly #epoch: string;
	readonly #onChange: () => void;
	readonly #open = new Map<string, OpenPrompt>();

	constructor(plan: string, epoch: string, onChange: () => void) {
		this.#plan = plan;
		this.#epoch = epoch;
		this.#onChange = onChange;
	}

	/** The open cards, oldest first. */
	cards(): ChatPrompt[] {
		return [...this.#open.values()].map((prompt) => prompt.card);
	}

	get size(): number {
		return this.#open.size;
	}

	/** The `canUseTool` callback: opens a card and resolves with the answer, or with a denial when the SDK aborts the call. */
	ask(toolName: string, input: Record<string, unknown>, request: SdkPermissionRequest): Promise<SdkPermissionResult> {
		const id = randomBytes(16).toString('hex');
		const { card, sessionRules } = cardFor(id, toolName, input, request, new Date().toISOString());
		return new Promise((resolve) => {
			const close = (result: SdkPermissionResult) => {
				if (!this.#open.delete(id)) return;
				request.signal.removeEventListener('abort', aborted);
				resolve(result);
				this.#onChange();
			};
			const aborted = () => close({ behavior: 'deny', message: DENY_MESSAGE });
			this.#open.set(id, { card, input, sessionRules, settle: close });
			if (request.signal.aborted) return aborted();
			request.signal.addEventListener('abort', aborted, { once: true });
			this.#onChange();
		});
	}

	/** Settles a card once. A card of another plan or host run, an answered one and an unknown id are all simply not open here. */
	answer(request: PromptAnswerRequest): PromptOutcome {
		if (request.plan !== this.#plan || request.epoch !== this.#epoch || !PROMPT_ID_RE.test(request.promptId)) return settled();
		const prompt = this.#open.get(request.promptId);
		if (!prompt) return settled();
		const result = this.#resultFor(prompt, request);
		if ('ok' in result) return result;
		prompt.settle(result);
		return { ok: true, decision: request.decision, toolName: prompt.card.toolName };
	}

	/** The host is ending: every open card is denied, so `claude` is not left waiting. */
	closeAll(): void {
		for (const prompt of [...this.#open.values()]) prompt.settle({ behavior: 'deny', message: DENY_MESSAGE });
	}

	#resultFor(prompt: OpenPrompt, request: PromptAnswerRequest): SdkPermissionResult | PromptRefusal {
		const { card, input } = prompt;
		const { decision } = request;
		if (card.kind === 'question') {
			if (decision !== 'answer') return invalid('a question card takes an answer');
			const built = questionAnswers(card.questions, request.answers);
			if (!built.ok) return built;
			return { behavior: 'allow', updatedInput: { ...input, answers: built.answers } };
		}
		if (card.kind === 'plan') {
			if (decision === 'plan-approve') return card.planClipped ? invalid(PLAN_TOO_LARGE_ERROR) : { behavior: 'allow', updatedInput: input };
			if (decision !== 'deny') return invalid('a plan card takes Approve or Keep planning');
			const feedback = typeof request.feedback === 'string' ? plainText(request.feedback, FEEDBACK_CAP, { lines: true }) : '';
			return { behavior: 'deny', message: feedback || DENY_MESSAGE };
		}
		if (decision === 'deny') return { behavior: 'deny', message: DENY_MESSAGE };
		if (card.detailClipped) return invalid('this input is too large to show whole, so it can only be denied here (approve it in a terminal)');
		if (decision === 'allow') return { behavior: 'allow', updatedInput: input };
		if (decision !== 'allow-session') return invalid('an approval card takes Allow, Allow for this session or Deny');
		if (prompt.sessionRules.length === 0) return invalid('this call has no rule to allow for the session');
		return { behavior: 'allow', updatedInput: input, updatedPermissions: [{ type: 'addRules', rules: prompt.sessionRules, behavior: 'allow', destination: 'session' }] };
	}
}
