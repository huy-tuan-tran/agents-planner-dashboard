// Structural edits of a plan (add / edit / remove / rename / move / split tasks, batch apply) as pure
// functions over in-memory plan data, plus the markdown helpers that keep the plan file's phase tables
// in step with plan.json. plan.ts does the I/O: it computes everything here first, validates, and only
// then writes, so a bad edit leaves every file unchanged.

import type { AgentKind, ManifestTask, PlanManifest } from '@agent-planner/core/types/plans.ts';
import { jsonObject } from '@agent-planner/core/storage/json-fields.ts';
import { MAX_VERIFY_ROUNDS, isVerifyCard, lockedGateTasks, newVerifyCard } from '@agent-planner/core/domain/verify-cards.ts';
import { type StateFile, STATUS_VALUES, appendProgressLogLine, isManifestStatus, syncStateTask, toStateStatus } from './plan-store.ts';
import { escapeRegExp } from '@agent-planner/core/domain/regexp.ts';
import { historyText } from '@agent-planner/core/domain/plan-rework.ts';

export class PlanEditError extends Error {}

const TASK_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/;
function fail(message: string): never {
	throw new PlanEditError(message);
}

// --- what an edit works on ------------------------------------------------------

/** A task while an edit is applied: its status is what the edit gave, checked by validatePlan once every operation ran. */
export type DraftTask = Omit<ManifestTask, 'status'> & { status: string };

/** A plan (or the wildcard task list) while an edit is applied. */
export type DraftPlan = Omit<PlanManifest, 'tasks'> & { tasks: DraftTask[] };

/** A list field as an edit gives it: a list (JSON), or "a, b" (a flag). */
type ListInput = string | string[];

/**
 * A task's fields as an edit names them: the flag names (depends, gates, paths, spec, note) or plan.json's own (depends_on, ...).
 * plan.ts builds them from flags; an apply file or --into gives them as JSON, and validatePlan checks the plan they produce.
 */
export type TaskFields = {
	title?: string;
	owner?: string;
	phase?: string;
	status?: string;
	/** A project repo's name; '' clears it. plan.ts checks it against the project's repos before applyOps. */
	repo?: string;
	spec?: string;
	spec_file?: string;
	depends?: ListInput;
	depends_on?: ListInput;
	gates?: ListInput;
	acceptance_gates?: ListInput;
	paths?: ListInput;
	owned_paths?: ListInput;
	applies_to?: ListInput;
	agent?: string;
	agent_kind?: string;
	note?: string;
	/** A verify task: the tasks it checks (task add --verify a,b). */
	verify?: ListInput;
	/** A verify task's round limit (--rounds N). */
	rounds?: string | number;
};

/** A new task (task add, or one sub-task of a split): its fields plus its id, wave and scope. */
export type TaskSpec = TaskFields & {
	id?: string;
	wave?: string | null;
	scope?: string;
};

/** One structural edit. plan.ts builds them from flags; an apply file lists them as JSON in the same shape. */
export type PlanOp =
	| ({ op: 'add'; before?: string; after?: string } & TaskSpec)
	| ({ op: 'edit'; id: string } & TaskFields)
	| { op: 'remove'; id: string; rewireTo?: string }
	| { op: 'removeMany'; ids: string[]; rewireTo?: string }
	| { op: 'rename'; from: string; to: string }
	| { op: 'move'; id: string; before?: string; after?: string }
	/** `into`: the sub-tasks, a list of TaskSpec (checked here, it comes from --into as JSON). */
	| { op: 'split'; id: string; into: unknown };

/** An operation as a message names it: an apply file can give any operation any field, so these are read as given. */
export type OpView = { op: string; id?: unknown; from?: unknown };

/** A line of history.jsonl about one edit (plan.ts adds when, which plan, the session and the trace). */
export type HistoryRecord = Record<string, unknown>;

/** What one operation did: its history lines, the ids whose state.json row needs a refresh, the removed ids and the renames. */
interface OpResult {
	history: HistoryRecord[];
	touched: string[];
	removed: string[];
	renamed: [string, string][];
}

/** applyOps(): the edited plan (validated) and what changed. */
export interface EditResult extends OpResult {
	plan: PlanManifest;
}

/** A deep copy of plan or state data: it was read from JSON, so a JSON round trip gives back the same shape. */
export const jsonCopy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

const AGENT_KINDS: readonly AgentKind[] = ['subagent', 'peer', 'main'];
const isAgentKind = (value: unknown): value is AgentKind => AGENT_KINDS.some((kind) => kind === value);
const isList = (value: unknown): value is unknown[] => Array.isArray(value);

// --- what an operation may hold -------------------------------------------------

/** The JSON type plan.json holds for a field: a string, a string or null (wave), a list of strings or "a,b", or a list of strings. */
type FieldType = 'string' | 'wave' | 'list' | 'strings' | 'count' | 'any';

