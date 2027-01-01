// Moving a project and its plans to another dashboard's data folder (`projects.ts move <id> --to <data folder>`, specs/core/projects.md, "Moving a
// project to another dashboard"). Three steps, each its own invocation: a dry run (inspectMove: nothing written), --copy (copyMove: copy, then verify
// the file count and the sha256 of every file) and --confirm (confirmMove: verify again, then remove the source). The removal is the one destructive
// step; it deletes only files this module has just seen in the verified copy, one by one, and fails closed on any doubt.
//
// What moves: projects/<id>/ and every plans/<plan>/ of the project (its root plans and their sub plans), as files; the project's trace.jsonl and
// history.jsonl, and the lines of the global logs (global/ and .runtime/, live and rolled months) that name those ids, as lines appended to the
// target's same logs. What does not: the SQLite indexes (dashboard.db, ctx.db: caches the target's server fills at its next load), the source's
// project.json (the target's own, from init.ts, keeps its repos and home; the source's is kept beside it in moved-from.json), and the files
// "left in place" notes name (the user's-words ledger, the autopilot switch, session markers, library items).

import { createHash } from 'node:crypto';
import { closeSync, constants as fsConstants, copyFileSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, realpathSync, rmdirSync, unlinkSync, utimesSync } from 'node:fs';
import path from 'node:path';
import { appendTraceEvent } from '../domain/trace.ts';
import { objectFields } from '../storage/json-fields.ts';
import { errorMessage, readFileCapped, readJsonCapped, withFileLock, writeFileAtomic, realOrNull } from '../storage/fs-safe.ts';
import { appendLogLine } from '../storage/log-roll.ts';
import { globalPaths, extraPlanDir } from '../storage/plans.ts';
import { PROJECT_FILE, PROJECT_ID_RE, plansOfProject, readProject } from '../storage/projects.ts';
import { mainSessionLiveness, processRunning, readRegistry, updateRegistry } from '../storage/sessions.ts';
import { plansOwnedBy } from '../storage/subplans.ts';
import { normalizeWorktreeRecord, worktreeRecordsFile } from '../storage/worktree-records.ts';
import { projectDir } from '../storage/locations.ts';
import type { MainSessionEntry } from '../types/sessions.ts';

export const MOVE_MARKER_FILE = 'moved-from.json';
/** The SQLite indexes of a folder (and their sidecars): caches the server fills from the folder's files, so they are neither copied nor verified, but removed with the source. */
const CACHE_RE = /^(dashboard|ctx)\.db(-wal|-shm|-journal|\.lock)?$/;
/** Only read here (the switch file is the user's); a named constant keeps the boundary test's "no other file builds a path into autopilot/" true. */
const AUTOPILOT_DIR = 'autopilot';
const LOG_NAMES = ['trace.jsonl', 'history.jsonl'];
const LOG_MAX_BYTES = 64 * 1024 * 1024;
/** What an empty project that init.ts made holds: its record and the two logs (the others are folders with no file in them). */
const INIT_FILES = new Set([PROJECT_FILE, ...LOG_NAMES, MOVE_MARKER_FILE]);

export interface MoveRequest {
	/** The source data folder (the one the CLI runs in). */
	source: string;
	/** Its runtime folder: the sessions registry and the chat hosts' records. */
	stateDir: string;
	/** The target data folder (`--to`). */
	target: string;
	project: string;
}

export interface MoveCaller {
	session: string;
	trace: string;
}

interface Entry {
	rel: string;
	size: number;
	mtimeMs: number;
	sha: string;
	/** A cache file: removed with the source, never copied or verified. */
	cache: boolean;
}

interface Unit {
	kind: 'project' | 'plan';
	id: string;
	srcDir: string;
	dstDir: string;
	entries: Entry[];
	/** The empty folders the walk saw: removed last, with the files. */
	dirs: string[];
}

/** The lines of one log that name the moved ids, and where they go. */
interface LogPart {
	/** Path of the file relative to its data folder (`global/trace/2026-11.jsonl`). */
	rel: string;
	/** The target's live log the lines are appended to (`global/trace.jsonl`). */
	liveRel: string;
	lines: string[];
	total: number;
}

export interface MarkerFile {
	version: 1;
	from: string;
	project: string;
	plans: string[];
	status: 'copying' | 'copied' | 'confirmed';
	at: string;
	session: string;
	trace: string;
	files: number;
	bytes: number;
	manifestSha: string;
	/** Every verified file as `<kind>:<id>/<rel>\t<sha256>`: confirm accepts files added to the target since, and refuses when one of these changed or is gone. Absent in a marker an older version wrote (then the target must equal the copy). */
	rows?: string[];
	/** The source's project.json as text: confirm refuses when it changed since the copy. */
	sourceProject: string;
}

export interface MovePlan {
	req: MoveRequest;
	refusals: string[];
	notes: string[];
	sourceReal: string;
	targetReal: string;
	plans: string[];
	units: Unit[];
	logs: LogPart[];
	marker: MarkerFile | null;
	sourceProjectText: string;
}

const sha256Text = (text: string): string => createHash('sha256').update(text).digest('hex');

