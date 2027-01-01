// Projects: a group of related root plans with one main session. Every project owns one folder, projects/<id>/: project.json, docs/,
// pending/, pickup/, done/ (its shared review items), history.jsonl and trace.jsonl. Plans stay at plans/<id>/.
//
// Membership lives on the plan side only: the optional `project` field of a root plan's plan-meta.json. projects.ts is its one writer (through
// the functions below), a sub plan never carries one (it follows its root plan, see projectOf), and a project's plans are found by scanning
// plan-meta.json, so there is no second list that could disagree. Plan ids and project ids share one id space: neither may take the other's id.
// Every change appends a line to the project's history.jsonl here; the CLI adds the trace events (storage cannot import domain/trace.ts).

import { existsSync, mkdirSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import type { CreateProjectOptions, DeletedProject, DocMovePlan, PlanMoved, PlansAdded, PlansRemoved, ProjectDeletion, ProjectFile, ProjectHistoryRecord, ProjectRepo, ProjectRestore, ProjectStatus } from '../types/projects.ts';
import { readJsonCapped, readJsonFile, withFileLock, writeFileAtomic, realOrNull } from './fs-safe.ts';
import { validateReposOnDisk } from './repo-checkout.ts';
import { jsonObject, objectFields } from './json-fields.ts';
import { dataFolderHome, projectDir, projectsDir } from './locations.ts';
import { DELETED_DIR, DELETED_NAME_RE, PLAN_ID_RE, deletedStamp, extraPlanDir, listPlanIds, readPlanMeta, updatePlanMeta } from './plans.ts';
import { rootPlanOf } from './subplans.ts';
import { PROJECT_FILE, projectExists, projectOf } from './membership.ts';
import { applyDocMoves, noDocMoves, planDocMoves } from './project-docs.ts';
import { appendLogLine, readLogText } from './log-roll.ts';

export { PROJECT_FILE, projectExists, projectOf };

export const PROJECT_ID_RE = PLAN_ID_RE;
export const PROJECT_STATUSES: readonly ProjectStatus[] = ['active', 'done'];
export const isProjectStatus = (value: unknown): value is ProjectStatus => PROJECT_STATUSES.some((status) => status === value);
export const PROJECT_HISTORY_FILE = 'history.jsonl';

/** Who made a change: the checked session id and trace id of the command, recorded on every history line. */
export interface ProjectCaller {
	session: string;
	trace: string;
}

// --- reading -------------------------------------------------------------------------------------------------------------

/** The cap on project.json: a hand-edited or hostile file bigger than this reads as no project, never as a huge parse. */
export const PROJECT_FILE_MAX_BYTES = 64 * 1024;

/** project.json's JSON object exactly as stored (nothing dropped or repaired), or null. The writers below change one field of it and write the rest back. */
function readProjectRaw(base: string, id: string): Record<string, unknown> | null {
	if (!PROJECT_ID_RE.test(id)) return null;
	return objectFields(readJsonCapped(path.join(projectDir(base, id), PROJECT_FILE), PROJECT_FILE_MAX_BYTES).value);
}

/** project.json read with every field checked, or null when the project does not exist. */
export function readProject(base: string, id: string): ProjectFile | null {
	const raw = readProjectRaw(base, id);
	return raw ? parseProjectFile(id, raw, base) : null;
}

/** project.json's `merge` field as stored (merge.ts's per-repo commands, validated by the autopilot add-on), or undefined when the project or the field is not there. */
export function readProjectMergeField(base: string, id: string): unknown {
	return readProjectRaw(base, id)?.merge;
}

export const REPO_NAME_RE = /^[a-z0-9][a-z0-9-]{0,23}$/;
export const MAX_PROJECT_REPOS = 12;
export const MAX_CONTEXT_PER_REPO = 20;
const REPO_ENTRY_KEYS = ['name', 'path', 'home'];

/** The filesystem root and the user's home directory: never a repo, since a session is "inside" every path under them. */
export const isBroadFolder = (folder: string): boolean => folder === path.parse(folder).root || folder === path.resolve(homedir());

export type RepoCheck = { ok: true; repos: ProjectRepo[] } | { ok: false; reason: string };

/**
 * `repos` of a project.json (or of setProjectRepos' caller), checked whole: a list of at most 12 `{ name, path, home? }` with unique names, absolute
 * paths and exactly one home that is the data folder's own repo. The reason names the first problem; nothing is repaired, so a hand-edited file
 * cannot point a session's git or file reads at a folder the home does not own.
 */
export function checkRepos(value: unknown, base: string): RepoCheck {
	if (!Array.isArray(value) || value.length === 0) return { ok: false, reason: 'repos must be a non-empty list' };
	if (value.length > MAX_PROJECT_REPOS) return { ok: false, reason: `at most ${MAX_PROJECT_REPOS} repos` };
	const repos: ProjectRepo[] = [];
	for (const entry of value) {
		const fields = jsonObject(entry);
		// Strict: a key this reader does not know is a hand edit it cannot vouch for.
		if (fields && Object.keys(fields).some((key) => !REPO_ENTRY_KEYS.includes(key))) return { ok: false, reason: 'a repo entry has only name, path and home' };
		const name = fields?.name;
		const folder = fields?.path;
		if (typeof name !== 'string' || !REPO_NAME_RE.test(name)) return { ok: false, reason: `repo name ${JSON.stringify(name)} must match ${REPO_NAME_RE.source}` };
		if (repos.some((repo) => repo.name === name)) return { ok: false, reason: `repo name "${name}" is listed twice` };
		if (typeof folder !== 'string' || folder.includes('\0') || !path.isAbsolute(folder)) return { ok: false, reason: `repo "${name}" needs an absolute path` };
		// A string check only (parsing touches no disk); validateReposOnDisk repeats it on real paths.
		if (isBroadFolder(path.resolve(folder))) return { ok: false, reason: `repo "${name}" cannot be ${path.resolve(folder)}: a repo is one project's checkout, not the root or the home directory` };
		if (fields?.home !== undefined && fields.home !== true) return { ok: false, reason: `repo "${name}": home is true or absent` };
		repos.push({ name, path: path.resolve(folder), ...(fields?.home === true ? { home: true as const } : {}) });
	}
	const homes = repos.filter((repo) => repo.home);
	if (homes.length !== 1) return { ok: false, reason: 'exactly one repo must be the home' };
	const expected = dataFolderHome(base);
	if (!expected) return { ok: false, reason: `repos need a data folder of the form <repo>/.agents/dashboard, not ${base}` };
	const home = homes[0];
	if (home && (realOrNull(home.path) ?? home.path) !== (realOrNull(expected) ?? expected)) return { ok: false, reason: `the home repo must be ${expected} (the folder that holds this data folder), not ${home.path}` };
	return { ok: true, repos };
}

/** `context` checked against the listed repos: only for those, each a list of relative paths with no `..`; null when anything is off. */
export function checkContext(value: unknown, repos: readonly ProjectRepo[]): Record<string, string[]> | null {
	const fields = jsonObject(value);
	if (!fields) return null;
	const context: Record<string, string[]> = {};
	for (const [name, files] of Object.entries(fields)) {
		if (!repos.some((repo) => repo.name === name) || !Array.isArray(files)) return null;
		const clean: string[] = [];
		if (files.length > MAX_CONTEXT_PER_REPO) return null;
		for (const file of files) {
			if (typeof file !== 'string' || !file || file.length > 300 || file.includes('\0') || path.isAbsolute(file) || file.split(/[\\/]/).includes('..')) return null;
			clean.push(file);
		}
		context[name] = clean;
	}
	return context;
}

/**
 * project.json's parsed JSON with every field checked, for the project `id` (already pattern-checked by the caller). `base` is the data folder it
 * lives in: without it (another repo's summary) `repos` and `context` are not read, since the home cannot be checked.
 */
export function parseProjectFile(id: string, parsed: unknown, base?: string): ProjectFile {
	const fields = objectFields(parsed);
	// One line each, as createProject writes them: a hand-edited file must not carry line breaks into the hooks' output or the pages.
	const text = (value: unknown, max: number) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '');
	// Anything wrong in `repos` drops it whole (the project is then the home alone, as before); a bad `context` drops only itself.
	const checked = base !== undefined && fields?.repos !== undefined ? checkRepos(fields.repos, base) : null;
	const repos = checked?.ok ? checked.repos : undefined;
	const context = repos && fields?.context !== undefined ? checkContext(fields.context, repos) : null;
	return {
		id,
		title: text(fields?.title, 80) || id,
		status: isProjectStatus(fields?.status) ? fields.status : 'active',
		created: text(fields?.created, 40),
		session: text(fields?.session, 64),
		trace: text(fields?.trace, 40),
		...(fields?.takesImprovements === true ? { takesImprovements: true } : {}),
		...(repos ? { repos } : {}),
		...(repos && context ? { context } : {}),
	};
}