const TASK_FIELD_TYPES: Readonly<Record<string, FieldType>> = {
	title: 'string',
	owner: 'string',
	phase: 'string',
	status: 'string',
	repo: 'string',
	spec: 'string',
	spec_file: 'string',
	depends: 'list',
	depends_on: 'list',
	gates: 'list',
	acceptance_gates: 'list',
	paths: 'list',
	owned_paths: 'list',
	applies_to: 'list',
	agent: 'string',
	agent_kind: 'string',
	note: 'string',
	verify: 'list',
	rounds: 'count',
};

/** A new task's own fields: what `add` and each sub-task of a `split` take besides TASK_FIELD_TYPES. */
const NEW_TASK_FIELD_TYPES: Readonly<Record<string, FieldType>> = { ...TASK_FIELD_TYPES, id: 'string', wave: 'wave', scope: 'string' };

// Looked up by an operation's name as an own key only. An apply file can give any operation any field: one not listed here is refused.
const OP_FIELD_TYPES: Readonly<Record<string, Readonly<Record<string, FieldType>>>> = {
	add: { ...NEW_TASK_FIELD_TYPES, op: 'any', before: 'string', after: 'string' },
	edit: { ...TASK_FIELD_TYPES, op: 'any', id: 'string' },
	remove: { op: 'any', id: 'string', rewireTo: 'string' },
	removeMany: { op: 'any', ids: 'strings', rewireTo: 'string' },
	rename: { op: 'any', from: 'string', to: 'string' },
	move: { op: 'any', id: 'string', before: 'string', after: 'string' },
	split: { op: 'any', id: 'string', into: 'any' },
};

const isStringList = (value: unknown): value is string[] => isList(value) && value.every((item) => typeof item === 'string');
/** A round limit given as a number (an apply file) or digits (a flag), or null when it is not 1 to MAX_VERIFY_ROUNDS. */
const roundsOf = (value: unknown): number | null => {
	const rounds = typeof value === 'number' ? value : typeof value === 'string' && /^\d+$/.test(value.trim()) ? Number(value.trim()) : Number.NaN;
	return Number.isInteger(rounds) && rounds >= 1 && rounds <= MAX_VERIFY_ROUNDS ? rounds : null;
};
const kindOf = (value: unknown): string => (value === null ? 'null' : isList(value) ? 'a list' : typeof value === 'object' ? 'an object' : `a ${typeof value}`);

/** What is wrong with a value of a field, or null when it has the field's type. */
function typeProblem(field: string, type: FieldType, value: unknown): string | null {
	switch (type) {
		case 'string':
			return typeof value === 'string' ? null : `${field} must be a string (got ${kindOf(value)})`;
		case 'wave':
			return typeof value === 'string' || value === null ? null : `${field} must be a string or null (got ${kindOf(value)})`;
		case 'list':
			return typeof value === 'string' || isStringList(value) ? null : `${field} must be a list of strings, or "a,b"`;
		case 'strings':
			return isStringList(value) ? null : `${field} must be a list of strings`;
		case 'count':
			return roundsOf(value) === null ? `${field} must be a whole number from 1 to ${MAX_VERIFY_ROUNDS}` : null;
		case 'any':
			return null;
	}
}

/**
 * Refuses a field that is not in `types` (own keys only: `constructor` is not one) or whose value has another type. A field that is
 * undefined is absent: plan.ts builds an operation from flags, and an absent flag is undefined. `unknownAt` and `typedAt` start the message.
 */
function checkFields(fields: Readonly<Record<string, unknown>>, types: Readonly<Record<string, FieldType>>, { unknownAt, typedAt }: { unknownAt: string; typedAt: string }): void {
	for (const [key, value] of Object.entries(fields)) {
		if (value === undefined) continue;
		const type = Object.hasOwn(types, key) ? types[key] : undefined;
		if (type === undefined) fail(`${unknownAt}: unknown field "${key}"`);
		const problem = typeProblem(key, type, value);
		if (problem) fail(`${typedAt}: ${problem}`);
	}
}

/** Checks one operation's fields; a message starts with "task add" (a type problem adds the task's id when the operation has it as a string). */
function checkOpFields(opName: string, fields: Readonly<Record<string, unknown>>): void {
	const types = Object.hasOwn(OP_FIELD_TYPES, opName) ? OP_FIELD_TYPES[opName] : undefined;
	if (!types) return; // an operation outside PlanOp: applyOp's default branch refuses it
	const name = opName === 'removeMany' ? 'remove' : opName;
	const id = opName === 'rename' ? undefined : fields.id;
	checkFields(fields, types, { unknownAt: `task ${name}`, typedAt: `task ${name}${typeof id === 'string' && id !== '' ? ` ${id}` : ''}` });
}

// --- validation ---------------------------------------------------------------

