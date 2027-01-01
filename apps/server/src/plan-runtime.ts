// ---------------------------------------------------------------------------
// One runtime per plan: its state.json, docs, comments, pending inbox. The global docs folder gets one too (global: true): the same docs,
// comments and inbox, no board, and a change is announced to every plan page (`notify`) instead of to its own. So does each project's folder
// (project: <id>, apps/server/src/projects.ts), whose docs folder holds the docs of every plan in the project.
// Comments are the one free-text write path: append-only JSON lines in a fixed file
// inside the plan's folder. Comment text is data for the coordinator to read; it is
// never executed, forwarded to a terminal or agent, or used as a path.
// ---------------------------------------------------------------------------

import path from 'node:path';
import { pushActivity, safeJsonParse } from './state.ts';
import { createPendingStore } from '@agent-planner/core/storage/pending-store.ts';
import { ATTACH_FILE_RE, assetsFolder, listAttachments } from '@agent-planner/core/storage/attachments.ts';
import { commentImagesDir } from './comment-images.ts';
import { broadcast } from './payload.ts';
import { readFile, readdir, stat, watch } from 'node:fs/promises';
import { dedupeBoardArchive } from '@agent-planner/core/storage/board-archive.ts';
import { migrateLogMonths, rolledLogFiles } from '@agent-planner/core/storage/log-roll.ts';
import { rebalanceTraceLog } from '@agent-planner/core/storage/trace-roll.ts';
import { TRACE_FILE, groupTraces, readTraceEvents, traceForest } from '@agent-planner/core/domain/trace.ts';
import { existsSync, statSync } from 'node:fs';
import type { Stats } from 'node:fs';
import { DOCS_BODY_BUDGET, PLAN_DOC_MAX_BYTES, STATE_DEBOUNCE_MS } from './config.ts';
import { DOC_NAME_RE, docMaxBytes, docStem, parseDoc } from '@agent-planner/core/storage/docs-core.ts';
import { planFileRel } from '@agent-planner/core/storage/plans.ts';
import { foldComments } from '@agent-planner/core/storage/comments-core.ts';
import { workingByItem } from '@agent-planner/core/domain/working.ts';
import { errorCode, errorMessage } from '@agent-planner/core/storage/fs-safe.ts';
import { listField, objectFields } from '@agent-planner/core/storage/json-fields.ts';
import type { Finding, StateLogEntry, StateMeta, StateTask, VerifyCardState } from '@agent-planner/core/types/plans.ts';
import type { WorkingEntry } from '@agent-planner/core/types/trace.ts';
import type { InboxItem, ListedDoc, PlanRuntime, PlanRuntimeOptions, VerifySummary } from './types.ts';

const GATE_VERDICTS = ['pass', 'fail', 'unsure'] as const;
const VERIFY_STATES: readonly VerifyCardState[] = ['open', 'running', 'passed', 'waiting-user', 'accepted', 'stopped'];

export // How many images sit in <dir>/<stem>.assets/ (and when it last changed), so the lists can show a count.
async function assetInfo(dir: string, stem: string): Promise<{ count: number; mtimeMs: number }> {
	try {
		const folder = path.join(dir, assetsFolder(stem));
		const info = await stat(folder);
		const count = (await readdir(folder)).filter((name) => ATTACH_FILE_RE.test(name)).length;
		return { count, mtimeMs: info.mtimeMs };
	} catch {
		return { count: 0, mtimeMs: 0 };
	}
}

/** The server's start: a log that still holds lines of earlier months is split into its month files (idempotent; logged). Only the two logs inside the folder: storage/log-roll.ts. */
/** The server's start: a task in two board-archive month files keeps the newest row (the user's end-month rule); each case is logged. */
function dedupeBoardArchives(root: string, label: string): void {
	try {
		for (const duplicate of dedupeBoardArchive(root)) {
			console.log(`[dashboard] ${label} board archive: task ${duplicate.id} was in ${[duplicate.kept, ...duplicate.removed].join(' and ')}; kept ${duplicate.kept}${duplicate.identical ? ' (the rows were identical)' : ' (the newer row won)'}`);
		}
	} catch (err) {
		console.error(`[dashboard] board archive check of ${label} stopped (a rerun finishes it):`, errorMessage(err));
	}
}