/** Every project: the folders under projects/ that hold a project.json and whose names are valid ids. */
export function listProjectIds(base: string): string[] {
	try {
		return readdirSync(projectsDir(base))
			.filter((name) => PROJECT_ID_RE.test(name) && statSync(path.join(projectsDir(base), name)).isDirectory() && projectExists(base, name))
			.sort();
	} catch {
		return [];
	}
}

/** The root plans whose plan-meta.json names this project, sorted. A sub plan's own field never counts: it follows its root plan. */
export function plansOfProject(base: string, id: string): string[] {
	return listPlanIds(base).filter((plan) => {
		const meta = readPlanMeta(extraPlanDir(base, plan));
		return !meta.parent && meta.project === id;
	});
}

/** A project's history.jsonl, oldest first (damaged lines skipped). */
export function readProjectHistory(dir: string): ProjectHistoryRecord[] {
	let raw = '';
	try {
		raw = readLogText(path.join(dir, PROJECT_HISTORY_FILE));
	} catch {
		return [];
	}
	return raw.split('\n').flatMap((line) => {
		try {
			// Lines are written only by appendHistory below: one with a change is a whole record.
			const record = objectFields(JSON.parse(line));
			return typeof record?.change === 'string' ? [record as unknown as ProjectHistoryRecord] : [];
		} catch {
			return [];
		}
	});
}

