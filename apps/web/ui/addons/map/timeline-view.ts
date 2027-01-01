// The project page's Map tab as a git-graph style timeline, with no DOM. Newest at the left, oldest at the right: today stands at the left edge
// of the chart (right after the label column) and the further right, the earlier. The axis is in event order, not to scale: every event (a plan's
// start, a task reaching its status, a plan marked done, and now at the end) takes the next evenly spaced slot, so time with nothing in it
// is cut out (a dashed line marks a long cut) and the chart stays evenly spaced; date labels keep it readable. The project is the trunk along
// the whole axis and carries the project's own tasks; each plan is one row whose line runs from its start slot to its done slot (or now). It
// drops from the trunk (a sub plan from its parent's branch) at its start and a done plan rises back into it at its done slot, where the done
// circle stands on that main line, as a merge does in a git graph. A fixed column at the left carries the plan labels. Every task is its own
// node on its line, in its own slot, so no two overlap; tasks not started are buds in a straight row after the line's end (to its left, toward today).
// ProjectMapTab.svelte draws the SVG elements this returns, every number already placed.

import type { ProjectMapOwn, ProjectMapPlan, ProjectMapTask, Task } from '../../lib/types.ts';
import { taskHash } from '../../tabs/tab-route.ts';
import { type ChipLook, LEGEND, MARKS, chipLook, orderPlans } from './map-view.ts';
import { plural } from '@agent-planner/core/domain/plural.ts';
import { planHref } from '../../lib/links.ts';

export type MapView = 'tree' | 'lanes';

/** localStorage key of the choice between the two views. */
export const MAP_VIEW_KEY = 'agent-planner.project-map-view';

/** Below this width of the map's frame the Map opens on the lanes. */
export const NARROW_PX = 640;

/** The remembered view when there is one, else the tree on a wide frame and the lanes on a narrow one. */
export function initialMapView(stored: string | null, frameWidth: number): MapView {
	if (stored === 'tree' || stored === 'lanes') return stored;
	return frameWidth < NARROW_PX ? 'lanes' : 'tree';
}

/** How many plan colors the stylesheet defines (--tl-hue-0 ...). */
export const HUES = 6;

const HOUR = 3_600_000;
const LEFT = 16;
// Room after the oldest slot, for its date label (drawn to the right of its tick).
const RIGHT_BASE = 48;
/** The fewest px between two events at Fit: two done nodes side by side never touch. */
export const MIN_STEP = 12;
/** The widest the axis gets when zoomed: what an SVG of this height still paints and scrolls smoothly in a browser. */
export const MAX_ZOOMED_INNER = 24_000;
/** Two events further apart than this have a cut between them, marked with a dashed line. */
export const CUT_MS = 6 * HOUR;
const DONE_R = 4;
const CURRENT_R = 6;
const BUD_R = 3;
const BUD_GAP = 10;
const BUD_SHOWN = 5;
const BUD_MORE_W = 34;
/** The radius of the rounded corner where a branch turns from its row into the drop or rise to its parent line. */
const CORNER_R = 5;
const ROW_H = 34;
const AXIS_H = 36;
const TRUNK_Y = 52;
/** Width of the fixed label column at the left; the time axis starts after it. */
export const LABEL_W = 200;
const LABEL_PAD = 8;
const LABEL_INDENT = 14;
// An upper bound for the 11 px semibold label font, so a cut title never runs into the progress text.
const CHAR_PX = 7;
/** How many hidden buds the "+N" note names. */
const LISTED = 10;
/** The room a tick label needs before the next one. */
const TICK_LABEL_PX = 44;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const LOOK_LABEL = new Map(LEGEND.map((entry) => [entry.look, entry.label]));
const WHEN_VERB: Partial<Record<ProjectMapTask['status'], string>> = { done: 'finished', running: 'started', 'waiting-user': 'waiting since' };

