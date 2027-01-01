// "Who is running this command, and under which trace": every CLI that changes something needs a session id and a
// trace id (see packages/core/src/domain/trace.ts). Prints the reason and exits 2 when either is missing or invalid.
import type { Caller } from '@agent-planner/core/types/trace.ts';
import { errorMessage } from '@agent-planner/core/storage/fs-safe.ts';
import { dataDir } from '@agent-planner/core/storage/locations.ts';
import { runtimeDir } from '@agent-planner/core/storage/runtime-dir.ts';
import { parseCaller, requireSession, resolveTrace } from '@agent-planner/core/domain/trace.ts';

/** The checked session id and trace id of a command that changes something. */
export interface CallerIds {
	session: string;
	trace: string;
}

/** The part of parseCaller()'s result this reads. */
export type CallerFlags = Pick<Caller, 'session' | 'trace'>;

/**
 * `caller` comes from parseCaller(); `derived` is the trace of the item/comment the command acts on, if any.
 * `inheritedFrom` names that item or comment for the commands that always inherit its trace (pickup, review, withdraw, done, close.ts): they
 * accept `--trace new` as "the item's own" with a note, since a session cannot start a new trace inside an item that has one. Without it
 * (every command that starts or joins a trace on its own), `--trace new` on a target that has a trace stays refused.
 */
export function requireCaller(caller: CallerFlags, derived: string | undefined = undefined, inheritedFrom: string | undefined = undefined): CallerIds {
	try {
		const session = requireSession(caller.session);
		if (inheritedFrom && derived && caller.trace === 'new') {
			console.error(`note: ${inheritedFrom} already belongs to trace ${derived}; it is used (these commands inherit the trace, no --trace needed)`);
			return { session, trace: resolveTrace({ explicit: undefined, derived }) };
		}
		return { session, trace: resolveTrace({ explicit: caller.trace, derived }) };
	} catch (err) {
		console.error(errorMessage(err));
		process.exit(2);
	}
}

/** How a CLI starts: the data folder and the runtime folder (exit 2 with the reason without one), then the command and its parsed caller. */
export function startCli(argv: string[] = process.argv.slice(2)): { base: string; hookDir: string; command: string | undefined; caller: Caller; args: string[] } {
	let base: string;
	let hookDir: string;
	try {
		base = dataDir();
		hookDir = runtimeDir();
	} catch (err) {
		console.error(errorMessage(err));
		process.exit(2);
	}
	const [command, ...rawArgs] = argv;
	const caller = parseCaller(rawArgs);
	return { base, hookDir, command, caller, args: caller.args };
}
