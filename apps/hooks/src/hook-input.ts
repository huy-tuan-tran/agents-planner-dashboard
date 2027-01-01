// The JSON Claude Code writes to a hook's stdin, read in one place: it is unknown until each field the hooks use is checked here.
// Used by remind.ts (UserPromptSubmit), finish-check.ts (Stop), session-start.ts (SessionStart), session-end.ts (SessionEnd) and pre-compact.ts
// (PreCompact), which also ask isHeadlessSession.

import { readFileSync } from 'node:fs';
import { objectFields } from '@agent-planner/core/storage/json-fields.ts';

/** The fields of the hook input the hooks read. A field that is missing or of another type reads as its fallback. */
export interface HookInput {
	/** `session_id`, or '' when it is not a string. */
	sessionId: string;
	/** `prompt` (UserPromptSubmit), as given: isWorkerPrompt checks it. */
	prompt: unknown;
	/** `transcript_path`, when it is a string. */
	transcriptPath: string | undefined;
	/** `stop_hook_active` (Stop): the session is already continuing because a Stop hook blocked it once. */
	stopHookActive: boolean;
	/** `source` (SessionStart: startup, resume, clear or compact), or ''. */
	source: string;
	/** `reason` (SessionEnd: clear, logout, prompt_input_exit, other...), or ''. */
	reason: string;
	/** `trigger` (PreCompact: manual or auto), or ''. */
	trigger: string;
}

/**
 * Reads stdin. Empty or unparsable stdin reads as `{}` (every field at its fallback). JSON null is no hook input at all: null, and the
 * hook stops without a word (reading a field of it used to throw inside the hook's silent try block).
 */
export function readHookInput(): HookInput | null {
	let raw: unknown;
	try {
		raw = JSON.parse(readFileSync(0, 'utf8'));
	} catch {
		raw = {};
	}
	if (raw === null) return null;
	const fields = objectFields(raw) ?? {};
	return {
		sessionId: typeof fields.session_id === 'string' ? fields.session_id : '',
		prompt: fields.prompt,
		transcriptPath: typeof fields.transcript_path === 'string' ? fields.transcript_path : undefined,
		stopHookActive: Boolean(fields.stop_hook_active),
		source: typeof fields.source === 'string' ? fields.source : '',
		reason: typeof fields.reason === 'string' ? fields.reason : '',
		trigger: typeof fields.trigger === 'string' ? fields.trigger : '',
	};
}

/**
 * Whether this hook runs inside a dashboard chat session (the chat host starts `claude` with DASHBOARD_HEADLESS_SESSION=1). Such a session
 * is the dashboard's own child: it never starts or stops the dashboard server, and it never registers itself (its host does).
 */
export const isHeadlessSession = (env: NodeJS.ProcessEnv = process.env): boolean => env.DASHBOARD_HEADLESS_SESSION === '1';