export const ZOOM_LEVELS: readonly number[] = [1, 1.5, 2, 3, 4, 6, 8, 12, 16, 24];

/** The nearest level; 1 (Fit) for anything that is not a number. */
export function clampZoom(zoom: number): number {
	if (!Number.isFinite(zoom)) return 1;
	return ZOOM_LEVELS.reduce((best, level) => (Math.abs(level - zoom) < Math.abs(best - zoom) ? level : best), 1);
}

/** The next level in, or the same at the end. */
export function zoomIn(zoom: number): number {
	const current = clampZoom(zoom);
	return ZOOM_LEVELS.find((level) => level > current) ?? current;
}

/** The next level out, or the same at the start. */
export function zoomOut(zoom: number): number {
	const current = clampZoom(zoom);
	return [...ZOOM_LEVELS].reverse().find((level) => level < current) ?? current;
}

/** "150%". */
export const formatZoom = (zoom: number): string => `${Math.round(clampZoom(zoom) * 100)}%`;

/** Where the event slots stand: slots run oldest (0) to newest (`count - 1`), and the newest is at `left`: slot `i` is at `left + (count - 1 - i) * step`; `inner` is the axis from the newest slot to the oldest. */
export interface SlotScale {
	left: number;
	step: number;
	count: number;
	inner: number;
}

const clampSlot = (scale: SlotScale, slot: number): number => Math.min(Math.max(slot, 0), Math.max(scale.count - 1, 0));
export const xAtSlot = (scale: SlotScale, slot: number): number => scale.left + (Math.max(scale.count - 1, 0) - clampSlot(scale, slot)) * scale.step;
/** The slot (fractional between two) at an x, held inside the axis. */
export const slotAtX = (scale: SlotScale, x: number): number => clampSlot(scale, Math.max(scale.count - 1, 0) - (x - scale.left) / scale.step);

/**
 * The frame's scrollLeft after a zoom that keeps `slot` at the same distance (`offset`, from the frame's left edge) from the left: the new x of
 * that slot minus the offset, held inside what can scroll.
 */
export function anchoredScrollLeft(scale: SlotScale, slot: number, offset: number, chartWidth: number, frameWidth: number): number {
	const wanted = xAtSlot(scale, slot) - offset;
	return Math.round(Math.min(Math.max(wanted, 0), Math.max(0, chartWidth - frameWidth)));
}

const round = (value: number): number => Math.round(value * 10) / 10;
const timeOf = (iso: string | undefined): number | null => {
	const ms = iso ? Date.parse(iso) : Number.NaN;
	return Number.isFinite(ms) ? ms : null;
};

const formatDay = (ms: number): string => {
	const date = new Date(ms);
	return `${MONTHS[date.getMonth()]} ${date.getDate()}`;
};

const timeLabel = (date: Date): string => `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;

/** "Nov 26, 14:30" in the viewer's own time zone. */
export function formatWhen(iso: string): string {
	const date = new Date(iso);
	return `${formatDay(date.getTime())}, ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

export interface TimelineLeaf {
	key: string;
	id: string;
	x: number;
	y: number;
	r: number;
	look: ChipLook;
	mark: keyof typeof MARKS | null;
	/** A task not started (or running or waiting with no time found): drawn small in the row after the line's end. */
	bud: boolean;
	/** Running or waiting on you: drawn larger and outlined. */
	current: boolean;
	href: string;
	/** The tooltip and the accessible label: id, title, status and when. */
	label: string;
	/** The time the leaf stands at (ISO), null for a bud or a done task with no time on record. */
	at: string | null;
}

/** The buds past the first five: "+3", drawn after the last bud. */
export interface TimelineBudMore {
	x: number;
	y: number;
	text: string;
	label: string;
	href: string;
}

