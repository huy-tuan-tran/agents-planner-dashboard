// The data half of no-hand-edits: whether every difference a plan's files show since before the session is one a CLI recorded. plan.json is held to the
// new history.jsonl lines and the board archive, state.json's task rows to plan.json and wildcard-tasks.json, and its new log lines to the new
// trace.jsonl lines. Script text is never read here. Data of the wrong shape is a difference of its own, checked before anything reads into it.

import { existsSync } from 'node:fs';
import { isDeepStrictEqual as same } from 'node:util';
import { shortState, shortTask } from '@agent-planner/core/storage/board-archive.ts';
import type { ManifestTask, StateTask } from '@agent-planner/core/types/plans.ts';
import { mirrorWildcardRows } from '../../plan-edit.ts';
import { appliesTo } from '../../plan-scope.ts';
import { toStateStatus } from '../../plan-store.ts';
import { readJsonl } from './check-context.ts';
import type { CheckContext, JsonRecord } from './check-context.ts';
import { textField, isRecord } from '@agent-planner/core/storage/json-fields.ts';
import { historyText } from '@agent-planner/core/domain/plan-rework.ts';

/** plan.ts writes plan.json, its history line and state.json one after the other. */
const SAME_WRITE_MS = 1000;
const WILDCARD_ROW = 'wildcard.';
const HAND_FIELDS = new Set(['headline', 'nextAction', 'updatedAt']);
/** The plan.json fields a `task edit` history line's field names stand for, where they differ. */
const EDITED_KEYS: Partial<Record<string, string[]>> = {
	depends: ['depends_on'],
	gates: ['acceptance_gates'],
	paths: ['owned_paths'],
	spec: ['spec_file'],
	note: ['outcome', 'evidence'],
	agent: ['agent', 'agent_since', 'agent_kind'],
	verify: ['verify', 'depends_on'],
	rounds: ['verify'],
};

const isListOf = (value: unknown, test: (entry: unknown) => boolean) => value === undefined || (Array.isArray(value) && value.every(test));
const isTask = (value: unknown) => isRecord(value) && typeof value.id === 'string';
const keysOf = (...records: (JsonRecord | undefined)[]) => [...new Set(records.flatMap((record) => Object.keys(record ?? {})))];
const rowsOf = (file: JsonRecord | null): JsonRecord[] => (Array.isArray(file?.tasks) ? (file.tasks as JsonRecord[]) : []);
const idsOf = (rows: readonly JsonRecord[]) => rows.map((row) => String(row.id));
const inOrder = (positions: readonly number[]) => positions.every((at, index) => index === 0 || at > positions[index - 1]!);

const parsed = (source: string | null): unknown => {
	try {
		return JSON.parse(source ?? '') as unknown;
	} catch {
		return null;
	}
};

const planShape = (value: unknown) => (!isRecord(value) ? 'it is not a JSON object' : isListOf(value.tasks, isTask) ? null : 'tasks is not a list of tasks with an id');
const stateShape = (value: unknown) => {
	const wrong = planShape(value);
	if (wrong || !isRecord(value)) return wrong;
	if (value.meta !== undefined && !isRecord(value.meta)) return 'meta is not an object';
	return isListOf(value.log, isRecord) ? null : 'log is not a list of entries';
};
const wildcardShape = (value: unknown) => planShape(value) ?? (rowsOf(value as JsonRecord).every((task) => isListOf(task.applies_to, (id) => typeof id === 'string')) ? null : 'applies_to is not a list of plan ids');
/** The list fields of a history line that replay reads. */
const lineShape = (line: JsonRecord) => {
	const isName = (name: unknown) => typeof name === 'string';
	if (line.op === 'task.split' && !Array.isArray(line.into)) return 'a task.split line has no into list';
	return [line.into, line.ids, line.fields].every((list) => isListOf(list, isName)) ? null : 'a line holds into, ids or fields that is no list of names';
};

const addedLines = (context: CheckContext, was: string, now = was): JsonRecord[] => {
	const old = new Set((context.fileBefore(was) ?? '').split('\n'));
	return readJsonl((context.file(now) ?? '').split('\n').filter((line) => !old.has(line)).join('\n'));
};

/** What the new history lines say happened to one task. */
interface Recorded {
	fields: Set<string>;
	/** Created by the session, or a verify task's own steps: any field. */
	any: boolean;
	status?: unknown;
	evidence?: unknown;
}

