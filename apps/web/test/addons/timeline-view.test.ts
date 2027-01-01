// The project page's Map tab as a tree timeline with no DOM: the event axis (one evenly spaced slot per event in time order, idle time cut out)
// and its marks, the zoom, the fixed label column, where each plan's branch starts and ends, where each task's node stands (its own slot, on its
// line, never grouped), the project's own tasks on the trunk and the buds row (apps/web/ui/addons/map/timeline-view.ts).
import assert from 'node:assert/strict';
import { describe, test } from 'bun:test';
import type { ProjectMapPlan, ProjectMapTask, Task } from '../../ui/lib/types.ts';
import { CUT_MS, HUES, LABEL_W, MAX_ZOOMED_INNER, MIN_STEP, ZOOM_LEVELS, anchoredScrollLeft, clampZoom, formatWhen, formatZoom, initialMapView, slotAtX, slotTicks, timelineModel, xAtSlot, zoomIn, zoomOut } from '../../ui/addons/map/timeline-view.ts';

// Local times, because the ticks and the labels use the viewer's time zone.
const at = (day: number, hour = 12): string => new Date(2026, 10, day, hour, 0).toISOString();
const NOW = new Date(2026, 10, 26, 12, 0).getTime();
const ms = (iso: string): number => Date.parse(iso);
/** The x of slot `slot` in a built model, rounded as the model rounds. */
/** The x of the newest slot, today: the left edge of the chart area, right after the label column and any room for buds. */
const chartLeft = (built: { scale: { left: number } }): number => built.scale.left;
const slotX = (built: { scale: Parameters<typeof xAtSlot>[0] }, slot: number): number => Math.round(xAtSlot(built.scale, slot) * 10) / 10;
const task = (id: string, fields: Partial<ProjectMapTask> = {}): ProjectMapTask => ({ id, title: `Title ${id}`, status: 'pending', ...fields });
const plan = (id: string, tasks: ProjectMapTask[], fields: Partial<ProjectMapPlan> = {}): ProjectMapPlan => ({ id, title: `Plan ${id}`, status: 'active', tasks, more: 0, ...fields });
const model = (plans: ProjectMapPlan[], extra: { projectTasks?: Task[]; own?: { startedAt?: string; at: Record<string, string> }; width?: number; zoom?: number } = {}) =>
	timelineModel({ plans, projectTasks: extra.projectTasks ?? [], ...(extra.own ? { own: extra.own } : {}), projectTitle: 'Proj', now: NOW, width: extra.width ?? 1000, ...(extra.zoom ? { zoom: extra.zoom } : {}) });
const branch = (built: ReturnType<typeof model>, key: string) => {
	const found = built.branches.find((entry) => entry.key === key);
	assert.ok(found, `branch ${key}`);
	return found;
};
const leaf = (built: ReturnType<typeof model>, key: string, id: string) => {
	const found = branch(built, key).leaves.find((entry) => entry.id === id);
	assert.ok(found, `leaf ${id}`);
	return found;
};

describe('which view opens', () => {
	test('a remembered choice wins; otherwise the tree, and the lanes below 640 px of frame width', () => {
		assert.equal(initialMapView(null, 1200), 'tree');
		assert.equal(initialMapView(null, 639), 'lanes');
		assert.equal(initialMapView(null, 640), 'tree');
		assert.equal(initialMapView('lanes', 1200), 'lanes');
		assert.equal(initialMapView('tree', 400), 'tree');
		assert.equal(initialMapView('junk', 400), 'lanes');
	});
});