// --- writing -------------------------------------------------------------------------------------------------------------

function appendHistory(dir: string, record: Omit<ProjectHistoryRecord, 'at'>, now: Date = new Date()): void {
	appendLogLine(path.join(dir, PROJECT_HISTORY_FILE), JSON.stringify({ at: now.toISOString(), ...record }));
}

// One lock for every membership change, so two commands cannot both put a plan in different projects.
function withMembershipLock<T>(base: string, fn: () => T): T {
	mkdirSync(projectsDir(base), { recursive: true });
	return withFileLock(path.join(projectsDir(base), '.membership.lock'), fn);
}

/** One plan's membership change: its new `project` (undefined: none), and its docs moving with it (planned beforehand with planDocMoves). */
interface MembershipChange {
	plan: string;
	project: string | undefined;
	docs: DocMovePlan;
}

/** The `project` field as plan-meta.json holds it, unchecked: what an undo writes back. */
const storedProjectField = (base: string, plan: string): string | undefined => {
	const value = jsonObject(readJsonFile(path.join(extraPlanDir(base, plan), 'plan-meta.json'), {}))?.project;
	return typeof value === 'string' ? value : undefined;
};

/**
 * The one write of membership: every change (add, move, remove, delete, restore) goes through here. Each plan's docs move first and its field is
 * written last, so a plan is never in a project whose folder lacks its docs. All or nothing: a failure puts back every doc moved and every field
 * written so far, then throws. -> the undo of the whole batch, for a caller whose next step fails.
 */
function writeMemberships(base: string, changes: readonly MembershipChange[]): () => void {
	const undo: (() => void)[] = [];
	const rollback = () => {
		for (const step of undo.splice(0).reverse()) {
			try {
				step();
			} catch {
				// best effort: the rest is still put back
			}
		}
	};
	try {
		for (const { plan, project, docs } of changes) {
			undo.push(applyDocMoves(docs));
			const before = storedProjectField(base, plan);
			updatePlanMeta(extraPlanDir(base, plan), { project });
			undo.push(() => updatePlanMeta(extraPlanDir(base, plan), { project: before }));
		}
	} catch (err) {
		rollback();
		throw err;
	}
	return rollback;
}

const unknownProject = (id: string) => `unknown project "${id}" (projects.ts list shows them; create one with  projects.ts create ${id} "<title>")`;