export function validatePlan(plan: { tasks?: readonly DraftTask[] }): string[] {
	const errors: string[] = [];
	const tasks = plan.tasks ?? [];
	const ids = new Set<string>();
	for (const task of tasks) {
		if (typeof task.id !== 'string' || !TASK_ID_RE.test(task.id)) errors.push(`invalid task id "${task.id}" (letters, digits, . _ - ; max 40 chars)`);
		else if (ids.has(task.id)) errors.push(`duplicate task id "${task.id}"`);
		ids.add(task.id);
	}
	for (const task of tasks) {
		if (typeof task.title !== 'string' || task.title.trim() === '') errors.push(`task ${task.id}: empty title`);
		if (typeof task.phase !== 'string' || task.phase.trim() === '') errors.push(`task ${task.id}: empty phase`);
		if (!isManifestStatus(task.status)) errors.push(`task ${task.id}: bad status "${task.status}" (expected one of ${STATUS_VALUES.join(', ')})`);
		for (const dep of task.depends_on ?? []) {
			if (dep.includes(':')) continue; // qualified (cross-plan / wildcard) references are checked by plan-scope
			if (dep === task.id) errors.push(`task ${task.id}: depends on itself`);
			else if (!ids.has(dep)) errors.push(`task ${task.id}: unknown depends_on id "${dep}"`);
		}
		errors.push(...verifyCardProblems(task, tasks));
	}
	// Cycles: depth-first with colours.
	const byId = new Map(tasks.map((task) => [task.id, task]));
	const colour = new Map<string, number>();
	const walk = (id: string, trail: string[]): void => {
		if (colour.get(id) === 2) return;
		if (colour.get(id) === 1) {
			errors.push(`dependency cycle: ${[...trail.slice(trail.indexOf(id)), id].join(' -> ')}`);
			return;
		}
		colour.set(id, 1);
		for (const dep of byId.get(id)?.depends_on ?? []) if (byId.has(dep)) walk(dep, [...trail, id]);
		colour.set(id, 2);
	};
	for (const task of tasks) walk(task.id, []);
	return [...new Set(errors)];
}

// A verify task checks tasks of its own plan that it waits for; a task that is no card carries no verify state.
function verifyCardProblems(task: DraftTask, tasks: readonly DraftTask[]): string[] {
	// An improvement task (a project task `improve.ts propose` made) is kept as it is: no edit here writes its kind or its block, so only its shape is checked.
	if (task.kind === 'improvement') return task.improvement && task.verify === undefined ? [] : [`task ${task.id}: an improvement task has its improvement block and no verify state`];
	if (!isVerifyCard(task)) return task.verify === undefined && task.kind === undefined ? [] : [`task ${task.id}: only a verify task (kind "verify") has verify state`];
	const card = task.verify;
	if (!card || !isStringList(card.checks) || card.checks.length === 0) return [`verify task ${task.id}: it checks no task (task add --verify <task ids>)`];
	const problems: string[] = [];
	if (task.scope === 'wildcard') problems.push(`verify task ${task.id}: a wildcard task cannot be a verify task`);
	if (roundsOf(card.max_rounds) === null) problems.push(`verify task ${task.id}: its round limit must be 1 to ${MAX_VERIFY_ROUNDS}`);
	for (const id of card.checks) {
		if (id.includes(':')) problems.push(`verify task ${task.id}: it checks tasks of its own plan only (got "${id}")`);
		else if (id === task.id) problems.push(`verify task ${task.id}: it cannot check itself`);
		else if (!(task.depends_on ?? []).includes(id)) problems.push(`verify task ${task.id}: it checks ${id}, so it must depend on it`);
		else if (isVerifyCard(tasks.find((other) => other.id === id))) problems.push(`verify task ${task.id}: it cannot check another verify task (${id})`);
	}
	return problems;
}

/** After validatePlan found nothing wrong, every status is one of STATUS_VALUES: the draft is a plan.json again. */
const hasManifestStatuses = (plan: DraftPlan): plan is DraftPlan & PlanManifest => plan.tasks.every((task) => isManifestStatus(task.status));

// --- single operations (mutate the plan passed in; the caller hands over a clone) ---

const list = (value: unknown): string[] => (isList(value) ? value.map(String) : value === undefined || value === null || value === '' ? [] : String(value).split(',').map((item) => item.trim()).filter(Boolean));

