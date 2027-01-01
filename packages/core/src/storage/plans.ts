// Plan discovery and creation. A dashboard tracks several plans and every plan owns one folder, plans/<id>/: state.json, plan.json,
// plan-meta.json, docs/, pending/, pickup/, done/, comments.jsonl, dashboard.db, specs/. Ids are the only thing a request can name,
// and they must match PLAN_ID_RE, so a plan id can never become a path. There is no built-in plan: an agent session creates one
// (plans.ts create), and an optional default (AGENT_PLANNER_PLAN, see packages/core/src/storage/locations.ts) only saves typing --plan.

import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { CreatePlanOptions, DeletedPlan, GlobalPaths, PlanFootprint, PlanCap, PlanMeta, PlanMetaChange, PlanPaths, PlanStatus, SubplanMark } from '../types/plans.ts';
import { countArchivedCards } from './archive-index.ts';
import { readJsonFile, writeFileAtomic } from './fs-safe.ts';
import { jsonObject, objectFields } from './json-fields.ts';
import { GLOBAL_ID, defaultPlanId, projectDir } from './locations.ts';

export { GLOBAL_ID };

// active: in use; draft: an idea not started; done: finished (read-only record, kept in the list under Done).
export const PLAN_STATUSES: readonly PlanStatus[] = ['active', 'draft', 'done'];
export const isPlanStatus = (value: unknown): value is PlanStatus => PLAN_STATUSES.some((status) => status === value);
// Deleted plans are MOVED here (plans/_deleted/<id>-<timestamp>/), never erased. The name cannot match PLAN_ID_RE, so it is never listed as a plan.
export const DELETED_DIR = '_deleted';
export const PLAN_ID_RE = /^[a-z0-9][a-z0-9-]{1,39}$/;
// A sub plan hangs off one task of another plan (see packages/core/src/storage/subplans.ts): the link is kept only here, in the sub plan's own plan-meta.json.
export const SUBPLAN_TASK_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/;
// The plan markdown a plan points at (read-only, shown in the dashboard). Only a file
// directly inside .agents/plans/ is ever accepted.
// A project-relative file path: plain segments only (no leading slash, no `..`).
export const REPO_FILE_RE = /^(?!\/)(?!.*(^|\/)\.\.(\/|$))[A-Za-z0-9._/-]{1,200}$/;
export const PLAN_FILE_RE = /^\.agents\/plans\/[A-Za-z0-9._-]+\.md$/;

export function readPlanMeta(dir: string): PlanMeta {
	try {
		return parsePlanMeta(JSON.parse(readFileSync(path.join(dir, 'plan-meta.json'), 'utf8')));
	} catch {
		return parsePlanMeta(null);
	}
}

/** plan-meta.json's parsed JSON with every field checked. A value that holds no object (null, a number) reads as an empty one: every field takes its default. */
export function parsePlanMeta(parsed: unknown): PlanMeta {
	const meta = objectFields(parsed) ?? {};
	return {
		title: typeof meta.title === 'string' ? meta.title.slice(0, 80) : '',
		planFile: typeof meta.planFile === 'string' && PLAN_FILE_RE.test(meta.planFile) ? meta.planFile : '',
		status: isPlanStatus(meta.status) ? meta.status : 'active',
		// Where plan.ts keeps this plan's history and verify log, relative to the project root (default: inside plans/<id>/).
		historyFile: typeof meta.historyFile === 'string' && REPO_FILE_RE.test(meta.historyFile) ? meta.historyFile : '',
		verifyLogFile: typeof meta.verifyLogFile === 'string' && REPO_FILE_RE.test(meta.verifyLogFile) ? meta.verifyLogFile : '',
		...subplanLink(meta),
		project: typeof meta.project === 'string' && PLAN_ID_RE.test(meta.project) ? meta.project : '',
		cap: parsePlanCap(meta.cap),
	};
}

