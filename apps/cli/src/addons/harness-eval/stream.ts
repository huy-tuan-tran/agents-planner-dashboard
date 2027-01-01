// Reads a session's stream.jsonl (`claude -p --output-format stream-json --verbose --include-hook-events`) into the Transcript the checks read
// (check-context.ts). The line shapes, as claude 2.1 prints them:
//   {"type":"system","subtype":"init","session_id":..}                   the session starts (each --resume turn prints one again)
//   {"type":"system","subtype":"hook_started"|"hook_response","hook_id":..,"hook_event":"SessionStart","output":..,"stdout":..,"stderr":..}
//   {"type":"assistant","message":{"content":[{"type":"tool_use","id":..,"name":"Bash","input":{..}} | {"type":"text","text":..}]}}
//   {"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":..,"content":"..." | [{"type":"text","text":..}],"is_error":..}]}}
//   {"type":"result","subtype":"success"|"error_max_turns"|..,"is_error":..,"result":..,"total_cost_usd":..,"num_turns":..,"terminal_reason":..}
// A line a subagent prints carries "parent_tool_use_id" (the id of the Agent call that launched it); the main session's own lines carry null.
// Each parsed ToolCall keeps it as parentToolUseId (null for the main session's own).
// A Bash call that exits nonzero is `is_error: true` with content "Exit code N" (then its output); one that exits 0 is not an error. Anything
// else (system thinking_tokens, permission_denied, rate_limit_event) is skipped. A line that is not JSON is counted, never fatal.

import { jsonObject, listField, textField } from '@agent-planner/core/storage/json-fields.ts';
import type { HookEvent, ToolCall, Transcript } from './check-context.ts';

export interface StreamResult {
	subtype: string;
	isError: boolean;
	costUsd: number;
	numTurns: number;
	text: string;
	terminalReason: string;
}

export interface ParsedStream {
	transcript: Transcript;
	/** One per `claude -p` run in the stream (a turn each), in order. */
	results: StreamResult[];
	/** Sum of the results' total_cost_usd. */
	costUsd: number;
	/** A run stopped at --max-turns ("Reached max turns"). */
	maxTurns: boolean;
	/** Lines that were not JSON objects. */
	badLines: number;
}

export const MAX_TURNS_RE = /Reached max turns/i;
const EXIT_CODE_RE = /^Exit code (\d+)\b/;

type Json = Record<string, unknown>;
const num = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0);

/** A tool_result's content as text: a string, or the text blocks of a list (an image block reads as [image]). */
function contentText(content: unknown): string {
	if (typeof content === 'string') return content;
	return listField(content)
		.map((block) => {
			const fields = jsonObject(block);
			if (!fields) return '';
			if (fields.type === 'text') return textField(fields.text);
			return fields.type === 'image' ? '[image]' : '';
		})
		.filter(Boolean)
		.join('\n');
}

const blocksOf = (line: Json): Json[] => listField(jsonObject(line.message)?.content).flatMap((block): Json[] => {
	const fields = jsonObject(block);
	return fields ? [fields] : [];
});

function isMaxTurns(result: StreamResult): boolean {
	return result.subtype === 'error_max_turns' || /max_turns/.test(result.terminalReason) || MAX_TURNS_RE.test(result.text);
}

