// The UserPromptSubmit hook's part in the ledger of the user's words (packages/core/src/storage/user-messages.ts): a prompt the user typed in the terminal is recorded
// with an `m_` id, and the id is printed into the session's context as `[your message id m_...]`, so the session can cite it (`--user-msg <id>`) when the words order an
// action only the user may order. What is NOT the user's typing is never recorded: a prompt that holds an injected block (a paste, a system reminder, a peer's message), a
// slash command, a headless chat session's prompt, and the text the dashboard server typed itself (a nudge, a notice, a note: the server registers each one, and the hook finds
// it there). The user's own page message typed in by the server is recorded once, by the server's route, and the hook reuses its id (takeSend). The hook is a writer of the
// ledger, so it never trusts anything but its own input and the server's registration for this very session.
// WHOSE prompt it records: only a session the dashboard knows a human types into, the registered main session of a project or a plan (`role`). A session with no role (a
// peer, the library session, a subagent, a `claude -p` run, an eval run, an unregistered session) records nothing, and neither does one marked DASHBOARD_AGENT_DRIVEN
// (set for every claude the dashboard or its CLIs start without a human). There is no global scope for a terminal message: an unscoped prompt is never recorded.

import { stripInjectedBlocks } from '@agent-planner/core/domain/user-said.ts';
import { AGENT_DRIVEN_ENV } from '@agent-planner/core/integrations/claude-env.ts';
import { ledgerRuntimeFor, ledgerScopeOf, recordUserMessage, takeSend } from '@agent-planner/core/storage/user-messages.ts';

export const messageIdLine = (id: string): string => `[your message id ${id}]`;

export interface PromptRecordInput {
	stateDir: string;
	/** The dashboard's data folder. */
	base: string;
	sessionId: string;
	prompt: unknown;
	/** `transcript_path` of the hook input, kept with the message: the gate reads it for proof that a person typed it. */
	transcriptPath?: string | undefined;
	/** The owner of the session when it is a main session: its project (or plan) is the scope of the message. */
	role: { kind: 'plan' | 'project'; id: string } | null;
	now?: Date;
	env?: NodeJS.ProcessEnv;
}

const INTERACTIVE_ENTRYPOINT = 'cli';

/** -> the line to print (the id of the prompt), or null when nothing was recorded. */
export function recordPrompt(input: PromptRecordInput): string | null {
	if (typeof input.prompt !== 'string' || !input.sessionId) return null;
	const env = input.env ?? process.env;
	// An allowlist: only the interactive CLI (entrypoint `cli`, which a terminal session sets) is the user typing. Every sdk-* entrypoint (`claude -p` is sdk-cli), a missing or
	// unknown one, a session an agent started (AGENT_DRIVEN) and a session with no role record nothing.
	if (env[AGENT_DRIVEN_ENV] === '1' || env.CLAUDE_CODE_ENTRYPOINT !== INTERACTIVE_ENTRYPOINT || !input.role) return null;
	const stripped = stripInjectedBlocks(input.prompt);
	if (stripped === null) return null;
	const text = stripped.trim();
	if (!text || text.startsWith('/') || text.length > 20_000) return null;
	const scope = ledgerScopeOf(input.base, input.role);
	const sent = takeSend(input.stateDir, input.sessionId, input.prompt, input.now);
	if (sent?.kind) {
		// Text the dashboard or a CLI typed (a notice, the nudge, a note): recorded as `injected:<kind>`, with the clicking user's trace when there was one, for the page to
		// label. It is never the user's words, so it prints no id and no gate counts it.
		recordUserMessage(ledgerRuntimeFor(input.base), { scope, channel: 'injected', kind: sent.kind, text, ...(sent.trace && { trace: sent.trace }), now: input.now });
		return null;
	}
	if (sent) return sent.id ? messageIdLine(sent.id) : null;
	const recorded = recordUserMessage(ledgerRuntimeFor(input.base), { scope, channel: 'terminal', text, ...(input.transcriptPath && { transcript: input.transcriptPath }), now: input.now });
	return recorded.ok ? messageIdLine(recorded.message.id) : null;
}
