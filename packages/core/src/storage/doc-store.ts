// Documents on disk: where a doc of each target is stored, finding one by id or file name, writing it without overwriting, keeping the
// version an edit replaces, and moving it to another target. The format is in docs-core.ts; the CLIs (docs.ts, migrate-docs.ts) and the
// server both build on this.
//
// Where a doc lives (docsHomeOf is the one place that decides it for a plan):
//   plan and task docs   plans/<root plan>/docs/<name>   (a sub plan's docs live with its root plan: see rootPlanOf), while the plan is in no project
//                        projects/<id>/docs/<name>       while it is in project <id>: every doc of every plan of the project, plus the project's own
//   global docs          <data folder>/global/docs/<name>
// plans/<id>/docs/plan-status.md, the Plan view plan.ts generates, stays with its plan: it is not a stored doc.
// Next to each doc: <id>.assets/ (images), <id>.history/ (the versions an edit replaced) and, once removed, archive/.

import { constants as fsConstants, copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Doc, DocDestination, DocFile, DocTargetRequest, DocsHome, ParseDocOptions } from '../types/docs.ts';
import type { Result } from '../types/results.ts';
import { assetsFolder } from './attachments.ts';
import { DOC_NAME_RE, docFormat, docMaxBytes, docStem, normalizeTaskRef, parseDoc, parseRelated } from './docs-core.ts';
import { errorCode, writeFileAtomic, readJsonFile } from './fs-safe.ts';
import { listField, objectFields } from './json-fields.ts';
import { defaultPlanId, projectDir, projectScope } from './locations.ts';
import { projectExists, projectOf } from './membership.ts';
import { globalPaths, listPlanIds, planPaths } from './plans.ts';
import { parseTaskRef, rootPlanOf } from './subplans.ts';

/** The folder of plan `id`. DASHBOARD_ROOT points the configured default plan at any folder (tests, one-off use). */
export const planDir = (base: string, id: string): string => (id === defaultPlanId() && process.env.DASHBOARD_ROOT ? process.env.DASHBOARD_ROOT : planPaths(base, id).root);

export const planDocsDir = (base: string, id: string): string => path.join(planDir(base, id), 'docs');
export const globalDocsDir = (base: string): string => globalPaths(base).docsDir;
export const projectDocsDir = (base: string, project: string): string => path.join(projectDir(base, project), 'docs');
/** The generated Plan view (plan.ts writes it into the plan's own docs/): it stays with the plan and never moves. */
export const PLAN_VIEW_NAME = 'plan-status.md';

/** Where the docs of a plan live: its project's docs/ while its root plan is in a project, else its root plan's own docs/. */
export function docsHomeOf(base: string, plan: string): DocsHome {
	const root = rootPlanOf(base, plan);
	const project = projectOf(base, root);
	return project ? { dir: projectDocsDir(base, project), project, storedOn: projectScope(project) } : { dir: planDocsDir(base, root), project: '', storedOn: root };
}

/** How parseDoc reads the docs of a home: a project's folder names the plan of a plan doc, a plan's own folder is that plan. */
export const parseOptionsOf = (home: DocsHome): ParseDocOptions => (home.project ? { project: home.project } : { plan: home.storedOn });

/** Task ids of a plan: the manifest (plan.json) and the board (state.json, where draft tasks are). */
export function taskIdsOf(base: string, id: string): Set<string> {
	const dir = planDir(base, id);
	const ids = new Set<string>();
	for (const file of ['plan.json', 'state.json']) {
		// A file that holds no object (JSON null, a list) has no task ids, like a missing one; a task is checked one by one below.
		for (const task of listField(objectFields(readJsonFile(path.join(dir, file), {}))?.tasks)) {
			const taskId = objectFields(task)?.id;
			if (taskId !== undefined) ids.add(String(taskId));
		}
	}
	return ids;
}

/**
 * Where a doc with this target goes. `activePlan` is the plan the command runs for, `project` a project it runs for instead; `task` is
 * "<plan>:<task>" or a task id of `activePlan`. A plan in a project keeps its docs in the project's folder: a plan doc there names its plan.
 * -> { ok: true, target, dir, task, related, plan, project, storedOn } or { ok: false, error }.
 */
