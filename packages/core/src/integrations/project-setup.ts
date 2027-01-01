// Setting up a project whose code is in several git repos (specs/setup/projects-and-repos.md, "A project across repos"): one shared dashboard whose data folder
// lives in the home repo, every member repo's settings pointing at it, and the project's repos and context entry files listed in project.json.
// planProjectSetup runs every check before the first write and returns all refusals (nothing is written then), else the steps; runSetupSteps
// applies them (or, for a dry run, says what each would do), one line per step, "unchanged" when a rerun finds it done. init.ts --project and
// the page's project form (plan j-one-port, j-17) both go through here.

import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readdirSync, statSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { appendTraceEvent, newTraceId } from '../domain/trace.ts';
import { DASHBOARD_LIST_MAX_ENTRIES, addDashboard, checkEntry, nameFromFolder, readDashboards } from '../storage/dashboard-list.ts';
import { errorMessage, isRealDir, readFileCapped, readJsonCapped, writeFileAtomic, realOrNull } from '../storage/fs-safe.ts';
import { jsonObject, objectFields } from '../storage/json-fields.ts';
import { HOME_DIR, gitCheckoutOf, projectDir } from '../storage/locations.ts';
import { extraPlanDir } from '../storage/plans.ts';
import { validateReposOnDisk } from '../storage/repo-checkout.ts';
import { MAX_PROJECT_REPOS, PROJECT_ID_RE, REPO_NAME_RE, checkContext, checkRepos, createProject, parseProjectFile, readProject, setProjectRepos, setProjectTitle } from '../storage/projects.ts';
import type { ProjectRepo } from '../types/projects.ts';
import type { TraceActor } from '../types/trace.ts';
import { DEFAULT_PORT } from './daemon.ts';
import { gitExcludeFile, mergeSettings, pointsAt, readExclude, settingsBlockFor, settingsProblem, skillsFolderInRepo } from './repo-settings.ts';

/** The skills linked into every repo of a project, and into a repo set up on its own (init.ts). */
export const PROJECT_SKILLS = ['agent-planner', 'verify-cards', 'pause-autopilot', 'status-update', 'context-library', 'repo-specs', 'complete-session', 'apd-session-handoff', 'apd-session-delegate'];
export const HOME_ONLY_SKILL = 'project-init';
const CONTEXT_FILES = ['AGENTS.md', 'CLAUDE.md', 'context-manifest.yml', 'AGENT_CONTEXT.md'];
export const SETTINGS_FILE = path.join('.claude', 'settings.local.json');
const DATA_EXCLUDE_LINE = '.agents/dashboard/';
const FILE_CAP = 1024 * 1024;

/** What a setup is asked to do: the project, its home and repos as `[<name>=]<dir>` and `<name>=<dir>`, `<name>=<rel>` context entries. */
export interface ProjectSetupOptions {
	project: string;
	home: string;
	repos: readonly string[];
	context: readonly string[];
	title?: string | undefined;
	/** A port of its own for the list entry (a server of one data folder, a test); the machine server serves it otherwise. */
	port?: string | undefined;
	/** The session the project's history and trace events name. */
	session: string;
	/** Who asked: an agent through init.ts (the default) or the user through the page's form. */
	actor?: TraceActor;
}

// --- small helpers -------------------------------------------------------------------------------------------------------

export const realOr = (folder: string): string => realOrNull(folder) ?? path.resolve(folder);

const isInside = (inner: string, outer: string): boolean => {
	const relative = path.relative(outer, inner);
	return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
};

/** git with a fixed argument list and no shell, in `dir`. */
export const git = (dir: string, args: readonly string[]) => spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8', timeout: 10000 });

export const isIgnored = (dir: string, relative: string): boolean => git(dir, ['check-ignore', '-q', '--', relative]).status === 0;

/** The lines of an exclude file that planning found usable (see excludeProblem); throws for one that is not, so none is read as empty. */
const linesOf = (file: string): string[] => {
	const read = readExclude(file);
	if ('problem' in read) throw new Error(`${file} is ${read.problem}`);
	return read.text.split('\n');
};

