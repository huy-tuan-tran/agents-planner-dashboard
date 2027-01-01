// init.ts for a project whose code is in several git repos (specs/setup/projects-and-repos.md, "A project across repos"): one shared dashboard whose data folder
// lives in the home repo, every member repo's settings pointing at it, and the project's repos and context entry files listed in project.json.
//   init.ts --project <id> --home [<name>=]<dir> --repo <name>=<dir>... [--context <name>=<rel>]... [--title "<t>"] [--port <n>] [--dry-run]
//   init.ts --check --project <id>        read-only: does every repo reach the one dashboard, do the docs name real paths, what a session starts with
//   init.ts --discover <root>...          read-only: the git repos up to two levels below each root, with their origin remote
// The checks and the steps are core's (integrations/project-setup.ts, shared with the page's project form); this file parses the arguments and
// prints. It needs no session or trace id: the project's own history and trace events carry $CLAUDE_CODE_SESSION_ID, else "init".

import { existsSync, readdirSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { projectContextLines } from '@agent-planner/core/domain/project-context-lines.ts';
import { projectDocLines } from '@agent-planner/core/domain/project-doc-lines.ts';
import { SESSION_RE } from '@agent-planner/core/domain/trace.ts';
import { readDashboards } from '@agent-planner/core/storage/dashboard-list.ts';
import { isRealDir, readFileCapped } from '@agent-planner/core/storage/fs-safe.ts';
import { objectFields } from '@agent-planner/core/storage/json-fields.ts';
import { HOME_DIR, dataDir as dataDirFromEnv, gitCheckoutOf, projectDir } from '@agent-planner/core/storage/locations.ts';
import { sessionRepo } from '@agent-planner/core/storage/project-repos.ts';
import { readProject } from '@agent-planner/core/storage/projects.ts';
import type { ProjectRepo } from '@agent-planner/core/types/projects.ts';
import { DEFAULT_PORT } from '@agent-planner/core/integrations/daemon.ts';
import { HOME_ONLY_SKILL, PROJECT_SKILLS, SETTINGS_FILE, git, isIgnored, planProjectSetup, readSettings, realOr, reposBelow, runSetupSteps, stripCredentials } from '@agent-planner/core/integrations/project-setup.ts';
import { pointsAt } from '@agent-planner/core/integrations/repo-settings.ts';
import { parsePort } from './dashboard-port.ts';

export { PROJECT_SKILLS, projectListing, readSettings } from '@agent-planner/core/integrations/project-setup.ts';

export const PROJECT_USAGE = [
	'usage: init.ts --project <id> --home [<name>=]<dir> --repo <name>=<dir>... [--context <name>=<rel>]... [--title "<title>"] [--port <n>] [--dry-run]',
	'       init.ts --check --project <id>',
	'       init.ts --discover <root>...',
].join('\n');

const PROJECT_FLAGS = ['--project', '--home', '--repo', '--context', '--title', '--check', '--discover', '--dry-run'];

export const isProjectMode = (argv: readonly string[]): boolean => argv.some((arg) => PROJECT_FLAGS.includes(arg));

interface Options {
	project: string | undefined;
	home: string | undefined;
	repos: string[];
	context: string[];
	title: string | undefined;
	port: string | undefined;
	dryRun: boolean;
	check: boolean;
	discover: string[] | null;
}

function usageExit(message: string): never {
	console.error(`${message}\n${PROJECT_USAGE}`);
	process.exit(2);
}

function parseOptions(argv: readonly string[]): Options {
	const options: Options = { project: undefined, home: undefined, repos: [], context: [], title: undefined, port: undefined, dryRun: false, check: false, discover: null };
	const value = (i: number): string => {
		const next = argv[i + 1];
		if (next === undefined || next.startsWith('--')) usageExit(`${argv[i]} needs a value`);
		return next;
	};
	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i] as string;
		if (arg === '--project') options.project = value(i++);
		else if (arg === '--home') options.home = value(i++);
		else if (arg === '--repo') options.repos.push(value(i++));
		else if (arg === '--context') options.context.push(value(i++));
		else if (arg === '--title') options.title = value(i++);
		else if (arg === '--port') options.port = value(i++);
		else if (arg === '--check') options.check = true;
		else if (arg === '--dry-run') options.dryRun = true;
		else if (arg === '--discover') {
			options.discover = [];
			while (argv[i + 1] !== undefined && !(argv[i + 1] as string).startsWith('--')) options.discover.push(argv[++i] as string);
			if (options.discover.length === 0) usageExit('--discover needs at least one root folder');
		} else usageExit(`unexpected argument "${arg}"`);
	}
	return options;
}

const FILE_CAP = 1024 * 1024;

// --- --check ---------------------------------------------------------------------------------------------------------------

