// merge.ts and daemon.ts restart start the dashboard server from the checkout they run in: from a linked git worktree it serves that worktree's
// folder and the page answers 500, so both refuse there (specs/addons/autopilot.md, "merge.ts"; specs/core/daemon-and-hooks.md, "The daemon").
import { spawnSync } from 'node:child_process';
import path from 'node:path';

/** The refusal text when `dir` is inside a linked worktree (its git dir differs from the common git dir), else null; it names the main checkout and the command to run there. */
export function linkedWorktreeRefusal(dir: string, scriptName: string, scriptArgs: string[]): string | null {
	const result = spawnSync('git', ['-C', dir, 'rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir'], { encoding: 'utf8' });
	if (result.status !== 0) return null;
	const [gitDir, commonDir] = result.stdout.trim().split('\n');
	if (!gitDir || !commonDir || path.resolve(gitDir) === path.resolve(commonDir)) return null;
	const mainCheckout = path.dirname(path.resolve(commonDir));
	const quoted = scriptArgs.map((arg) => (/^[\w./:=@,-]+$/.test(arg) ? arg : `'${arg.replace(/'/g, `'\\''`)}'`));
	return `${scriptName} must run from the main checkout, not a linked worktree (${dir}): it would start the server from the worktree's folder and the page would answer 500.\nRun it there instead: cd ${mainCheckout} && bun apps/cli/${scriptName} ${quoted.join(' ')}`.trimEnd();
}