export interface TimelineBranch {
	key: string;
	title: string;
	/** The plan's page. */
	href: string;
	/** "3/5": done tasks over counted tasks (drafts left out). */
	progress: string;
	ariaLabel: string;
	/** The root plan's title a sub plan belongs to, or ''. */
	subOf: string;
	/** A done plan: drawn quieter. */
	quiet: boolean;
	/** Which --tl-hue-N colors the branch. */
	hue: number;
	/** The drop from the trunk (or the parent branch) at the start time, turning into the row with a rounded corner. */
	forkPath: string;
	/** The flat line of the branch, from the plan's start time to its done time (or now), between the corners. */
	linePath: string;
	/** On a done plan, the rise from the row back into the trunk (or the parent branch) at the done time. */
	mergePath: string | null;
	y: number;
	/** The line's ends: the plan's start time and its done time (or now); every node of the plan is between them (x2 is left of x1: later is further left). */
	x1: number;
	x2: number;
	/** The dot at the plan's start time. */
	start: { x: number; y: number };
	/** A done plan's check mark circle at the time it was marked done, on the line it merges into. */
	merge: { x: number; y: number; check: string } | null;
	/** An active plan's open tip. */
	tip: { x: number; y: number } | null;
	/** The title cut to fit the label column. */
	labelTitle: string;
	/** Where the title starts in the column, indented under the parent on a sub plan. */
	labelX: number;
	/** Where the tree mark of a sub plan stands, null on a root. */
	markX: number | null;
	/** Where the progress text ends (right-aligned). */
	progressX: number;
	labelY: number;
	/** The note about tasks the cap left out, under the title in the column; '' when none. */
	more: string;
	moreY: number;
	leaves: TimelineLeaf[];
	/** Null when every bud is shown. */
	budMore: TimelineBudMore | null;
}

export interface TimelineTick {
	x: number;
	/** '' on a grid line that carries no text (the axis has no room for it). */
	label: string;
	/** A cut: time with no event left out between two slots, drawn dashed. */
	cut: boolean;
}

export interface TimelineModel {
	empty: boolean;
	width: number;
	height: number;
	axisHeight: number;
	/** Width of the fixed label column at the chart's left. */
	labelWidth: number;
	scale: SlotScale;
	ticks: TimelineTick[];
	today: { x: number; label: string };
	/** The project: its line from the earliest activity to now, with its own tasks on it (no label: the page is the project's). */
	trunk: { y: number; x1: number; x2: number; leaves: TimelineLeaf[]; budMore: TimelineBudMore | null };
	branches: TimelineBranch[];
}

export interface TimelineInput {
	plans: readonly ProjectMapPlan[];
	projectTasks: readonly Task[];
	own?: ProjectMapOwn;
	projectTitle: string;
	/** The viewer's now (ms since the epoch); the branches of plans not done run to it. */
	now: number;
	/** The frame's width in px; the chart is at least this wide and grows with the time span. */
	width: number;
	/** The zoom level (see ZOOM_LEVELS): the time axis is this many times wider than at Fit. */
	zoom?: number;
}

type TaskLike = Pick<ProjectMapTask, 'id' | 'status' | 'kind' | 'manifestStatus' | 'improvementState'> & { title?: string; at?: string };

interface BranchSpec {
	key: string;
	title: string;
	href: string;
	parent: string | null;
	subOf: string;
	quiet: boolean;
	hue: number;
	startMs: number | null;
	doneMs: number | null;
	tasks: TaskLike[];
	more: number;
}

/** A task is placed by time only when its status says when it happened and a time was found. */
const timedMs = (task: TaskLike): number | null => (task.status === 'done' || task.status === 'running' || task.status === 'waiting-user' ? timeOf(task.at) : null);
const counted = (tasks: readonly TaskLike[]): TaskLike[] => tasks.filter((task) => task.status !== 'draft');
const isCurrent = (task: TaskLike): boolean => task.status === 'running' || task.status === 'waiting-user';
// A done task is drawn on its branch even with no time on record, so the done nodes of a row always add up to its done count; only the rest are buds.
const isBud = (task: TaskLike): boolean => timedMs(task) === null && task.status !== 'done';