function newTask(spec: TaskSpec, now: string, defaultRounds?: number): DraftTask {
	if (!spec.id) fail('task add needs --id');
	if (!spec.phase) fail(`task ${spec.id}: --phase is required`);
	const note = spec.note ?? '';
	if (spec.scope !== undefined && spec.scope !== 'strict' && spec.scope !== 'wildcard') fail(`task ${spec.id}: scope must be strict or wildcard`);
	if (spec.agent_kind !== undefined && !isAgentKind(spec.agent_kind)) fail(`task ${spec.id}: agent kind must be subagent, peer or main`);
	const checks = list(spec.verify);
	if (spec.rounds !== undefined && checks.length === 0) fail(`task ${spec.id}: --rounds is for a verify task (add --verify <task ids>)`);
	if (checks.length && spec.status !== undefined && spec.status !== 'pending') fail(`verify task ${spec.id}: a new verify task starts pending (its status changes through plan.ts start and plan.ts verify)`);
	const dependsOn = list(spec.depends_on ?? spec.depends);
	return {
		id: String(spec.id),
		wave: spec.wave ?? null,
		...(spec.scope === 'wildcard' ? { scope: 'wildcard' as const, applies_to: list(spec.applies_to ?? '*').length ? list(spec.applies_to ?? '*') : ['*'] } : {}),
		phase: String(spec.phase),
		title: String(spec.title ?? ''),
		owner: String(spec.owner ?? ''),
		depends_on: checks.length ? [...new Set([...dependsOn, ...checks])] : dependsOn,
		owned_paths: list(spec.owned_paths ?? spec.paths),
		acceptance_gates: list(spec.acceptance_gates ?? spec.gates),
		status: spec.status ?? 'pending',
		outcome: note,
		evidence: note,
		verified_by_coordinator: false,
		...(spec.repo ? { repo: String(spec.repo) } : {}),
		...(spec.spec_file ?? spec.spec ? { spec_file: String(spec.spec_file ?? spec.spec) } : {}),
		...(spec.agent ? { agent: String(spec.agent), agent_since: now, ...(spec.agent_kind === 'peer' || spec.agent_kind === 'main' ? { agent_kind: spec.agent_kind } : {}) } : {}),
		...(checks.length ? { kind: 'verify' as const, verify: newVerifyCard(checks, roundsOf(spec.rounds) ?? defaultRounds) } : {}),
		updatedAt: now,
	};
}

const find = (plan: DraftPlan, id: string | undefined): DraftTask => plan.tasks.find((task) => task.id === id) ?? fail(`unknown task id "${id}"`);
const indexOf = (plan: DraftPlan, id: string | undefined): number => {
	const index = plan.tasks.findIndex((task) => task.id === id);
	if (index < 0) fail(`unknown task id "${id}"`);
	return index;
};

/** Sets one task field from an edit's value: a flag's string or list, or whatever JSON an apply file gives. */
type FieldEditor = (task: DraftTask, value: unknown) => void;

const setSpecFile: FieldEditor = (task, value) => {
	if (value === '') delete task.spec_file;
	else task.spec_file = String(value);
};

// Looked up by every key an edit operation has, as an own key only (a key with no editor, `constructor` included, is refused).
const FIELD_EDITORS: Readonly<Partial<Record<string, FieldEditor>>> = {
	title: (task, value) => (task.title = String(value)),
	owner: (task, value) => (task.owner = String(value)),
	phase: (task, value) => (task.phase = String(value)),
	status: (task, value) => (task.status = String(value)),
	repo: (task, value) => {
		if (value === '') delete task.repo;
		else task.repo = String(value);
	},
	spec: setSpecFile,
	spec_file: setSpecFile,
	depends: (task, value) => (task.depends_on = list(value)),
	depends_on: (task, value) => (task.depends_on = list(value)),
	gates: (task, value) => (task.acceptance_gates = list(value)),
	acceptance_gates: (task, value) => (task.acceptance_gates = list(value)),
	paths: (task, value) => (task.owned_paths = list(value)),
	owned_paths: (task, value) => (task.owned_paths = list(value)),
	applies_to: (task, value) => {
		if (task.scope !== 'wildcard') fail(`task ${task.id}: --applies-to only applies to wildcard tasks`);
		task.applies_to = list(value).length ? list(value) : ['*'];
	},
	// Who works on the task: `agent` is a subagent's id or name, a peer session's id or 'main' (see agent_kind); '' clears it.
	agent: (task, value) => {
		if (value === '') {
			delete task.agent;
			delete task.agent_since;
			delete task.agent_kind;
		} else {
			task.agent = String(value);
			task.agent_since = new Date().toISOString();
		}
	},
	// 'subagent' (the default, stored as no kind), 'peer' (another session, `agent` is its session id) or 'main' (the main session itself).
	agent_kind: (task, value) => {
		if (!isAgentKind(value)) fail(`task ${task.id}: agent kind must be subagent, peer or main`);
		if (value === 'subagent') delete task.agent_kind;
		else task.agent_kind = value;
	},
	note: (task, value) => {
		task.outcome = String(value);
		task.evidence = String(value);
	},
	// A card's checks and round limit change only before its first round (applyOp refuses them after); a task becomes a card only by task add.
	verify: (task, value) => {
		const card = task.verify;
		if (!isVerifyCard(task) || !card) fail(`task ${task.id} is not a verify task: add one with task add --id <card> --verify <task ids>`);
		const checks = list(value);
		card.checks = checks;
		task.depends_on = [...new Set([...(task.depends_on ?? []), ...checks])];
	},
	rounds: (task, value) => {
		const card = task.verify;
		if (!isVerifyCard(task) || !card) fail(`task ${task.id} is not a verify task: --rounds is for a verify task`);
		card.max_rounds = roundsOf(value) ?? fail(`task ${task.id}: --rounds must be a whole number from 1 to ${MAX_VERIFY_ROUNDS}`);
	},
};