describe('the event axis', () => {
	test('every event takes the next evenly spaced slot in time order, whatever time lies between: a start, the tasks, the done, then now', () => {
		const built = model([plan('a', [task('a-1', { status: 'done', at: at(10, 13) }), task('a-2', { status: 'done', at: at(24) })], { status: 'done', startedAt: at(10, 12), doneAt: at(25) })]);
		const a = branch(built, 'plan:a');
		const xs = [a.x1, leaf(built, 'plan:a', 'a-1').x, leaf(built, 'plan:a', 'a-2').x, a.x2, built.today.x];
		assert.deepEqual(xs, [0, 1, 2, 3, 4].map((slot) => slotX(built, slot)));
		assert.equal(built.scale.count, 5);
		assert.ok(xs.every((x, index) => index === 0 || x < (xs[index - 1] ?? 0)), 'newest at the left: every later event is further left');
		const [start = 0, first = 0, second = 0] = xs;
		assert.equal(start - first, first - second, 'an hour and two weeks take the same room');
	});

	test('today is at the left edge of the chart area and the first event at its right; the trunk spans it', () => {
		const built = model([plan('a', [task('a-1', { status: 'done', at: at(20) })], { startedAt: at(18) })]);
		assert.equal(built.today.x, chartLeft(built));
		assert.ok(built.today.x >= LABEL_W, 'right after the label column');
		assert.equal(built.trunk.x1, built.scale.left + built.scale.inner);
		assert.equal(built.branches[0]?.x1, built.trunk.x1);
		assert.ok(built.trunk.x1 < built.width);
		assert.ok((built.branches[0]?.x1 ?? 0) > built.today.x, 'older than today means further right');
		assert.equal(built.today.x, built.trunk.x2);
		assert.equal(built.today.label, 'Today');
	});

	test('a few events spread to fill the frame; many keep at least the minimum step and the chart scrolls', () => {
		const few = model([plan('a', [], { startedAt: at(25) })], { width: 600 });
		assert.equal(few.width, 600);
		const many = model([plan('a', Array.from({ length: 80 }, (_, index) => task(`t-${index}`, { status: 'done', at: at(21, index % 20) })), { startedAt: at(20) })], { width: 600 });
		assert.equal(many.scale.step, MIN_STEP);
		assert.ok(many.width > 600);
	});

	test('with no times at all, a plan starts in the first slot and now takes the next', () => {
		const built = model([plan('a', [task('a-1')])]);
		assert.equal(built.scale.count, 2);
		assert.equal(branch(built, 'plan:a').x1, built.trunk.x1);
		assert.equal(built.today.x, slotX(built, 1));
	});

	test('a slot turns into an x and back, held inside the axis', () => {
		const { scale } = model([plan('a', [task('a-1', { status: 'done', at: at(22) })], { startedAt: at(20) })]);
		assert.equal(slotAtX(scale, xAtSlot(scale, 1)), 1);
		assert.equal(slotAtX(scale, xAtSlot(scale, 1) - scale.step / 2), 1.5);
		assert.equal(xAtSlot(scale, -3), scale.left + scale.inner, 'before the oldest slot is held at the oldest');
		assert.equal(xAtSlot(scale, scale.count - 1), scale.left, 'the newest slot is at the left');
		assert.equal(slotAtX(scale, scale.left + scale.inner + 500), 0);
		assert.equal(slotAtX(scale, scale.left - 500), scale.count - 1);
	});
});

describe('zoom levels', () => {
	test('the levels are 1 (Fit) to 24, and next, previous and clamp stay on them', () => {
		assert.deepEqual([...ZOOM_LEVELS], [1, 1.5, 2, 3, 4, 6, 8, 12, 16, 24]);
		assert.equal(zoomIn(1), 1.5);
		assert.equal(zoomIn(8), 12);
		assert.equal(zoomIn(24), 24);
		assert.equal(zoomOut(24), 16);
		assert.equal(zoomOut(1.5), 1);
		assert.equal(zoomOut(1), 1);
		assert.equal(clampZoom(0.2), 1);
		assert.equal(clampZoom(100), 24);
		assert.equal(clampZoom(5), 4, 'a value between levels takes the nearest');
		assert.equal(clampZoom(Number.NaN), 1);
		assert.equal(zoomIn(5), 6, 'next from a value between levels starts at its nearest');
	});

	test('the level reads as a percentage', () => {
		assert.equal(formatZoom(1), '100%');
		assert.equal(formatZoom(1.5), '150%');
		assert.equal(formatZoom(24), '2400%');
	});
});

describe('zoom on the layout', () => {
	const plans = [plan('a', [], { startedAt: at(25) })];

	test('the time axis is as many times wider as the level, rows and node sizes stay', () => {
		const fit = model(plans, { width: 1000 });
		const twice = model(plans, { width: 1000, zoom: 2 });
		assert.equal(twice.scale.inner, fit.scale.inner * 2);
		assert.equal(twice.height, fit.height);
		assert.equal(twice.width - twice.scale.inner, fit.width - fit.scale.inner, 'only the axis grows');
	});

	test('a zoomed axis is capped at 24000 px', () => {
		const huge = model(plans, { width: 6000, zoom: 24 });
		assert.equal(huge.scale.inner, MAX_ZOOMED_INNER);
	});

	test('every node has its own slot, so no two nodes of a row overlap, at Fit or zoomed', () => {
		const tasks = Array.from({ length: 30 }, (_, index) => task(`c-${index}`, { status: 'done', at: at(22, 10) }));
		for (const zoom of [1, 8]) {
			const leaves = branch(model([plan('a', tasks, { startedAt: at(20) })], { zoom }), 'plan:a').leaves;
			assert.equal(leaves.length, 30);
			for (const [index, one] of leaves.entries()) {
				const next = leaves[index + 1];
				if (next) assert.ok(one.x - next.x >= one.r + next.r, `${one.id} and ${next.id} at ${zoom}`);
			}
		}
	});
});

