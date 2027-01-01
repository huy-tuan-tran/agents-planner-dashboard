// The exact command text to show in the UI (empty states, the "take over" chip): the browser cannot import
// node code, so this mirrors packages/core/src/domain/commands.ts's string shape here, using the home directory the server put
// in the payload (live.payload.cliHome). Falls back to $AGENT_PLANNER_HOME when no payload has arrived yet.
import { live } from './live.svelte.ts';

const NAME_RE = /^[a-z-]+$/;

function home(): string {
	return live.payload?.cliHome || '$AGENT_PLANNER_HOME';
}

function checkName(name: string): void {
	if (!NAME_RE.test(name)) throw new Error(`invalid command name: "${name}" (must match ${NAME_RE})`);
}

/** `bun "<home>/apps/cli/<name>.ts"`, plus ` --plan <planId>` when one is given (` --project <id>` for a `project:<id>` page id). */
export function cli(name: string, planId?: string): string {
	checkName(name);
	const flag = planId?.startsWith('project:') ? ` --project ${planId.slice('project:'.length)}` : planId ? ` --plan ${planId}` : '';
	return `bun "${home()}/apps/cli/${name}.ts"${flag}`;
}

/** `bun "<home>/apps/hooks/<name>.ts"`. */
export function hook(name: string): string {
	checkName(name);
	return `bun "${home()}/apps/hooks/${name}.ts"`;
}