export function resolveDocTarget(base: string, { activePlan = '', project = '', global = false, task = '', related = [] }: DocTargetRequest): DocDestination {
	const none = { task: '', related: [], plan: '', project: '' };
	if (global) {
		if (task) return { ok: false, error: 'a global doc follows no task: drop --task, or drop --global' };
		const plans = parseRelated(related);
		const unknown = plans.find((id) => !listPlanIds(base).includes(id));
		if (unknown) return { ok: false, error: `unknown related plan "${unknown}"` };
		return { ok: true, target: 'global', dir: globalDocsDir(base), ...none, related: plans, storedOn: '' };
	}
	if (parseRelated(related).length) return { ok: false, error: '--related only applies to a global doc (--global)' };
	if (project && !projectExists(base, project)) return { ok: false, error: `unknown project "${project}"` };
	if (task) {
		const ref = normalizeTaskRef(task, activePlan);
		const parsed = parseTaskRef(ref);
		if (!parsed) return { ok: false, error: `the task must be <plan>:<task>${activePlan ? ' or a task id of this plan' : ''}, got "${task}"` };
		if (!listPlanIds(base).includes(parsed.plan)) return { ok: false, error: `unknown plan "${parsed.plan}"` };
		if (!taskIdsOf(base, parsed.plan).has(parsed.task)) return { ok: false, error: `plan "${parsed.plan}" has no task "${parsed.task}"` };
		const home = docsHomeOf(base, parsed.plan);
		if (project && home.project !== project) return { ok: false, error: `plan "${parsed.plan}" is not in project "${project}"` };
		return { ok: true, target: 'task', dir: home.dir, ...none, task: ref, project: home.project, storedOn: home.storedOn };
	}
	if (project) return { ok: true, target: 'project', dir: projectDocsDir(base, project), ...none, project, storedOn: projectScope(project) };
	if (!activePlan) return { ok: false, error: 'name the plan the doc follows (--plan <id>), its project (--project <id>), a task (--task <plan>:<task>) or --global' };
	const root = rootPlanOf(base, activePlan);
	const home = docsHomeOf(base, root);
	return { ok: true, target: 'plan', dir: home.dir, ...none, plan: home.project ? root : '', project: home.project, storedOn: home.storedOn };
}

/** Is a doc of a project's folder about this plan: a plan doc of it, or a task doc of it or of one of its sub plans? */
export const docIsAbout = (doc: Pick<Doc, 'target' | 'plan' | 'task'>, plans: readonly string[]): boolean => (doc.target === 'plan' && plans.includes(doc.plan)) || (doc.target === 'task' && plans.includes(doc.task.split(':')[0] ?? ''));

/** The doc files directly in `dir`: [{ name, file }] sorted by name (archive/, .assets and .history folders are not docs). */
export function docFiles(dir: string): DocFile[] {
	try {
		return readdirSync(dir)
			.filter((name) => DOC_NAME_RE.test(name) && lstatSync(path.join(dir, name)).isFile())
			.sort()
			.map((name) => ({ name, file: path.join(dir, name) }));
	} catch {
		return [];
	}
}

/** Every readable doc of `dir`, parsed (files over their size cap are skipped, as the server skips them). `opts` as parseDoc's. */
export function readDocs(dir: string, opts: ParseDocOptions = {}): Doc[] {
	const docs: Doc[] = [];
	for (const { name, file } of docFiles(dir)) {
		if (lstatSync(file).size > docMaxBytes(docFormat(name))) continue;
		const doc = parseDoc(name, readFileSync(file, 'utf8'), opts);
		if (doc) docs.push(doc);
	}
	return docs;
}