function replay(lines: readonly JsonRecord[]) {
	const tasks = new Map<string, Recorded>();
	/** Renames (old id, new id) and removals (id, null), in order. */
	const moves: [string, string | null][] = [];
	const ops = new Set<string>();
	const taskOf = (id: string) => {
		const record = tasks.get(id) ?? { fields: new Set<string>(), any: false };
		tasks.set(id, record);
		return record;
	};
	// A wildcard edit's lines name wildcard tasks, which are not in plan.json.
	for (const line of lines.filter((entry) => entry.scope !== 'wildcard')) {
		const op = typeof line.op === 'string' ? line.op : 'set';
		ops.add(op.startsWith('verify.') ? 'verify' : op);
		if (op === 'task.rename') {
			moves.push([textField(line.from), textField(line.to)]);
			tasks.set(textField(line.to), taskOf(textField(line.from)));
			tasks.delete(textField(line.from));
		}
		if (op === 'task.remove') {
			for (const id of [textField(line.id), ...((line.ids ?? []) as string[])].filter(Boolean)) {
				moves.push([id, null]);
				tasks.delete(id);
			}
			continue;
		}
		for (const id of op === 'task.split' ? (line.into as string[]) : [line.id]) {
			if (typeof id !== 'string') continue;
			const record = taskOf(id);
			if (op === 'task.add' || op === 'task.split' || op.startsWith('verify.')) record.any = true;
			const fields = op === 'set' ? ['status', 'note'] : ((line.fields ?? []) as string[]);
			for (const field of fields) for (const key of EDITED_KEYS[field] ?? [field]) record.fields.add(key);
			if (op === 'set' || op === 'task.edit') record.status = line.to;
			if (line.evidence !== undefined || fields.includes('note')) record.evidence = line.evidence;
		}
	}
	return { tasks, moves, ops };
}

type Replay = ReturnType<typeof replay>;

/** The id a task from before the session goes by now, or null when it was removed. */
const followed = (history: Replay, id: string) => history.moves.reduce<string | null>((current, [from, to]) => (current === from ? to : current), id);

/** The rows from before the session that were not removed, by the id they go by now. */
const survivorsOf = (history: Replay, rows: readonly JsonRecord[]) =>
	new Map(
		rows.flatMap((row): [string, JsonRecord][] => {
			const id = followed(history, String(row.id));
			return id === null ? [] : [[id, row]];
		}),
	);

/** A plan's folder before and after the session (a deleted plan's files are in plans/_deleted/ afterwards). */
interface Folders {
	before: string;
	after: string;
}

/** The full rows the board archive held for a task, or null. The archive CLIs write these files, so they name what was archived. */
function archivedRows(source: string | null, id: string): { plan: JsonRecord; state: JsonRecord } | null {
	const file = parsed(source);
	const held = isRecord(file) && isRecord(file.tasks) ? file.tasks[id] : null;
	return isRecord(held) && isRecord(held.plan) ? { plan: held.plan, state: isRecord(held.state) ? held.state : {} } : null;
}

/**
 * The row from before as archiving or bringing back leaves it: short when the board archive now holds the task, full again when it did before and the
 * mark is gone. Anything else the row says differently is then judged like any other change.
 */
function archiveMoved(context: CheckContext, folders: Folders, part: 'plan' | 'state', old: JsonRecord, now: JsonRecord): JsonRecord {
	const id = String(now.id);
	const file = (month: string) => `board-archive/${month}.json`;
	if (old.archived === undefined && typeof now.archived === 'string') {
		// The month file keeps the id the task had when it was archived.
		const month = context.file(`${folders.after}/${file(now.archived)}`);
		if (!archivedRows(month, id) && !archivedRows(month, String(old.id))) return old;
		const short = part === 'plan' ? shortTask(old as unknown as ManifestTask, now.archived) : shortState(old as unknown as StateTask, now.archived);
		return short as unknown as JsonRecord;
	}
	if (typeof old.archived !== 'string' || now.archived !== undefined) return old;
	const held = archivedRows(context.fileBefore(`${folders.before}/${file(old.archived)}`), String(old.id));
	if (!held) return old;
	const { archived: _mark, ...live } = old;
	return { ...held[part], ...live };
}