export function createProject(base: string, { id, title, session, trace, now = new Date() }: CreateProjectOptions): string {
	const dir = projectDir(base, id);
	const cleanTitle = String(title ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);
	if (!cleanTitle) throw new Error('title is required');
	if (existsSync(dir)) throw new Error(`project "${id}" already exists`);
	if (existsSync(extraPlanDir(base, id))) throw new Error(`"${id}" is a plan id: plans and projects share one id space, pick another id`);
	for (const sub of ['docs', 'pending', 'pickup', 'done']) mkdirSync(path.join(dir, sub), { recursive: true });
	const project: ProjectFile = { id, title: cleanTitle, status: 'active', created: now.toISOString(), session, trace };
	writeFileSync(path.join(dir, PROJECT_FILE), `${JSON.stringify(project, null, 2)}\n`);
	appendHistory(dir, { project: id, change: 'create', session, trace }, now);
	return dir;
}

/**
 * One change to project.json under the membership lock: `change` gets the stored JSON (every key, including the ones parsing drops, such as a
 * `repos` that is invalid right now) and returns it with only its own field replaced, plus the history line to append once it is written.
 * Every project.json writer goes through here, so none puts back an old file or erases what it did not mean to change.
 */
interface ProjectChange<T> {
	next: Record<string, unknown>;
	result: T;
	history: Omit<ProjectHistoryRecord, 'at'>;
}
function updateProjectFile<T>(base: string, id: string, change: (raw: Record<string, unknown>, project: ProjectFile) => ProjectChange<T> | null, unchanged: T): T {
	return withMembershipLock(base, () => {
		const raw = readProjectRaw(base, id);
		const project = raw ? parseProjectFile(id, raw, base) : null;
		if (!raw || !project) throw new Error(unknownProject(id));
		const changed = change(raw, project);
		if (!changed) return unchanged;
		writeFileAtomic(path.join(projectDir(base, id), PROJECT_FILE), `${JSON.stringify(changed.next, null, 2)}\n`);
		appendHistory(projectDir(base, id), changed.history);
		return changed.result;
	});
}

/** -> the status it had before. */
export function setProjectStatus(base: string, id: string, status: string, { session, trace }: ProjectCaller): ProjectStatus {
	if (!isProjectStatus(status)) throw new Error(`status must be one of ${PROJECT_STATUSES.join(', ')}`);
	return updateProjectFile(base, id, (raw, project) => ({ next: { ...raw, status }, result: project.status, history: { project: id, change: 'status', from: project.status, to: status, session, trace } }), 'active');
}

/** Renames a project: its title only (the id stays, every plan and the registry name it). -> the title it had before. */
export function setProjectTitle(base: string, id: string, title: string, { session, trace }: ProjectCaller): string {
	const cleanTitle = String(title ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);
	if (!cleanTitle) throw new Error('title is required');
	return updateProjectFile(base, id, (raw, project) => ({ next: { ...raw, title: cleanTitle }, result: project.title, history: { project: id, change: 'title', from: project.title, to: cleanTitle, session, trace } }), '');
}

/**
 * Sets a project's repos and context (init.ts is the only caller). Refuses what checkRepos / checkContext refuse, and a path that is not a git
 * checkout root on disk (validateReposOnDisk); the paths are stored as real paths. A history line only when something changed. -> whether it changed.
 */
export function setProjectRepos(base: string, id: string, repos: unknown, context: unknown, { session, trace }: ProjectCaller): boolean {
	if (!projectExists(base, id)) throw new Error(unknownProject(id));
	const checked = checkRepos(repos, base);
	if (!checked.ok) throw new Error(checked.reason);
	const onDisk = validateReposOnDisk(checked.repos);
	if (!onDisk.ok) throw new Error(onDisk.reason);
	const files = context === undefined ? undefined : checkContext(context, onDisk.repos);
	if (context !== undefined && !files) throw new Error(`context must map listed repo names to relative file paths with no .. (at most ${MAX_CONTEXT_PER_REPO} per repo)`);
	const kept = files && Object.keys(files).length ? files : undefined;
	return updateProjectFile(base, id, (raw, project) => {
		const { context: _old, ...rest } = raw;
		if (JSON.stringify({ repos: project.repos, context: project.context }) === JSON.stringify({ repos: onDisk.repos, context: kept })) return null;
		return { next: { ...rest, repos: onDisk.repos, ...(kept ? { context: kept } : {}) }, result: true, history: { project: id, change: 'repos', from: (project.repos ?? []).map((repo) => repo.name).join(','), to: onDisk.repos.map((repo) => repo.name).join(','), session, trace } };
	}, false);
}