/** The data folder the check reads: the environment's, else the one the current repo's settings name, else the one found above the folder. */
function locateData(): string | null {
	const env = process.env;
	const configured = env.DASHBOARD_PLANS_BASE || env.DASHBOARD_DATA_DIR || env.AGENT_PLANNER_DATA;
	if (configured) return path.resolve(configured);
	const folder = env.CLAUDE_PROJECT_DIR || process.cwd();
	const checkout = gitCheckoutOf(folder);
	const settings = readSettings(checkout?.mainCheckout ?? folder);
	const named = settings.state === 'ok' ? objectFields(settings.value.env)?.AGENT_PLANNER_DATA : undefined;
	if (typeof named === 'string' && path.isAbsolute(named)) return named;
	try {
		return dataDirFromEnv(env);
	} catch {
		return null;
	}
}

/** A backticked `<repo>/<path>` a doc names does not count when it escapes its repo, by `..` or by a symlink, so it never vouches for a file outside it. */
function existsInRepo(repoDir: string, rel: string, folder: boolean): boolean {
	const target = path.resolve(repoDir, rel);
	const inside = (root: string, file: string) => !path.relative(root, file).startsWith('..') && !path.isAbsolute(path.relative(root, file));
	if (!inside(repoDir, target)) return false;
	try {
		const real = realpathSync(target);
		if (!inside(realpathSync(repoDir), real)) return false;
		return folder ? statSync(real).isDirectory() : true;
	} catch {
		return false;
	}
}

