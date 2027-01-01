#!/usr/bin/env bun
// The Brainstorm session's workspace tool (the user, 2026-12-09: it may "full edit" in its Brainstorm workspace, "dont touch edit in outer place"; specs/addons/chat-engine.md,
// "The Brainstorm workspace"). Run only by the dashboard's Brainstorm session (DASHBOARD_ASK_PROJECT names its project); the chat host lets this one command run outside Claude Code's
// sandbox because it runs everything it starts under its own operating system profile: writes only in the workspace, no network but a band of loopback ports, no secret read.
//   bun $AGENT_PLANNER_HOME/apps/cli/brainstorm-workspace.ts status
//   bun ... clone <repo name>              a plain local clone of one of the project's repos into the workspace (own history, no remote, node_modules copied)
//   bun ... fetch <https url> [--out <name>]   one file downloaded into downloads/ (GET only, https, public hosts, 50 MB); data only comes in
//   bun ... clone-url <https git url>      a shallow clone of a public repo (no credential, 200 MB, no remote left: it cannot push)
//   bun ... run [--cwd <folder>] [--timeout <s>] '<shell command>'    any command with its folder and every write inside the workspace (default 120 s, at most 600 s)
//   bun ... serve <clone folder> [--seconds <n>]     the clone's dashboard with the fakes, scratch data and a loopback port; stops by itself (default 30 min)
//   bun ... stop [<clone folder>]          stop one throwaway dashboard, or all
//   bun ... shot (<http://127.0.0.1:port/> | <file.html>) --out <name.png> [--width <px>] [--height <px>] [--dark]
//   bun ... clean                          stop everything and empty the workspace
// Exit codes: 0 done, 1 refused or failed (the command's own code for `run`), 2 bad usage.

import { realpathSync } from 'node:fs';
import { WORKSPACE_COMMANDS, WORKSPACE_NAME_ARG, WORKSPACE_URL_ARG, WORKSPACE_SWITCHES, WORKSPACE_USAGE, WORKSPACE_VALUE_FLAGS } from '@agent-planner/core/domain/brainstorm-workspace-commands.ts';
import { errorMessage } from '@agent-planner/core/storage/fs-safe.ts';
import { cleanCommand, cloneCommand, runCommand, serveCommand, shotCommand, statusCommand, stopCommand, superviseCommand } from './src/brainstorm-workspace/commands.ts';
import { cloneUrlCommand, fetchCommand } from './src/brainstorm-workspace/downloads.ts';
import { openWorld, Refusal } from './src/brainstorm-workspace/world.ts';

const [subcommand = '', ...args] = process.argv.slice(2);
const usage = `usage: brainstorm-workspace.ts ${WORKSPACE_COMMANDS.map((name) => WORKSPACE_USAGE[name]).join(' | ')}`;

/** The options and the positional words of a subcommand: only its own options (WORKSPACE_VALUE_FLAGS, WORKSPACE_SWITCHES), each at most once. */
function parse(name: string): { options: Record<string, string>; switches: Set<string>; words: string[] } {
	const valueFlags = WORKSPACE_VALUE_FLAGS[name] ?? [];
	const switchFlags = WORKSPACE_SWITCHES[name] ?? [];
	const options: Record<string, string> = {};
	const switches = new Set<string>();
	const words: string[] = [];
	for (let at = 0; at < args.length; at++) {
		const word = args[at] ?? '';
		if (valueFlags.includes(word)) {
			if (at + 1 >= args.length || word in options) throw new Refusal(`${word} needs one value\n${usage}`);
			options[word] = args[++at] ?? '';
		} else if (switchFlags.includes(word)) switches.add(word);
		else if (word.startsWith('--') && name !== 'run') throw new Refusal(`${name} does not take ${word}\n${usage}`);
		else words.push(word);
	}
	return { options, switches, words };
}

try {
	if (subcommand === '_supervise') {
		// The wrapper's own detached supervisor of a throwaway dashboard: its parameters are a file the wrapper wrote in its runtime folder (nothing the session can write).
		await superviseCommand(realpathSync(args[0] ?? ''));
	} else {
		if (!WORKSPACE_COMMANDS.includes(subcommand)) throw new Refusal(usage);
		const { options, switches, words } = parse(subcommand);
		const nameRule = WORKSPACE_NAME_ARG[subcommand];
		const expected = subcommand === 'run' || subcommand === 'shot' || WORKSPACE_URL_ARG.includes(subcommand) ? 1 : nameRule ? (nameRule.required ? 1 : Math.min(words.length, 1)) : 0;
		if (words.length !== expected) throw new Refusal(`${subcommand} takes ${expected === 0 ? 'no words' : 'one word'} (the shell command goes in single quotes)\n${usage}`);
		const world = openWorld();
		let output = '';
		let code = 0;
		if (subcommand === 'status') output = statusCommand(world);
		else if (subcommand === 'clone') output = await cloneCommand(world, words[0] ?? '');
		else if (subcommand === 'fetch') output = await fetchCommand(world, words[0] ?? '', options['--out']);
		else if (subcommand === 'clone-url') output = await cloneUrlCommand(world, words[0] ?? '');
		else if (subcommand === 'run') {
			const result = await runCommand(world, words[0] ?? '', { cwd: options['--cwd'], timeout: options['--timeout'] });
			output = result.output;
			code = result.code;
		} else if (subcommand === 'serve') output = await serveCommand(world, words[0] ?? '', { seconds: options['--seconds'], script: realpathSync(process.argv[1] ?? '') });
		else if (subcommand === 'stop') output = stopCommand(world, words[0]);
		else if (subcommand === 'shot') output = await shotCommand(world, words[0] ?? '', { out: options['--out'], width: options['--width'], height: options['--height'], dark: switches.has('--dark') });
		else if (subcommand === 'clean') output = await cleanCommand(world);
		process.stdout.write(output.endsWith('\n') || output === '' ? output : `${output}\n`);
		process.exit(code);
	}
} catch (error) {
	console.error(error instanceof Refusal ? error.message : `brainstorm-workspace.ts: ${errorMessage(error)}`);
	process.exit(error instanceof Refusal && error.message.startsWith('usage:') ? 2 : 1);
}
