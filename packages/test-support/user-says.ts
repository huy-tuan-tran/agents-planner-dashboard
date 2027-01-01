// A message of the user's in the ledger of their words (packages/core/src/storage/user-messages.ts), for a test of a command that cites one with `--user-msg`.
import { appendFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { recordUserMessage, type UserChannel } from '@agent-planner/core/storage/user-messages.ts';

/** The ledger folder the dashboard of data folder `base` uses (`<base>/.runtime`, never `DASHBOARD_HOOK_STATE_DIR`). */
export const ledgerRuntimeOf = (base: string): string => path.join(base, '.runtime');

/** Claude Code's record that a person typed `text` at `at`, in a transcript kept beside the ledger: -> its path, for a `terminal` message's `transcript`. */
export function typedTranscript(runtime: string, text: string, at: Date = new Date()): string {
	mkdirSync(runtime, { recursive: true });
	const file = path.join(runtime, 'typed-transcript.jsonl');
	appendFileSync(file, `${JSON.stringify({ type: 'user', origin: { kind: 'human' }, promptSource: 'typed', timestamp: at.toISOString(), message: { role: 'user', content: text } })}\n`);
	return file;
}

/**
 * The user says `text` in `scope` (a project id, or a plan id with no project): -> the id of the recorded message. `minutes` moves its time (negative: earlier).
 * Everything else is as the dashboard records it: signed, one line in the day file, and for a terminal message the transcript that shows it was typed.
 */
export function userSays(base: string, scope: string, text: string, { channel = 'terminal', minutes = 0, doc, id }: { channel?: UserChannel; minutes?: number; doc?: string; id?: string } = {}): string {
	const runtime = ledgerRuntimeOf(base);
	const now = new Date(Date.now() + minutes * 60_000);
	const transcript = channel === 'terminal' ? typedTranscript(runtime, text, now) : undefined;
	const recorded = recordUserMessage(runtime, { scope, channel, text, now, ...(transcript && { transcript }), ...(doc !== undefined && { doc }), ...(id !== undefined && { id }) });
	if (!recorded.ok) throw new Error(recorded.error);
	return recorded.message.id;
}