function migrateLogs(root: string, label: string): void {
	for (const name of ['trace.jsonl', 'history.jsonl']) {
		try {
			// trace.jsonl: a whole trace lives in the file of its last month (storage/trace-roll.ts); history.jsonl: each line by its own month.
			const report = name === 'trace.jsonl' ? rebalanceTraceLog(path.join(root, name)) : migrateLogMonths(path.join(root, name));
			if (report.moved) console.log(`[dashboard] ${label} ${name}: moved ${report.moved} line(s) of ${report.months.join(', ')} into ${name.replace('.jsonl', '')}/<month>.jsonl`);
		} catch (err) {
			console.error(`[dashboard] splitting ${label} ${name} into months stopped (a rerun finishes it):`, errorMessage(err));
		}
	}
}

export function createPlanRuntime({ ctx, id, title, status = 'active', stateDir, docsDir, globalDocsDir = docsDir, commentsPath, pendingRoot, dbPath, global = false, project = '', notify }: PlanRuntimeOptions): PlanRuntime {
	const statePath = path.join(stateDir, 'state.json');
	migrateLogs(pendingRoot, path.basename(pendingRoot));
	dedupeBoardArchives(pendingRoot, path.basename(pendingRoot));
	const label = () => (ctx.plans.size > 1 ? `[${id}] ` : '');
	// The refreshers are function declarations further down (hoisted), so the runtime is one complete object from the start.
	const runtime: PlanRuntime = {
		ctx,
		id,
		title,
		status,
		state: { meta: {}, tasks: [], findings: [], log: [] },
		global,
		project,
		docs: [],
		assetRoots: { doc: docsDir, global: globalDocsDir },
		traces: [],
		startedAt: Date.now(),
		attachments: {},
		planDoc: null,
		comments: [],
		pending: [],
		archived: 0,
		timers: [],
		removed: false,
		pendingStore: createPendingStore({ root: pendingRoot, dbPath, migrateArchive: true }),
		commentsPath,
		traceRoot: pendingRoot,
		attachRoot: path.join(pendingRoot, 'attachments'),
		commentImagesDir: commentImagesDir(path.dirname(commentsPath)),
		taskDetails: {},
		refreshAttachments,
		refreshTraces,
		loadState,
		watchState,
		pollState,
		refreshDocs,
		refreshPlanDoc,
		refreshComments,
		refreshPending,
		stop,
	};
	const stateWatch = new AbortController();
	const changed = () => (notify ? notify() : broadcast(runtime));
	const repliedIds = new Set<string>();
	const seenPendingIds = new Set<string>();
	let commentsSeeded = false;
	let pendingSeeded = false;
	let stateMtime = 0;

	let attachmentsSignature = '';

	// Images attached to review items (read-only listing; files are served by GET /api/attachments).
	function refreshAttachments(): void {
		const listing = listAttachments(runtime.attachRoot);
		const signature = JSON.stringify(listing);
		if (signature === attachmentsSignature) return;
		attachmentsSignature = signature;
		runtime.attachments = listing;
		changed();
	}
	let traceSignature = '';

	// trace.jsonl is written by the CLIs and by this server (the user's own actions); read-only here. A finished trace lives in trace/<month>.jsonl
	// (storage/trace-roll.ts), so a plan whose traces are all finished has no live file at all: the signature covers the live file and every month file.
	async function refreshTraces(): Promise<void> {
		const parts: string[] = [];
		for (const file of [path.join(pendingRoot, TRACE_FILE), ...rolledLogFiles(path.join(pendingRoot, TRACE_FILE)).map((entry) => entry.file)]) {
			try {
				const info = await stat(file);
				parts.push(`${file}:${info.mtimeMs}:${info.size}`);
			} catch {
				// a missing file is no part of the signature
			}
		}
		const signature = parts.join('|');
		if (signature === traceSignature) return;
		traceSignature = signature;
		runtime.traces = parts.length ? traceForest(groupTraces(readTraceEvents(pendingRoot))) : [];
		changed();
	}

	// What plan.json knows about each task (dependencies, acceptance gates, owned paths, outcome, evidence, spec): shown in the task dialog.
	const clip = (value: unknown, max: number) => (typeof value === 'string' ? value.slice(0, max) : '');
	const clipList = (value: unknown, count: number, max: number) => listField(value).filter((entry): entry is string => typeof entry === 'string').slice(0, count).map((entry) => entry.slice(0, max));
	const verifySummary = (value: unknown, ready: boolean): VerifySummary | undefined => {
		const card = objectFields(value);
		if (!card || !VERIFY_STATES.some((state) => state === card.state)) return undefined;
		const lastResults = listField(card.last_results).slice(0, 100).flatMap((entry) => {
			const result = objectFields(entry);
			const verdict = GATE_VERDICTS.find((value) => value === result?.verdict);
			return result && verdict ? [{ gate: clip(result.gate, 20), verdict, text: clip(result.text, 300) }] : [];
		});
		const count = (field: unknown) => (typeof field === 'number' && Number.isFinite(field) ? field : 0);
		return { state: card.state as VerifyCardState, round: count(card.round), max_rounds: count(card.max_rounds), question: clip(card.question, 80), ready, lastResults };
	};
	const planJsonPath = path.join(stateDir, 'plan.json');
	let planJsonMtime = 0;
	const loadTaskDetails = async () => {
		try {
			planJsonMtime = (await stat(planJsonPath)).mtimeMs;
			const plan = safeJsonParse(await readFile(planJsonPath, 'utf8'), null);
			const tasks = listField(objectFields(plan)?.tasks).slice(0, 500);
			const doneIds = new Set(tasks.flatMap((entry) => (objectFields(entry)?.status === 'done' ? [String(objectFields(entry)?.id)] : [])));
			const allDone = (ids: unknown) => listField(ids).every((id) => doneIds.has(String(id)));
			runtime.taskDetails = Object.fromEntries(
				tasks.flatMap((entry) => {
					const task = objectFields(entry);
					if (!task || task.id === undefined) return [];
					const verify = task.kind === 'verify' ? verifySummary(task.verify, allDone(task.depends_on)) : undefined;
					const improvement = task.kind === 'improvement' ? objectFields(task.improvement) : null;
					// state.json folds needs-rerun into running and ready into pending; the project map tells them apart.
					const manifestStatus = task.status === 'needs-rerun' || task.status === 'ready' ? task.status : undefined;
					return [[String(task.id), { ...(improvement ? { improvement: { cause: clip(improvement.cause, 300), source: clip(improvement.source, 120), ticket: clip(improvement.ticket, 80), rule: clip(improvement.rule, 80) } } : {}), ...(verify ? { kind: 'verify' as const, verify } : task.kind === 'improvement' ? { kind: 'improvement' as const } : {}), ...(manifestStatus ? { manifestStatus } : {}), dependsOn: clipList(task.depends_on, 30, 40), gates: clipList(task.acceptance_gates, 12, 300), paths: clipList(task.owned_paths, 12, 200), outcome: clip(task.outcome, 800), evidence: clip(task.evidence, 400), spec: clip(task.spec_file, 120), verified: task.verified_by_coordinator === true, verifiedBy: clip(task.verified_by, 80) }]];
				}),
			);
		} catch {
			runtime.taskDetails = {};
			planJsonMtime = 0;
		}
	};

	async function loadState(): Promise<void> {
		await loadTaskDetails();
		try {
			const text = await readFile(statePath, 'utf8');
			const parsed = objectFields(safeJsonParse(text, null));
			if (parsed) {
				// state.json is the main session's own file (written through plan.ts): only its top-level shape is checked here, and the page
				// renders every field it shows as text.
				runtime.state = {
					meta: (parsed.meta ?? {}) as StateMeta,
					tasks: Array.isArray(parsed.tasks) ? (parsed.tasks as StateTask[]) : [],
					findings: Array.isArray(parsed.findings) ? (parsed.findings as Finding[]) : [],
					log: Array.isArray(parsed.log) ? (parsed.log as StateLogEntry[]) : [],
				};
			}
			stateMtime = (await stat(statePath)).mtimeMs;
		} catch (err) {
			if (errorCode(err) !== 'ENOENT') console.error(`[dashboard] failed to read state.json (${id}):`, errorMessage(err));
		}
	}

	// fs.watch gives ~300ms updates; the mtime check in the 2s poll covers a state.json
	// that did not exist yet when the plan was discovered.
	function stop(): void {
		for (const timer of runtime.timers) clearInterval(timer);
		runtime.timers.length = 0;
		runtime.removed = true;
		stateWatch.abort();
		try {
			runtime.pendingStore.close();
		} catch {
			// already closed or never opened
		}
	}

	async function watchState(): Promise<void> {
		await runtime.loadState();
		changed();
		if (!existsSync(statePath) || runtime.removed) return;
		let timer: ReturnType<typeof setTimeout> | null = null;
		try {
			for await (const _event of watch(statePath, { signal: stateWatch.signal })) {
				if (timer) clearTimeout(timer);
				timer = setTimeout(async () => {
					await runtime.loadState();
					changed();
				}, STATE_DEBOUNCE_MS);
			}
		} catch (err) {
			if (!stateWatch.signal.aborted) console.error(`[dashboard] state.json watch stopped (${id}):`, errorMessage(err));
		} finally {
			if (timer) clearTimeout(timer);
		}
	}

	async function pollState(): Promise<void> {
		try {
			const planMtime = await stat(planJsonPath).then((info) => info.mtimeMs).catch(() => 0);
			if ((await stat(statePath)).mtimeMs !== stateMtime || planMtime !== planJsonMtime) {
				await runtime.loadState();
				changed();
			}
		} catch {
			// no state.json yet
		}
	}

	// Fixed directory, name allowlist, size cap: docs only ever flow out, nothing is written. Newest first; past the body budget a doc stays in
	// the list but its body is not sent in every snapshot (it is read with `docs.ts show`).
	let docsSignature = '';
	async function refreshDocs(): Promise<void> {
		try {
			const names = (await readdir(docsDir)).filter((name) => DOC_NAME_RE.test(name)).sort();
			const infos: { name: string; info: Stats }[] = [];
			for (const name of names) {
				const info = await stat(path.join(docsDir, name));
				if (info.isFile() && info.size <= docMaxBytes(name.endsWith('.html') ? 'html' : 'md')) infos.push({ name, info });
			}
			// Names + mtimes + sizes unchanged: nothing to re-read.
			const files = await Promise.all(infos.map(async (entry) => ({ ...entry, assets: await assetInfo(docsDir, docStem(entry.name)) })));
			const signature = files.map(({ name, info, assets }) => `${name}:${info.mtimeMs}:${info.size}:${assets.count}:${assets.mtimeMs}`).join('|');
			if (signature === docsSignature) return;
			docsSignature = signature;
			const docs: ListedDoc[] = [];
			for (const { name, info, assets } of files) {
				const doc = parseDoc(name, await readFile(path.join(docsDir, name), 'utf8'), { plan: global || project ? '' : id, global, project });
				if (doc) docs.push({ ...doc, content: doc.body, body: undefined, assetCount: assets.count, updatedAt: info.mtime.toISOString(), size: info.size, storedOn: id });
			}
			const newest = (doc: ListedDoc) => doc.created || doc.updatedAt;
			docs.sort((a, b) => (newest(a) === newest(b) ? (a.name < b.name ? 1 : -1) : newest(a) < newest(b) ? 1 : -1));
			let spent = 0;
			const listed = docs.map((doc): ListedDoc => {
				spent += doc.size;
				return spent > DOCS_BODY_BUDGET && doc.name !== 'plan-status.md' ? { ...doc, content: '', bodyOmitted: true } : doc;
			});
			if (JSON.stringify(listed) !== JSON.stringify(runtime.docs)) {
				runtime.docs = listed;
				changed();
			}
		} catch {
			// docs folder missing or unreadable: keep the last good list
		}
	}

	// The plan's markdown (named by plan.json / plan-meta.json, always a file directly in
	// .agents/plans/): read-only, shown in the dashboard so it can be read and commented on.
	// plan.json grows with its tasks and names the plan file: it is read again only when it or plan-meta.json changed.
	let planFile = { signature: '', rel: '' };
	async function planFileOf(): Promise<string> {
		const signature = (await Promise.all(['plan.json', 'plan-meta.json'].map((name) => stat(path.join(stateDir, name)).then((info) => `${info.mtimeMs}:${info.size}`, () => '-')))).join('|');
		if (signature !== planFile.signature) planFile = { signature, rel: planFileRel(stateDir) };
		return planFile.rel;
	}

	async function refreshPlanDoc(): Promise<void> {
		try {
			const rel = await planFileOf();
			if (!rel) {
				if (runtime.planDoc) {
					runtime.planDoc = null;
					changed();
				}
				return;
			}
			const file = path.join(ctx.repoRoot, rel);
			const info = await stat(file);
			if (!info.isFile() || info.size > PLAN_DOC_MAX_BYTES) return;
			if (runtime.planDoc?.path === rel && runtime.planDoc.mtimeMs === info.mtimeMs && runtime.planDoc.size === info.size) return;
			const content = await readFile(file, 'utf8');
			runtime.planDoc = { path: rel, updatedAt: info.mtime.toISOString(), mtimeMs: info.mtimeMs, size: info.size, content, lineCount: content.split('\n').length };
			changed();
		} catch {
			// plan file missing or unreadable: keep the last good copy
		}
	}

	let commentsSignature = '';
	async function refreshComments({ force = false }: { force?: boolean } = {}): Promise<void> {
		let raw = '';
		try {
			const info = await stat(commentsPath);
			const signature = `${info.mtimeMs}:${info.size}`;
			if (!force && signature === commentsSignature) return;
			commentsSignature = signature;
			raw = await readFile(commentsPath, 'utf8');
		} catch {
			raw = '';
			commentsSignature = '';
		}
		const comments = foldComments(raw);
		if (commentsSeeded) {
			for (const comment of comments) {
				if (comment.status === 'resolved' && !repliedIds.has(comment.id)) pushActivity(ctx, { kind: 'reply', plan: id, text: `${label()}Coordinator replied: ${comment.resolution.slice(0, 120)}` });
			}
		}
		for (const comment of comments) if (comment.status === 'resolved') repliedIds.add(comment.id);
		commentsSeeded = true;
		if (JSON.stringify(comments) !== JSON.stringify(runtime.comments)) {
			runtime.comments = comments;
			changed();
		}
	}

	// Items in pickup the main session has marked as being worked on (see packages/core/src/domain/working.ts); re-read only when trace.jsonl changed.
	let workingMtime = -1;
	let workingCache = new Map<string, WorkingEntry>();
	const workingItems = () => {
		try {
			const mtime = statSync(path.join(pendingRoot, TRACE_FILE)).mtimeMs;
			if (mtime !== workingMtime) {
				workingCache = workingByItem(readTraceEvents(pendingRoot, { limit: 10000 }));
				workingMtime = mtime;
			}
		} catch {
			workingCache = new Map();
		}
		return workingCache;
	};

	function refreshPending(): void {
		try {
			const working = workingItems();
			const items = runtime.pendingStore.scan().map((item): InboxItem => (item.status === 'pickup' ? { ...item, working: working.get(item.id) ?? null } : item));
			if (pendingSeeded) {
				for (const item of items) if (item.status === 'pending' && !seenPendingIds.has(item.id)) pushActivity(ctx, { kind: 'pending', plan: id, text: `${label()}New ${item.kind} to review: ${item.title}` });
			}
			for (const item of items) seenPendingIds.add(item.id);
			pendingSeeded = true;
			const archived = runtime.pendingStore.archivedCount();
			if (JSON.stringify(items) !== JSON.stringify(runtime.pending) || archived !== runtime.archived) {
				runtime.pending = items;
				runtime.archived = archived;
				changed();
			}
		} catch (err) {
			console.error(`[dashboard] pending scan failed (${id}):`, errorMessage(err));
		}
	}

	return runtime;
}

