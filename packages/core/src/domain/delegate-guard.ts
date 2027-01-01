// What a delegated session (peers.ts delegate) is refused: merging, delegating further, and every claim of the user's words. Two proofs, either
// one enough, so a dropped record does not lift the limit: the marker its `claude` was started with, and its record in the session registry.
// A tripwire for a cooperative agent that forgets its brief, not a boundary.

import { runtimeDir } from '../storage/runtime-dir.ts';
import { peerOfSession, readRegistry } from '../storage/sessions.ts';

/** Set, to the peer's key, in the environment of a delegated session and so of everything it starts. */
export const DELEGATED_ENV = 'DASHBOARD_DELEGATED';

export function delegateRefusal(what: string, { env = process.env, runtime }: { env?: NodeJS.ProcessEnv; runtime?: string } = {}): string | null {
	const refusal = (key: string) => `a delegated session never ${what}: leave it to the main session (say it in your report: peers.ts report ${key})`;
	const marker = env[DELEGATED_ENV];
	if (marker) return refusal(marker);
	const session = env.CLAUDE_CODE_SESSION_ID;
	if (!session) return null;
	for (const folder of new Set([runtime ?? runtimeDir(env), env.DASHBOARD_HOOK_STATE_DIR])) {
		const peer = folder ? peerOfSession(readRegistry(folder), session) : null;
		if (peer?.delegate) return refusal(peer.key);
	}
	return null;
}