describe('axis marks', () => {
	const hour = (day: number, h: number, m = 0): number => new Date(2026, 10, day, h, m).getTime();
	const xEvery = (step: number) => (slot: number): number => slot * step;

	test('a date on the first slot of each day; the other slots of the day carry none at a small step', () => {
		const ticks = slotTicks([hour(20, 9), hour(20, 10), hour(20, 11), hour(21, 8), hour(21, 9)], xEvery(50), 12);
		assert.deepEqual(ticks.filter((tick) => !tick.cut).map((tick) => [tick.x, tick.label]), [[0, 'Nov 20'], [150, 'Nov 21']]);
	});

	test('with x running from right to left (newest at the left), a label keeps its room and a date stands on a day\'s first slot', () => {
		const ticks = slotTicks([hour(20, 9), hour(21, 9), hour(22, 9)], (slot) => 100 - slot * 30, 30);
		assert.deepEqual(ticks.filter((tick) => !tick.cut).map((tick) => [tick.x, tick.label]), [[100, 'Nov 20'], [70, ''], [40, 'Nov 22']]);
	});

	test('a cut halfway between two slots more than six hours apart, dashed and with no text; a shorter gap has none', () => {
		const ticks = slotTicks([hour(20, 9), hour(20, 14), hour(20, 21)], xEvery(50), 12);
		const cuts = ticks.filter((tick) => tick.cut);
		assert.deepEqual(cuts.map((tick) => [tick.x, tick.label]), [[75, '']]);
		assert.equal(hour(20, 21) - hour(20, 14) > CUT_MS, true);
		assert.equal(hour(20, 14) - hour(20, 9) > CUT_MS, false);
	});

	test('at 44 px a slot or more, a slot whose hour differs from the one before carries its time', () => {
		const ticks = slotTicks([hour(20, 9, 5), hour(20, 9, 40), hour(20, 10, 15), hour(21, 8)], xEvery(60), 60);
		assert.deepEqual(ticks.filter((tick) => !tick.cut).map((tick) => tick.label), ['Nov 20', '10:15', 'Nov 21']);
	});

	test('labels never run into each other: a mark too close to the last label keeps its line but no text', () => {
		const ticks = slotTicks([hour(20, 9), hour(21, 9), hour(22, 9)], xEvery(30), 30);
		assert.deepEqual(ticks.filter((tick) => !tick.cut).map((tick) => tick.label), ['Nov 20', '', 'Nov 22']);
	});

	test('the model follows its step: the same events show times only when zoomed in far', () => {
		const plans = [plan('a', [task('a-1', { status: 'done', at: at(25, 9) }), task('a-2', { status: 'done', at: at(25, 10) })], { startedAt: at(25, 8) })];
		assert.ok(model(plans, { width: 300 }).ticks.every((tick) => !/^\d\d:\d\d$/.test(tick.label)));
		assert.ok(model(plans, { width: 300, zoom: 24 }).ticks.some((tick) => /^\d\d:\d\d$/.test(tick.label)));
	});
});

describe('the zoom anchor', () => {
	const plans = [plan('a', Array.from({ length: 20 }, (_, index) => task(`a-${index}`, { status: 'done', at: at(2 + index) })), { startedAt: at(1) })];

	test('the slot under the pointer stays under it after the new layout', () => {
		const before = model(plans, { width: 1000 });
		const after = model(plans, { width: 1000, zoom: 4 });
		const offset = 600;
		const slot = slotAtX(before.scale, 0 + offset);
		const scroll = anchoredScrollLeft(after.scale, slot, offset, after.width, 1000);
		assert.ok(Math.abs(xAtSlot(after.scale, slot) - scroll - offset) <= 1);
	});

	test('a scrolled frame anchors on the slot at its scroll plus the offset', () => {
		const before = model(plans, { width: 1000, zoom: 2 });
		const after = model(plans, { width: 1000, zoom: 3 });
		const slot = slotAtX(before.scale, 700 + 450);
		const scroll = anchoredScrollLeft(after.scale, slot, 450, after.width, 1000);
		assert.ok(Math.abs(xAtSlot(after.scale, slot) - scroll - 450) <= 1);
	});

	test('the scroll is held inside what can scroll: not below 0, not past the chart\'s end', () => {
		const after = model(plans, { width: 1000, zoom: 4 });
		assert.equal(anchoredScrollLeft(after.scale, after.scale.count - 1, 800, after.width, 1000), 0, 'today, the left edge, anchors at 0');
		assert.equal(anchoredScrollLeft(after.scale, 0, 0, after.width, 1000), after.width - 1000, 'the oldest slot, at the right end');
		const fit = model([plan('a', [], { startedAt: at(24) })], { width: 1000 });
		assert.equal(fit.width, 1000);
		assert.equal(anchoredScrollLeft(fit.scale, 0, 0, fit.width, 1000), 0, 'a chart no wider than the frame never scrolls');
	});
});

