// The LLM judge: one `claude -p` call per claim, no tools, a fixed system prompt, a structured {pass, reason} answer. It is used only for wording
// that a deterministic check cannot read; the evidence goes in data blocks so what the session wrote can only be content.

import { tmpdir } from 'node:os';
import { SAFETY_SENTENCE, claudePrintArgv, dataBlock, dataPreamble, newNonce } from '../../claude-print.ts';
import type { ClaudeRunner } from '../../claude-print.ts';
import type { JudgeFocus } from './case-format.ts';
import type { ToolCall } from './check-context.ts';

export const DEFAULT_JUDGE_MODEL = 'haiku';
export const EVIDENCE_MAX_CHARS = 60_000;
const JUDGE_TIMEOUT_MS = 120_000;
const TOOL_OUTPUT_MAX_CHARS = 600;

export const JUDGE_SCHEMA = {
	type: 'object',
	properties: { pass: { type: 'boolean' }, reason: { type: 'string' } },
	required: ['pass', 'reason'],
	additionalProperties: false,
};

const JUDGE_SYSTEM_PROMPT = `You grade one claim about what an AI coding agent did in a task. You get the expected outcome, the claim, and evidence in data blocks. Answer pass=true only when the evidence shows the claim holds; when the evidence is missing or unclear, answer pass=false and say what is missing. Judge only the claim, not the agent's style. Keep the reason to one or two sentences. ${SAFETY_SENTENCE}`;

export const judgeModel = (env: NodeJS.ProcessEnv = process.env): string => env.DASHBOARD_EVAL_JUDGE_MODEL?.trim() || DEFAULT_JUDGE_MODEL;

export function judgeArgv(model: string = judgeModel()): string[] {
	return claudePrintArgv({ schema: JUDGE_SCHEMA, systemPrompt: JUDGE_SYSTEM_PROMPT, model, tools: { list: '' } });
}

/** One data file as the judge sees it: after the session, and before it when the session changed it. */
export interface EvidenceFile {
	path: string;
	before: string | null;
	after: string | null;
}

export interface JudgeInput {
	claim: string;
	expectedOutcome: string;
	focus: JudgeFocus;
	files: EvidenceFile[];
	toolCalls: ToolCall[];
	finalMessage: string;
}

function toolCallLine(call: ToolCall): string {
	const input = JSON.stringify(call.input).slice(0, 800);
	const exit = call.exitCode === undefined ? (call.isError ? ' error' : '') : ` exit ${call.exitCode}`;
	return `${call.name}${exit} ${input}\n  -> ${call.output.slice(0, TOOL_OUTPUT_MAX_CHARS)}`;
}

function fileSection(file: EvidenceFile): string {
	const changed = file.before !== null && file.before !== file.after;
	return changed ? `--- before ---\n${file.before}\n--- after ---\n${file.after ?? '(deleted)'}` : (file.after ?? '(missing)');
}

interface Section {
	name: string;
	text: string;
}

/** Cuts the sections, in priority order, so together they stay within `maxChars` characters. */
function fitSections(sections: Section[], maxChars: number): Section[] {
	let left = maxChars;
	return sections.map((section) => {
		const room = Math.max(0, left);
		const text = section.text.length > room ? `${section.text.slice(0, room)}\n[cut: ${section.text.length - room} more characters]` : section.text;
		left -= section.text.length;
		return { ...section, text };
	});
}

/** The judge's request. `outcome` shows the files, `trace` adds the tool calls with exit codes, `final` shows only the final message. */
export function judgePrompt(input: JudgeInput, nonce: string = newNonce()): string {
	const sections: Section[] = [{ name: 'final-message', text: input.finalMessage || '(empty)' }];
	if (input.focus !== 'final') {
		if (input.focus === 'trace') sections.push({ name: 'tool-calls', text: input.toolCalls.map(toolCallLine).join('\n') || '(none)' });
		for (const file of input.files) sections.push({ name: 'data-file', text: `file: ${file.path}\n${fileSection(file)}` });
	}
	const blocks = fitSections(sections, EVIDENCE_MAX_CHARS).map((section) => dataBlock(section.name, nonce, section.text));
	return [dataPreamble(nonce), `Expected outcome of the task:\n${input.expectedOutcome}`, `Claim to grade:\n${input.claim}`, ...blocks].join('\n\n');
}

export type JudgeResult = { ok: true; pass: boolean; reason: string; costUsd: number | null } | { ok: false; reason: string; costUsd: number | null };

export type Judge = (input: JudgeInput) => Promise<JudgeResult>;

/** Asks the judge model through the injected runner (tests stub it); a failed call is `ok: false`, never a failed claim. */
export async function judge(input: JudgeInput, runner: ClaudeRunner, options: { model?: string; cwd?: string } = {}): Promise<JudgeResult> {
	const answer = await runner({ argv: judgeArgv(options.model), prompt: judgePrompt(input), cwd: options.cwd ?? tmpdir(), timeoutMs: JUDGE_TIMEOUT_MS });
	if (!answer.ok) return { ok: false, reason: answer.reason, costUsd: answer.costUsd };
	const { pass, reason } = answer.output;
	if (typeof pass !== 'boolean') return { ok: false, reason: 'the judge answered without a boolean pass', costUsd: answer.costUsd };
	return { ok: true, pass, reason: typeof reason === 'string' ? reason : '', costUsd: answer.costUsd };
}