function leafLabel(task: TaskLike, look: ChipLook, mark: TimelineLeaf['mark'], bud: boolean): string {
	const id = String(task.id);
	const when = bud ? 'not started' : task.at ? `${WHEN_VERB[task.status] ?? 'at'} ${formatWhen(task.at)}` : 'time not recorded';
	return `${id}: ${task.title || id} (${LOOK_LABEL.get(look) ?? look}${mark ? `, ${MARKS[mark].label}` : ''}), ${when}`;
}

/**
 * The axis marks for the event slots (their times, in slot order): a date on the first slot of each day, a time on a slot whose hour differs
 * from the one before when slots are far enough apart to carry one, a label only where it does not run into the last, and a dashed cut
 * halfway between two slots more than CUT_MS apart.
 */
export function slotTicks(times: readonly number[], xAt: (slot: number) => number, step: number): TimelineTick[] {
	const ticks: TimelineTick[] = [];
	let lastLabelX = Number.NEGATIVE_INFINITY;
	const add = (x: number, label: string): void => {
		const room = Math.abs(x - lastLabelX) >= TICK_LABEL_PX;
		ticks.push({ x: round(x), label: room ? label : '', cut: false });
		if (room) lastLabelX = x;
	};
	for (const [slot, ms] of times.entries()) {
		const before = times[slot - 1];
		const date = new Date(ms);
		if (before !== undefined && ms - before > CUT_MS) ticks.push({ x: round((xAt(slot - 1) + xAt(slot)) / 2), label: '', cut: true });
		const previous = before === undefined ? null : new Date(before);
		if (!previous || previous.toDateString() !== date.toDateString()) add(xAt(slot), formatDay(ms));
		else if (step >= TICK_LABEL_PX && previous.getHours() !== date.getHours()) add(xAt(slot), timeLabel(date));
	}
	return ticks;
}

function specsOf(input: TimelineInput): BranchSpec[] {
	const titles = new Map(input.plans.map((plan) => [plan.id, plan.title]));
	return input.plans.map((plan, index) => ({
		key: `plan:${plan.id}`,
		title: plan.title || plan.id,
		href: planHref(plan.id),
		parent: plan.parent && titles.has(plan.parent) ? `plan:${plan.parent}` : null,
		subOf: plan.parent ? (titles.get(plan.parent) ?? plan.parent) : '',
		quiet: plan.status === 'done',
		hue: index % HUES,
		startMs: timeOf(plan.startedAt),
		doneMs: plan.status === 'done' ? timeOf(plan.doneAt) : null,
		tasks: counted(plan.tasks),
		more: plan.more,
	}));
}

interface LinePlace {
	y: number;
	/** The x of a task's own slot, null for a task with no time. */
	xOfTask: (task: TaskLike) => number | null;
	/** Where a done task with no time on record stands. */
	untimedDoneX: number;
	/** Where the first bud stands; the next ones are further left. */
	budX: number;
	keyPrefix: string;
	hrefOf: (task: TaskLike) => string;
	budMoreHref: string;
}

/**
 * The nodes of one line: every task with a time in its own slot and every done task with no time at `untimedDoneX`, all centered on the line
 * and one node per task (so the done nodes always add up to the done count); the running and waiting ones last, so they draw over a node they
 * touch. Then the first five buds in a row from `budX`, and a "+N" note for the rest.
 */