const GATE_FIELDS = ['gates', 'acceptance_gates'];
const CARD_SETUP_FIELDS = ['verify', 'rounds'];

// The edits a verify task refuses: its status (only plan.ts start and plan.ts verify move it), and, once it recorded a round, its gates, its
// checks, its round limit and the gates of the tasks it checks (only the user's answer unlocks them: plan.ts verify <card> --reset --item <q>).
function refuseCardEdit(plan: DraftPlan, task: DraftTask, key: string): void {
	if (key === 'status' && isVerifyCard(task)) fail(`task ${task.id} is a verify task: its status changes only through plan.ts start ${task.id} --agent <subagent> and plan.ts verify ${task.id}`);
	const lockedBy = lockedGateTasks(plan).get(task.id);
	if (lockedBy && (GATE_FIELDS.includes(key) || CARD_SETUP_FIELDS.includes(key))) {
		fail(`task ${task.id}: verify task ${lockedBy} already ran (round ${plan.tasks.find((entry) => entry.id === lockedBy)?.verify?.round ?? '?'}), so its gates are locked; only the user unlocks them, by answering the verify task's question with "change the gates" (then plan.ts verify ${lockedBy} --reset --item <question>)`);
	}
}

// Removing or splitting a task a running card checks would change what the card verifies under it.
function refuseLockedRestructure(plan: DraftPlan, ids: readonly string[], verb: string): void {
	const locked = lockedGateTasks(plan);
	for (const id of ids) {
		const lockedBy = locked.get(id);
		if (lockedBy) fail(`cannot ${verb} ${id}: verify task ${lockedBy} already ran and checks it; only the user unlocks it (plan.ts verify ${lockedBy} --reset --item <question>)`);
	}
}

/** Every card's checks follow a task that is renamed, rewired or split (the same way its depends_on does). */
function mapCardChecks(plan: DraftPlan, map: (id: string) => string[]): void {
	for (const task of plan.tasks) {
		const card = task.verify;
		if (!isVerifyCard(task) || !card) continue;
		card.checks = [...new Set(card.checks.flatMap(map))].filter((id) => id !== task.id);
	}
}