/** The project of the data folder that takes improvement proposals (`takesImprovements`), or '' when none does. */
export function improvementsProject(base: string): string {
	return listProjectIds(base).find((id) => readProject(base, id)?.takesImprovements === true) ?? '';
}

/**
 * Marks `id` as the one project of the data folder that takes improvement proposals from any session, and unsets any other, each with a history
 * line. One lock for the whole change, so two commands cannot leave two projects marked. -> the projects that stopped taking proposals.
 */
export function setImprovementsProject(base: string, id: string, { session, trace }: ProjectCaller): string[] {
	return withMembershipLock(base, () => {
		const project = readProject(base, id);
		if (!project) throw new Error(unknownProject(id));
		const unset: string[] = [];
		for (const other of listProjectIds(base)) {
			const current = readProject(base, other);
			if (other === id || !current?.takesImprovements) continue;
			// The stored JSON, not the parsed one: a repos or context that parsing dropped must survive.
			const { takesImprovements: _dropped, ...rest } = readProjectRaw(base, other) ?? current;
			writeFileAtomic(path.join(projectDir(base, other), PROJECT_FILE), `${JSON.stringify(rest, null, 2)}\n`);
			appendHistory(projectDir(base, other), { project: other, change: 'improvements', from: 'takes improvements', to: `moved to ${id}`, session, trace });
			unset.push(other);
		}
		const dir = projectDir(base, id);
		if (!project.takesImprovements) {
			writeFileAtomic(path.join(dir, PROJECT_FILE), `${JSON.stringify({ ...(readProjectRaw(base, id) ?? project), takesImprovements: true }, null, 2)}\n`);
			appendHistory(dir, { project: id, change: 'improvements', from: 'no proposals', to: 'takes improvements', ...(unset.length ? { plans: unset } : {}), session, trace });
		}
		return unset;
	});
}

// The folder, not plan-meta.json: an old plan may have none yet (updatePlanMeta creates it).
const planFolderExists = (base: string, plan: string): boolean => PLAN_ID_RE.test(plan) && existsSync(extraPlanDir(base, plan));

/** Why `plan` cannot join a project: unknown, or a sub plan. '' when it is a root plan that exists. */
function rootPlanRefusal(base: string, plan: string): string {
	if (!planFolderExists(base, plan)) return `unknown plan "${plan}"`;
	const meta = readPlanMeta(extraPlanDir(base, plan));
	return meta.parent ? `plan "${plan}" is a sub plan of ${meta.parent}:${meta.parentTask}: it follows its root plan "${rootPlanOf(base, plan)}", add that one instead` : '';
}

/** The project a plan is in, read from its own field: '' when it has none or the field names no project (drift, see plan-drift.ts). */
const currentProject = (base: string, plan: string): string => {
	const project = readPlanMeta(extraPlanDir(base, plan)).project;
	return project && projectExists(base, project) ? project : '';
};

/**
 * Puts root plans in a project. All or nothing: every plan is checked first and the command is refused with each reason. A plan already in this
 * project is left as it is. -> { added, already }
 */