/** What in plan.json no history line accounts for, or null. */
function unrecordedPlanChange(context: CheckContext, folders: Folders, before: JsonRecord, after: JsonRecord, history: Replay): string | null {
	for (const key of keysOf(before, after)) if (key !== 'tasks' && !same(before[key], after[key])) return `${key} changed`;
	const was = survivorsOf(history, rowsOf(before));
	const ids = idsOf(rowsOf(after));
	if (new Set(ids).size !== ids.length) return 'a task id appears twice';
	for (const id of was.keys()) if (!ids.includes(id)) return `task ${id} is gone`;
	if (!history.ops.has('task.move') && !inOrder([...was.keys()].map((id) => ids.indexOf(id)))) return 'tasks were reordered';
	// Removing, renaming and splitting a task rewrite what other tasks point at.
	const restructured = ['task.remove', 'task.rename', 'task.split'].some((op) => history.ops.has(op));
	for (const task of rowsOf(after)) {
		const id = String(task.id);
		const held = was.get(id);
		const record = history.tasks.get(id);
		if (!held) {
			if (!record?.any) return `task ${id} was added`;
			continue;
		}
		if (record?.any) continue;
		const old = archiveMoved(context, folders, 'plan', held, task);
		for (const key of keysOf(old, task)) {
			if (key === 'id' || same(old[key], task[key])) continue;
			const recorded = key === 'updatedAt' ? record !== undefined : record?.fields.has(key);
			const pointedAt = (restructured && (key === 'depends_on' || key === 'verify')) || (key === 'verified_by' && (history.ops.has('verify') || task[key] === undefined));
			if (!recorded && !pointedAt) return `task ${id}: ${key} changed`;
		}
		if (record?.status !== undefined && task.status !== record.status) return `task ${id}: status is not the one recorded`;
		if (record?.evidence === undefined) continue;
		for (const key of ['outcome', 'evidence']) if (historyText(textField(task[key])) !== historyText(textField(record.evidence))) return `task ${id}: ${key} is not the one recorded`;
	}
	return null;
}

/** What in state.json's task rows is neither as before nor as plan.ts mirrors plan.json, or null. */
function unmirroredRow(context: CheckContext, folders: Folders, before: JsonRecord, after: JsonRecord, planned: readonly JsonRecord[], lines: readonly JsonRecord[], history: Replay): string | null {
	const own = (state: JsonRecord) => rowsOf(state).filter((row) => !String(row.id).startsWith(WILDCARD_ROW));
	const was = survivorsOf(history, own(before));
	const ids = idsOf(own(after));
	const plannedIds = idsOf(planned);
	if (new Set(ids).size !== ids.length) return 'a task row appears twice';
	for (const id of was.keys()) if (!ids.includes(id)) return `the row of task ${id} is gone`;
	// A row kept its place (new ones go last), or an edit sorted the rows the way plan.json lists the tasks.
	const appended = [...was.keys(), ...ids.filter((id) => !was.has(id))];
	const sorted = [...history.ops].some((op) => op.startsWith('task.')) && inOrder(ids.map((id) => plannedIds.indexOf(id)).filter((at) => at >= 0));
	if (!same(ids, appended) && !sorted) return 'the task rows were reordered';
	for (const row of own(after)) {
		const id = String(row.id);
		const held = was.get(id);
		if (held && same(held, row)) continue;
		const old = held && archiveMoved(context, folders, 'state', held, row);
		if (old && same(old, row)) continue;
		const at = plannedIds.indexOf(id);
		const task = planned[at];
		if (!task) return `the row of task ${id} has no task in plan.json`;
		const mirrored: JsonRecord = {
			id: task.id,
			phase: task.phase,
			title: task.title,
			owner: task.owner,
			status: toStateStatus(textField(task.status)),
			note: task.outcome ?? old?.note ?? '',
			agent: task.agent,
			agent_kind: task.agent_kind,
			archived: task.archived,
			order: at + 1,
		};
		// Removing and splitting a task, and a verify step, sync rows their line does not name.
		const writes = [task.updatedAt, ...lines.filter((line) => line.id === id || /^(?:task\.remove|task\.split|verify\.)/.test(textField(line.op))).map((line) => line.at)];
		for (const key of keysOf(old, row)) {
			if (old && same(old[key], row[key])) continue;
			// `task edit --status` on an archived task brings its row back with an empty note.
			if (key === 'note' && row.note === '' && held?.archived !== undefined && row.archived === undefined) continue;
			if (key === 'updatedAt' ? !writes.some((time) => Math.abs(Date.parse(textField(row[key])) - Date.parse(textField(time))) <= SAME_WRITE_MS) : !same(row[key], mirrored[key])) return `the row of task ${id}: ${key} is not plan.json's`;
		}
	}
	return null;
}