/** Applies one operation. Returns { history, touched: ids that need a state.json refresh, removed, renamed }. */
export function applyOp(plan: DraftPlan, op: PlanOp, now: string, defaultRounds?: number): OpResult {
	const out: OpResult = { history: [], touched: [], removed: [], renamed: [] };
	// An apply file can name any operation: one outside PlanOp reaches the default branch.
	const opName: string = op.op;
	checkOpFields(opName, op);
	switch (op.op) {
		case 'add': {
			const task = newTask(op, now, defaultRounds);
			if (plan.tasks.some((entry) => entry.id === task.id)) fail(`duplicate task id "${task.id}"`);
			let at = plan.tasks.length;
			if (op.before) at = indexOf(plan, op.before);
			else if (op.after) at = indexOf(plan, op.after) + 1;
			else {
				const last = plan.tasks.map((entry) => entry.phase).lastIndexOf(task.phase);
				if (last >= 0) at = last + 1; // new tasks join the end of their phase
			}
			plan.tasks.splice(at, 0, task);
			out.touched.push(task.id);
			out.history.push({ op: 'task.add', id: task.id, phase: task.phase, title: task.title });
			break;
		}
		case 'edit': {
			const task = find(plan, op.id);
			const before = { title: task.title, owner: task.owner, status: task.status };
			const changed: string[] = [];
			for (const [key, value] of Object.entries(op)) {
				if (['op', 'id'].includes(key) || value === undefined) continue;
				const edit = Object.hasOwn(FIELD_EDITORS, key) ? FIELD_EDITORS[key] : undefined;
				if (!edit) fail(`task edit: unknown field "${key}"`);
				refuseCardEdit(plan, task, key);
				edit(task, value);
				changed.push(key);
			}
			if (changed.length === 0) fail(`task edit ${op.id}: nothing to change (give at least one of --title --owner --phase --depends --gate --path --spec --status --note --agent --peer --main)`);
			task.updatedAt = now;
			out.touched.push(task.id);
			// The evidence a task is finished with stays in the history, so the look back (plan.ts rework) can say what it was sent back from.
			const evidence = task.status === 'done' && typeof op.note === 'string' ? historyText(op.note) : '';
			out.history.push({ op: 'task.edit', id: task.id, fields: changed, from: before.status, to: task.status, ...(evidence ? { evidence } : {}) });
			break;
		}
		case 'removeMany': {
			const ids = op.ids ?? [];
			for (const id of ids) indexOf(plan, id);
			refuseLockedRestructure(plan, ids, 'remove');
			const outside = plan.tasks.filter((task) => !ids.includes(task.id) && (task.depends_on ?? []).some((dep) => ids.includes(dep)));
			if (outside.length && !op.rewireTo) fail(`cannot remove ${ids.join(', ')}: ${outside.map((task) => task.id).join(', ')} depend on ${outside.length === 1 ? 'one of them' : 'them'} (use --rewire-to <id> to move those dependencies)`);
			if (op.rewireTo) {
				const rewireTo = op.rewireTo;
				if (ids.includes(rewireTo)) fail('--rewire-to must name a task that is not being removed');
				find(plan, rewireTo);
				for (const task of outside) {
					task.depends_on = [...new Set((task.depends_on ?? []).map((dep) => (ids.includes(dep) ? rewireTo : dep)))].filter((dep) => dep !== task.id);
					out.touched.push(task.id);
				}
				mapCardChecks(plan, (id) => [ids.includes(id) ? rewireTo : id]);
			}
			plan.tasks = plan.tasks.filter((task) => !ids.includes(task.id));
			out.removed.push(...ids);
			out.history.push({ op: 'task.remove', ids, rewireTo: op.rewireTo ?? null });
			break;
		}
		case 'remove': {
			const id = op.id;
			indexOf(plan, id);
			refuseLockedRestructure(plan, [id], 'remove');
			const dependents = plan.tasks.filter((task) => task.id !== id && (task.depends_on ?? []).includes(id));
			if (dependents.length && !op.rewireTo) fail(`cannot remove ${id}: ${dependents.map((task) => task.id).join(', ')} depend${dependents.length === 1 ? 's' : ''} on it (use --rewire-to <id> to move those dependencies)`);
			if (op.rewireTo) {
				const rewireTo = op.rewireTo;
				if (rewireTo === id) fail('--rewire-to must name a different task');
				find(plan, rewireTo);
				for (const task of dependents) {
					task.depends_on = [...new Set((task.depends_on ?? []).map((dep) => (dep === id ? rewireTo : dep)))].filter((dep) => dep !== task.id);
					out.touched.push(task.id);
				}
				mapCardChecks(plan, (check) => [check === id ? rewireTo : check]);
			}
			plan.tasks.splice(indexOf(plan, id), 1);
			out.removed.push(id);
			out.history.push({ op: 'task.remove', id, rewireTo: op.rewireTo ?? null });
			break;
		}
		case 'rename': {
			const { from, to } = op;
			const task = find(plan, from);
			if (!TASK_ID_RE.test(to ?? '')) fail(`invalid new id "${to}"`);
			if (plan.tasks.some((entry) => entry.id === to)) fail(`duplicate task id "${to}"`);
			task.id = to;
			for (const other of plan.tasks) other.depends_on = (other.depends_on ?? []).map((dep) => (dep === from ? to : dep));
			mapCardChecks(plan, (id) => [id === from ? to : id]);
			task.updatedAt = now;
			out.renamed.push([from, to]);
			out.touched.push(to);
			out.history.push({ op: 'task.rename', id: to, from, to });
			break;
		}
		case 'move': {
			const task = find(plan, op.id);
			const index = plan.tasks.indexOf(task);
			if (!op.before && !op.after) fail('task move needs --before <id> or --after <id>');
			const anchor = op.before ?? op.after;
			if (anchor === op.id) fail('cannot move a task relative to itself');
			find(plan, anchor);
			plan.tasks.splice(index, 1);
			const at = indexOf(plan, anchor) + (op.after ? 1 : 0);
			plan.tasks.splice(at, 0, task);
			out.touched.push(task.id);
			out.history.push({ op: 'task.move', id: op.id, [op.before ? 'before' : 'after']: anchor });
			break;
		}
		case 'split': {
			const id = op.id;
			const original = find(plan, id);
			if (isVerifyCard(original)) fail(`cannot split ${id}: it is a verify task (add another verify task instead)`);
			refuseLockedRestructure(plan, [id], 'split');
			// --into is JSON: a list of sub-task objects in TaskSpec's shape; newTask and validatePlan check what each becomes. A sub-task that is
			// not an object (JSON null) reads as an empty one, refused like any sub-task without an id or a title.
			const subtasks: unknown[] = isList(op.into) ? op.into.map((part) => jsonObject(part) ?? {}) : fail('task split needs --into (a JSON file, or an inline JSON array)');
			const parts = subtasks as TaskSpec[];
			if (parts.length < 2) fail('task split needs at least two sub-tasks');
			parts.forEach((part, i) => checkFields(part, NEW_TASK_FIELD_TYPES, { unknownAt: `task split ${id}: sub-task ${i + 1}`, typedAt: `task split ${id}: sub-task ${i + 1}` }));
			const created = parts.map((part, i) => {
				if (i === 0 && part.id !== undefined && part.id !== id) fail(`the first sub-task keeps the id ${id} (got "${part.id}")`);
				const inherit: TaskSpec = i === 0 ? { phase: original.phase, owner: original.owner, depends_on: original.depends_on, owned_paths: original.owned_paths, acceptance_gates: original.acceptance_gates, spec_file: original.spec_file } : { phase: original.phase, owner: original.owner };
				// Every part of a split task works in the same repo.
				if (original.repo) inherit.repo = original.repo;
				return newTask({ ...inherit, ...part, id: i === 0 ? id : part.id }, now, defaultRounds);
			});
			const newIds = created.map((task) => task.id);
			if (new Set(newIds).size !== newIds.length) fail('sub-task ids must be unique');
			for (const newId of newIds.slice(1)) if (plan.tasks.some((task) => task.id === newId)) fail(`duplicate task id "${newId}"`);
			const last = newIds.at(-1);
			if (last === undefined) fail('task split needs at least two sub-tasks');
			const at = indexOf(plan, id);
			plan.tasks.splice(at, 1, ...created);
			// Everything that waited for the old task now waits for the LAST sub-task (the old id is only the first).
			for (const task of plan.tasks) {
				if (newIds.includes(task.id)) continue;
				const deps = task.depends_on ?? [];
				if (deps.includes(id)) {
					// A verify task checks every part of a split task (its gates stay on the first part), so it waits for all of them.
					task.depends_on = isVerifyCard(task) && task.verify?.checks.includes(id) ? [...new Set(deps.flatMap((dep) => (dep === id ? newIds : [dep])))] : [...new Set(deps.map((dep) => (dep === id ? last : dep)))];
					out.touched.push(task.id);
				}
			}
			mapCardChecks(plan, (check) => (check === id ? newIds : [check]));
			out.touched.push(...newIds);
			out.history.push({ op: 'task.split', id, into: newIds });
			break;
		}
		default:
			fail(`unknown operation "${opName}" (add, edit, remove, rename, move, split)`);
	}
	return out;
}