export function addPlans(base: string, id: string, plans: readonly string[], { session, trace }: ProjectCaller): PlansAdded {
	return withMembershipLock(base, () => {
		if (!projectExists(base, id)) throw new Error(unknownProject(id));
		const refusals: string[] = [];
		const added: string[] = [];
		const already: string[] = [];
		const docMoves: DocMovePlan[] = [];
		const reserved = new Set<string>();
		for (const plan of new Set(plans)) {
			const refusal = rootPlanRefusal(base, plan);
			const current = refusal ? '' : currentProject(base, plan);
			if (refusal) refusals.push(refusal);
			else if (current === id) already.push(plan);
			else if (current) refusals.push(`plan "${plan}" is already in project "${current}" (a plan belongs to one project): run  projects.ts move ${plan} ${id}`);
			else {
				const docs = planDocMoves(base, plan, '', id, reserved);
				if (!docs.ok) refusals.push(docs.error);
				else {
					added.push(plan);
					docMoves.push(docs);
				}
			}
		}
		if (refusals.length) throw new Error(refusals.join('\n'));
		const dir = projectDir(base, id);
		writeMemberships(base, docMoves.map((docs) => ({ plan: docs.plan, project: id, docs })));
		for (const docs of docMoves) appendHistory(dir, { project: id, change: 'add', plan: docs.plan, session, trace });
		return { added, already, docMoves };
	});
}

/** Moves a plan from the project it is in to another, with the docs about it (the project's own docs stay). -> the project it left */
export function movePlan(base: string, plan: string, id: string, { session, trace }: ProjectCaller): PlanMoved {
	return withMembershipLock(base, () => {
		if (!projectExists(base, id)) throw new Error(unknownProject(id));
		const refusal = rootPlanRefusal(base, plan);
		if (refusal) throw new Error(refusal);
		const from = currentProject(base, plan);
		if (!from) throw new Error(`plan "${plan}" is in no project: run  projects.ts add ${id} ${plan}`);
		if (from === id) throw new Error(`plan "${plan}" is already in project "${id}"`);
		const docs = planDocMoves(base, plan, from, id);
		if (!docs.ok) throw new Error(docs.error);
		writeMemberships(base, [{ plan, project: id, docs }]);
		appendHistory(projectDir(base, from), { project: from, change: 'move-out', plan, to: id, session, trace });
		appendHistory(projectDir(base, id), { project: id, change: 'move-in', plan, from, session, trace });
		return { from, docMoves: docs };
	});
}

/**
 * Takes plans out of a project: they then have no project, and the docs about them go back to their own docs/. All or nothing, like addPlans.
 * It reads each plan's own field, so it also clears a field that names a project that no longer exists, or one a sub plan carries (the fixes
 * `plan.ts drift` prints); no doc moves for those.
 */
export function removePlans(base: string, id: string, plans: readonly string[], { session, trace }: ProjectCaller): PlansRemoved {
	return withMembershipLock(base, () => {
		const dir = projectDir(base, id);
		const exists = projectExists(base, id);
		const refusals: string[] = [];
		const removed: string[] = [];
		const docMoves: DocMovePlan[] = [];
		for (const plan of new Set(plans)) {
			if (!planFolderExists(base, plan)) refusals.push(`unknown plan "${plan}"`);
			else if (readPlanMeta(extraPlanDir(base, plan)).project !== id) refusals.push(`plan "${plan}" is not in project "${id}"`);
			else {
				const docs = exists && !readPlanMeta(extraPlanDir(base, plan)).parent ? planDocMoves(base, plan, id, '') : { ok: true as const, ...noDocMoves(plan, id, '') };
				if (!docs.ok) refusals.push(docs.error);
				else {
					removed.push(plan);
					docMoves.push(docs);
				}
			}
		}
		if (!exists && removed.length === 0) refusals.unshift(unknownProject(id));
		if (refusals.length) throw new Error(refusals.join('\n'));
		writeMemberships(base, docMoves.map((docs) => ({ plan: docs.plan, project: undefined, docs })));
		if (exists) for (const docs of docMoves) appendHistory(dir, { project: id, change: 'remove', plan: docs.plan, session, trace });
		return { removed, docMoves };
	});
}

/**
 * Why deleting a project would be refused for its plans' docs: each plan takes back the docs about it, and a doc with an open comment (in the
 * plan's comments file or the project's) does not move. [] when every plan's docs can move; the delete command lists these before writing.
 */
export function deleteDocRefusals(base: string, id: string): string[] {
	return plansOfProject(base, id).flatMap((plan) => {
		const docs = planDocMoves(base, plan, id, '');
		return docs.ok ? [] : docs.error.split('\n').map((line) => `plan ${plan}: ${line}`);
	});
}

/**
 * Moves projects/<id>/ to projects/_deleted/<id>-<timestamp>/ after taking its plans out (they stay, with no project). Nothing is erased: the
 * history line it leaves names the plans, so restoreProject can put them back. The caller checks what blocks it (domain/plan-delete.ts).
 */