function sha256File(file: string): string {
	const hash = createHash('sha256');
	const fd = openSync(file, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
	try {
		const buffer = Buffer.allocUnsafe(1 << 20);
		for (;;) {
			const count = readSync(fd, buffer, 0, buffer.length, null);
			if (count === 0) break;
			hash.update(buffer.subarray(0, count));
		}
	} finally {
		closeSync(fd);
	}
	return hash.digest('hex');
}

export const sizeLabel = (bytes: number): string => (bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);

/** True when `child` is `parent` or inside it (both already resolved). */
const inside = (parent: string, child: string): boolean => child === parent || child.startsWith(parent.endsWith(path.sep) ? parent : parent + path.sep);

/** A folder that exists, is a real folder and is not a symlink: else the reason. */
function realFolderProblem(dir: string, label: string): string | null {
	try {
		const info = lstatSync(dir);
		if (info.isSymbolicLink()) return `${label} is a symlink (${dir}): symlinks are refused`;
		if (!info.isDirectory()) return `${label} is not a folder (${dir})`;
		return null;
	} catch {
		return `${label} does not exist (${dir})`;
	}
}

/**
 * Every file under `root` by lstat, never following a link. A symlink or anything but a file and a folder is a problem (named), not an entry.
 * `isCache(name)` marks the top-level names that are caches.
 */
function scanTree(root: string, problems: string[], isCache: (name: string) => boolean = () => false): { entries: Entry[]; dirs: string[] } {
	const entries: Entry[] = [];
	const dirs: string[] = [];
	const walk = (dir: string, rel: string, cache: boolean): void => {
		let names: string[];
		try {
			names = readdirSync(dir).sort();
		} catch (err) {
			problems.push(`cannot read ${dir}: ${errorMessage(err)}`);
			return;
		}
		for (const name of names) {
			const full = path.join(dir, name);
			const entryRel = rel ? `${rel}/${name}` : name;
			if (name.includes('\0') || name.includes('\n')) {
				problems.push(`a name with a control character: ${JSON.stringify(entryRel)}`);
				continue;
			}
			const entryCache = cache || (rel === '' && isCache(name));
			let info: ReturnType<typeof lstatSync>;
			try {
				info = lstatSync(full);
			} catch (err) {
				problems.push(`cannot read ${full}: ${errorMessage(err)}`);
				continue;
			}
			if (info.isSymbolicLink()) problems.push(`a symlink at ${entryRel}: symlinks are refused (remove it first)`);
			else if (info.isDirectory()) {
				dirs.push(entryRel);
				walk(full, entryRel, entryCache);
			} else if (info.isFile()) {
				try {
					entries.push({ rel: entryRel, size: info.size, mtimeMs: info.mtimeMs, sha: sha256File(full), cache: entryCache });
				} catch (err) {
					problems.push(`cannot read ${full}: ${errorMessage(err)}`);
				}
			} else problems.push(`${entryRel} is not a regular file or folder: refused`);
		}
	};
	walk(root, '', false);
	return { entries, dirs };
}

const isLogRel = (rel: string): boolean => LOG_NAMES.includes(rel);
const isRecord = (unit: Unit, rel: string): boolean => unit.kind === 'project' && (rel === PROJECT_FILE || rel === MOVE_MARKER_FILE);
/** The files of a unit that are copied byte for byte and verified by hash (not caches, records or the merged logs). */
const copied = (unit: Unit): Entry[] => unit.entries.filter((entry) => !entry.cache && !(unit.kind === 'project' && (isLogRel(entry.rel) || isRecord(unit, entry.rel))));

function manifestOf(units: readonly Unit[]): { count: number; bytes: number; sha: string; rows: string[] } {
	const rows: string[] = [];
	let bytes = 0;
	for (const unit of units) {
		for (const entry of copied(unit)) {
			rows.push(`${unit.kind}:${unit.id}/${entry.rel}\t${entry.sha}`);
			bytes += entry.size;
		}
	}
	rows.sort();
	return { count: rows.length, bytes, sha: sha256Text(rows.join('\n')), rows };
}

function readLines(file: string, problems: string[]): string[] | null {
	const read = readFileCapped(file, LOG_MAX_BYTES);
	if (read.status === 'missing') return null;
	if (read.status !== 'read') {
		problems.push(`cannot read ${file} whole (${read.status === 'too-large' ? `over ${sizeLabel(LOG_MAX_BYTES)}` : read.reason})`);
		return null;
	}
	return read.text.split('\n').filter((line) => line.length > 0);
}

/** Does this log line name the project or one of its plans (its `plan`, `project` or `target` field)? */
function namesMoved(line: string, project: string, plans: ReadonlySet<string>): boolean {
	let fields: Record<string, unknown> | null;
	try {
		fields = objectFields(JSON.parse(line));
	} catch {
		return false;
	}
	if (!fields) return false;
	const named = (value: unknown): boolean => {
		if (typeof value !== 'string') return false;
		if (value === project || value === `project:${project}`) return true;
		if (plans.has(value)) return true;
		const [kind, id] = value.split(/:(.*)/s);
		return (kind === 'plan' && plans.has(id ?? '')) || (kind === 'project' && id === project);
	};
	return named(fields.plan) || named(fields.project) || named(fields.target);
}

/** The source's global logs (global/ and .runtime/, live and rolled months): the lines that name the moved ids. */
function globalLogParts(source: string, project: string, plans: ReadonlySet<string>, problems: string[]): LogPart[] {
	const parts: LogPart[] = [];
	for (const folder of [path.relative(source, globalPaths(source).root), '.runtime']) {
		for (const name of LOG_NAMES) {
			const liveRel = `${folder}/${name}`;
			const stem = name.slice(0, -'.jsonl'.length);
			const files = [liveRel];
			const rolled = path.join(source, folder, stem);
			if (lstatSync(rolled, { throwIfNoEntry: false })?.isSymbolicLink()) problems.push(`${folder}/${stem} is a symlink: symlinks are refused`);
			else if (existsSync(rolled)) for (const month of readdirSync(rolled).sort()) if (/^\d{4}-\d{2}\.jsonl$/.test(month)) files.push(`${folder}/${stem}/${month}`);
			if (existsSync(path.join(source, `${liveRel}.migrating`))) problems.push(`${liveRel}.migrating exists: a log roll is unfinished, let the dashboard server's start finish it first`);
			for (const rel of files) {
				const lines = readLines(path.join(source, rel), problems);
				if (!lines) continue;
				const matched = lines.filter((line) => namesMoved(line, project, plans));
				if (matched.length) parts.push({ rel, liveRel, lines: matched, total: lines.length });
			}
		}
	}
	return parts;
}

interface HostRecord {
	owner: string;
}

/** The chat hosts of the moved owners that still run (their record names a live pid). */
function liveHosts(stateDir: string, keys: readonly string[]): HostRecord[] {
	const live: HostRecord[] = [];
	for (const key of keys) {
		const record = objectFields(readJsonCapped(path.join(stateDir, 'chat-hosts', `${key}.json`), 64 * 1024).value);
		if (typeof record?.pid === 'number' && processRunning(record.pid)) live.push({ owner: key });
	}
	return live;
}

function sourceChecks(req: MoveRequest, project: string, plans: readonly string[], refusals: string[], notes: string[], logs: LogPart[]): void {
	const registry = readRegistry(req.stateDir);
	const ids = new Set(plans);
	const owners: { label: string; entry: MainSessionEntry | undefined }[] = [{ label: `project ${project}`, entry: registry.projects[project] }, ...plans.map((plan) => ({ label: `plan ${plan}`, entry: registry.plans[plan] }))];
	for (const { label, entry } of owners) {
		if (entry?.sessionId && mainSessionLiveness(entry) === 'alive') refusals.push(`the main session of ${label} is alive in the source (${entry.sessionId.slice(0, 8)}): stop it first`);
	}
	for (const host of liveHosts(req.stateDir, [`project:${project}`, `ask:${project}`, ...plans.flatMap((plan) => [`plan:${plan}`, plan])])) refusals.push(`a chat host of ${host.owner} is running in the source: stop it first`);
	const worktrees = objectFields(readJsonCapped(worktreeRecordsFile(req.source), 4 * 1024 * 1024).value)?.worktrees;
	for (const raw of Array.isArray(worktrees) ? worktrees : []) {
		const record = normalizeWorktreeRecord(raw);
		const owner = record && [record.scope, record.scope.replace(/^(plan|project):/, ''), record.parentOwner?.id ?? ''].find((name) => name === project || ids.has(name));
		if (record && owner) refusals.push(`a worktree is recorded for ${owner} (${record.path}): remove it first (worktree.ts sweep)`);
	}
	const pickup = (dir: string): number => {
		try {
			return readdirSync(path.join(dir, 'pickup')).filter((name) => name.endsWith('.md')).length;
		} catch {
			return 0;
		}
	};
	const waiting = [projectDir(req.source, project), ...plans.map((plan) => extraPlanDir(req.source, plan))].reduce((sum, dir) => sum + pickup(dir), 0);
	if (waiting) notes.push(`${waiting} item${waiting === 1 ? ' is' : 's are'} in pickup: they move as they are; a session working on one writes to the source after the move`);
	const left: string[] = [];
	if (existsSync(path.join(req.stateDir, AUTOPILOT_DIR, `${project}.json`))) left.push(`.runtime/autopilot/${project}.json (the autopilot switch is the user's: it is not moved, and the target's own is off until the user turns it on)`);
	if (existsSync(path.join(req.stateDir, 'user-messages', project))) left.push(`.runtime/user-messages/${project}/ (the ledger of the user's words stays where it was recorded)`);
	for (const marker of [path.join('archive-daily', `project_${project}.day`), path.join('session-summary', `${project}.all-done`)]) if (existsSync(path.join(req.stateDir, marker))) left.push(`.runtime/${marker.replaceAll(path.sep, '/')} (a marker the target recreates)`);
	try {
		const items = readdirSync(path.join(req.source, 'library', 'items')).filter((name) => name.endsWith('.md'));
		const scoped = items.filter((name) => {
			const head = readFileCapped(path.join(req.source, 'library', 'items', name), 8192, { part: 'head' });
			const field = head.status === 'read' ? /^plans:\s*(.*)$/m.exec(head.text)?.[1] : undefined;
			return (field ?? '').split(',').some((scope) => scope.trim() === project || ids.has(scope.trim()));
		});
		if (scoped.length) left.push(`library/items/ (${scoped.length} item${scoped.length === 1 ? '' : 's'} scoped to these plans: ${scoped.slice(0, 5).join(', ')}${scoped.length > 5 ? ', ...' : ''}; re-save them in the target with context.ts if they are still needed)`);
	} catch {
		// no library
	}
	if (left.length) notes.push(`left in the source, not moved:\n${left.map((line) => `    - ${line}`).join('\n')}`);
	const lines = logs.reduce((sum, part) => sum + part.lines.length, 0);
	if (lines === 0) notes.push('no line of the global logs names these ids');
	const deleted = [path.join(req.source, 'projects', '_deleted'), path.join(req.source, 'plans', '_deleted')].flatMap((folder) => {
		try {
			return readdirSync(folder).filter((name) => [project, ...plans].some((id) => name.startsWith(`${id}-`)));
		} catch {
			return [];
		}
	});
	if (deleted.length) notes.push(`${deleted.length} deleted folder${deleted.length === 1 ? '' : 's'} of these ids stay in _deleted/ of the source (${deleted.slice(0, 3).join(', ')})`);
}

/**
 * Reads everything a move needs to say: what moves from the source, what in the target stops it, what stops it in the source. Writes nothing.
 * `phase` 'plan' (dry run and --copy) wants the target ready to receive; 'confirm' wants it to hold the copy this tool verified (its marker).
 */
export function inspectMove(req: MoveRequest, phase: 'plan' | 'confirm'): MovePlan {
	const refusals: string[] = [];
	const notes: string[] = [];
	const empty = (sourceReal: string, targetReal: string): MovePlan => ({ req, refusals, notes, sourceReal, targetReal, plans: [], units: [], logs: [], marker: null, sourceProjectText: '' });
	if (!PROJECT_ID_RE.test(req.project)) {
		refusals.push(`"${req.project}" is not a project id (2-40 characters: lowercase letters, digits, dashes)`);
		return empty('', '');
	}
	const problem = realFolderProblem(req.source, 'the source data folder');
	if (problem) {
		refusals.push(problem);
		return empty('', '');
	}
	const sourceReal = realpathSync(req.source);
	const targetProblem = realFolderProblem(path.resolve(req.target), 'the target data folder');
	if (targetProblem) {
		refusals.push(targetProblem);
		return empty(sourceReal, '');
	}
	const targetReal = realpathSync(path.resolve(req.target));
	if (inside(sourceReal, targetReal) || inside(targetReal, sourceReal)) {
		refusals.push(targetReal === sourceReal ? '--to must be a different data folder than this one' : `--to (${targetReal}) and this data folder (${sourceReal}) lie one inside the other`);
		return empty(sourceReal, targetReal);
	}
	// A --confirm that stopped half way left the target's marker and a half removed source: it resumes (only verified files are removed).
	const earlier = phase === 'confirm' ? readMarker(targetReal, req.project) : null;
	const resuming = earlier !== null && earlier.from === sourceReal && earlier.status === 'copied';
	if (!readProject(req.source, req.project) && !resuming) {
		refusals.push(`"${req.project}" is not a project of this dashboard (projects.ts list shows them)`);
		return empty(sourceReal, targetReal);
	}

	// --- the source ---
	const problems: string[] = [];
	// Every path below is built from the real path of the source (the same form the removal's guard compares with), never from the lexical --to-style one.
	const srcProjectDir = projectDir(sourceReal, req.project);
	const projectGone = resuming && !existsSync(srcProjectDir);
	const folderProblems = projectGone ? [] : [realFolderProblem(path.join(sourceReal, 'projects'), 'projects/'), realFolderProblem(srcProjectDir, `projects/${req.project}`)].filter((reason): reason is string => reason !== null);
	if (folderProblems.length) {
		refusals.push(...folderProblems);
		return empty(sourceReal, targetReal);
	}
	const listed = projectGone ? [] : plansOfProject(sourceReal, req.project).flatMap((root) => plansOwnedBy(sourceReal, root));
	// A resumed removal may have taken a plan's plan-meta.json already: the marker names the plans, whatever of them is still there.
	const plans = [...new Set([...listed, ...(resuming ? (earlier?.plans ?? []) : [])])].sort();
	const units: Unit[] = [];
	const projectUnit: Unit = { kind: 'project', id: req.project, srcDir: srcProjectDir, dstDir: projectDir(targetReal, req.project), entries: [], dirs: [] };
	if (!projectGone) Object.assign(projectUnit, scanTree(srcProjectDir, problems, (name) => CACHE_RE.test(name)));
	units.push(projectUnit);
	for (const plan of plans) {
		const srcDir = extraPlanDir(sourceReal, plan);
		if (resuming && !existsSync(srcDir)) {
			// Already removed by the run that stopped: kept as an empty unit so the target's whole copy is still compared with the marker.
			units.push({ kind: 'plan', id: plan, srcDir, dstDir: extraPlanDir(targetReal, plan), entries: [], dirs: [] });
			continue;
		}
		const planProblem = realFolderProblem(path.join(sourceReal, 'plans'), 'plans/') ?? realFolderProblem(srcDir, `plans/${plan}`);
		if (planProblem) {
			problems.push(planProblem);
			continue;
		}
		const unit: Unit = { kind: 'plan', id: plan, srcDir, dstDir: extraPlanDir(targetReal, plan), entries: [], dirs: [] };
		Object.assign(unit, scanTree(srcDir, problems, (name) => CACHE_RE.test(name)));
		units.push(unit);
	}
	refusals.push(...problems);
	for (const unit of units) {
		const real = existsSync(unit.srcDir) ? realpathSync(unit.srcDir) : '';
		if (real && !inside(sourceReal, real)) refusals.push(`${unit.srcDir} resolves outside the source data folder (${real})`);
	}
	const logs = globalLogParts(sourceReal, req.project, new Set(plans), refusals);
	sourceChecks(req, req.project, plans, refusals, notes, logs);
	const sourceProjectText = existsSync(path.join(srcProjectDir, PROJECT_FILE)) ? readFileSync(path.join(srcProjectDir, PROJECT_FILE), 'utf8') : (earlier?.sourceProject ?? '');

	// --- the target ---
	const marker = readMarker(targetReal, req.project);
	const targetProblems = targetChecks(req, targetReal, plans, units, marker);
	if (phase === 'plan' && marker?.status === 'copied') notes.push(`the target holds a verified copy from ${marker.at}: --copy replaces it, --confirm removes the source`);
	refusals.push(...targetProblems);
	if (phase === 'plan' && marker?.status === 'confirmed') refusals.push(`the target's project ${req.project} holds a move that was already confirmed (from ${marker.from}, ${marker.at}): a finished move is never redone onto its target`);
	if (phase === 'plan' && marker?.status === 'copying' && marker.from === sourceReal && targetProblems.length === 0) {
		const extra = extraInTarget(units);
		if (extra.length) refusals.push(`an earlier --copy stopped, and the target holds files that are not in the source (a new --copy would delete them): ${extra.slice(0, 8).join(', ')}${extra.length > 8 ? `, ... (${extra.length} in all)` : ''}`);
	}
	if (phase === 'plan' && marker?.status === 'copied' && marker.from === sourceReal && targetProblems.length === 0) {
		const changed = changedInTarget({ units, marker } as Pick<MovePlan, 'units' | 'marker'>);
		if (changed.length) refusals.push(`the target's copy changed since --copy verified it, and a new --copy would overwrite or delete these: ${changed.slice(0, 8).join(', ')}${changed.length > 8 ? `, ... (${changed.length} in all)` : ''}`);
	}
	if (phase === 'confirm') {
		if (!marker) refusals.push('the target holds no verified copy of this project (run --copy first)');
		else if (marker.from !== sourceReal) refusals.push(`the copy in the target came from ${marker.from}, not from this data folder`);
		else if (marker.status === 'copying') refusals.push('the copy in the target was not finished: run --copy again');
	}
	return { req, refusals, notes, sourceReal, targetReal, plans, units, logs, marker, sourceProjectText };
}

function readMarker(targetReal: string, project: string): MarkerFile | null {
	const file = path.join(projectDir(targetReal, project), MOVE_MARKER_FILE);
	const fields = objectFields(readJsonCapped(file, 16 * 1024 * 1024).value);
	if (!fields || fields.version !== 1 || typeof fields.from !== 'string' || typeof fields.manifestSha !== 'string') return null;
	const status = fields.status === 'copying' || fields.status === 'copied' || fields.status === 'confirmed' ? fields.status : 'copying';
	return { version: 1, from: fields.from, project, plans: Array.isArray(fields.plans) ? fields.plans.filter((plan): plan is string => typeof plan === 'string') : [], status, at: String(fields.at ?? ''), session: String(fields.session ?? ''), trace: String(fields.trace ?? ''), files: Number(fields.files) || 0, bytes: Number(fields.bytes) || 0, manifestSha: fields.manifestSha, ...(Array.isArray(fields.rows) ? { rows: fields.rows.filter((row): row is string => typeof row === 'string') } : {}), sourceProject: String(fields.sourceProject ?? '') };
}

/** What in the target stops a move: not a set-up data folder, a non-empty project, a plan id that exists, a link anywhere in what it would write into. */
function targetChecks(req: MoveRequest, targetReal: string, plans: readonly string[], units: readonly Unit[], marker: MarkerFile | null): string[] {
	const refusals: string[] = [];
	const setUp = `set it up first with init.ts --project ${req.project} --home <name>=<dir> (it makes the empty project the move fills)`;
	const projectsProblem = realFolderProblem(path.join(targetReal, 'projects'), 'the target\'s projects/');
	if (projectsProblem) return [`the target is not a set-up data folder: ${projectsProblem}; ${setUp}`];
	const targetProject = projectDir(targetReal, req.project);
	if (!lstatSync(targetProject, { throwIfNoEntry: false })) return [`the target has no project "${req.project}": ${setUp}`];
	const projectProblem = realFolderProblem(targetProject, `the target's projects/${req.project}`);
	if (projectProblem) return [projectProblem];
	if (!readProject(targetReal, req.project)) return [`the target's projects/${req.project} has no readable project.json: it is not a set-up project`];
	const plansDir = path.join(targetReal, 'plans');
	if (existsSync(plansDir)) {
		const reason = realFolderProblem(plansDir, 'the target\'s plans/');
		if (reason) refusals.push(reason);
	}
	if (existsSync(extraPlanDir(targetReal, req.project))) refusals.push(`the target has a plan "${req.project}": plans and projects share one id space`);
	const ours = new Set(marker?.plans ?? []);
	for (const plan of plans) {
		if (existsSync(path.join(targetReal, 'projects', plan))) refusals.push(`the target has a project "${plan}": plan ${plan} would share its id`);
		if (existsSync(extraPlanDir(targetReal, plan)) && !ours.has(plan)) refusals.push(`the target already has a plan "${plan}": a plan id that exists is never overwritten`);
	}
	const targetPlans = plansOfProject(targetReal, req.project).filter((plan) => !ours.has(plan));
	if (targetPlans.length) refusals.push(`the target's project ${req.project} already holds plans (${targetPlans.join(', ')}): it is not empty`);
	// Everything already in the target project must be what init.ts makes, or what an earlier --copy of this same source wrote (its marker).
	const mine = marker !== null && marker.from === (realOrNull(req.source) ?? req.source);
	if (marker && !mine) refusals.push(`the target's project ${req.project} holds a copy that came from another data folder (${marker.from})`);
	const problems: string[] = [];
	const present = scanTree(targetProject, problems, (name) => CACHE_RE.test(name));
	refusals.push(...problems);
	if (!mine) {
		const stray = present.entries.find((entry) => !entry.cache && !INIT_FILES.has(entry.rel));
		if (stray) refusals.push(`the target's project ${req.project} is not empty (${stray.rel}): a project that holds anything but what init.ts makes is never filled`);
	}
	for (const unit of units) {
		if (unit.kind !== 'plan' || !existsSync(unit.dstDir)) continue;
		const reason = realFolderProblem(unit.dstDir, `the target's plans/${unit.id}`);
		if (reason) refusals.push(reason);
		else if (ours.has(unit.id)) {
			const inner: string[] = [];
			scanTree(unit.dstDir, inner);
			refusals.push(...inner);
		}
	}
	return refusals;
}

/** The files in the target's units that the source does not have (what a redo of --copy would delete). */
function extraInTarget(units: readonly Unit[]): string[] {
	const found: string[] = [];
	for (const unit of units) {
		if (!existsSync(unit.dstDir)) continue;
		const want = new Set(copied(unit).map((entry) => entry.rel));
		const where = unit.kind === 'project' ? `projects/${unit.id}` : `plans/${unit.id}`;
		for (const entry of copied({ ...unit, entries: scanTree(unit.dstDir, [], (name) => CACHE_RE.test(name)).entries })) if (!want.has(entry.rel)) found.push(`${where}/${entry.rel}`);
	}
	return found;
}

/** The files of the target's copy that differ from the source or are not in it, when its manifest is no longer the one the marker verified. */
function changedInTarget(plan: Pick<MovePlan, 'units' | 'marker'>): string[] {
	if (!plan.marker) return [];
	const scanProblems: string[] = [];
	const targetUnits = plan.units.map((unit) => ({ unit, target: { ...unit, entries: existsSync(unit.dstDir) ? scanTree(unit.dstDir, scanProblems, (name) => CACHE_RE.test(name)).entries : [], dirs: [] as string[] } as Unit }));
	const manifest = manifestOf(targetUnits.map((pair) => pair.target));
	if (!scanProblems.length && manifest.count === plan.marker.files && manifest.sha === plan.marker.manifestSha) return [];
	const changed: string[] = [];
	for (const { unit, target } of targetUnits) {
		const want = new Map(copied(unit).map((entry) => [entry.rel, entry.sha]));
		const where = unit.kind === 'project' ? `projects/${unit.id}` : `plans/${unit.id}`;
		for (const entry of copied(target)) if (want.get(entry.rel) !== entry.sha) changed.push(`${where}/${entry.rel}`);
	}
	return changed;
}

// --- the dry run's words ---------------------------------------------------------------------------------------------------

/** The lines `projects.ts move <id> --to <dir>` prints: what moves, what is left, and the conflicts. */
export function describeMove(plan: MovePlan): string[] {
	const lines: string[] = [];
	if (plan.units.length) {
		const manifest = manifestOf(plan.units);
		lines.push(`project ${plan.req.project}: ${plan.plans.length} plan${plan.plans.length === 1 ? '' : 's'}${plan.plans.length ? ` (${plan.plans.join(', ')})` : ''}, ${manifest.count} files, ${sizeLabel(manifest.bytes)} to copy`);
		for (const unit of plan.units) {
			const files = copied(unit);
			const groups = new Map<string, { count: number; bytes: number }>();
			for (const entry of files) {
				const top = entry.rel.includes('/') ? `${entry.rel.split('/')[0]}/` : entry.rel;
				const group = groups.get(top) ?? { count: 0, bytes: 0 };
				groups.set(top, { count: group.count + 1, bytes: group.bytes + entry.size });
			}
			lines.push(`  ${unit.kind === 'project' ? `projects/${unit.id}/` : `plans/${unit.id}/`}  ${files.length} files, ${sizeLabel(files.reduce((sum, entry) => sum + entry.size, 0))}`);
			for (const [name, group] of [...groups].sort((a, b) => b[1].bytes - a[1].bytes).slice(0, 12)) lines.push(`      ${name}  ${group.count} file${group.count === 1 ? '' : 's'}, ${sizeLabel(group.bytes)}`);
			const caches = unit.entries.filter((entry) => entry.cache).length;
			if (caches) lines.push(`      (${caches} index cache file${caches === 1 ? '' : 's'} are not copied: the target's server builds its own)`);
		}
		for (const unit of plan.units.filter((candidate) => candidate.kind === 'project')) {
			for (const entry of unit.entries.filter((candidate) => isLogRel(candidate.rel))) lines.push(`  trace lines: ${readLines(path.join(unit.srcDir, entry.rel), [])?.length ?? 0} of projects/${unit.id}/${entry.rel} are appended to the target project's`);
		}
	}
	for (const part of plan.logs) lines.push(`  trace lines: ${part.lines.length} of ${part.total} in ${part.rel} move to the target's ${part.liveRel}`);
	for (const note of plan.notes) lines.push(`  note: ${note}`);
	return lines;
}

// --- verifying -------------------------------------------------------------------------------------------------------------

/**
 * Compares the source with the target's copy, file by file: the same set, the same sha256 of each, every moved log line in the target.
 * 'strict' (right after a copy): the two file sets are equal. 'confirm': every file of the copy that was verified (the marker's rows) is still in the
 * target with the same hash, and every file still in the source is in it with the same hash; files added to the target since are accepted and
 * listed in `accepted`. A marker without rows asks for the target to be exactly the verified copy. -> the problems, [] when the copy is good.
 */
export function verifyCopy(plan: MovePlan, mode: 'strict' | 'confirm', accepted: string[] = []): string[] {
	const problems: string[] = [];
	const targetUnits: Unit[] = plan.units.map((unit) => {
		const target: Unit = { ...unit, srcDir: unit.dstDir, entries: [], dirs: [] };
		if (existsSync(unit.dstDir)) Object.assign(target, scanTree(unit.dstDir, problems, (name) => CACHE_RE.test(name)));
		else problems.push(`${unit.dstDir} is missing in the target`);
		return target;
	});
	const wantedBySource = (unit: Unit): Map<string, string> => new Map(copied(unit).map((entry) => [entry.rel, entry.sha]));
	plan.units.forEach((unit, index) => {
		const target = targetUnits[index];
		if (!target) return;
		const have = new Map(copied(target).map((entry) => [entry.rel, entry.sha]));
		const want = wantedBySource(unit);
		const where = unit.kind === 'project' ? `projects/${unit.id}` : `plans/${unit.id}`;
		for (const [rel, sha] of want) {
			const got = have.get(rel);
			if (got === undefined) problems.push(`${where}/${rel} is missing in the target`);
			else if (got !== sha) problems.push(`${where}/${rel} differs in the target (sha256 ${got.slice(0, 12)}, the source's ${sha.slice(0, 12)})`);
		}
		if (mode === 'strict') for (const rel of have.keys()) if (!want.has(rel)) problems.push(`${where}/${rel} is in the target and not in the source`);
	});
	const sourceCount = manifestOf(plan.units).count;
	const targetManifest = manifestOf(targetUnits);
	if (mode === 'strict' && targetManifest.count !== sourceCount) problems.push(`file count: ${sourceCount} in the source, ${targetManifest.count} in the target`);
	if (mode === 'confirm' && plan.marker?.rows) {
		const now = new Set(targetManifest.rows);
		const verified = new Set(plan.marker.rows);
		const gone = plan.marker.rows.filter((row) => !now.has(row));
		if (gone.length) problems.push(`the target's copy changed or lost ${gone.length} file${gone.length === 1 ? '' : 's'} since --copy verified it: ${gone.slice(0, 8).map((row) => row.split('\t')[0]).join(', ')}${gone.length > 8 ? ', ...' : ''}`);
		for (const row of targetManifest.rows) if (!verified.has(row)) accepted.push(row.split('\t')[0] ?? row);
	} else if (mode === 'confirm' && plan.marker && (targetManifest.count !== plan.marker.files || targetManifest.sha !== plan.marker.manifestSha)) problems.push(`the target's copy is not the one that was verified (${targetManifest.count} files now, ${plan.marker.files} then, or a file changed since)`);
	if (mode === 'confirm' && plan.marker && plan.marker.sourceProject !== plan.sourceProjectText) problems.push('the source project.json changed since the copy: copy again');
	// The logs: every line that moves is in the target.
	const have = new Map<string, Map<string, number>>();
	const linesOf = (rel: string): Map<string, number> => {
		const cached = have.get(rel);
		if (cached) return cached;
		const found = countLines(readLines(path.join(plan.targetReal, rel), problems) ?? []);
		have.set(rel, found);
		return found;
	};
	/** How many of `lines` the target's log lacks, counting a repeated line as many times as the source holds it. */
	const lacking = (lines: readonly string[], rel: string): number => {
		const present = linesOf(rel);
		let missing = 0;
		for (const [line, count] of countLines(lines)) missing += Math.max(0, count - (present.get(line) ?? 0));
		return missing;
	};
	for (const part of plan.logs) {
		const missing = lacking(part.lines, part.liveRel);
		if (missing) problems.push(`${missing} line${missing === 1 ? '' : 's'} of ${part.rel} are not in the target's ${part.liveRel}`);
	}
	for (const unit of plan.units.filter((candidate) => candidate.kind === 'project')) {
		for (const entry of unit.entries.filter((candidate) => isLogRel(candidate.rel))) {
			const rel = `projects/${unit.id}/${entry.rel}`;
			const sourceLines = readLines(path.join(unit.srcDir, entry.rel), problems) ?? [];
			const missing = lacking(sourceLines, rel);
			if (missing) problems.push(`${missing} line${missing === 1 ? '' : 's'} of ${rel} are not in the target's`);
		}
	}
	return problems;
}

// --- copy ------------------------------------------------------------------------------------------------------------------

/** How many times each line occurs: two byte-identical lines are two events, so a log is compared as a multiset, never a set. */
function countLines(lines: readonly string[]): Map<string, number> {
	const counts = new Map<string, number>();
	for (const line of lines) counts.set(line, (counts.get(line) ?? 0) + 1);
	return counts;
}

/** Appends what the file lacks of `lines`, counting duplicates: a redo adds nothing, a first copy adds every line. */
function appendMissingLines(file: string, lines: readonly string[]): number {
	const problems: string[] = [];
	const present = countLines(readLines(file, problems) ?? []);
	if (problems.length) throw new Error(problems.join('; '));
	let added = 0;
	for (const line of lines) {
		const have = present.get(line) ?? 0;
		if (have > 0) {
			present.set(line, have - 1);
			continue;
		}
		appendLogLine(file, line);
		added += 1;
	}
	return added;
}

const marked = (plan: MovePlan, status: MarkerFile['status'], caller: MoveCaller, manifest: { count: number; bytes: number; sha: string; rows: string[] }): MarkerFile => ({ version: 1, from: plan.sourceReal, project: plan.req.project, plans: plan.plans, status, at: new Date().toISOString(), session: caller.session, trace: caller.trace, files: manifest.count, bytes: manifest.bytes, manifestSha: manifest.sha, rows: manifest.rows, sourceProject: plan.sourceProjectText });

/** Copies the project and its plans into the target, appends the log lines, verifies, and writes the marker confirm needs. Throws on a refusal or a failed verification. */
export function copyMove(plan: MovePlan, caller: MoveCaller): { files: number; bytes: number; lines: number } {
	if (plan.refusals.length) throw new Error(plan.refusals.join('\n'));
	const manifest = manifestOf(plan.units);
	const markerFile = path.join(projectDir(plan.targetReal, plan.req.project), MOVE_MARKER_FILE);
	// The marker comes first: a stop half way leaves a copy this tool can recognise as its own and redo.
	writeFileAtomic(markerFile, `${JSON.stringify(marked(plan, 'copying', caller, manifest), null, 2)}\n`);
	for (const unit of plan.units) {
		for (const entry of copied(unit)) {
			const from = path.join(unit.srcDir, ...entry.rel.split('/'));
			const to = path.join(unit.dstDir, ...entry.rel.split('/'));
			if (!inside(plan.targetReal, to)) throw new Error(`refused: ${to} is outside the target data folder`);
			mkdirSync(path.dirname(to), { recursive: true });
			// A redo replaces its own earlier copy of the file, nothing else (an unknown file would have refused the plan).
			if (lstatSync(to, { throwIfNoEntry: false })) unlinkSync(to);
			copyFileSync(from, to, fsConstants.COPYFILE_EXCL);
			utimesSync(to, entry.mtimeMs / 1000, entry.mtimeMs / 1000);
		}
		for (const dir of unit.dirs) mkdirSync(path.join(unit.dstDir, ...dir.split('/')), { recursive: true });
	}
	// A redo removes what an earlier copy wrote and the source no longer has.
	for (const unit of plan.units) {
		const wanted = new Set(copied(unit).map((entry) => entry.rel));
		const problems: string[] = [];
		for (const entry of scanTree(unit.dstDir, problems, (name) => CACHE_RE.test(name)).entries) {
			if (entry.cache || wanted.has(entry.rel) || (unit.kind === 'project' && (isLogRel(entry.rel) || isRecord(unit, entry.rel)))) continue;
			unlinkSync(path.join(unit.dstDir, ...entry.rel.split('/')));
		}
		if (problems.length) throw new Error(problems.join('\n'));
	}
	let lines = 0;
	for (const unit of plan.units.filter((candidate) => candidate.kind === 'project')) {
		for (const entry of unit.entries.filter((candidate) => isLogRel(candidate.rel))) {
			const problems: string[] = [];
			lines += appendMissingLines(path.join(unit.dstDir, entry.rel), readLines(path.join(unit.srcDir, entry.rel), problems) ?? []);
			if (problems.length) throw new Error(problems.join('\n'));
		}
	}
	for (const part of plan.logs) lines += appendMissingLines(path.join(plan.targetReal, ...part.liveRel.split('/')), part.lines);
	appendTraceEvent(projectDir(plan.targetReal, plan.req.project), { trace: caller.trace, session: caller.session, actor: 'agent', plan: null, action: 'project.move-copy', target: `project:${plan.req.project}`, detail: `copied from ${plan.sourceReal}: ${manifest.count} files, plans ${plan.plans.join(', ') || 'none'}` });
	const problems = verifyCopy(plan, 'strict');
	if (problems.length) throw new Error(`the copy does not match the source (nothing was removed; --copy again redoes it):\n${problems.map((line) => `  - ${line}`).join('\n')}`);
	writeFileAtomic(markerFile, `${JSON.stringify(marked(plan, 'copied', caller, manifest), null, 2)}\n`);
	return { files: manifest.count, bytes: manifest.bytes, lines };
}

// --- confirm: the removal ---------------------------------------------------------------------------------------------------

/**
 * Rewrites a source log without the moved lines, counted (a line that occurs twice in the log and once in the moved set keeps one). The log's appenders
 * take no lock, so the rewrite holds the lock of this file against another move, re-reads the file right before the write and starts over when it
 * changed; after 5 changes it refuses and writes nothing.
 */
function dropLines(file: string, drop: readonly string[]): void {
	withFileLock(`${file}.move.lock`, () => {
		for (let attempt = 0; attempt < 5; attempt += 1) {
			const text = readFileSync(file, 'utf8');
			const remaining = countLines(drop);
			const kept = text.split('\n').filter((line) => {
				if (line.length === 0) return false;
				const left = remaining.get(line) ?? 0;
				if (left === 0) return true;
				remaining.set(line, left - 1);
				return false;
			});
			if (readFileSync(file, 'utf8') !== text) continue;
			if (kept.length === 0 && /^\d{4}-\d{2}\.jsonl$/.test(path.basename(file))) unlinkSync(file);
			else writeFileAtomic(file, kept.length ? `${kept.join('\n')}\n` : '');
			return;
		}
		throw new Error(`${file} kept changing: try again when nothing writes to the logs`);
	});
}

/**
 * Removes the source project and plans after verifying the copy again. Only files seen in the verified manifest (and the index caches) are
 * unlinked, one by one, then the emptied folders; a file nobody listed keeps its folder in place. -> what was removed.
 */
export function confirmMove(plan: MovePlan, caller: MoveCaller): { files: number; lines: number; keptExtra: number } {
	if (plan.refusals.length) throw new Error(plan.refusals.join('\n'));
	const extra: string[] = [];
	const problems = verifyCopy(plan, 'confirm', extra);
	if (problems.length) throw new Error(`the copy in the target does not match the source, nothing was removed:\n${problems.map((line) => `  - ${line}`).join('\n')}`);
	// Every path is checked before anything is written: a bad one stops the removal while the source is still whole.
	const doomed = (unit: Unit, entry: Entry): string => path.join(unit.srcDir, ...entry.rel.split('/'));
	for (const unit of plan.units) {
		if (!inside(plan.sourceReal, unit.srcDir)) throw new Error(`refused: ${unit.srcDir} is outside the source data folder`);
		for (const entry of unit.entries) if (!inside(plan.sourceReal, doomed(unit, entry))) throw new Error(`refused: ${doomed(unit, entry)} is outside the source data folder`);
	}
	const logFiles = plan.logs.map((part) => ({ part, file: path.join(plan.sourceReal, ...part.rel.split('/')) }));
	for (const { file } of logFiles) if (!inside(plan.sourceReal, file)) throw new Error(`refused: ${file} is outside the source data folder`);
	let lines = 0;
	for (const { part, file } of logFiles) {
		dropLines(file, part.lines);
		lines += part.lines.length;
	}
	let files = 0;
	for (const unit of [...plan.units].reverse()) {
		// The project's own record goes last: while it exists a stopped removal can be run again.
		const ordered = [...unit.entries].sort((a, b) => Number(isRecord(unit, a.rel) && a.rel === PROJECT_FILE) - Number(isRecord(unit, b.rel) && b.rel === PROJECT_FILE));
		for (const entry of ordered) {
			const file = doomed(unit, entry);
			if (!lstatSync(file, { throwIfNoEntry: false })) continue;
			unlinkSync(file);
			files += 1;
		}
		for (const dir of [...unit.dirs].sort((a, b) => b.length - a.length)) {
			try {
				rmdirSync(path.join(unit.srcDir, ...dir.split('/')));
			} catch {
				// not empty: something that was not in the verified copy stays
			}
		}
		try {
			rmdirSync(unit.srcDir);
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue;
			throw new Error(`${unit.srcDir} still holds files that were not in the verified copy: it was left in place`);
		}
	}
	updateRegistry(plan.req.stateDir, (registry) => {
		let changed = false;
		if (registry.projects[plan.req.project]) {
			delete registry.projects[plan.req.project];
			changed = true;
		}
		for (const id of plan.plans) {
			if (registry.plans[id]) {
				delete registry.plans[id];
				changed = true;
			}
		}
		return changed ? registry : null;
	});
	// The one line the source keeps, written last (the lines naming these ids were just taken out of this log).
	appendTraceEvent(globalPaths(plan.sourceReal).root, { trace: caller.trace, session: caller.session, actor: 'agent', plan: null, action: 'project.move', target: `project:${plan.req.project}`, detail: `moved to ${plan.targetReal}; plans: ${plan.plans.join(', ') || 'none'}` });
	if (plan.marker) writeFileAtomic(path.join(projectDir(plan.targetReal, plan.req.project), MOVE_MARKER_FILE), `${JSON.stringify({ ...plan.marker, status: 'confirmed', at: new Date().toISOString() }, null, 2)}\n`);
	appendTraceEvent(projectDir(plan.targetReal, plan.req.project), { trace: caller.trace, session: caller.session, actor: 'agent', plan: null, action: 'project.move', target: `project:${plan.req.project}`, detail: `the source (${plan.sourceReal}) was removed after a verified copy` });
	return { files, lines, keptExtra: extra.length };
}