/** The problems of a project's docs: each backticked `<repo>/<path>` span (a repo of the project) names a path that exists in that repo. null when there are no docs. */
function docProblems(data: string, projectId: string, repos: readonly ProjectRepo[]): string[] | null {
	const folder = path.join(projectDir(data, projectId), 'docs');
	let names: string[] = [];
	try {
		names = readdirSync(folder).filter((name) => name.endsWith('.md')).sort();
	} catch {
		return null;
	}
	if (!names.length) return null;
	const problems: string[] = [];
	for (const name of names) {
		const read = readFileCapped(path.join(folder, name), FILE_CAP);
		if (read.status !== 'read') {
			problems.push(`${name}: cannot be read (${read.status === 'refused' ? read.reason : read.status})`);
			continue;
		}
		const seen = new Set<string>();
		for (const match of read.text.matchAll(/`([^`\n]+)`/g)) {
			const span = match[1] ?? '';
			const slash = span.indexOf('/');
			const repo = repos.find((candidate) => candidate.name === span.slice(0, Math.max(slash, 0)));
			if (!repo || /[*<]/.test(span) || seen.has(span) || !isRealDir(repo.path)) continue;
			seen.add(span);
			const rel = span.slice(slash + 1);
			if (rel && !existsInRepo(repo.path, rel, rel.endsWith('/'))) problems.push(`${name}: ${span} does not exist`);
		}
	}
	return problems;
}

function checkProject(projectId: string): number {
	const base = locateData();
	if (!base || !isRealDir(base)) {
		console.error('no dashboard data folder: run this from the home or a member repo of the project, or set AGENT_PLANNER_DATA');
		return 1;
	}
	const data = realOr(base);
	const project = readProject(data, projectId);
	if (!project) {
		console.log(`project ${projectId}: FAIL not found in ${data}`);
		return 1;
	}
	const repos = project.repos;
	if (!repos) {
		console.log(`project ${projectId}: FAIL project.json lists no repos (or its list is invalid), so it is the home alone: run init.ts --project ${projectId} --home <dir> --repo <name>=<dir>...`);
		return 1;
	}
	const home = repos.find((repo) => repo.home);
	const entry = readDashboards().entries.find((candidate) => candidate.dataDir === data);
	let failed = false;
	const report = (name: string, problems: string[]) => {
		console.log(problems.length ? `${name}: FAIL ${problems.join('; ')}` : `${name}: ok`);
		if (problems.length) failed = true;
	};
	const homeSettings = home ? readSettings(home.path) : null;
	const homePort = homeSettings?.state === 'ok' ? objectFields(homeSettings.value.env)?.DASHBOARD_PORT : undefined;
	// A listed project is served by the machine server, whose port is no repo's setting (plan j-one-port, D2): DASHBOARD_PORT is checked only
	// for an entry with a port of its own (--port: a server of one data folder, a test).
	const wantPort = entry ? (entry.port === DEFAULT_PORT ? null : String(entry.port)) : typeof homePort === 'string' ? homePort : undefined;
	for (const repo of repos) {
		const problems: string[] = [];
		if (!isRealDir(repo.path)) problems.push(`folder ${repo.path} is missing`);
		else {
			const settings = readSettings(repo.path);
			if (settings.state !== 'ok') problems.push(`${SETTINGS_FILE} is ${settings.state === 'missing' ? 'missing' : settings.reason}`);
			else {
				const env = objectFields(settings.value.env);
				const dataSetting = env?.AGENT_PLANNER_DATA;
				if (typeof dataSetting !== 'string' || realOr(dataSetting) !== data) problems.push(`AGENT_PLANNER_DATA is ${typeof dataSetting === 'string' ? dataSetting : 'unset'}, want ${data}`);
				const portSetting = env?.DASHBOARD_PORT;
				if (wantPort !== null && portSetting !== wantPort) problems.push(`DASHBOARD_PORT is ${typeof portSetting === 'string' ? portSetting : 'unset'}, want ${wantPort ?? 'the home\'s port'}`);
			}
			const skills = repo.home && existsSync(path.join(HOME_DIR, 'skills', HOME_ONLY_SKILL)) ? [...PROJECT_SKILLS, HOME_ONLY_SKILL] : PROJECT_SKILLS;
			for (const skill of skills) if (!pointsAt(path.join(repo.path, '.claude', 'skills', skill), path.join(HOME_DIR, 'skills', skill))) problems.push(`skill ${skill} is not linked`);
			if (repo.home) {
				if (!entry) problems.push('the data folder is not on the list of dashboards');
				if (!isIgnored(repo.path, '.agents/dashboard/plans')) problems.push('the data folder is not excluded from git');
			}
			for (const file of project.context?.[repo.name] ?? []) if (!existsSync(path.join(repo.path, file))) problems.push(`context ${file} is missing`);
		}
		report(repo.name, problems);
	}
	// The repos decide the result. A run from a git repo the project does not list gets a note (a repo the user may have meant to add), and a
	// run from any other folder (the dashboard's own repo, say) says nothing about where it ran.
	const docs = docProblems(data, projectId, repos);
	if (docs === null) console.log(`docs: none yet (write them with docs.ts add --project ${projectId}, project-init step 5)`);
	else report('docs', docs);
	// What a fresh session in the repo this runs from (else the home) will read first, so a wrong context entry shows before a session meets it.
	const here = sessionRepo(repos);
	const previewRepo = here ?? home ?? repos[0];
	if (previewRepo) {
		console.log(`a fresh session in ${previewRepo.name} starts with:`);
		for (const line of [...projectContextLines(data, projectId, previewRepo), ...projectDocLines(data, projectId)]) console.log(`  ${line}`);
	}
	const folder = process.env.CLAUDE_PROJECT_DIR || process.cwd();
	if (!here && gitCheckoutOf(folder)) console.log(`${folder}: note: not a repo of project ${projectId} (repos: ${repos.map((repo) => repo.name).join(', ')}); add it with --repo if it belongs`);
	return failed ? 1 : 0;
}

// --- --discover ------------------------------------------------------------------------------------------------------------

function discover(roots: readonly string[]): number {
	let missing = false;
	for (const root of roots) {
		const folder = path.resolve(root);
		if (!isRealDir(folder)) {
			console.error(`no such folder: ${folder}`);
			missing = true;
			continue;
		}
		for (const repo of reposBelow(folder)) {
			const origin = git(repo, ['remote', 'get-url', 'origin']);
			console.log(`${repo}  ${origin.status === 0 && origin.stdout.trim() ? stripCredentials(origin.stdout.trim()) : '(no origin)'}`);
		}
	}
	return missing ? 1 : 0;
}

// --- entry point -----------------------------------------------------------------------------------------------------------

export function runProjectMode(argv: readonly string[]): number {
	const options = parseOptions(argv);
	if (options.discover) {
		if (options.project || options.home || options.repos.length || options.context.length || options.check || options.dryRun) usageExit('--discover takes only root folders');
		return discover(options.discover);
	}
	if (options.check) {
		if (!options.project) usageExit('--check needs --project <id>');
		if (options.home || options.repos.length || options.context.length || options.title !== undefined || options.port !== undefined || options.dryRun) usageExit('--check only reads: it takes --project <id> and nothing else');
		return checkProject(options.project);
	}
	if (!options.project || !options.home) usageExit('--project and --home are both needed');
	if (options.port !== undefined) {
		const parsed = parsePort(options.port);
		if ('problem' in parsed) usageExit(parsed.problem);
	}
	const session = SESSION_RE.test(process.env.CLAUDE_CODE_SESSION_ID ?? '') ? (process.env.CLAUDE_CODE_SESSION_ID as string) : 'init';
	const { refusals, steps } = planProjectSetup({ project: options.project, home: options.home, repos: options.repos, context: options.context, title: options.title, port: options.port, session });
	if (refusals.length) {
		for (const refusal of refusals) console.error(refusal);
		console.error(`nothing written: ${refusals.length} refusal${refusals.length === 1 ? '' : 's'}`);
		return 1;
	}
	return runSetupSteps(steps, options.dryRun, (line) => (line.error ? console.error : console.log)(line.text)).status;
}