describe('branches', () => {
	test('the trunk runs along the whole span, from the earliest activity to today', () => {
		const built = model([plan('a', [], { startedAt: at(24) }), plan('b', [task('b-1', { status: 'done', at: at(20) })])]);
		assert.equal(built.trunk.x1, built.scale.left + built.scale.inner);
		assert.equal(built.trunk.x2, built.today.x);
		assert.ok(built.trunk.x2 < built.trunk.x1, 'the trunk starts at the right and ends at today on the left');
	});

	test('an active plan forks off the trunk and runs to an open tip at today; a done plan merges back at its done time with a check', () => {
		const built = model([
			plan('act', [], { startedAt: at(20) }),
			plan('fin', [task('f-1', { status: 'done', at: at(22) })], { status: 'done', startedAt: at(20), doneAt: at(23) }),
		]);
		const active = branch(built, 'plan:act');
		assert.equal(active.x2, built.today.x);
		assert.equal(active.merge, null);
		assert.equal(active.mergePath, null);
		assert.deepEqual(active.tip, { x: active.x2, y: active.y });
		assert.ok(active.forkPath.startsWith(`M ${active.x1} ${built.trunk.y} `), 'forks off the trunk');
		const finished = branch(built, 'plan:fin');
		assert.ok(finished.x2 > built.today.x, 'a done plan ends before today: further right');
		assert.equal(finished.tip, null);
		assert.equal(finished.quiet, true);
		assert.ok(finished.mergePath?.startsWith(`M ${finished.x2 + 5} ${finished.y} `), 'the merge leaves the end of the line');
		assert.ok(finished.mergePath?.endsWith(`V ${built.trunk.y}`), 'and rises straight back to the trunk');
	});

	test('a plan drops from the trunk at its start and rises back at its done time, both straight; its start dot is on its row, its done circle on the trunk', () => {
		const built = model([
			plan('act', [], { startedAt: at(20) }),
			plan('fin', [], { status: 'done', startedAt: at(21), doneAt: at(23) }),
		]);
		const slots = { actStart: 0, finStart: 1, finDone: 2 };
		for (const key of ['plan:act', 'plan:fin']) {
			const one = branch(built, key);
			assert.deepEqual(one.start, { x: one.x1, y: one.y });
			assert.equal(one.forkPath, `M ${one.x1} ${built.trunk.y} V ${one.y - 5} Q ${one.x1} ${one.y} ${one.x1 - 5} ${one.y}`, 'straight down at the start time, a rounded corner into the row');
			assert.ok(one.linePath.startsWith(`M ${one.x1 - 5} ${one.y} `));
		}
		const finished = branch(built, 'plan:fin');
		assert.equal(finished.x1, slotX(built, slots.finStart));
		assert.equal(finished.x2, slotX(built, slots.finDone));
		assert.equal(finished.mergePath, `M ${finished.x2 + 5} ${finished.y} Q ${finished.x2} ${finished.y} ${finished.x2} ${finished.y - 5} V ${built.trunk.y}`);
		assert.deepEqual([finished.merge?.x, finished.merge?.y], [finished.x2, built.trunk.y], 'the done circle is on the main line, at the done time');
		assert.ok(finished.merge?.check.startsWith(`M ${finished.x2 - 3} ${built.trunk.y} `), 'the check is drawn on the circle');
	});

	test('a done plan with no done time ends in the slot after its last leaf; a line always holds every node, so none is off its line', () => {
		const built = model([plan('fin', [task('f-1', { status: 'done', at: at(24) })], { status: 'done', startedAt: at(20) })]);
		assert.equal(branch(built, 'plan:fin').x2, slotX(built, 2));
		assert.equal(leaf(built, 'plan:fin', 'f-1').x, slotX(built, 1));
		const odd = model([plan('fin', [task('f-0', { status: 'done', at: at(19) }), task('f-1', { status: 'done', at: at(24) })], { status: 'done', startedAt: at(20), doneAt: at(21) })]);
		const fin = branch(odd, 'plan:fin');
		for (const entry of fin.leaves) assert.ok(entry.x < fin.x1 && entry.x > fin.x2, entry.id);
	});

	test('every plan has its own row, newest activity first from the top, 34 px apart under the trunk, even when plans do not overlap', () => {
		const built = model([
			plan('one', [], { status: 'done', startedAt: at(10), doneAt: at(12) }),
			plan('two', [], { status: 'done', startedAt: at(14), doneAt: at(16) }),
			plan('three', [], { startedAt: at(11) }),
			plan('four', [], { startedAt: at(18) }),
		], { width: 1400 });
		assert.deepEqual(['four', 'two', 'one', 'three'].map((id) => branch(built, `plan:${id}`).y), [86, 120, 154, 188]);
		assert.deepEqual(built.branches.map((entry) => entry.key), ['plan:four', 'plan:two', 'plan:one', 'plan:three']);
		assert.equal(built.trunk.y, 52);
	});

	test('rows are newest first by the latest of a plan\'s start, done and task times; a root counts its sub plans, which sort newest first under it', () => {
		const built = model([
			plan('old', [task('o-1', { status: 'done', at: at(12) })], { startedAt: at(10) }),
			plan('root', [], { startedAt: at(11) }),
			plan('fresh', [task('f-1', { status: 'done', at: at(24) })], { startedAt: at(20) }),
			plan('sub-a', [], { parent: 'root', startedAt: at(14) }),
			plan('sub-b', [], { parent: 'root', startedAt: at(16) }),
			plan('none', []),
		]);
		assert.deepEqual(built.branches.map((entry) => entry.key), ['plan:fresh', 'plan:root', 'plan:sub-b', 'plan:sub-a', 'plan:old', 'plan:none']);
		const root = branch(built, 'plan:root');
		for (const key of ['plan:sub-a', 'plan:sub-b']) assert.ok(branch(built, key).y > root.y, `${key} drops from its parent's row, down`);
		for (const entry of built.branches) assert.ok(entry.y > built.trunk.y);
	});

	test('a sub plan follows its parent\'s row, whatever the order it came in', () => {
		const built = model([
			plan('root', [], { startedAt: at(20) }),
			plan('other', [], { startedAt: at(21) }),
			plan('sub', [], { parent: 'root', startedAt: at(22) }),
		]);
		assert.deepEqual(built.branches.map((entry) => entry.key), ['plan:root', 'plan:sub', 'plan:other']);
	});

	test('a plan with no start time starts at its first leaf; a sub plan forks off its parent branch and never starts before it', () => {
		const built = model([
			plan('root', [], { startedAt: at(21) }),
			plan('sub', [task('s-1', { status: 'done', at: at(22) })], { parent: 'root', startedAt: at(19), status: 'done', doneAt: at(24) }),
			plan('loose', [task('l-1', { status: 'done', at: at(23) })]),
		]);
		const root = branch(built, 'plan:root');
		const sub = branch(built, 'plan:sub');
		assert.ok(Math.abs(root.x1 - sub.x1 - built.scale.step) < 0.2, 'held at its parent\'s start: the slot right after it');
		assert.ok(sub.forkPath.startsWith(`M ${sub.x1} ${root.y} `), 'the fork starts on the parent branch');
		assert.ok(sub.mergePath?.endsWith(`V ${root.y}`), 'and merges back into it');
		assert.equal(sub.merge?.y, root.y, 'its done circle on the parent\'s line');
		const loose = branch(built, 'plan:loose');
		assert.ok(Math.abs(loose.x1 - leaf(built, 'plan:loose', 'l-1').x - built.scale.step) < 0.2, 'it takes the slot just before its first leaf');
		assert.ok(loose.forkPath.startsWith(`M ${loose.x1} ${built.trunk.y} `), 'a root plan forks off the trunk');
	});

	test('each plan has one color, cycling through the palette', () => {
		const built = model(Array.from({ length: HUES + 1 }, (_, index) => plan(`p${index}`, [], { startedAt: at(20) })), { projectTasks: [{ id: 'p-1', title: 'Own', status: 'pending' }] as Task[] });
		assert.deepEqual(built.branches.map((entry) => entry.hue).sort(), [0, 0, 1, 2, 3, 4, 5]);
	});

	test('the project\'s own tasks are nodes on the trunk itself, not a row of their own, and link to the Tasks tab', () => {
		const projectTasks = [{ id: 'p-1', title: 'Own', status: 'done' }, { id: 'p-2', title: 'Next', status: 'pending' }, { id: 'p-3', title: 'Now', status: 'running' }] as Task[];
		const built = model([plan('a', [], { startedAt: at(20) })], { projectTasks, own: { startedAt: at(19), at: { 'p-1': at(21), 'p-3': at(25) } } });
		assert.deepEqual(built.branches.map((entry) => entry.key), ['plan:a']);
		assert.equal(built.trunk.x1, built.scale.left + built.scale.inner, 'the project\'s first record starts the span');
		const own = (id: string) => {
			const found = built.trunk.leaves.find((entry) => entry.id === id);
			assert.ok(found, id);
			return found;
		};
		assert.deepEqual([own('p-1').x, own('p-1').y], [slotX(built, 2), built.trunk.y], 'after the project\'s start and the plan\'s');
		assert.equal(own('p-1').href, '#tasks/p-1');
		assert.equal(own('p-3').current, true);
		assert.equal(own('p-2').bud, true);
		assert.ok(own('p-2').x < built.today.x, 'a project task not started is a bud after today, toward the left');
		assert.equal(built.trunk.budMore, null);
	});

	test('ten plans take ten rows of 34 px: the chart is as tall as its rows', () => {
		const plans = Array.from({ length: 10 }, (_, index) => plan(`p${index}`, [], { status: 'done', startedAt: at(1 + index * 2), doneAt: at(2 + index * 2) }));
		const built = model(plans, { width: 1400 });
		assert.equal(new Set(built.branches.map((entry) => entry.y)).size, 10);
		assert.ok(built.height > 52 + 10 * 34 && built.height < 52 + 11 * 34 + 20);
	});

	test('no plans and no project tasks is empty; project tasks alone are not', () => {
		assert.equal(model([]).empty, true);
		const own = model([], { projectTasks: [{ id: 'p-1', title: 'Own', status: 'pending' }] as Task[] });
		assert.equal(own.empty, false);
		assert.deepEqual(own.branches, []);
	});
});