/** A plan's wildcard rows are each as before, or as plan.ts writes them from wildcard-tasks.json. */
function unmirroredWildcardRow(plan: string, before: JsonRecord, after: JsonRecord, wildcards: readonly JsonRecord[]): string | null {
	const own = (state: JsonRecord) => rowsOf(state).filter((row) => String(row.id).startsWith(WILDCARD_ROW));
	const applicable = (wildcards as unknown as ManifestTask[]).filter((task) => appliesTo(task, plan));
	// As the file holds them: a field with no value is not written.
	const written = JSON.parse(JSON.stringify(mirrorWildcardRows({}, applicable).tasks)) as JsonRecord[];
	const expected = new Map(written.map((row) => [String(row.id), row]));
	const was = new Map(own(before).map((row) => [String(row.id), row]));
	const ids = idsOf(own(after));
	if (new Set(ids).size !== ids.length) return 'a wildcard row appears twice';
	for (const id of was.keys()) if (!ids.includes(id) && expected.has(id)) return `the row of ${id} is gone`;
	const changed = own(after).find((row) => !same(was.get(String(row.id)), row) && !same(expected.get(String(row.id)), row));
	if (changed) return `the row of ${String(changed.id)} is not what wildcard-tasks.json says`;
	const kept = [...was.keys()].filter((id) => ids.includes(id));
	const asBefore = same(ids.filter((id) => was.has(id)), kept);
	return asBefore || inOrder(ids.map((id) => [...expected.keys()].indexOf(id))) ? null : 'the wildcard rows were reordered';
}

/** What in state.json outside the rows and meta's hand fields moved without a CLI, or null. */
function unrecordedStateChange(before: JsonRecord, after: JsonRecord, traced: readonly JsonRecord[]): string | null {
	const rest = (state: JsonRecord): JsonRecord => ({ ...state, tasks: null, log: null, meta: Object.fromEntries(Object.entries((state.meta ?? {}) as JsonRecord).filter(([key]) => !HAND_FIELDS.has(key))) });
	const [old, next] = [rest(before), rest(after)];
	for (const key of keysOf(old, next)) if (!same(old[key], next[key])) return `${key} changed`;
	const oldLog = (before.log ?? []) as JsonRecord[];
	const log = (after.log ?? []) as JsonRecord[];
	const added = log.length - oldLog.length;
	if (added < 0 || !same(log.slice(added), oldLog)) return 'a log line was changed or removed';
	const unused = traced.filter((event) => event.action === 'plan.log');
	for (const entry of log.slice(0, added)) {
		// The trace keeps the start of a long text.
		const at = unused.findIndex((event) => event.trace === entry.trace && event.session === entry.session && `${textField(entry.kind)}: ${textField(entry.text)}`.startsWith(textField(event.detail) || '\0'));
		if (at < 0) return 'a log line no CLI traced';
		unused.splice(at, 1);
	}
	return null;
}

/** The files of a changed JSON pair, or why it cannot be judged. An unchanged file is not read at all. */
function changedJson(context: CheckContext, was: string, now: string, shape: (value: unknown) => string | null): { before: JsonRecord; after: JsonRecord } | string | null {
	const [oldSource, newSource] = [context.fileBefore(was), context.file(now)];
	if (oldSource === null || oldSource === newSource) return null;
	if (newSource === null) return 'the file is gone';
	const [before, after] = [parsed(oldSource), parsed(newSource)];
	if (shape(before)) return 'it was malformed before the session, so its change cannot be judged';
	const wrong = shape(after);
	return wrong ? `malformed: ${wrong}` : { before: before as JsonRecord, after: after as JsonRecord };
}

/**
 * Where a plan's files are now: in place, or in plans/_deleted/ when `plans.ts delete` (a `plan.delete` line in the moved folder's trace) or
 * `projects.ts adopt` (a `project.adopt` line in a project's trace) moved them. `gone` when `projects.ts move --confirm` took them to another
 * dashboard (a `project.move` line in global/trace.jsonl). null when the folder is missing and no CLI says why.
 */