/** A doc by file name or by id (the name without .md / .html). -> the parsed doc or null */
export function findDoc(dir: string, ref: unknown, opts: ParseDocOptions = {}): Doc | null {
	const wanted = String(ref ?? '');
	if (!wanted || wanted !== path.basename(wanted)) return null;
	const name = DOC_NAME_RE.test(wanted) ? wanted : ['md', 'html'].map((ext) => `${wanted}.${ext}`).find((candidate) => existsSync(path.join(dir, candidate)));
	if (!name || !existsSync(path.join(dir, name))) return null;
	return parseDoc(name, readFileSync(path.join(dir, name), 'utf8'), opts);
}

/** Writes a new doc file. Never leaves `dir`; replaces an existing file only with `force`. -> { ok, target } or { ok: false, error } */
export function writeNewDoc({ dir, name, text, force = false }: { dir: string; name: string; text: string; force?: boolean }): Result<{ target: string }> {
	if (!DOC_NAME_RE.test(name)) return { ok: false, error: 'the doc name must be a plain file name ending in .md or .html (letters, digits, . _ -), no folders' };
	if (Buffer.byteLength(text) > docMaxBytes(docFormat(name))) return { ok: false, error: `the doc is larger than ${docMaxBytes(docFormat(name)) / 1024} KB` };
	mkdirSync(dir, { recursive: true });
	const target = path.join(dir, name);
	if (path.dirname(path.resolve(target)) !== path.resolve(dir)) return { ok: false, error: 'target is outside the docs folder' };
	const other = path.join(dir, `${docStem(name)}.${docFormat(name) === 'html' ? 'md' : 'html'}`);
	if (existsSync(other)) return { ok: false, error: `${path.basename(other)} already exists: one id is one file` };
	if (existsSync(target) && !force) return { ok: false, error: `docs/${name} already exists (pick another --name, or --force to replace it)` };
	if (force && existsSync(target)) writeFileAtomic(target, text);
	else writeFileSync(target, text, { flag: 'wx' });
	return { ok: true, target };
}

/** Keeps the current file of `name` as <id>.history/<timestamp>.<ext> before an edit replaces it. -> the history file */
export function keepVersion(dir: string, name: string): string {
	const history = path.join(dir, `${docStem(name)}.history`);
	mkdirSync(history, { recursive: true });
	const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
	for (let n = 0; ; n += 1) {
		const file = path.join(history, `${stamp}${n ? `-${n}` : ''}.${docFormat(name)}`);
		try {
			copyFileSync(path.join(dir, name), file, fsConstants.COPYFILE_EXCL);
			return file;
		} catch (err) {
			if (errorCode(err) !== 'EEXIST' || n > 20) throw err;
		}
	}
}

/** The versions an edit replaced, oldest first. */
export function versionsOf(dir: string, name: string): string[] {
	try {
		return readdirSync(path.join(dir, `${docStem(name)}.history`)).sort();
	} catch {
		return [];
	}
}

/**
 * Moves a doc (with its images and history) from one docs folder to another, under `toName` when it should be renamed on the way.
 * Never replaces anything there. -> { ok: true } or { ok: false, error }
 */
export function moveDoc({ fromDir, toDir, name, toName = name }: { fromDir: string; toDir: string; name: string; toName?: string }): Result {
	const source = path.join(fromDir, name);
	const target = path.join(toDir, toName);
	if (path.resolve(fromDir) === path.resolve(toDir) && toName === name) return { ok: true };
	if (!existsSync(source)) return { ok: false, error: `no doc ${name}` };
	const [stem, toStem] = [docStem(name), docStem(toName)];
	const companions: [string, string][] = [[assetsFolder(stem), assetsFolder(toStem)], [`${stem}.history`, `${toStem}.history`]];
	if (existsSync(target) || ['md', 'html'].some((ext) => existsSync(path.join(toDir, `${toStem}.${ext}`)))) return { ok: false, error: `${toStem} already exists in the destination` };
	if (companions.some(([, to]) => existsSync(path.join(toDir, to)))) return { ok: false, error: `${toStem}'s images or history already exist in the destination` };
	mkdirSync(toDir, { recursive: true });
	renameSync(source, target);
	for (const [from, to] of companions) if (existsSync(path.join(fromDir, from))) renameSync(path.join(fromDir, from), path.join(toDir, to));
	return { ok: true };
}