export const DEFAULT_CAP_ROUNDS = 3;
const CAP_ROUNDS_MAX = 1000;

/** The cap field of plan-meta.json with every value checked: a missing or invalid number reads as its default (3 rounds, none used). */
function parsePlanCap(value: unknown): PlanCap {
	const fields = objectFields(value) ?? {};
	const count = (raw: unknown, fallback: number, min: number): number => (typeof raw === 'number' && Number.isInteger(raw) && raw >= min && raw <= CAP_ROUNDS_MAX ? raw : fallback);
	return {
		evalRounds: count(fields.evalRounds, DEFAULT_CAP_ROUNDS, 0),
		verifyRounds: count(fields.verifyRounds, DEFAULT_CAP_ROUNDS, 1),
		evalRoundsUsed: count(fields.evalRoundsUsed, 0, 0),
		answeredItems: Array.isArray(fields.answeredItems) ? fields.answeredItems.filter((item): item is string => typeof item === 'string').slice(-50) : [],
	};
}

// { parent, parentTask, closedBy, keptBy }: empty strings and null for a plan that is not a sub plan. A half-written link counts as no link.
// closedBy / keptBy record how the parent task's completion treated the sub plan: terminated with it, or deliberately left open.
function subplanLink(meta: Record<string, unknown>): Pick<PlanMeta, 'parent' | 'parentTask' | 'closedBy' | 'keptBy'> {
	const linked = meta.kind === 'subplan' && PLAN_ID_RE.test(String(meta.parent ?? '')) && SUBPLAN_TASK_RE.test(String(meta.parentTask ?? ''));
	const mark = (value: unknown): SubplanMark | null => {
		const fields = objectFields(value);
		return linked && fields && PLAN_ID_RE.test(String(fields.plan ?? '')) && SUBPLAN_TASK_RE.test(String(fields.task ?? '')) ? { plan: String(fields.plan), task: String(fields.task), at: typeof fields.at === 'string' ? fields.at.slice(0, 40) : '' } : null;
	};
	return { parent: linked ? String(meta.parent) : '', parentTask: linked ? String(meta.parentTask) : '', closedBy: mark(meta.closedBy), keptBy: mark(meta.keptBy) };
}

export function extraPlanDir(baseDir: string, id: string): string {
	return path.join(baseDir, 'plans', id);
}

/** Every plan that exists: the folders under plans/, plus the configured default plan when tests point DASHBOARD_ROOT at its folder. */
export function listPlanIds(baseDir: string): string[] {
	const ids = discoverExtraPlanIds(baseDir);
	const configured = defaultPlanId();
	if (configured && process.env.DASHBOARD_ROOT && !ids.includes(configured)) ids.push(configured);
	return ids.sort();
}

/** Does the plan exist: its folder under plans/, or the configured default plan (listPlanIds' rule). A deleted plan's folder was moved away. */
export function planExists(baseDir: string, id: string): boolean {
	if (existsSync(extraPlanDir(baseDir, id))) return true;
	return Boolean(process.env.DASHBOARD_ROOT) && defaultPlanId() === id;
}

// Every path a plan uses, all inside plans/<id>/.
export function planPaths(baseDir: string, id: string): PlanPaths {
	const root = extraPlanDir(baseDir, id);
	return {
		id,
		root,
		stateDir: root,
		docsDir: path.join(root, 'docs'),
		commentsPath: path.join(root, 'comments.jsonl'),
		pendingRoot: root,
		dbPath: path.join(root, 'dashboard.db'),
		specsDir: path.join(root, 'specs'),
	};
}

// Docs and review items that belong to no single plan live in <data folder>/global/, laid out like a plan's folder.
// Its id (GLOBAL_ID) cannot match PLAN_ID_RE, so it is never mistaken for a plan.
export function globalPaths(baseDir: string): GlobalPaths {
	const root = path.join(baseDir, 'global');
	return { id: GLOBAL_ID, root, stateDir: root, docsDir: path.join(root, 'docs'), commentsPath: path.join(root, 'comments.jsonl'), pendingRoot: root, dbPath: path.join(root, 'dashboard.db') };
}

