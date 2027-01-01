#!/usr/bin/env bun
// Claude Code WorktreeCreate hook: a worktree Claude Code makes (an Agent call with isolation "worktree", `claude --worktree`) is set up like an
// Orca peer worktree. The hook REPLACES Claude Code's own `git worktree add`, so it makes the worktree the same way (<repo>/.claude/worktrees/<name>
// on branch worktree-<name>, from the main checkout's HEAD), runs worktree-setup.ts in it (links .env, settings.local.json and the listed paths;
// node_modules linked or installed frozen) and builds the web pages when the repo has apps/web. stdout holds ONLY the new worktree's absolute
// path (Claude Code reads it); everything else goes to stderr. A failure to make the worktree exits 1 (creation fails); a failed setup or build
// is a stderr warning, never a failed creation. Asking again for a worktree that exists on its branch prints its path.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gitCheckoutOf } from '@agent-planner/core/storage/locations.ts';
import { branchFor, buildPlan, fail, git, readStdin, readWorktreeInput, say, validWorktreeName, worktreePathFor } from './src/agent-worktree.ts';
import { errorMessage } from '@agent-planner/core/storage/fs-safe.ts';

/** Runs a command with both of its outputs on stderr, so stdout stays the path alone. */
const quiet = (command: string[], cwd: string, env: NodeJS.ProcessEnv = process.env) => spawnSync(command[0] ?? '', command.slice(1), { cwd, env, stdio: ['ignore', 2, 2] });

const input = readWorktreeInput(readStdin());
const name = validWorktreeName(input.name) ?? fail(`refusing the worktree name ${JSON.stringify(input.name)}: a name is 1 to 64 letters, digits, "-", "_" or "." and starts with a letter or digit`);
const start = input.cwd || process.cwd();
const root = (gitCheckoutOf(start) ?? fail(`${start} is not in a git checkout`)).mainCheckout;
const target = worktreePathFor(root, name);
const branch = branchFor(name);

const registered = git(root, 'worktree', 'list', '--porcelain').stdout;
const reuse = registered.split('\n\n').some((block) => block.includes(`worktree ${target}\n`) && block.includes(`branch refs/heads/${branch}`)) && existsSync(target);
if (reuse) {
	say(`${target} already exists on ${branch}: using it`);
	console.log(target);
	process.exit(0);
}

const started = Date.now();
mkdirSync(path.dirname(target), { recursive: true });
const added = git(root, 'worktree', 'add', '-q', '-b', branch, target, 'HEAD');
if (added.status !== 0) fail(`git worktree add failed: ${added.stderr.trim() || `exit ${added.status}`}`);
say(`created ${target} on ${branch} (${Date.now() - started} ms)`);

try {
	const cli = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'cli', 'worktree-setup.ts');
	const setupStart = Date.now();
	const setup = quiet([process.execPath, cli], target, { ...process.env, ORCA_ROOT_PATH: root });
	say(setup.status === 0 ? `setup done (${Date.now() - setupStart} ms)` : `warning: worktree-setup.ts failed (${setup.error?.message ?? `exit ${setup.status}`}): run it in ${target} by hand`);
	const build = buildPlan(target);
	if ('skipped' in build) say(`build skipped: ${build.skipped}`);
	else {
		const buildStart = Date.now();
		const built = quiet(build.command, target);
		say(built.status === 0 ? `build done (${Date.now() - buildStart} ms)` : `warning: ${build.command.join(' ')} failed (${built.error?.message ?? `exit ${built.status}`}): run it in ${target} by hand`);
	}
} catch (error) {
	say(`warning: setup stopped: ${errorMessage(error)}`);
}
console.log(target);