/** Why a repo's .git/info/exclude cannot be edited (a symlink, not a regular file, over 1 MB), or null. */
function excludeProblem(repoDir: string): string | null {
	const exclude = gitExcludeFile(repoDir);
	if (!exclude) return null;
	const read = readExclude(exclude);
	return 'problem' in read ? `${exclude} is ${read.problem}, so its lines are left for you to add` : null;
}

type SettingsRead = { state: 'missing' } | { state: 'ok'; value: Record<string, unknown> } | { state: 'bad'; reason: string };

/** A repo's settings.local.json, which this repo does not own: read capped and without following a link. */
export function readSettings(repoDir: string): SettingsRead {
	const read = readFileCapped(path.join(repoDir, SETTINGS_FILE), FILE_CAP);
	if (read.status === 'missing') return { state: 'missing' };
	if (read.status !== 'read') return { state: 'bad', reason: read.status === 'too-large' ? 'larger than 1 MB' : 'not a regular file' };
	try {
		const parsed = jsonObject(JSON.parse(read.text));
		return parsed ? { state: 'ok', value: parsed } : { state: 'bad', reason: 'not a JSON object' };
	} catch {
		return { state: 'bad', reason: 'not valid JSON' };
	}
}

// A remote URL may carry a user and token; a password can itself hold '@', so the URL parser clears them, and the fallback for anything it
// cannot parse removes everything up to the last '@' before the path. An scp-style remote (git@host:org/repo) names a user, not a secret.
export const stripCredentials = (url: string): string => {
	try {
		const parsed = new URL(url);
		if (!parsed.username && !parsed.password) return url;
		parsed.username = '';
		parsed.password = '';
		return parsed.toString();
	} catch {
		return url.replace(/\/\/[^/\s]*@/, '//');
	}
};

export const repoNameFrom = (folder: string): string => path.basename(folder).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24);

/** `[<name>=]<dir>`: a name only when the text before the first `=` has no slash, so a folder with `=` in its path still works. */
function splitNamed(text: string): { name: string | undefined; dir: string } {
	const match = /^([^=/]+)=(.*)$/.exec(text);
	return match ? { name: match[1] as string, dir: match[2] as string } : { name: undefined, dir: text };
}

const temporaryRoots = (): string[] => [...new Set([path.resolve(tmpdir()), realOr(tmpdir())])];


// --- the steps -----------------------------------------------------------------------------------------------------------

/** One thing init does for one repo or for the project: `change` is null when it is already so (printed as "unchanged"). */
export interface Step {
	label: string;
	change: { done: string; would: string } | null;
	note?: string;
	/** A line printed as it is, in place of "<label>: ..." (a note about a repo that is not part of this run). */
	line?: string;
	apply: () => void;
}

const change = (done: string, would: string) => ({ done, would });

/** One line a setup prints: a step's result, or (`error`) why it failed. */
export interface SetupLine {
	text: string;
	error?: boolean;
}

/**
 * Applies the steps in order (a dry run applies none and says what each would do); stops at the first that fails. Each line goes to `onLine`
 * as its step ends (init.ts prints it then, so a long wait, such as the list's lock, shows where it is). -> the lines and 0, or 1.
 */
export function runSetupSteps(steps: readonly Step[], dryRun: boolean, onLine: (line: SetupLine) => void = () => undefined): { status: number; lines: SetupLine[] } {
	const lines: SetupLine[] = [];
	const say = (line: SetupLine) => {
		lines.push(line);
		onLine(line);
	};
	for (const step of steps) {
		if (step.line) say({ text: step.line });
		else if (step.note) say({ text: `${step.label}: ${step.note}` });
		else if (!step.change) say({ text: `${step.label}: unchanged` });
		else if (dryRun) say({ text: `${step.label}: would ${step.change.would}` });
		else {
			try {
				step.apply();
			} catch (err) {
				say({ text: `${step.label}: failed: ${errorMessage(err)}`, error: true });
				return { status: 1, lines };
			}
			say({ text: `${step.label}: ${step.change.done}` });
		}
	}
	return { status: 0, lines };
}

/** The step that keeps `line` in the repo's .git/info/exclude (a line already there, or an ignore rule that covers `covers`, is enough). */
function excludeStep(label: string, repoDir: string, line: string, covers: string | null): Step {
	const exclude = gitExcludeFile(repoDir);
	const present = !exclude || linesOf(exclude).includes(line) || (covers !== null && isIgnored(repoDir, covers));
	return {
		label,
		change: present ? null : change(`added ${line}`, `add ${line}`),
		apply: () => addExcludeLine(repoDir, line),
	};
}