describe('the label column', () => {
	test('a row\'s label is its title cut to fit with done over total, centered on the row line; the full title stays on the branch', () => {
		const long = 'x'.repeat(40);
		const built = model([plan('a', [task('a-1', { status: 'done', at: at(22) }), task('a-2'), task('a-3', { status: 'draft' })], { startedAt: at(20), title: long })]);
		const first = branch(built, 'plan:a');
		assert.ok(first.labelTitle.endsWith('…'));
		assert.ok(first.labelTitle.length * 7 + first.progress.length * 7 + 24 <= LABEL_W, 'inside the column');
		assert.equal(first.title, long);
		assert.equal(first.href, '/plan/a');
		assert.equal(first.progress, '1/2');
		assert.equal(first.progressX, LABEL_W - 8);
		assert.equal(first.ariaLabel, `${long}: 1 of 2 tasks done`);
		assert.equal(first.labelX, 8);
		assert.equal(first.labelY, first.y + 4, 'on the row\'s line');
		assert.equal(built.labelWidth, LABEL_W);
	});

	test('a short title is shown whole', () => {
		assert.equal(branch(model([plan('a', [], { startedAt: at(20), title: 'Short' })]), 'plan:a').labelTitle, 'Short');
	});

	test('a sub plan is indented under its parent with a tree mark; a root has none', () => {
		const built = model([plan('root', [], { startedAt: at(20) }), plan('sub', [], { parent: 'root', startedAt: at(21) })]);
		const root = branch(built, 'plan:root');
		const sub = branch(built, 'plan:sub');
		assert.equal(root.markX, null);
		assert.ok(sub.labelX > root.labelX);
		assert.ok(sub.markX !== null && sub.markX < sub.labelX && sub.markX >= root.labelX - 8);
	});

	test('the trunk has no label in the column: the page is the project\'s', () => {
		const built = model([plan('a', [], { startedAt: at(20) })]);
		assert.deepEqual(Object.keys(built.trunk).sort(), ['budMore', 'leaves', 'x1', 'x2', 'y']);
	});

	test('tasks the cap left out are a note under the title, which moves up to make room', () => {
		const capped = branch(model([plan('a', [], { startedAt: at(20), more: 3 })]), 'plan:a');
		assert.equal(capped.more, '+3 more tasks not shown');
		assert.ok(capped.labelY < capped.y + 4 && capped.moreY > capped.y);
		assert.equal(branch(model([plan('a', [], { startedAt: at(20), more: 1 })]), 'plan:a').more, '+1 more task not shown');
	});
});