/** Applies a list of operations to a clone of the plan, all or nothing. */
/** `defaultRounds`: the round limit a new verify task gets when its op names none (the plan's cap, plans.ts cap). */
export function applyOps(plan: PlanManifest, ops: readonly PlanOp[], now: string, { defaultRounds }: { defaultRounds?: number | undefined } = {}): EditResult {
	const next: DraftPlan = jsonCopy(plan);
	const history: HistoryRecord[] = [];
	const touched = new Set<string>();
	const removed: string[] = [];
	const renamed: [string, string][] = [];
	ops.forEach((op, i) => {
		const view: OpView = op;
		try {
			const out = applyOp(next, op, now, defaultRounds);
			history.push(...out.history);
			for (const id of out.touched) touched.add(id);
			removed.push(...out.removed);
			renamed.push(...out.renamed);
		} catch (err) {
			if (err instanceof PlanEditError) throw new PlanEditError(ops.length > 1 ? `operation ${i + 1} (${view.op}${view.id ? ` ${view.id}` : ''}): ${err.message}` : err.message);
			throw err;
		}
	});
	const errors = validatePlan(next);
	if (errors.length || !hasManifestStatuses(next)) throw new PlanEditError(errors.join('\n'));
	return { plan: next, history, touched: [...touched].filter((id) => next.tasks.some((task) => task.id === id)), removed, renamed };
}

// --- state.json mirror -------------------------------------------------------------

/** Replaces the wildcard rows (id `wildcard.<id>`, phase "Wildcard") of a plan's state.json with the given tasks. */
export function mirrorWildcardRows(state: StateFile, tasks: readonly ManifestTask[]): StateFile {
	const rows = (state.tasks ?? []).filter((entry) => !String(entry.id).startsWith('wildcard.'));
	state.tasks = rows;
	tasks.forEach((task, index) => {
		rows.push({ id: `wildcard.${task.id}`, order: 1000 + index, phase: 'Wildcard', title: task.title, owner: task.owner, status: toStateStatus(task.status), note: task.outcome ?? '', updatedAt: task.updatedAt ?? new Date().toISOString() });
	});
	return state;
}

/** Brings state.json's task rows in step with plan.json after a structural edit. */
export function mirrorState(state: StateFile, plan: PlanManifest, result: Pick<EditResult, 'renamed' | 'removed' | 'touched'>): StateFile {
	const kept = state.tasks ?? [];
	for (const [from, to] of result.renamed) {
		const row = kept.find((entry) => entry.id === from);
		if (row) row.id = to;
	}
	const rows = kept.filter((entry) => !result.removed.includes(entry.id));
	state.tasks = rows;
	for (const id of result.touched) {
		const task = plan.tasks.find((entry) => entry.id === id);
		if (task) syncStateTask(state, task);
	}
	plan.tasks.forEach((task, index) => {
		const row = rows.find((entry) => entry.id === task.id);
		if (row) row.order = index + 1;
	});
	rows.sort((a, b) => (a.order ?? 1e9) - (b.order ?? 1e9));
	return state;
}