function nodesOf(tasks: readonly TaskLike[], place: LinePlace): { leaves: TimelineLeaf[]; budMore: TimelineBudMore | null } {
	const { y } = place;
	const placed = tasks.flatMap((task) => {
		const x = place.xOfTask(task);
		if (x !== null) return [{ task, x }];
		return task.status === 'done' ? [{ task, x: place.untimedDoneX }] : [];
	});
	placed.sort((a, b) => Number(isCurrent(a.task)) - Number(isCurrent(b.task)) || b.x - a.x || String(a.task.id).localeCompare(String(b.task.id)));
	const leaves: TimelineLeaf[] = placed.map(({ task, x }) => {
		const look = chipLook(task);
		const mark = task.kind ?? null;
		const current = isCurrent(task);
		return { key: `${place.keyPrefix}:${task.id}`, id: String(task.id), x, y, r: current ? CURRENT_R : DONE_R, look, mark, bud: false, current, href: place.hrefOf(task), label: leafLabel(task, look, mark, false), at: task.at ?? null };
	});
	const buds = tasks.filter(isBud);
	for (const [index, task] of buds.slice(0, BUD_SHOWN).entries()) {
		const look = chipLook(task);
		const mark = task.kind ?? null;
		leaves.push({ key: `${place.keyPrefix}:${task.id}`, id: String(task.id), x: round(place.budX - index * BUD_GAP), y, r: BUD_R, look, mark, bud: true, current: false, href: place.hrefOf(task), label: leafLabel(task, look, mark, true), at: null });
	}
	const hidden = buds.slice(BUD_SHOWN);
	const budMore = hidden.length
		? {
				x: round(place.budX - (BUD_SHOWN - 1) * BUD_GAP - BUD_R - 5),
				y,
				text: `+${hidden.length}`,
				label: `${hidden.length} more tasks not started: ${hidden.slice(0, LISTED).map((task) => `${task.id}: ${task.title || task.id}`).join('; ')}${hidden.length > LISTED ? `; and ${hidden.length - LISTED} more` : ''}`,
				href: place.budMoreHref,
			}
		: null;
	return { leaves, budMore };
}

const truncate = (title: string, max: number): string => (title.length > max ? `${title.slice(0, Math.max(1, max - 1))}…` : title);

interface Span {
	spec: BranchSpec;
	startMs: number;
	endMs: number;
	lane: number;
	depth: number;
}

/** One thing that happened, which takes one slot on the axis. */
interface SlotEvent {
	ms: number;
	/** At the same time a start comes first, then tasks, then a done, then now: a line always holds its own nodes. */
	rank: number;
	key: string;
}

/**
 * Everything the timeline draws, placed. A plan's line runs from its start (else its first node) to its done (else its last node), and holds
 * every node it has, so no node is ever off its line; a sub plan never starts before its parent.
 */