describe('nodes', () => {
	const tasks = [
		task('d', { status: 'done', at: at(22) }),
		task('r', { status: 'running', at: at(24) }),
		task('w', { status: 'waiting-user', at: at(23) }),
		task('p'),
		task('rd', { manifestStatus: 'ready' }),
		task('bl', { status: 'blocked' }),
		task('dr', { status: 'draft' }),
		task('nt', { status: 'done' }),
	];
	const built = model([plan('a', tasks, { startedAt: at(20) })]);

	test('done, running and waiting tasks stand at their time on the row line, in time order', () => {
		const xs = ['d', 'w', 'r'].map((id) => leaf(built, 'plan:a', id).x);
		assert.deepEqual(xs, [...xs].sort((a, b) => b - a), 'older is further right');
		const a = branch(built, 'plan:a');
		for (const id of ['d', 'w', 'r']) assert.equal(leaf(built, 'plan:a', id).y, a.y, id);
		assert.equal(leaf(built, 'plan:a', 'r').bud, false);
		assert.deepEqual(['d', 'r', 'w'].map((id) => leaf(built, 'plan:a', id).r), [4, 6, 6], 'done nodes are small, current ones larger');
		assert.deepEqual(['d', 'r', 'w'].map((id) => leaf(built, 'plan:a', id).current), [false, true, true]);
		assert.equal(leaf(built, 'plan:a', 'd').at, at(22));
	});

	test('tasks not started are buds in one straight row after the branch tip; a done task with no time is not a bud; drafts are left out', () => {
		const a = branch(built, 'plan:a');
		const buds = a.leaves.filter((entry) => entry.bud);
		assert.deepEqual(buds.map((entry) => entry.id), ['p', 'rd', 'bl']);
		assert.ok(buds.every((entry) => entry.x < a.x2));
		assert.ok(buds.every((entry) => entry.y === a.y), 'on the line');
		assert.ok(buds.every((entry) => entry.r < 4), 'buds are small');
		assert.deepEqual(buds.slice(1).map((entry, index) => entry.x - (buds[index]?.x ?? 0)), [-10, -10], 'at a fixed spacing, each one further left');
		assert.equal(leaf(built, 'plan:a', 'nt').x, a.start.x, 'an active plan keeps it at its start');
		assert.equal(a.budMore, null);
		assert.equal(a.leaves.some((entry) => entry.id === 'dr'), false);
		assert.equal(leaf(built, 'plan:a', 'p').at, null);
	});

	test('past five buds the row shows five and a "+N" note that lists the rest', () => {
		const many = model([plan('a', Array.from({ length: 8 }, (_, index) => task(`n-${index}`)), { startedAt: at(20) })]);
		const a = branch(many, 'plan:a');
		const buds = a.leaves.filter((entry) => entry.bud);
		assert.equal(buds.length, 5);
		assert.equal(a.budMore?.text, '+3');
		assert.equal(a.budMore?.y, a.y);
		assert.ok((a.budMore?.x ?? Number.POSITIVE_INFINITY) < (buds.at(-1)?.x ?? 0));
		assert.ok(a.budMore?.label.startsWith('3 more tasks not started: n-5: Title n-5'));
		assert.ok(a.budMore!.x - 40 >= LABEL_W, 'the chart has room for it right of the label column');
	});

	test('buds of a done plan sit at its end, not at today', () => {
		const done = model([plan('f', [task('b')], { status: 'done', startedAt: at(20), doneAt: at(22) })]);
		const f = branch(done, 'plan:f');
		assert.ok(leaf(done, 'plan:f', 'b').x > done.today.x);
		assert.ok(leaf(done, 'plan:f', 'b').x < f.x2);
	});

	test('a node keeps the lanes view\'s look, mark and tooltip, and links to its plan page', () => {
		const rejected = model([plan('a', [task('i-1', { status: 'waiting-user', kind: 'improvement', improvementState: 'rejected', at: at(22) }), task('v-1', { status: 'done', kind: 'verify', at: at(23) })], { startedAt: at(20) })]);
		const i = leaf(rejected, 'plan:a', 'i-1');
		assert.equal(i.look, 'rejected');
		assert.equal(i.mark, 'improvement');
		assert.equal(i.label, `i-1: Title i-1 (Rejected, improvement task), waiting since ${formatWhen(at(22))}`);
		assert.equal(i.href, '/plan/a');
		const v = leaf(rejected, 'plan:a', 'v-1');
		assert.equal(v.label, `v-1: Title v-1 (Done, verify task), finished ${formatWhen(at(23))}`);
		assert.equal(leaf(built, 'plan:a', 'p').label, 'p: Title p (Pending), not started');
		assert.equal(leaf(built, 'plan:a', 'rd').look, 'ready');
	});

	test('a time after now or before the start is held inside the chart', () => {
		const odd = model([plan('a', [task('x', { status: 'done', at: new Date(2027, 0, 1).toISOString() })], { startedAt: at(20) })]);
		assert.equal(leaf(odd, 'plan:a', 'x').x, slotX(odd, odd.scale.count - 2), 'held at now: the slot before now\'s own');
	});
});

