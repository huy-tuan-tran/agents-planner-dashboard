// `--user-msg <id>`: the id of a message of the user's the dashboard recorded (a chat message, a comment or a terminal prompt: packages/core/src/storage/user-messages.ts),
// which every gated command cites instead of quoting words. `--user-said "<words>"` is the deprecated spelling: it finds the user's recorded message that holds those
// words and cites that. Only the ledger is read either way, never text the caller supplies.

import { resolveUserSaid } from '@agent-planner/core/domain/user-words.ts';
import path from 'node:path';
import { dataDir } from '@agent-planner/core/storage/locations.ts';
import { ledgerRuntimeFor } from '@agent-planner/core/storage/user-messages.ts';
import type { LocatedItem } from '@agent-planner/core/types/review-items.ts';
import { realOrResolved } from '@agent-planner/core/storage/fs-safe.ts';
import type { createPendingStore } from '@agent-planner/core/storage/pending-store.ts';

/**
 * The ledger folder of this dashboard. A command that acts on a plan or project folder (`owned`) passes it: that folder must lie under the data folder whose ledger is read (after realpath),
 * so an environment variable that points the data folder at a forged ledger while the cards are in the real one is refused. A CLI never creates the ledger's key: only the server and the hook do.
 */
export function ledgerRuntime(owned?: string): string {
	const data = dataDir();
	if (owned !== undefined && owned !== '') {
		const inside = path.relative(realOrResolved(data), realOrResolved(owned));
		if (inside.startsWith('..') || path.isAbsolute(inside)) throw new Error(`the ledger of the user's words (${path.join(data, '.runtime', 'user-messages')}) does not belong to the folder this command acts on (${owned}): the data folder in the environment (AGENT_PLANNER_DATA, DASHBOARD_DATA_DIR, DASHBOARD_PLANS_BASE) is not the one that holds it, so no message of the user's counts`);
	}
	return ledgerRuntimeFor(data);
}

export interface UserMsgFlags {
	msg: string | undefined;
	said: string | undefined;
}

/** What the commands tell an agent to do when no recorded message is cited. */
export const ASK_FOR_MESSAGE = 'ask the user to type the exact phrase in the chat or this session, then pass the id of their message with --user-msg <id> (a chat message shows its id beside it: m_...; in a terminal session the id is printed as "[your message id m_...]"; a comment has its c_... id)';

/** The ids a flag value names: one, or several separated by commas (a fold that deletes more than one card). */
export function messageIdsOf(value: string | undefined): string[] {
	return (value ?? '').split(',').map((one) => one.trim()).filter(Boolean);
}

/** -> the id the command cites: from --user-msg, else resolved from the deprecated --user-said; or the reason there is none. */
export function citedMessageIds(flags: UserMsgFlags, scope: string | null): { ids: string[] } | { error: string } {
	if (flags.msg !== undefined) {
		const ids = messageIdsOf(flags.msg);
		return ids.length ? { ids } : { error: `--user-msg needs a message id: ${ASK_FOR_MESSAGE}` };
	}
	if (flags.said !== undefined) {
		const found = resolveUserSaid(ledgerRuntime(), scope, flags.said);
		if (!found.ok) return { error: found.reason };
		console.error(`--user-said is deprecated: it was resolved to the recorded message ${found.id}; pass --user-msg ${found.id}`);
		return { ids: [found.id] };
	}
	return { error: `no message of the user is cited: ${ASK_FOR_MESSAGE}` };
}

/** The ids of the other live asks: the cards the user's words could mean instead of this one. */
export const otherAsks = (store: Pick<ReturnType<typeof createPendingStore>, 'scan'>, item: LocatedItem): string[] => store.scan().filter((one) => one.kind === 'ask' && one.status !== 'done' && one.id !== item.id).map((one) => one.id);