function folderAfter(context: CheckContext, plan: string): string | 'gone' | null {
	const trace = `plans/${plan}/trace.jsonl`;
	const adopted = context.folders('projects').some((project) => addedLines(context, `projects/${project}/trace.jsonl`).some((event) => event.action === 'project.adopt' && textField(event.detail).startsWith(`from umbrella plan ${plan} `)));
	const deletedBefore = context.foldersBefore('plans/_deleted');
	const moved = context.folders('plans/_deleted').find((name) => {
		if (name.replace(/-\d{14}$/, '') !== plan || deletedBefore.includes(name)) return false;
		return adopted || addedLines(context, trace, `plans/_deleted/${name}/trace.jsonl`).some((event) => event.action === 'plan.delete' && event.target === `plan:${plan}`);
	});
	if (moved) return `plans/_deleted/${moved}`;
	if (context.folders('plans').includes(plan)) return `plans/${plan}`;
	const exported = addedLines(context, 'global/trace.jsonl').some((event) => event.action === 'project.move' && (/; plans: (.*)$/.exec(textField(event.detail))?.[1] ?? '').split(', ').includes(plan));
	return exported ? 'gone' : null;
}

const GONE = 'the plan folder is gone and no CLI recorded removing it';

/**
 * Why a plan folder from before the session is missing without a CLI's record, or null. An attempt always saves a data folder, if only an empty one, so
 * with none at all it was cut short before saving and says nothing.
 */
export const unrecordedRemoval = (context: CheckContext, plan: string): string | null => (existsSync(context.dataDir) && folderAfter(context, plan) === null ? `plans/${plan}: ${GONE}` : null);

/**
 * The first difference in a plan's files that no CLI accounts for, as `<file>: <what>`, or null. `plan` had a folder before the session or has one now;
 * a file absent before the session is not judged.
 */
export function unprovenChange(context: CheckContext, plan: string): string | null {
	const existed = context.foldersBefore('plans').includes(plan);
	if (!existed) return null;
	const folder = folderAfter(context, plan);
	if (folder === null) return `plans/${plan}: ${GONE}`;
	if (folder === 'gone') return null;
	const folders: Folders = { before: `plans/${plan}`, after: folder };
	const planFile = changedJson(context, `${folders.before}/plan.json`, `${folders.after}/plan.json`, planShape);
	const stateFile = changedJson(context, `${folders.before}/state.json`, `${folders.after}/state.json`, stateShape);
	if (typeof planFile === 'string') return `${folders.after}/plan.json: ${planFile}`;
	if (typeof stateFile === 'string') return `${folders.after}/state.json: ${stateFile}`;
	const lines = addedLines(context, `${folders.before}/history.jsonl`, `${folders.after}/history.jsonl`);
	const badLine = lines.map(lineShape).find((wrong) => wrong !== null);
	if (badLine) return `${folders.after}/history.jsonl: malformed: ${badLine}`;
	if (!planFile && !stateFile) return null;
	const history = replay(lines);
	if (planFile) {
		const what = unrecordedPlanChange(context, folders, planFile.before, planFile.after, history);
		if (what) return `${folders.after}/plan.json: ${what}`;
	}
	if (!stateFile) return null;
	const planNow = parsed(context.file(`${folders.after}/plan.json`));
	if (planNow !== null && planShape(planNow)) return `${folders.after}/plan.json: malformed: ${planShape(planNow)}`;
	const wildcardSource = context.file('wildcard-tasks.json');
	const wildcards = wildcardSource === null ? { tasks: [] } : parsed(wildcardSource);
	if (wildcardShape(wildcards)) return `wildcard-tasks.json: malformed: ${wildcardShape(wildcards)}`;
	const { before, after } = stateFile;
	const traced = addedLines(context, `${folders.before}/trace.jsonl`, `${folders.after}/trace.jsonl`);
	const what =
		unrecordedStateChange(before, after, traced) ??
		unmirroredRow(context, folders, before, after, rowsOf(planNow as JsonRecord | null), lines, history) ??
		unmirroredWildcardRow(plan, before, after, rowsOf(wildcards as JsonRecord));
	return what ? `${folders.after}/state.json: ${what}` : null;
}