describe('close nodes', () => {
	test('tasks done together are one node each, each in its own slot on the line, never grouped', () => {
		const many = Array.from({ length: 12 }, (_, index) => task(`c-${String(index).padStart(2, '0')}`, { status: 'done', at: at(22, 10) }));
		const built = model([plan('a', [...many, task('r-1', { status: 'running', at: at(25) })], { startedAt: at(20) })]);
		const a = branch(built, 'plan:a');
		assert.equal(a.leaves.length, 13);
		const done = a.leaves.filter((one) => one.look === 'done');
		assert.deepEqual(done.map((entry) => entry.x), done.map((_, index) => slotX(built, 1 + index)), 'side by side in slots after the start, in id order');
		for (const entry of done) {
			assert.deepEqual([entry.y, entry.r], [a.y, 4], entry.id);
			assert.equal(entry.href, '/plan/a');
			assert.ok(entry.label.startsWith(`${entry.id}: Title ${entry.id} (Done), finished `));
		}
	});
});

test('the Tree view draws its zoom controls: zoom out, the level, zoom in and Fit', async () => {
	const { readFileSync } = await import('node:fs');
	const path = await import('node:path');
	const { fileURLToPath } = await import('node:url');
	const source = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'ui', 'addons', 'map', 'ProjectMapTab.svelte'), 'utf8');
	for (const label of ['Zoom out', 'Zoom in', 'Fit the whole time span']) assert.match(source, new RegExp(`aria-label="${label}"`));
	assert.match(source, /formatZoom\(zoom\)/);
});

