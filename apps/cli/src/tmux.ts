// What the CLIs that start a claude in tmux share (session.ts, the library session of context.ts).
import type { SpawnSyncReturns } from 'node:child_process';
import { isTerminalIdentity } from '@agent-planner/core/integrations/claude-env.ts';

/**
 * A tmux server already running keeps the environment it started with, and a new session's pane gets it: the identity variables it holds are
 * unset for claude (`env -u`). TMUX and TMUX_PANE stay, since tmux sets the pane's own.
 */
export function serverIdentityUnsets(tmux: (...args: string[]) => SpawnSyncReturns<string>): string[] {
	const shown = tmux('show-environment', '-g');
	if (shown.status !== 0) return [];
	const names = String(shown.stdout)
		.split('\n')
		.map((line) => line.split('=')[0] ?? '')
		.filter((name) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) && isTerminalIdentity(name) && name !== 'TMUX' && name !== 'TMUX_PANE');
	return [...new Set(names)].flatMap((name) => ['-u', name]);
}