export function timelineModel(input: TimelineInput): TimelineModel {
	const specs = specsOf(input);
	const now = input.now;
	const clamp = (ms: number): number => Math.min(ms, now);
	const own = input.own;
	const projectTasks: TaskLike[] = counted(input.projectTasks.map((task) => ({ ...task, ...(own?.at[String(task.id)] ? { at: own.at[String(task.id)] } : {}) })));
	const known = [...specs.flatMap((spec) => [spec.startMs, spec.doneMs, ...spec.tasks.map(timedMs)]), ...projectTasks.map(timedMs), timeOf(own?.startedAt)].filter((ms): ms is number => ms !== null).map(clamp);
	const minMs = known.length ? Math.min(...known) : now;

	// Start and end of every branch, parents before their sub plans (the server orders them so).
	const starts = new Map<string, number>();
	const spans: Span[] = specs.map((spec) => {
		const times = spec.tasks.map(timedMs).filter((ms): ms is number => ms !== null).map(clamp);
		const firstLeaf = times.length ? Math.min(...times) : null;
		const lastLeaf = times.length ? Math.max(...times) : null;
		let startMs = clamp(Math.min(spec.startMs ?? firstLeaf ?? minMs, firstLeaf ?? Number.POSITIVE_INFINITY));
		const parentStart = spec.parent ? starts.get(spec.parent) : undefined;
		if (parentStart !== undefined) startMs = Math.max(startMs, parentStart);
		starts.set(spec.key, startMs);
		const endMs = spec.quiet ? Math.max(startMs, clamp(spec.doneMs ?? lastLeaf ?? startMs), lastLeaf ?? 0) : now;
		return { spec, startMs, endMs, lane: 0, depth: 0 };
	});

	// The slots: every event in time order, evenly spaced, so the stretches with nothing in them take no room.
	const taskKey = (owner: string, task: TaskLike): string => `task:${owner}:${task.id}`;
	const events: SlotEvent[] = [{ ms: now, rank: 3, key: 'now' }];
	const ownStart = timeOf(own?.startedAt);
	if (ownStart !== null) events.push({ ms: clamp(ownStart), rank: 0, key: 'start:project' });
	for (const task of projectTasks) {
		const ms = timedMs(task);
		if (ms !== null) events.push({ ms: clamp(ms), rank: 1, key: taskKey('project', task) });
	}
	for (const span of spans) {
		events.push({ ms: span.startMs, rank: 0, key: `start:${span.spec.key}` });
		for (const task of span.spec.tasks) {
			const ms = timedMs(task);
			if (ms !== null) events.push({ ms: clamp(ms), rank: 1, key: taskKey(span.spec.key, task) });
		}
		if (span.spec.quiet) events.push({ ms: span.endMs, rank: 2, key: `done:${span.spec.key}` });
	}
	events.sort((a, b) => a.ms - b.ms || a.rank - b.rank || a.key.localeCompare(b.key));
	const slotOf = new Map(events.map((event, index) => [event.key, index]));

	const budCounts = [...specs.map((spec) => spec.tasks.filter(isBud).length), projectTasks.filter(isBud).length];
	const budMax = Math.min(BUD_SHOWN, Math.max(0, ...budCounts));
	const budOverflow = budCounts.some((count) => count > BUD_SHOWN);
	const budPad = budMax ? 16 + budMax * BUD_GAP + (budOverflow ? BUD_MORE_W : 0) : 0;
	const rightPad = RIGHT_BASE;
	const left = LABEL_W + LEFT + budPad;
	const gaps = Math.max(events.length - 1, 1);
	const fitStep = Math.max(MIN_STEP, (input.width - left - rightPad) / gaps);
	const zoom = clampZoom(input.zoom ?? 1);
	const step = zoom === 1 ? fitStep : Math.max(fitStep, Math.min(fitStep * zoom, MAX_ZOOMED_INNER / gaps));
	const scale: SlotScale = { left, step, count: events.length, inner: gaps * step };
	const width = round(left + scale.inner + rightPad);
	const xAt = (slot: number): number => round(xAtSlot(scale, slot));
	const xOfKey = (key: string): number => xAt(slotOf.get(key) ?? 0);
	const xOfTask = (owner: string) => (task: TaskLike): number | null => (slotOf.has(taskKey(owner, task)) ? xOfKey(taskKey(owner, task)) : null);
	const trunkX1 = xAt(0);
	const todayX = xOfKey('now');

	// One row per plan in `orderPlans` order: newest activity first from the top, each root followed by its sub plans.
	const rankOf = new Map(orderPlans(input.plans).map((plan, index) => [`plan:${plan.id}`, index]));
	const byRank = (list: Span[]): Span[] => [...list].sort((a, b) => (rankOf.get(a.spec.key) ?? 0) - (rankOf.get(b.spec.key) ?? 0));
	const ordered: Span[] = [];
	const addWithSubs = (span: Span, depth: number): void => {
		span.depth = depth;
		ordered.push(span);
		for (const sub of byRank(spans.filter((one) => one.spec.parent === span.spec.key))) addWithSubs(sub, depth + 1);
	};
	for (const span of byRank(spans.filter((one) => one.spec.parent === null))) addWithSubs(span, 0);
	for (const [index, span] of ordered.entries()) span.lane = index + 1;
	const laneY = (lane: number): number => TRUNK_Y + lane * ROW_H;
	const rowOf = new Map(spans.map((span) => [span.spec.key, { y: laneY(span.lane) }]));

	const branches: TimelineBranch[] = ordered.map((span) => {
		const { spec } = span;
		const y = laneY(span.lane);
		const done = spec.quiet;
		const parentY = (spec.parent ? rowOf.get(spec.parent)?.y : undefined) ?? TRUNK_Y;
		const xs = xOfKey(`start:${spec.key}`);
		const xe = done ? xOfKey(`done:${spec.key}`) : todayX;
		// Straight down at the start and up at the done, so the start dot and the done circle stand in their slots; only the corners round off.
		const corner = round(Math.max(0, Math.min(CORNER_R, (xs - xe) / 2, (y - parentY) / 2)));
		const lineFrom = round(xs - corner);
		const lineTo = done ? round(xe + corner) : xe;
		const { leaves, budMore } = nodesOf(spec.tasks, { y, xOfTask: xOfTask(spec.key), untimedDoneX: done ? xe : xs, budX: round(xe - 14), keyPrefix: spec.key, hrefOf: () => spec.href, budMoreHref: spec.href });

		const doneCount = spec.tasks.filter((task) => task.status === 'done').length;
		const progress = `${doneCount}/${spec.tasks.length}`;
		const labelX = LABEL_PAD + span.depth * LABEL_INDENT;
		const titleRoom = LABEL_W - LABEL_PAD - labelX - (progress.length * CHAR_PX + LABEL_PAD);
		const more = spec.more > 0 ? `+${plural(spec.more, 'more task')} not shown` : '';
		return {
			key: spec.key,
			title: spec.title,
			href: spec.href,
			progress,
			ariaLabel: `${spec.title}: ${doneCount} of ${spec.tasks.length} tasks done${done ? ', plan done' : ''}`,
			subOf: spec.subOf,
			quiet: done,
			hue: spec.hue,
			forkPath: `M ${xs} ${parentY} V ${round(y - corner)} Q ${xs} ${y} ${lineFrom} ${y}`,
			linePath: `M ${lineFrom} ${y} H ${lineTo}`,
			mergePath: done ? `M ${lineTo} ${y} Q ${xe} ${y} ${xe} ${round(y - corner)} V ${parentY}` : null,
			y,
			x1: xs,
			x2: xe,
			start: { x: xs, y },
			merge: done ? { x: xe, y: parentY, check: `M ${round(xe - 3)} ${parentY} L ${round(xe - 1)} ${round(parentY + 2.5)} L ${round(xe + 3.5)} ${round(parentY - 2.5)}` } : null,
			tip: done ? null : { x: xe, y },
			labelTitle: truncate(spec.title, Math.max(4, Math.floor(titleRoom / CHAR_PX))),
			labelX,
			markX: span.depth > 0 ? labelX - LABEL_INDENT + 2 : null,
			progressX: LABEL_W - LABEL_PAD,
			labelY: round(more ? y - 2 : y + 4),
			more,
			moreY: round(y + 11),
			leaves,
			budMore,
		};
	});

	const trunkNodes = nodesOf(projectTasks, { y: TRUNK_Y, xOfTask: xOfTask('project'), untimedDoneX: trunkX1, budX: round(todayX - 14), keyPrefix: 'project', hrefOf: (task) => taskHash(String(task.id)), budMoreHref: '#tasks' });
	return {
		empty: specs.length === 0 && projectTasks.length === 0,
		width,
		height: round(laneY(ordered.length) + ROW_H * 0.6),
		axisHeight: AXIS_H,
		labelWidth: LABEL_W,
		scale,
		ticks: slotTicks(events.map((event) => event.ms), xAt, step),
		today: { x: todayX, label: 'Today' },
		trunk: { y: TRUNK_Y, x1: trunkX1, x2: todayX, ...trunkNodes },
		branches,
	};
}