// --- plan markdown: phase tables between marker comments ------------------------------

const escapeCell = (value: unknown): string => String(value ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
const markerStart = (phase: string): string => `<!-- plan:phase:${phase} -->`;
const MARKER_END = '<!-- /plan:phase -->';

export function renderPhaseTable(plan: { tasks?: readonly DraftTask[] }, phase: string): string[] {
	const rows = (plan.tasks ?? []).filter((task) => task.phase === phase).map((task) => `| ${escapeCell(task.id)} | ${escapeCell(task.title)} | ${escapeCell(task.owner)} | ${task.status} |`);
	return ['| # | Task | Owner | Status |', '| --- | --- | --- | --- |', ...rows];
}

/** Rewrites every <!-- plan:phase:NAME --> ... <!-- /plan:phase --> block from plan.json. */
export function regenerateMarkedTables(markdown: string, plan: { tasks?: readonly DraftTask[] }): { text: string; regenerated: string[] } {
	const lines = markdown.split('\n');
	const out: string[] = [];
	const regenerated: string[] = [];
	for (let i = 0; i < lines.length; i += 1) {
		const line = lines[i] ?? '';
		const match = /^<!-- plan:phase:(.+?) -->\s*$/.exec(line);
		out.push(line);
		if (!match) continue;
		const phase = match[1] ?? '';
		const end = lines.findIndex((other, j) => j > i && other.trim() === MARKER_END);
		if (end === -1) fail(`plan markdown: the marker for "${phase}" has no closing ${MARKER_END}`);
		out.push(...renderPhaseTable(plan, phase));
		regenerated.push(phase);
		i = end - 1;
	}
	return { text: out.join('\n'), regenerated };
}

/** Wraps the Owner/Status table that follows `### <phase>...` in markers (idempotent refusal if already marked). */
export function initPhaseMarkers(markdown: string, phase: string): string {
	const lines = markdown.split('\n');
	const lineAt = (index: number): string => lines[index] ?? '';
	if (lines.some((line) => line.trim() === markerStart(phase))) fail(`"${phase}" already has markers`);
	const heading = lines.findIndex((line) => new RegExp(`^#{2,4}\\s+${escapeRegExp(phase)}\\b`).test(line));
	if (heading === -1) fail(`no heading starting with "${phase}" in the plan markdown`);
	let start = -1;
	for (let i = heading + 1; i < lines.length && !/^#{2,4}\s/.test(lineAt(i)); i += 1) {
		if (lineAt(i).trim().startsWith('|')) {
			start = i;
			break;
		}
	}
	if (start === -1) fail(`"${phase}" has no table to mark`);
	let end = start;
	while (end + 1 < lines.length && lineAt(end + 1).trim().startsWith('|')) end += 1;
	const header = lineAt(start).split('|').map((cell) => cell.trim().toLowerCase()).filter(Boolean);
	if (header.join(',') !== '#,task,owner,status') fail(`the "${phase}" table has columns "${header.join(' | ')}": only a "# | Task | Owner | Status" table can be generated from plan.json (marking it would drop the other columns)`);
	lines.splice(end + 1, 0, MARKER_END);
	lines.splice(start, 0, markerStart(phase));
	return lines.join('\n');
}

export { appendProgressLogLine };

// --- a small line diff for --dry-run -----------------------------------------------------

export function lineDiff(before: string, after: string, context = 1): string[] {
	const a = before.split('\n');
	const b = after.split('\n');
	// One flat table, row i at i * width: the length of the longest common subsequence of a[i..] and b[j..] (the last row and column stay 0).
	const width = b.length + 1;
	const table = new Uint16Array((a.length + 1) * width);
	const lcs = (i: number, j: number): number => table[i * width + j] ?? 0;
	for (let i = a.length - 1; i >= 0; i -= 1) for (let j = b.length - 1; j >= 0; j -= 1) table[i * width + j] = a[i] === b[j] ? lcs(i + 1, j + 1) + 1 : Math.max(lcs(i + 1, j), lcs(i, j + 1));
	const ops: [string, string | undefined, number][] = [];
	let i = 0;
	let j = 0;
	while (i < a.length || j < b.length) {
		if (i < a.length && j < b.length && a[i] === b[j]) ops.push([' ', a[i++], j++]);
		else if (j < b.length && (i === a.length || lcs(i, j + 1) > lcs(i + 1, j))) ops.push(['+', b[j], j++]);
		else ops.push(['-', a[i++], j]);
	}
	const keep = new Set<number>();
	ops.forEach(([kind], index) => {
		if (kind === ' ') return;
		for (let k = Math.max(0, index - context); k <= Math.min(ops.length - 1, index + context); k += 1) keep.add(k);
	});
	const out: string[] = [];
	let last = -1;
	ops.forEach(([kind, text], index) => {
		if (!keep.has(index)) return;
		if (index !== last + 1) out.push('@@');
		out.push(`${kind}${text}`);
		last = index;
	});
	return out;
}