// Folders under plans/ whose names are valid plan ids.
export function discoverExtraPlanIds(baseDir: string): string[] {
	try {
		return readdirSync(path.join(baseDir, 'plans'))
			.filter((name) => PLAN_ID_RE.test(name) && statSync(extraPlanDir(baseDir, name)).isDirectory())
			.sort();
	} catch {
		return [];
	}
}

// Repo-relative path of a plan's markdown: the manifest (plan.json) or plan-meta.json names it in `planFile`. '' when none.
export function planFileRel(dir: string): string {
	try {
		const planFile = objectFields(JSON.parse(readFileSync(path.join(dir, 'plan.json'), 'utf8')))?.planFile;
		if (typeof planFile === 'string' && PLAN_FILE_RE.test(planFile)) return planFile;
	} catch {
		// no manifest: fall through to plan-meta.json
	}
	return readPlanMeta(dir).planFile;
}

// plan-meta.json is rewritten whole under the plan's lock-free single writer (the server or plans.ts). Every writer merges into what is there, so the
// keys it does not own (the sub plan link, the history and verify-log files) survive.
export function updatePlanMeta(dir: string, change: PlanMetaChange): void {
	const file = path.join(dir, 'plan-meta.json');
	// No file yet (the built-in plan may have none), or one that holds no object: it is created with the change.
	const meta = jsonObject(readJsonFile(file, {}));
	const next: Record<string, unknown> = { ...meta, ...change };
	for (const key of Object.keys(next)) if (next[key] === undefined) delete next[key];
	writeFileAtomic(file, `${JSON.stringify(next, null, 2)}\n`);
}

export function setPlanStatus(dir: string, status: string): void {
	if (!isPlanStatus(status)) throw new Error(`status must be one of ${PLAN_STATUSES.join(', ')}`);
	updatePlanMeta(dir, { status });
}

export function createPlan(baseDir: string, { id, title, planFile = '', status = 'active', subplanOf = null }: CreatePlanOptions): string {
	if (!isPlanStatus(status)) throw new Error(`status must be one of ${PLAN_STATUSES.join(', ')}`);
	if (!PLAN_ID_RE.test(id)) throw new Error('plan id must be 2-40 chars: lowercase letters, digits, dashes');
	const cleanTitle = String(title ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);
	if (!cleanTitle) throw new Error('title is required');
	if (planFile && !PLAN_FILE_RE.test(planFile)) throw new Error('plan file must be .agents/plans/<name>.md');
	const dir = extraPlanDir(baseDir, id);
	if (existsSync(dir)) throw new Error(`plan "${id}" already exists`);
	refuseProjectId(baseDir, id);
	const link = subplanOf ? { kind: 'subplan', parent: subplanOf.plan, parentTask: subplanOf.task } : {};
	for (const sub of ['docs', 'pending', 'pickup', 'done']) mkdirSync(path.join(dir, sub), { recursive: true });
	writeFileSync(path.join(dir, 'plan-meta.json'), `${JSON.stringify({ title: cleanTitle, status, ...(planFile ? { planFile } : {}), ...link }, null, 2)}\n`);
	writeFileSync(path.join(dir, 'state.json'), `${JSON.stringify({ meta: { phase: '', headline: '', nextAction: '' }, tasks: [], findings: [], log: [] }, null, 2)}\n`);
	writeFileSync(path.join(dir, 'plan.json'), `${JSON.stringify({ ...(planFile ? { planFile } : {}), tasks: [] }, null, 2)}\n`);
	return dir;
}

// Plans and projects share one id space, so a request that names an id is never ambiguous (packages/core/src/storage/projects.ts).
function refuseProjectId(baseDir: string, id: string): void {
	if (existsSync(projectDir(baseDir, id))) throw new Error(`"${id}" is a project id: plans and projects share one id space, pick another id`);
}

