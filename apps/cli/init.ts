#!/usr/bin/env bun
// Set up a project to use this dashboard: create <project dir>/.agents/dashboard/{plans,.runtime} (idempotent,
// never overwrites anything, never creates a plan -- plans.ts create does that from an agent session), and
// print (or merge) the .claude/settings.local.json env + hooks block that points the project's hooks at this
// code repo (AGENT_PLANNER_HOME) and at the project's own data folder (AGENT_PLANNER_DATA).
//   node apps/cli/init.ts <project dir> [--port <n>] [--write-settings]
// Default is print-only; the JSON is printed between the lines "--- settings.local.json ---" / "--- end ---" so a script can extract it.
// --write-settings merges it into <project dir>/.claude/settings.local.json, keeping every key and hook that is not the dashboard's own
// old hook command (oldHookCommands), so running it again is a no-op.
//   node apps/cli/init.ts [<project dir>] --orca-setup [--write]      (the project dir defaults to the current folder here)
// --orca-setup does only this, for peer sessions in child worktrees: it prints the `scripts.setup` block for the project's tracked orca.yaml
// (apps/cli/src/orca-setup.ts), and how to set AGENT_PLANNER_HOME and Orca's wait-for-setup policy. --write adds the block to orca.yaml (creating
// it when missing); nothing else ever edits that file. It refuses (exit 2) when orca.yaml already has a setup script, which only its owner merges.
//   node apps/cli/init.ts --project <id> --home [<name>=]<dir> --repo <name>=<dir>... [--context <name>=<rel>]... [--title "<t>"] [--port <n>] [--dry-run]
//   node apps/cli/init.ts --check --project <id>      node apps/cli/init.ts --discover <root>...
// The project mode sets up one shared dashboard for a project whose code is in several git repos (src/init-project.ts); --check and --discover only read.
// It also registers the repo on the machine's list of dashboards (the machine server serves it; no port is chosen) and links PROJECT_SKILLS into the project; what each
// step does: specs/setup/install.md. It needs no session or trace id, and exits 2 when <project dir> does not exist or is not a directory.

import { appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync, statSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import { HOME_DIR } from '@agent-planner/core/storage/locations.ts';
import { errorMessage, readJsonFile, writeFileAtomic } from '@agent-planner/core/storage/fs-safe.ts';
import { DEFAULT_PORT } from '@agent-planner/core/integrations/daemon.ts';
import { addDashboard, dashboardsFile } from '@agent-planner/core/storage/dashboard-list.ts';
import { machineDashboardUrl, machinePort } from '@agent-planner/core/integrations/machine-server.ts';
import { parsePort } from './src/dashboard-port.ts';
import { objectFields } from '@agent-planner/core/storage/json-fields.ts';
import { ORCA_SETUP_BLOCK, addOrcaSetup } from './src/orca-setup.ts';
import { gitExcludeFile, mergeSettings, pointsAt, readExclude, settingsBlockFor, settingsProblem, skillsFolderInRepo, upgradeOldHooks } from '@agent-planner/core/integrations/repo-settings.ts';
import { PROJECT_SKILLS, isProjectMode, projectListing, readSettings, runProjectMode } from './src/init-project.ts';

// The context library is personal to this machine and never shared through git: the whole folder is ignored.
// `projects/*/brainstorm/` is every project's Brainstorm workspace (specs/addons/chat-engine.md, "The Brainstorm workspace"): local only, never committed.
const GITIGNORE_LINES = ['.agents/dashboard/.runtime/', '.agents/dashboard/plans/*/dashboard.db*', '.agents/dashboard/library/', '.agents/dashboard/projects/*/brainstorm/'];

/** Links each of PROJECT_SKILLS into the project's .claude/skills/ when missing, and keeps each link out of git; returns the lines to print. */
function linkSkills(projectDir: string): string[] {
	const lines: string[] = [];
	const exclude = gitExcludeFile(projectDir);
	for (const name of PROJECT_SKILLS) {
		const target = path.join(HOME_DIR, 'skills', name);
		const link = path.join(projectDir, '.claude', 'skills', name);
		const relative = path.join('.claude', 'skills', name);
		const skillsFolder = skillsFolderInRepo(projectDir);
		if (skillsFolder === null) {
			lines.push(`warning: ${path.join('.claude', 'skills')} links outside the repo, so ${relative} is not linked: link it by hand`);
			continue;
		}
		// Where the link really lands: the exclude line must name that path for git to ignore it.
		const excludePath = path.join(skillsFolder, name);
		let exists = true;
		try {
			lstatSync(link);
		} catch {
			exists = false;
		}
		if (exists && !pointsAt(link, target)) {
			lines.push(`warning: ${relative} already exists and is not a link to ${target}, so another skill holds the name "${name}": left alone`);
			continue;
		}
		if (!exists) {
			mkdirSync(path.dirname(link), { recursive: true });
			symlinkSync(target, link);
			lines.push(`linked ${relative} -> ${target}`);
		} else lines.push(`${relative} already links to ${target}, left alone`);
		if (!exclude) continue;
		mkdirSync(path.dirname(exclude), { recursive: true });
		// A symlinked or oversized exclude file is not read as empty: an append would follow the link into a file this repo does not own.
		const read = readExclude(exclude);
		if ('problem' in read) {
			lines.push(`warning: ${exclude} is ${read.problem}, so ${relative} is not added to it: add that line by hand`);
			continue;
		}
		const current = read.text;
		if (current.split('\n').includes(excludePath)) continue;
		appendFileSync(exclude, `${current === '' || current.endsWith('\n') ? '' : '\n'}${excludePath}\n`);
		lines.push(`added ${excludePath} to ${path.relative(projectDir, exclude)}`);
	}
	return lines;
}

/** Why --write-settings may not merge into the settings file (invalid JSON, a symlink, not an object, a value the merge would lose), or null. */
function settingsFileProblem(): string | null {
	const read = readSettings(projectDir);
	if (read.state === 'bad') return `${settingsPath} is ${read.reason}, so it is left for you to fix`;
	const unmergeable = read.state === 'ok' ? settingsProblem(read.value) : null;
	return unmergeable ? `${settingsPath} holds ${unmergeable}, so it is left for you to fix` : null;
}

function usageExit(message: string): never {
	console.error(message);
	process.exit(2);
}

const USAGE = 'usage: init.ts <project dir> [--port <n>] [--write-settings]\n       init.ts [<project dir>] --orca-setup [--write]';

function parseArgs(argv: readonly string[]): { projectArg: string | undefined; port: string | undefined; writeSettings: boolean; orcaSetup: boolean; write: boolean } {
	let projectArg: string | undefined;
	let port: string | undefined;
	let writeSettings = false;
	let orcaSetup = false;
	let write = false;
	for (let i = 0; i < argv.length; i += 1) {
		if (argv[i] === '--port') port = argv[++i];
		else if (argv[i] === '--write-settings') writeSettings = true;
		else if (argv[i] === '--orca-setup') orcaSetup = true;
		else if (argv[i] === '--write') write = true;
		else if (projectArg === undefined) projectArg = argv[i];
		else usageExit(`unexpected argument "${argv[i]}"\n${USAGE}`);
	}
	if (write && !orcaSetup) usageExit(`--write goes with --orca-setup (the settings file is --write-settings)\n${USAGE}`);
	if (orcaSetup && (writeSettings || port)) usageExit(`--orca-setup does only the orca.yaml setup block: run it apart from --port and --write-settings\n${USAGE}`);
	return { projectArg, port, writeSettings, orcaSetup, write };
}

/** --orca-setup: prints the orca.yaml block and the two settings it needs; with --write, adds the block to orca.yaml. */
function orcaSetup(projectDir: string, write: boolean): void {
	const yamlPath = path.join(projectDir, 'orca.yaml');
	console.log('--- orca.yaml ---');
	console.log(ORCA_SETUP_BLOCK.trimEnd());
	console.log('--- end ---');
	console.log('');
	if (write) {
		const edit = addOrcaSetup(existsSync(yamlPath) ? readFileSync(yamlPath, 'utf8') : null);
		if (edit.outcome === 'refused') usageExit(`left ${yamlPath} alone: ${edit.reason}`);
		if (edit.outcome === 'unchanged') console.log(`${yamlPath} already runs worktree-setup.ts, left alone`);
		else {
			writeFileAtomic(yamlPath, edit.text);
			console.log(`wrote the setup block to ${yamlPath} (commit it: the block is shared with the team and holds no absolute path)`);
		}
		console.log('');
	}
	console.log('next steps (Orca runs the block in every new worktree of this repo, so a peer\'s child worktree gets .env, .claude/settings.local.json and node_modules):');
	if (!write) console.log(`  - add the block above to ${yamlPath} (or rerun with --orca-setup --write)`);
	console.log(`  - set AGENT_PLANNER_HOME where Orca's setup shell sees it, for example in ~/.zshenv:  export AGENT_PLANNER_HOME="${HOME_DIR}"`);
	console.log('  - in Orca, set this repo\'s setup policy (setupAgentStartupPolicy) to wait-for-setup: the default start-immediately can start Claude before its settings file is linked, and the peer then never links to its plan');
	console.log('  - optional: list more untracked paths to link, one per line, in <data folder>/worktree-links.txt');
}

/**
 * Puts the repo on the machine's list of dashboards (init.ts is the user's setup command, so it needs no session or trace id). Every listed
 * dashboard is served by the one machine server (plan j-one-port, D2): no port is chosen per repo, and the message names its /d/<name>/ URL.
 * --port is kept for a server of one data folder (a test, the harness eval's stand-in). A repo that may not be listed (a linked worktree) is
 * set up all the same.
 */
function registerDashboard(): { message: string } | null {
	try {
		const { entry, created } = addDashboard({ projectDir, port: port === undefined ? DEFAULT_PORT : Number(port) });
		return { message: `${created ? 'added' : 'kept'} ${entry.name} on the list of dashboards (${dashboardsFile()}): the machine server serves it at ${machineDashboardUrl(machinePort(), entry.name)}` };
	} catch (err) {
		console.log(`not added to the list of dashboards: ${errorMessage(err)}`);
		return null;
	}
}

// A project across repos is its own mode (src/init-project.ts); it runs before the single-repo parser, which would read its flags as folders.
const argv = process.argv.slice(2);
if (isProjectMode(argv)) process.exit(runProjectMode(argv));

const { projectArg, port, writeSettings, orcaSetup: orcaSetupOnly, write } = parseArgs(process.argv.slice(2));
if (port !== undefined) {
	const parsed = parsePort(port);
	if ('problem' in parsed) usageExit(parsed.problem);
}
if (!projectArg && !orcaSetupOnly) usageExit(USAGE);

const projectDir = path.resolve(projectArg ?? '.');
if (!existsSync(projectDir) || !statSync(projectDir).isDirectory()) usageExit(`no such project directory: ${projectDir}`);
if (orcaSetupOnly) {
	orcaSetup(projectDir, write);
	process.exit(0);
}

// A repo of a project shares that project's dashboard: a data folder of its own here would detach it, and project mode would refuse it from then on.
const listing = projectListing(projectDir);
if (listing) {
	console.error(`refused: ${projectDir} is a repo of ${listing.text}, so it shares that dashboard: change it with  init.ts --project ${listing.id} --home <dir> --repo <name>=<dir>...  (init.ts --check --project ${listing.id} shows what is set up)`);
	process.exit(1);
}

const settingsPath = path.join(projectDir, '.claude', 'settings.local.json');
if (writeSettings) {
	const problem = settingsFileProblem();
	if (problem) {
		console.error(`refused: ${problem}`);
		process.exit(1);
	}
}

const dataDir = path.join(projectDir, '.agents', 'dashboard');
mkdirSync(path.join(dataDir, 'plans'), { recursive: true });
mkdirSync(path.join(dataDir, '.runtime'), { recursive: true });

const listed = registerDashboard();
const block = settingsBlockFor({ homeDir: HOME_DIR, dataDir, port });

console.log(`created ${path.relative(projectDir, dataDir) || dataDir}/{plans,.runtime} (left alone if they already existed)`);
if (listed) console.log(listed.message);
console.log('');
for (const line of linkSkills(projectDir)) console.log(line);
console.log('');
console.log('--- settings.local.json ---');
console.log(JSON.stringify(block, null, 2));
console.log('--- end ---');
console.log('');
console.log('.gitignore lines to add (project root):');
for (const line of GITIGNORE_LINES) console.log(`  ${line}`);
console.log('');

if (writeSettings) {
	// Read again here, as a session may have changed the file since the check above.
	const problem = settingsFileProblem();
	if (problem) {
		console.error(`refused: ${problem}`);
		process.exit(1);
	}
	mkdirSync(path.dirname(settingsPath), { recursive: true });
	const read = readSettings(projectDir);
	const { merged, changes } = mergeSettings(read.state === 'ok' ? read.value : {}, block);
	writeFileAtomic(settingsPath, `${JSON.stringify(merged, null, 2)}\n`);
	console.log(`wrote ${settingsPath}`);
	for (const key of changes.envSet) console.log(`  env.${key} = ${merged.env[key]}`);
	for (const event of changes.hooksAdded) console.log(`  added ${event} hook`);
	for (const { event, from, to, replaced } of changes.hooksUpgraded) console.log(replaced ? `  upgraded ${event} hook: ${from} -> ${to}` : `  removed the old ${event} hook ${from} (${to} is already there)`);
	for (const event of changes.hooksUnchanged) console.log(`  ${event} hook already present, left alone`);
	console.log('');
	console.log('next steps:');
	console.log('  1. add the .gitignore lines above to the project\'s .gitignore');
	console.log('  2. start a Claude session in the project: the SessionStart hook brings the dashboard up');
	console.log('  3. from that session, create the first plan:  bun "$AGENT_PLANNER_HOME/apps/cli/plans.ts" create <id> "<title>" --trace new');
} else {
	const hooksOnDisk = existsSync(settingsPath) ? objectFields(objectFields(readJsonFile(settingsPath, null))?.hooks) : null;
	const outdated = hooksOnDisk ? upgradeOldHooks({ ...hooksOnDisk }) : [];
	if (outdated.length) {
		console.log(`old dashboard hook commands in ${settingsPath} (the files they run are gone, so these hooks fail; --write-settings upgrades them in place):`);
		for (const { event, from } of outdated) console.log(`  ${event}: ${from}`);
		console.log('');
	}
	console.log('next steps:');
	console.log(`  1. merge the JSON above into ${settingsPath} (or rerun with --write-settings to do it for you)`);
	console.log('  2. add the .gitignore lines above to the project\'s .gitignore');
	console.log('  3. start a Claude session in the project: the SessionStart hook brings the dashboard up');
	console.log('  4. from that session, create the first plan:  bun "$AGENT_PLANNER_HOME/apps/cli/plans.ts" create <id> "<title>" --trace new');
}