function addExcludeLine(repoDir: string, line: string): void {
	const exclude = gitExcludeFile(repoDir);
	if (!exclude) return;
	mkdirSync(path.dirname(exclude), { recursive: true });
	const read = readExclude(exclude);
	if ('problem' in read) throw new Error(`${exclude} is ${read.problem}`);
	const current = read.text;
	if (current.split('\n').includes(line)) return;
	writeFileAtomic(exclude, `${current}${current === '' || current.endsWith('\n') ? '' : '\n'}${line}\n`);
}

const lstatOrNull = (file: string): ReturnType<typeof lstatSync> | null => {
	try {
		return lstatSync(file);
	} catch {
		return null;
	}
};

const linkExists = (link: string): boolean => {
	try {
		lstatSync(link);
		return true;
	} catch {
		return false;
	}
};

function skillStep(name: string, repoDir: string, skill: string): Step {
	const target = path.join(HOME_DIR, 'skills', skill);
	const relative = path.join('.claude', 'skills', skill);
	const link = path.join(repoDir, relative);
	// The exclude line names where the link really lands (planning refuses a skills folder that links outside the repo).
	const excludePath = path.join(skillsFolderInRepo(repoDir) ?? path.join('.claude', 'skills'), skill);
	const label = `${name}: skill ${skill}`;
	const exists = linkExists(link);
	if (exists && !pointsAt(link, target)) return { label, change: null, note: `left alone, ${relative} is not a link to ${target}`, apply: () => {} };
	const exclude = gitExcludeFile(repoDir);
	const excluded = !exclude || linesOf(exclude).includes(excludePath);
	return {
		label,
		change: exists && excluded ? null : change(exists ? `excluded ${relative}` : `linked ${relative}`, exists ? `exclude ${relative}` : `link ${relative}`),
		apply: () => {
			if (!exists) {
				mkdirSync(path.dirname(link), { recursive: true });
				symlinkSync(target, link);
			}
			addExcludeLine(repoDir, excludePath);
		},
	};
}

// --- checks before any write ---------------------------------------------------------------------------------------------

interface Member {
	name: string;
	dir: string;
	home: boolean;
}

/** Why `dir` is not the root of a main git checkout, or null. */
function checkoutProblem(dir: string): string | null {
	let dotGit: ReturnType<typeof lstatSync>;
	try {
		dotGit = lstatSync(path.join(dir, '.git'));
	} catch {
		return gitCheckoutOf(dir) ? 'is inside a git checkout but is not its root' : 'is not a git checkout';
	}
	if (!dotGit.isDirectory()) return 'is a linked git worktree or a submodule, not a main checkout';
	const checkout = gitCheckoutOf(dir);
	return checkout && checkout.root === dir && !checkout.linked ? null : 'is not a main git checkout';
}

/** The project of this data folder or of another dashboard on the machine that already lists `repoDir` as one of its repos, or null. */
function listedElsewhere(repoDir: string, ownData: string, ownProject: string, otherData: readonly string[]): { id: string; base: string } | null {
	for (const base of new Set([ownData, ...otherData])) {
		let ids: string[] = [];
		try {
			ids = readdirSync(path.join(base, 'projects'), { withFileTypes: true }).filter((entry) => entry.isDirectory() && PROJECT_ID_RE.test(entry.name)).map((entry) => entry.name);
		} catch {
			continue;
		}
		for (const id of ids) {
			if (base === ownData && id === ownProject) continue;
			const { value } = readJsonCapped(path.join(base, 'projects', id, 'project.json'), FILE_CAP);
			const listed = parseProjectFile(id, value, base).repos?.some((repo) => realOr(repo.path) === repoDir);
			if (listed) return { id, base };
		}
	}
	return null;
}

/** The project of any dashboard on the machine that lists `folder` as a repo, as `project "<id>" of <data folder>` with the id, or null. */
export function projectListing(folder: string): { id: string; base: string; text: string } | null {
	const real = realOr(folder);
	const found = listedElsewhere(real, path.join(real, '.agents', 'dashboard'), '', readDashboards().entries.map((entry) => entry.dataDir));
	return found && { ...found, text: `project "${found.id}" of ${found.base}` };
}