export function parseStream(text: string): ParsedStream {
	const toolCalls: ToolCall[] = [];
	const byId = new Map<string, ToolCall>();
	const hookEvents: HookEvent[] = [];
	const startedHooks = new Map<string, string>();
	const results: StreamResult[] = [];
	let sessionId = '';
	let lastAssistantText = '';
	let badLines = 0;
	let maxTurnsText = false;

	for (const raw of text.split('\n')) {
		if (!raw.trim()) continue;
		let line: Json | null = null;
		try {
			line = jsonObject(JSON.parse(raw));
		} catch {
			line = null;
		}
		if (!line) {
			badLines += 1;
			if (MAX_TURNS_RE.test(raw)) maxTurnsText = true;
			continue;
		}
		if (!sessionId && typeof line.session_id === 'string') sessionId = line.session_id;
		if (line.type === 'system') {
			const hookId = textField(line.hook_id);
			const event = textField(line.hook_event) || textField(line.hook_name).split(':')[0] || '';
			if (line.subtype === 'hook_started') startedHooks.set(hookId, event);
			else if (line.subtype === 'hook_response') {
				startedHooks.delete(hookId);
				const output = textField(line.output) || [textField(line.stdout), textField(line.stderr)].filter(Boolean).join('\n');
				hookEvents.push({ event, output });
			}
		} else if (line.type === 'assistant') {
			const parentToolUseId = typeof line.parent_tool_use_id === 'string' ? line.parent_tool_use_id : null;
			for (const block of blocksOf(line)) {
				if (block.type === 'tool_use') {
					const call: ToolCall = { name: textField(block.name), input: jsonObject(block.input) ?? {}, output: '', isError: false, parentToolUseId };
					toolCalls.push(call);
					byId.set(textField(block.id), call);
				} else if (block.type === 'text' && textField(block.text).trim()) lastAssistantText = textField(block.text);
			}
		} else if (line.type === 'user') {
			for (const block of blocksOf(line)) {
				if (block.type !== 'tool_result') continue;
				const call = byId.get(textField(block.tool_use_id));
				if (!call) continue;
				call.output = contentText(block.content);
				call.isError = block.is_error === true;
				if (call.name === 'Bash') {
					const exit = EXIT_CODE_RE.exec(call.output);
					if (exit) call.exitCode = Number(exit[1]);
					else if (!call.isError) call.exitCode = 0;
				}
			}
		} else if (line.type === 'result') {
			results.push({ subtype: textField(line.subtype), isError: line.is_error === true, costUsd: num(line.total_cost_usd), numTurns: num(line.num_turns), text: textField(line.result), terminalReason: textField(line.terminal_reason) });
		}
	}
	// A hook that started and never answered (the session was killed meanwhile) still shows that it ran.
	for (const event of startedHooks.values()) hookEvents.push({ event, output: '' });

	const last = results.at(-1);
	return {
		transcript: { toolCalls, hookEvents, finalMessage: last?.text || lastAssistantText, sessionId },
		results,
		costUsd: results.reduce((sum, result) => sum + result.costUsd, 0),
		maxTurns: maxTurnsText || results.some(isMaxTurns),
		badLines,
	};
}

/**
 * Why one `claude -p` run failed, or null when it finished: no result line, a run stopped at --max-turns (stderr is searched for
 * "Reached max turns" too), or a result that is an error.
 */
export function runFailure(parsed: ParsedStream, stderr = ''): string | null {
	if (parsed.maxTurns || MAX_TURNS_RE.test(stderr)) return 'Reached max turns';
	const last = parsed.results.at(-1);
	if (!last) return 'the session printed no result';
	if (last.isError || (last.subtype && last.subtype !== 'success')) return `the session ended with ${last.subtype || 'an error'}${last.text ? `: ${last.text.slice(0, 200)}` : ''}`;
	return null;
}

export interface UsageLimit {
	/** The failure text the limit ended the attempt with. */
	message: string;
	/** When the account's limit resets, as the message words it ("2:30pm (Asia/Saigon)"), or null when it names none. */
	resetsAt: string | null;
}

const USAGE_LIMIT_RE = /\b(?:hit your [\w -]*limit|usage limit|limit reached)\b/i;
const RESET_RE = /\bresets?\s+(?:at\s+)?([^\n]+)$/i;

/** Whether an attempt's failure is the account's usage limit ("You've hit your 5-hour limit · resets 2:30pm (Asia/Saigon)"), and when it resets. */
export function usageLimitOf(failure: string | null): UsageLimit | null {
	if (!failure || !USAGE_LIMIT_RE.test(failure)) return null;
	return { message: failure, resetsAt: RESET_RE.exec(failure)?.[1]?.trim() ?? null };
}