// --- delete (a move) and restore -----------------------------------------------------------------------------------------

/** The 14 digit stamp a deleted plan or project folder ends with. */
export const deletedStamp = (date = new Date()) => date.toISOString().replace(/\D/g, '').slice(0, 14);
/** `<id>-<14 digit stamp>`: the name of a folder under plans/_deleted/ or projects/_deleted/. */
export const DELETED_NAME_RE = /^([a-z0-9][a-z0-9-]{1,39})-(\d{14})$/;
const mdCount = (dir: string) => {
	try {
		return readdirSync(dir).filter((name) => name.endsWith('.md')).length;
	} catch {
		return 0;
	}
};
function treeBytes(dir: string, depth = 0): number {
	let total = 0;
	try {
		for (const name of readdirSync(dir)) {
			const file = path.join(dir, name);
			const info = lstatSync(file);
			if (info.isDirectory() && depth < 6) total += treeBytes(file, depth + 1);
			else if (info.isFile()) total += info.size;
		}
	} catch {
		// unreadable: counted as nothing
	}
	return total;
}

/** What deleting a plan would move: item counts per folder, comments, size. */
export function planFootprint(baseDir: string, id: string): PlanFootprint {
	const dir = extraPlanDir(baseDir, id);
	let comments = 0;
	try {
		comments = readFileSync(path.join(dir, 'comments.jsonl'), 'utf8').split('\n').filter((line) => line.includes('"type":"comment"')).length;
	} catch {
		// no comments file
	}
	return { pending: mdCount(path.join(dir, 'pending')), pickup: mdCount(path.join(dir, 'pickup')), archived: countArchivedCards(path.join(dir, 'done')), comments, bytes: treeBytes(dir) };
}

/**
 * Moves plans/<id>/ to plans/_deleted/<id>-<timestamp>/. Nothing is erased: moving the folder back (or `plans.ts restore`) undoes it.
 * Refuses the built-in plan and an unknown one. -> the new folder
 */
export function deletePlan(baseDir: string, id: string, now: Date = new Date()): string {
	if (!PLAN_ID_RE.test(id)) throw new Error('invalid plan id');
	const from = extraPlanDir(baseDir, id);
	if (!existsSync(from)) throw new Error(`unknown plan "${id}"`);
	const trash = path.join(baseDir, 'plans', DELETED_DIR);
	mkdirSync(trash, { recursive: true });
	const to = path.join(trash, `${id}-${deletedStamp(now)}`);
	if (existsSync(to)) throw new Error('a plan with that id was deleted a moment ago: try again in a second');
	renameSync(from, to);
	return to;
}

/** Names under plans/_deleted/, newest first: [{ name, id, at }] */
export function listDeletedPlans(baseDir: string): DeletedPlan[] {
	try {
		return readdirSync(path.join(baseDir, 'plans', DELETED_DIR))
			.flatMap((name) => {
				const match = DELETED_NAME_RE.exec(name);
				return match ? [{ name, id: match[1] ?? '', at: match[2] ?? '' }] : [];
			})
			.sort((a, b) => (a.at < b.at ? 1 : -1));
	} catch {
		return [];
	}
}

/** Moves a deleted plan back (its original id must be free). -> the plan id */
export function restorePlan(baseDir: string, name: string): string {
	const match = DELETED_NAME_RE.exec(String(name));
	const id = match?.[1];
	if (!id) throw new Error('give the folder name printed by `plans.ts deleted` (<id>-<14 digits>)');
	const from = path.join(baseDir, 'plans', DELETED_DIR, name);
	if (!existsSync(from)) throw new Error(`no deleted plan "${name}"`);
	const to = extraPlanDir(baseDir, id);
	if (existsSync(to)) throw new Error(`plan "${id}" exists again: rename or delete it first`);
	refuseProjectId(baseDir, id);
	renameSync(from, to);
	return id;
}