export interface SetupPlan {
	refusals: string[];
	steps: Step[];
}

export function planProjectSetup(options: ProjectSetupOptions): SetupPlan {
	const refusals: string[] = [];
	const refuse = (text: string) => refusals.push(`refused: ${text}`);
	const projectId = options.project;
	if (!PROJECT_ID_RE.test(projectId)) refuse(`project id "${projectId}" must match ${PROJECT_ID_RE.source}`);
	if (options.title !== undefined && options.title.replace(/\s+/g, ' ').trim() === '') refuse('--title is empty');

	// 1. The members as named on the command line.
	const homeArg = splitNamed(options.home);
	const named: { name: string; dir: string; home: boolean }[] = [{ name: homeArg.name ?? repoNameFrom(path.resolve(homeArg.dir)), dir: homeArg.dir, home: true }];
	for (const text of options.repos) {
		const { name, dir } = splitNamed(text);
		if (name === undefined) refuse(`--repo ${text} needs the form <name>=<dir>`);
		else named.push({ name, dir, home: false });
	}
	if (named.length > MAX_PROJECT_REPOS) refuse(`at most ${MAX_PROJECT_REPOS} repos`);
	const members: Member[] = [];
	const seen = new Set<string>();
	for (const { name, dir, home } of named) {
		if (!REPO_NAME_RE.test(name)) refuse(`repo name "${name}" must match ${REPO_NAME_RE.source}${home && homeArg.name === undefined ? ' (pass --home <name>=<dir> to name the home)' : ''}`);
		else if (seen.has(name)) refuse(`repo name "${name}" is used twice`);
		seen.add(name);
		const real = realOrNull(path.resolve(dir));
		if (!real || !isRealDir(real)) refuse(`${name}: ${path.resolve(dir)} is not a folder`);
		else members.push({ name, dir: real, home });
	}

	// 2. Each folder on its own.
	const useTemporary = !process.env.AGENT_PLANNER_REGISTRY;
	for (const { name, dir } of members) {
		const problem = checkoutProblem(dir);
		if (problem) refuse(`${name}: ${dir} ${problem}`);
		else if (useTemporary && temporaryRoots().some((root) => isInside(dir, root))) refuse(`${name}: ${dir} is under the temporary folder`);
	}

	// 3. Between folders: no nesting, except a member inside the home's checkout (but not inside its .agents).
	const home = members.find((member) => member.home);
	for (const a of members) {
		for (const b of members) {
			if (a === b || !isInside(a.dir, b.dir)) continue;
			if (a.dir === b.dir) {
				if (a.name < b.name) refuse(`${a.name} and ${b.name} are the same folder ${a.dir}`);
			} else if (!(b.home && !a.home)) refuse(`${a.name} (${a.dir}) is inside ${b.name} (${b.dir})`);
			else if (isInside(a.dir, path.join(b.dir, '.agents'))) refuse(`${a.name} (${a.dir}) is inside ${b.name}'s .agents folder`);
		}
	}
	if (!home) return { refusals, steps: [] };

	const data = path.join(home.dir, '.agents', 'dashboard');
	const list = readDashboards();
	if (list.problem) refuse(`the list of dashboards ${list.file}: ${list.problem}`);
	const otherData = list.entries.map((entry) => entry.dataDir);
	// What the dashboards list and the project's own writer would refuse at the last step, found now so nothing is half set up.
	const dotAgents = path.join(home.dir, '.agents');
	if (linkExists(path.join(dotAgents, 'planner')) && !linkExists(data)) refuse(`${home.name}: ${path.join(dotAgents, 'planner')} exists, so the home already has its data folder at .agents/planner: move it or name it with AGENT_PLANNER_DATA first`);
	for (const folder of [dotAgents, data]) if (lstatOrNull(folder)?.isSymbolicLink()) refuse(`${home.name}: ${folder} is a symlink, so the data folder would not be at its own path`);
	if (!list.problem) {
		const listedHere = list.entries.some((entry) => entry.dataDir === data);
		if (!listedHere && list.entries.length + list.skipped.length >= DASHBOARD_LIST_MAX_ENTRIES) refuse(`the list of dashboards ${list.file} already holds ${DASHBOARD_LIST_MAX_ENTRIES} dashboards: remove or prune some first`);
		// The entry's own check needs the folder to exist; the port is any valid one, as only the paths are in question.
		if (isRealDir(path.join(data, 'plans')) || isRealDir(path.join(data, '.runtime'))) {
			const checked = checkEntry({ name: nameFromFolder(home.dir), dataDir: data, projectRoot: home.dir, port: 1024, addedAt: new Date().toISOString() });
			if ('reason' in checked) refuse(`${home.name}: the data folder ${data} cannot go on the list of dashboards: ${checked.reason}`);
		}
	}
	const existingFolder = projectDir(data, projectId);
	if (PROJECT_ID_RE.test(projectId) && linkExists(existingFolder) && !readProject(data, projectId)) refuse(`${existingFolder} exists but its project.json is missing or not a usable project file, so it is left for you to fix`);
	if (PROJECT_ID_RE.test(projectId) && !readProject(data, projectId) && existsSync(extraPlanDir(data, projectId))) refuse(`"${projectId}" is a plan id of ${data}: plans and projects share one id space, pick another project id`);

	// 4. What each repo already holds.
	const settingsOf = new Map<string, SettingsRead>();
	for (const member of members) {
		settingsOf.set(member.name, readSettings(member.dir));
		if (!member.home) {
			for (const layout of ['dashboard', 'planner']) {
				if (linkExists(path.join(member.dir, '.agents', layout))) refuse(`${member.name}: ${path.join(member.dir, '.agents', layout)} exists, so ${member.name} has a data folder of its own`);
			}
		}
		if (skillsFolderInRepo(member.dir) === null) refuse(`${member.name}: ${path.join(member.dir, '.claude', 'skills')} links outside the repo, so the skill links would land there: link the skills by hand`);
		const settings = settingsOf.get(member.name);
		if (settings?.state === 'bad') refuse(`${member.name}: ${path.join(member.dir, SETTINGS_FILE)} is ${settings.reason}, so it is left for you to fix`);
		const unmergeable = settings?.state === 'ok' ? settingsProblem(settings.value) : null;
		if (unmergeable) refuse(`${member.name}: ${path.join(member.dir, SETTINGS_FILE)} holds ${unmergeable}, so it is left for you to fix`);
		const named = settings?.state === 'ok' ? objectFields(settings.value.env)?.AGENT_PLANNER_DATA : undefined;
		if (typeof named === 'string' && named !== '' && realOr(named) !== data) refuse(`${member.name}: ${path.join(member.dir, SETTINGS_FILE)} names AGENT_PLANNER_DATA ${named}, another data folder than ${data}`);
		const elsewhere = listedElsewhere(member.dir, data, projectId, otherData);
		if (elsewhere) refuse(`${member.name} (${member.dir}) is already listed in project "${elsewhere.id}" of ${elsewhere.base}`);
		const excluded = excludeProblem(member.dir);
		if (excluded) refuse(`${member.name}: ${excluded}`);
	}

	// 5. The project's repos and context, checked as project.json will hold them.
	const repoList: ProjectRepo[] = members.map((member) => ({ name: member.name, path: member.dir, ...(member.home ? { home: true as const } : {}) }));
	const requested: Record<string, string[]> = {};
	for (const text of options.context) {
		const { name, dir: rel } = splitNamed(text);
		const member = members.find((candidate) => candidate.name === name);
		if (name === undefined || !member) refuse(`--context ${text}: the name must be one of the repos (${members.map((candidate) => candidate.name).join(', ')})`);
		else if (!rel || path.isAbsolute(rel) || rel.split(/[\\/]/).includes('..') || rel.includes('\0')) refuse(`--context ${text}: the path must be relative to the repo, with no ..`);
		else if (!existsSync(path.join(member.dir, rel))) refuse(`--context ${text}: ${path.join(member.dir, rel)} does not exist`);
		else requested[name] = [...(requested[name] ?? []), rel];
	}
	if (refusals.length === 0) {
		const checked = checkRepos(repoList, data);
		if (!checked.ok) refuse(checked.reason);
		else {
			// checkRepos compares the home directory as written, this one by real path (a symlinked home gets past the first only).
			const onDisk = validateReposOnDisk(repoList);
			if (!onDisk.ok) refuse(onDisk.reason);
		}
	}
	if (refusals.length > 0) return { refusals, steps: [] };

	return { refusals, steps: buildSteps({ options, projectId, members, home, data, list, settingsOf, repoList, requested }) };
}

