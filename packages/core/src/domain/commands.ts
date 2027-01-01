// The exact command text agents are told to run (hook reminders, CLI usage lines, UI empty states):
// always built from HOME_DIR (packages/core/src/storage/locations.ts) so nothing hardcodes this code's own location, which is
// not guaranteed to stay where it is today once this code moves into its own repo.
import path from 'node:path';
import { GLOBAL_ID, HOME_DIR, projectOfScope } from '../storage/locations.ts';

const NAME_RE = /^[a-z-]+$/;

function scriptPath(kind: 'cli' | 'hooks', name: string): string {
	if (!NAME_RE.test(name)) throw new Error(`invalid ${kind} name: "${name}" (must match ${NAME_RE})`);
	return path.join(HOME_DIR, 'apps', kind, `${name}.ts`);
}

/** Absolute path to apps/cli/<name>.ts. Unquoted: quote it yourself if interpolating into shell text. */
export function cliPath(name: string): string {
	return scriptPath('cli', name);
}

/**
 * `bun "<HOME_DIR>/apps/cli/<name>.ts"`, plus ` --plan <planId>` when one is given (` --global` for the global folder, ` --project <id>` for a
 * `project:<id>` scope). Quoted so a path with spaces still runs.
 */
export function cliCommand(name: string, planId?: string | null): string {
	const project = projectOfScope(planId);
	return `bun "${scriptPath('cli', name)}"${planId === GLOBAL_ID ? ' --global' : project ? ` --project ${project}` : planId ? ` --plan ${planId}` : ''}`;
}

/** `bun "<HOME_DIR>/apps/hooks/<name>.ts"`. Quoted so a path with spaces still runs. */
export function hookCommand(name: string): string {
	return `bun "${scriptPath('hooks', name)}"`;
}