test('the Tree view pans by dragging the chart (not a link, not touch) and highlights the plan under the pointer or focus', async () => {
	const { readFileSync } = await import('node:fs');
	const path = await import('node:path');
	const { fileURLToPath } = await import('node:url');
	const ui = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
	const source = readFileSync(path.join(ui, 'ui', 'addons', 'map', 'ProjectMapTab.svelte'), 'utf8');
	const css = readFileSync(path.join(ui, 'public', 'style.css'), 'utf8');
	assert.match(source, /onpointerdown=\{startDrag\}/);
	assert.match(source, /closest\('a'\)/, 'a press on a link opens it, never drags');
	assert.match(source, /pointerType === 'touch'/, 'touch keeps the browser scrolling');
	assert.match(source, /onfocusin=\{\(\) => hoverStart\(branch\.key\)\}/, 'the keyboard focus highlights too');
	assert.match(source, /<path class="tl-hit" d=\{branch\.linePath\} \/>/, 'the branch line itself is a target');
	assert.match(source, /<rect class="tl-label-hit"/, 'the label cell is a target');
	assert.match(css, /\.tl-row-band \{[^}]*pointer-events: none;/, 'the empty rest of the row is not a target');
	assert.equal((source.match(/onpointerenter=\{\(\) => hoverStart\(branch\.key\)\}/g) ?? []).length, 3, 'line, label and nodes, and nothing else');
	assert.match(css, /\.tl\.has-hot \.tl-branch:not\(\.is-hot\) \{ opacity: 0\.3; \}/);
	assert.match(css, /prefers-reduced-motion: reduce/);
});

describe('the nodes add up to the label column', () => {
	test('a running task at the same time as done ones is its own node, drawn last so it shows over them', () => {
		const built = model([plan('a', [task('a-3', { status: 'running', at: at(25, 11) }), task('a-1', { status: 'done', at: at(25, 11) }), task('a-2', { status: 'done', at: at(25, 11) })], { startedAt: at(20) })]);
		const a = branch(built, 'plan:a');
		assert.equal(a.progress, '2/3');
		assert.deepEqual(a.leaves.map((entry) => entry.id), ['a-1', 'a-2', 'a-3']);
	});

	test('the done nodes of every row add up to its done count, at any zoom', () => {
		const tasks = Array.from({ length: 30 }, (_, index) => task(`t-${index}`, { status: index % 5 === 0 ? 'running' : index % 7 === 0 ? 'waiting-user' : 'done', at: at(21 + (index % 5), 8 + (index % 9)) }));
		for (const zoom of [1, 4, 24]) {
			const a = branch(model([plan('a', tasks, { startedAt: at(20) })], { zoom }), 'plan:a');
			const doneNodes = a.leaves.filter((entry) => entry.look === 'done').length;
			assert.equal(`${doneNodes}/${tasks.length}`, a.progress, `zoom ${zoom}`);
		}
	});

	test('a done task with no recorded time is a done node where its plan was marked done, never a not-started bud', () => {
		const built = model([plan('a', [task('a-1', { status: 'done', at: at(22) }), task('a-2', { status: 'done' })], { startedAt: at(20), doneAt: at(24), status: 'done' })]);
		const a = branch(built, 'plan:a');
		const untimed = leaf(built, 'plan:a', 'a-2');
		assert.equal(untimed.bud, false);
		assert.equal(untimed.look, 'done');
		assert.equal(untimed.x, a.x2);
		assert.match(untimed.label, /\(Done\), time not recorded$/);
		assert.equal(a.leaves.some((entry) => entry.bud), false);
	});
});