// --- the steps of a plan that passed -------------------------------------------------------------------------------------

function detectedContext(dir: string): string[] {
	return CONTEXT_FILES.filter((file) => {
		const full = path.join(dir, file);
		try {
			if (!statSync(full).isFile()) return false;
		} catch {
			return false;
		}
		return !(file === 'CLAUDE.md' && realOrNull(full) !== null && realOrNull(full) === realOrNull(path.join(dir, 'AGENTS.md')));
	});
}

interface BuildInput {
	options: ProjectSetupOptions;
	projectId: string;
	members: Member[];
	home: Member;
	data: string;
	list: ReturnType<typeof readDashboards>;
	settingsOf: Map<string, SettingsRead>;
	repoList: ProjectRepo[];
	requested: Record<string, string[]>;
}

function buildSteps({ options, projectId, members, home, data, list, settingsOf, repoList, requested }: BuildInput): Step[] {
	const steps: Step[] = [];
	// Every listed dashboard is served by the one machine server (plan j-one-port, D2): no port is chosen per repo. --port is kept for a server of
	// one data folder (a test, the harness eval's stand-in): its entry carries it and the settings name it.
	const port = options.port === undefined ? DEFAULT_PORT : Number(options.port);

	// Home: the data folder, the one list entry, the exclude line.
	const haveData = isRealDir(path.join(data, 'plans')) && isRealDir(path.join(data, '.runtime'));
	steps.push({
		label: `${home.name}: data folder`,
		change: haveData ? null : change('created .agents/dashboard/{plans,.runtime}', 'create .agents/dashboard/{plans,.runtime}'),
		apply: () => {
			mkdirSync(path.join(data, 'plans'), { recursive: true });
			mkdirSync(path.join(data, '.runtime'), { recursive: true });
		},
	});
	const listed = list.entries.find((entry) => entry.dataDir === data);
	steps.push({
		label: `${home.name}: dashboards list`,
		change: listed?.port === port ? null : change(`${listed ? 'updated' : 'added'} the entry, port ${port}`, `${listed ? 'update' : 'add'} the entry, port ${port}`),
		apply: () => void addDashboard({ projectDir: home.dir, port }),
	});
	steps.push(excludeStep(`${home.name}: exclude data folder`, home.dir, DATA_EXCLUDE_LINE, null));

	const block = settingsBlockFor({ homeDir: HOME_DIR, dataDir: data, port: options.port });
	for (const member of members) {
		const existing = settingsOf.get(member.name);
		const before = existing?.state === 'ok' ? existing.value : {};
		const { merged } = mergeSettings(before, block);
		const settingsFile = path.join(member.dir, SETTINGS_FILE);
		const changed = existing?.state !== 'ok' || JSON.stringify(merged) !== JSON.stringify(before);
		const beforeEnv = objectFields(before.env) ?? {};
		const keys = Object.keys(merged.env).filter((key) => beforeEnv[key] !== merged.env[key]);
		const detail = keys.length ? ` (env ${keys.join(', ')})` : '';
		steps.push({
			label: `${member.name}: settings`,
			change: changed ? change(`wrote ${SETTINGS_FILE}${detail}`, `write ${SETTINGS_FILE}${detail}`) : null,
			apply: () => {
				// A live session may have added a permission since planning (an "always allow" click): merge into what is there now, not into what was read then.
				const fresh = readSettings(member.dir);
				if (fresh.state === 'bad') throw new Error(`${settingsFile} is ${fresh.reason} now, so it is left alone (rerun init when it is fixed)`);
				const current = fresh.state === 'ok' ? fresh.value : {};
				const problem = settingsProblem(current);
				if (problem) throw new Error(`${settingsFile} now holds ${problem}, so it is left alone (rerun init when it is fixed)`);
				mkdirSync(path.dirname(settingsFile), { recursive: true });
				writeFileAtomic(settingsFile, `${JSON.stringify(mergeSettings(current, block).merged, null, 2)}\n`);
			},
		});
		for (const skill of PROJECT_SKILLS) steps.push(skillStep(member.name, member.dir, skill));
		if (member.home && existsSync(path.join(HOME_DIR, 'skills', HOME_ONLY_SKILL))) steps.push(skillStep(member.name, member.dir, HOME_ONLY_SKILL));
		steps.push(excludeStep(`${member.name}: exclude settings`, member.dir, SETTINGS_FILE, SETTINGS_FILE));
	}

	// The project: created when missing, then its title, repos and context.
	const project = readProject(data, projectId);
	const ids = { session: options.session, trace: newTraceId() };
	const title = options.title ?? projectId;
	const traced = (action: string, detail: string) => void appendTraceEvent(projectDir(data, projectId), { ...ids, plan: null, actor: options.actor ?? 'agent', action, target: `project:${projectId}`, detail });
	const label = `project ${projectId}`;
	steps.push({
		label,
		change: project ? null : change(`created (${title})`, `create (${title})`),
		apply: () => {
			createProject(data, { id: projectId, title, ...ids });
			traced('project.create', title);
		},
	});
	if (project && options.title !== undefined && options.title.replace(/\s+/g, ' ').trim() !== project.title) {
		steps.push({
			label: `${label} title`,
			change: change(`renamed to ${title}`, `rename to ${title}`),
			apply: () => {
				const was = setProjectTitle(data, projectId, title, ids);
				traced('project.title', `"${was}" -> "${title}"`);
			},
		});
	}

	// A rerun with a different list: what it leaves behind or moves is said, since the old repo's settings still point at this data folder.
	const oldRepos = project?.repos ?? [];
	const renamedFrom = new Map<string, string>();
	for (const old of oldRepos) {
		const same = members.find((member) => member.dir === realOr(old.path));
		const note = (text: string) => steps.push({ label: old.name, change: null, line: text, apply: () => {} });
		if (!same) note(`${old.name} (${old.path}) is no longer a repo of ${projectId}: its ${SETTINGS_FILE} still points at ${data}; remove that block by hand or rerun with it`);
		else if (same.name !== old.name) {
			renamedFrom.set(same.name, old.name);
			note(`${old.name} (${old.path}) is now named ${same.name} in ${projectId}: its context entries move to ${same.name}`);
		}
	}

	// Detected entry files come first, then each --context, then whatever a rerun finds already listed (a hand-added entry stays).
	const context: Record<string, string[]> = {};
	for (const member of members) {
		const merged: string[] = [];
		for (const file of [...detectedContext(member.dir), ...(requested[member.name] ?? []), ...(project?.context?.[member.name] ?? []), ...(project?.context?.[renamedFrom.get(member.name) ?? ''] ?? [])]) if (!merged.includes(file)) merged.push(file);
		if (merged.length) context[member.name] = merged;
	}
	const checkedContext = checkContext(context, repoList) ?? {};
	const sameRepos = JSON.stringify({ repos: project?.repos, context: project?.context }) === JSON.stringify({ repos: repoList, context: Object.keys(checkedContext).length ? checkedContext : undefined });
	const names = repoList.map((repo) => repo.name).join(', ');
	steps.push({
		label: `${label} repos`,
		change: sameRepos ? null : change(`set ${names}`, `set ${names}`),
		apply: () => {
			if (setProjectRepos(data, projectId, repoList, checkedContext, ids)) traced('project.repos', names);
		},
	});
	return steps;
}

// --- --discover ------------------------------------------------------------------------------------------------------------

const SKIPPED_FOLDERS = new Set(['node_modules']);

/** The main git checkouts at depth 1 and 2 below `root` (a folder holding a .git folder; a linked worktree's .git file is not one). */
export function reposBelow(root: string): string[] {
	const found: string[] = [];
	const visit = (dir: string, depth: number) => {
		let names: string[] = [];
		try {
			names = readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory() && !entry.name.startsWith('.') && !SKIPPED_FOLDERS.has(entry.name)).map((entry) => entry.name).sort();
		} catch {
			return;
		}
		for (const name of names) {
			const child = path.join(dir, name);
			if (isRealDir(path.join(child, '.git'))) found.push(child);
			else if (depth < 2) visit(child, depth + 1);
		}
	};
	visit(root, 1);
	return found;
}
