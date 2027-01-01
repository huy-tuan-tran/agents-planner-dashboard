// The autopilot view the pages get (apps/server/src/addons/autopilot/autopilot.ts, autopilotView): each take of the switch file carries its card's title, joined
// from the inbox the server holds (the project's own or the plan's), and none when the card is gone, so the page falls back to the option
// (specs/core/data-and-inbox.md, "Autopilot: the banner's What it took").
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, test } from 'bun:test';
import { overrideAddonForTests } from '@agent-planner/core/domain/addons.ts';
import { autopilotSwitchPath } from '@agent-planner/core/storage/autopilot-switch.ts';
import { projectScope } from '@agent-planner/core/storage/locations.ts';
import { autopilotView } from '../../src/addons/autopilot/autopilot.ts';
import { autopilotViewOf, markTakeReopened } from '../../src/addons/installed.ts';
import { createDashboardContext } from '../../src/context.ts';
import type { InboxItem, PlanRuntime } from '../../src/types.ts';

const folders: string[] = [];
afterAll(() => {
	for (const folder of folders) rmSync(folder, { recursive: true, force: true });
});

const take = (item: string, plan: string, kind: string, option: string) => ({ item, plan, task: '', kind, option, optionsHash: 'x', progress: '', at: '2026-12-03T06:00:00.000Z' });
const runtimeWith = (items: Pick<InboxItem, 'id' | 'title'>[]): PlanRuntime => ({ pending: items }) as unknown as PlanRuntime;

test("a take whose card exists carries the card's title; a take whose card is gone or whose plan is not loaded carries none", () => {
	const repoRoot = mkdtempSync(path.join(os.tmpdir(), 'autopilot-view-'));
	folders.push(repoRoot);
	const data = path.join(repoRoot, '.agents', 'dashboard');
	const ctx = createDashboardContext({ name: 'test', dataDir: data, stateDir: path.join(data, '.runtime'), repoRoot });
	const file = autopilotSwitchPath(ctx.stateDir, 'demo');
	mkdirSync(path.dirname(file), { recursive: true });
	const sha = 'bd4a3832f818c19660337e8bdee9c514633fbd23';
	const takes = [
		take('merge-card', 'demo', 'merge', `merge ${sha}`),
		take('question-card', 'alpha', 'design', 'Option A'),
		take('gone-card', 'alpha', 'cap', 'raise the cap'),
		take('other-card', 'beta', 'verify', 'one more round'),
	];
	writeFileSync(file, JSON.stringify({ v: 1, on: false, since: '2026-12-03T05:00:00.000Z', nonce: 'a'.repeat(32), plan: '', takes }));
	ctx.live.projects.set(projectScope('demo'), runtimeWith([{ id: 'merge-card', title: "Merged by autopilot: the Now strip's heading drops the word 'Now'" }]));
	ctx.plans.set('alpha', runtimeWith([{ id: 'question-card', title: 'Which layout for the list?' }, { id: 'unrelated', title: 'Not a take' }]));

	const view = autopilotView(ctx, 'demo');
	assert.equal(view.project, 'demo');
	assert.equal(view.takeCount, 4);
	assert.deepEqual(
		view.takes.map((one) => [one.item, one.title]),
		[
			['merge-card', "Merged by autopilot: the Now strip's heading drops the word 'Now'"],
			['question-card', 'Which layout for the list?'],
			['gone-card', undefined],
			['other-card', undefined],
		],
	);
	for (const one of view.takes.slice(2)) assert.ok(!('title' in one), 'no title key at all: the page falls back to the option');
	assert.equal(view.takes[0]?.option, `merge ${sha}`, 'the option stays as recorded, for the fallback');
});

afterEach(() => overrideAddonForTests('autopilot', null));

test('with the autopilot add-on off the pages get no switch (null); the user\'s Reopen mark is still written', () => {
	const repoRoot = mkdtempSync(path.join(os.tmpdir(), 'autopilot-off-'));
	folders.push(repoRoot);
	const data = path.join(repoRoot, '.agents', 'dashboard');
	const ctx = createDashboardContext({ name: 'test', dataDir: data, stateDir: path.join(data, '.runtime'), repoRoot });
	const file = autopilotSwitchPath(ctx.stateDir, 'demo');
	mkdirSync(path.dirname(file), { recursive: true });
	writeFileSync(file, JSON.stringify({ v: 1, on: false, since: '2026-12-03T05:00:00.000Z', nonce: 'a'.repeat(32), plan: '', takes: [take('q-1', 'alpha', 'design', 'Option A')] }));
	assert.equal(autopilotViewOf(ctx, 'demo')?.takeCount, 1);
	overrideAddonForTests('autopilot', false);
	assert.equal(autopilotViewOf(ctx, 'demo'), null);
	assert.equal(markTakeReopened(ctx, 'demo', 'q-1'), true, 'the reopened mark holds the task, so it is written with the add-on off too');
});

test('the view carries the reader\'s verdict: on has endsAt, an expired file (raw on: true) is off with cause expired and endedAt, a done plan has its cause', () => {
	const repoRoot = mkdtempSync(path.join(os.tmpdir(), 'autopilot-view-life-'));
	folders.push(repoRoot);
	const data = path.join(repoRoot, '.agents', 'dashboard');
	const ctx = createDashboardContext({ name: 'test', dataDir: data, stateDir: path.join(data, '.runtime'), repoRoot });
	const nonce = 'a'.repeat(32);
	const turnedOn = (project: string, agoMs: number, plan = ''): string => {
		const at = new Date(Date.now() - agoMs).toISOString();
		mkdirSync(path.join(data, 'projects', project), { recursive: true });
		mkdirSync(path.dirname(autopilotSwitchPath(ctx.stateDir, project)), { recursive: true });
		writeFileSync(autopilotSwitchPath(ctx.stateDir, project), JSON.stringify({ v: 1, on: true, since: at, nonce, plan, takes: [] }));
		writeFileSync(path.join(data, 'projects', project, 'trace.jsonl'), `${JSON.stringify({ at, trace: 'tr_autopilot', plan: `project:${project}`, actor: 'user', session: null, action: 'autopilot.on', target: `project:${project}`, detail: `nonce ${nonce}${plan ? ` plan ${plan}` : ''}` })}\n`);
		return at;
	};
	const at = turnedOn('live', 17 * 3600_000);
	const live = autopilotView(ctx, 'live');
	assert.deepEqual([live.on, live.endsAt, live.reason, live.cause], [true, new Date(Date.parse(at) + 24 * 3600_000).toISOString(), undefined, undefined]);
	const old = turnedOn('old', 25 * 3600_000);
	const expired = autopilotView(ctx, 'old');
	assert.deepEqual([expired.on, expired.cause, expired.endedAt, expired.endsAt], [false, 'expired', new Date(Date.parse(old) + 24 * 3600_000).toISOString(), undefined]);
	assert.match(expired.reason ?? '', /24 h/);
	mkdirSync(path.join(data, 'plans', 'alpha'), { recursive: true });
	writeFileSync(path.join(data, 'plans', 'alpha', 'plan-meta.json'), '{"title":"Alpha","status":"done"}');
	turnedOn('done', 3600_000, 'alpha');
	const done = autopilotView(ctx, 'done');
	assert.deepEqual([done.on, done.cause, done.endedAt], [false, 'plan-done', undefined]);
});
