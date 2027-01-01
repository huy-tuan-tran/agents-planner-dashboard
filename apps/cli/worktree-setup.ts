#!/usr/bin/env bun
// Orca's setup step for a new worktree (the `scripts.setup` block init.ts --orca-setup prints for the project's orca.yaml):
//   bun "$AGENT_PLANNER_HOME/apps/cli/worktree-setup.ts"
// Run inside the new linked worktree, it links in what git does not carry from the main checkout: .env and untracked .env.*,
// .claude/settings.local.json (which gives the peer, its hooks and its Bash calls the main checkout's AGENT_PLANNER_DATA), the paths the data
// folder's worktree-links.txt lists, and node_modules, or a frozen install where sharing node_modules would run the main checkout's code.
// The main checkout is the one the child pointer names (peers.ts opened this worktree), else ORCA_ROOT_PATH, else the one the .git file names.
// It never replaces a path and prints each thing it linked or skipped. Exits 1 only when the install fails.

import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { childWorktreeOf, findDataDir, gitCheckoutOf } from '@agent-planner/core/storage/locations.ts';
import { applyWorktreeLinks, planWorktreeLinks } from './src/worktree-links.ts';

const say = (line: string): void => console.log(`agent-planner: ${line}`);

/** The paths (of those given) git tracks in `checkout`. */
function trackedIn(checkout: string, paths: readonly string[]): Set<string> {
	if (!paths.length) return new Set();
	// --literal-pathspecs: a listed path is a file name, never a pattern (worktree-links.txt could hold `*`).
	const listed = spawnSync('git', ['--literal-pathspecs', '-C', checkout, 'ls-files', '-z', '--', ...paths], { encoding: 'utf8' });
	return new Set((listed.status === 0 ? listed.stdout : '').split('\0').filter(Boolean).map((entry) => path.normalize(entry)));
}

const cwd = process.cwd();
const checkout = gitCheckoutOf(cwd);
if (!checkout?.linked) {
	say(`${cwd} is not a linked git worktree: nothing to link`);
	process.exit(0);
}
// The setup shell is not a Claude session, so the worktree is the current folder whatever CLAUDE_PROJECT_DIR says.
const child = childWorktreeOf({ ...process.env, CLAUDE_PROJECT_DIR: '' }, cwd);
const source = child?.pointer?.mainCheckout ?? (process.env.ORCA_ROOT_PATH ? path.resolve(process.env.ORCA_ROOT_PATH) : checkout.mainCheckout);
if (path.resolve(source) === path.resolve(checkout.root)) {
	say('the worktree is the main checkout itself: nothing to link');
	process.exit(0);
}
const dataDir = child?.pointer?.dataDir ?? findDataDir(source);
say(`linking from ${source}${child?.pointer ? ` (peer of plan ${child.pointer.plan})` : ''}`);

const plan = planWorktreeLinks({ source, child: checkout.root, dataDir, trackedInChild: (paths) => trackedIn(checkout.root, paths) });
const nodeModules = plan.nodeModules.kind === 'link' ? plan.nodeModules.paths : [];
const applied = applyWorktreeLinks(source, checkout.root, [...plan.links, ...nodeModules]);
for (const entry of applied.linked) say(`linked ${entry}`);
for (const entry of applied.refused) say(`skipped ${entry}: its folder in the worktree is a link that leads outside it`);
for (const { path: entry, reason } of plan.skipped) say(`skipped ${entry}: ${reason}`);

if (plan.nodeModules.kind === 'none') say(`node_modules: ${plan.nodeModules.reason}`);
if (plan.nodeModules.kind === 'install') {
	const [program = '', ...args] = plan.nodeModules.command;
	say(`node_modules: ${plan.nodeModules.reason}, so running ${plan.nodeModules.command.join(' ')}`);
	const install = spawnSync(program, args, { cwd: checkout.root, stdio: 'inherit' });
	if (install.status !== 0) {
		say(`${plan.nodeModules.command.join(' ')} failed (${install.error?.message ?? `exit ${install.status}`}): run it in ${checkout.root} by hand`);
		process.exit(1);
	}
}