export function deleteProject(base: string, id: string, { session, trace }: ProjectCaller, now: Date = new Date()): ProjectDeletion {
	return withMembershipLock(base, () => {
		if (!projectExists(base, id)) throw new Error(unknownProject(id));
		const from = projectDir(base, id);
		const trash = path.join(projectsDir(base), DELETED_DIR);
		const movedTo = path.join(trash, `${id}-${deletedStamp(now)}`);
		if (existsSync(movedTo)) throw new Error('a project with that id was deleted a moment ago: try again in a second');
		const plans = plansOfProject(base, id);
		// The docs about each plan go back to it; the project's own docs stay in the deleted folder, with the project.
		const planned = plans.map((plan) => planDocMoves(base, plan, id, ''));
		const refusals = planned.flatMap((docs) => (docs.ok ? [] : [docs.error]));
		if (refusals.length) throw new Error(refusals.join('\n'));
		const docMoves = planned.flatMap((docs) => (docs.ok ? [docs] : []));
		const undo = writeMemberships(base, docMoves.map((docs) => ({ plan: docs.plan, project: undefined, docs })));
		try {
			mkdirSync(trash, { recursive: true });
			renameSync(from, movedTo);
		} catch (err) {
			undo();
			throw err;
		}
		appendHistory(movedTo, { project: id, change: 'delete', plans, session, trace }, now);
		return { movedTo, plans, docMoves };
	});
}

/** Names under projects/_deleted/, newest first. */
export function listDeletedProjects(base: string): DeletedProject[] {
	try {
		return readdirSync(path.join(projectsDir(base), DELETED_DIR))
			.flatMap((name) => {
				const match = DELETED_NAME_RE.exec(name);
				return match ? [{ name, id: match[1] ?? '', at: match[2] ?? '' }] : [];
			})
			.sort((a, b) => (a.at < b.at ? 1 : -1));
	} catch {
		return [];
	}
}

/**
 * Moves a deleted project back (its id must be free of plans and projects), then puts back the plans it held when it was deleted, each one that
 * is still a root plan in no other project. -> { id, plans, skipped }
 */
export function restoreProject(base: string, name: string, { session, trace }: ProjectCaller): ProjectRestore {
	return withMembershipLock(base, () => {
		const id = DELETED_NAME_RE.exec(String(name))?.[1];
		if (!id) throw new Error('give the folder name printed by `projects.ts deleted` (<id>-<14 digits>)');
		const from = path.join(projectsDir(base), DELETED_DIR, name);
		if (!existsSync(from)) throw new Error(`no deleted project "${name}"`);
		const to = projectDir(base, id);
		if (existsSync(to)) throw new Error(`project "${id}" exists again: rename or delete it first`);
		if (existsSync(extraPlanDir(base, id))) throw new Error(`"${id}" is a plan id now: plans and projects share one id space, delete or rename that plan first`);
		renameSync(from, to);
		const held = readProjectHistory(to).findLast((record) => record.change === 'delete')?.plans ?? [];
		const plans: string[] = [];
		const skipped: { plan: string; reason: string }[] = [];
		const docMoves: DocMovePlan[] = [];
		const reserved = new Set<string>();
		for (const plan of held) {
			const refusal = rootPlanRefusal(base, plan);
			const current = refusal ? '' : currentProject(base, plan);
			const docs = refusal || current ? null : planDocMoves(base, plan, '', id, reserved);
			if (refusal || current) skipped.push({ plan, reason: refusal || `it is in project "${current}" now` });
			else if (docs && !docs.ok) skipped.push({ plan, reason: docs.error });
			else if (docs) {
				plans.push(plan);
				docMoves.push(docs);
			}
		}
		try {
			writeMemberships(base, docMoves.map((docs) => ({ plan: docs.plan, project: id, docs })));
		} catch (err) {
			// The plans could not be put back: the project goes back to the deleted folder too, as it was.
			renameSync(to, from);
			throw err;
		}
		appendHistory(to, { project: id, change: 'restore', plans, session, trace });
		return { id, plans, skipped, docMoves };
	});
}
