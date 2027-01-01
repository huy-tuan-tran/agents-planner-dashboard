// project-transfer.ts (projects.ts move <id> --to <data folder>): inspectMove writes nothing, copyMove copies and verifies by sha256, confirmMove
// re-verifies and removes the source leaving one trace line; and every refusal: a non-empty target, a plan id that collides, a live session, a
// symlink, an id or a target that escapes, a file changed in the copy. The CLI runs in e2e/projects/project-move-cli.test.ts.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { confirmMove, copyMove, inspectMove, verifyCopy } from '@agent-planner/core/integrations/project-transfer.ts';
import { createPlan, extraPlanDir, globalPaths } from '@agent-planner/core/storage/plans.ts';
import { readRegistry } from '@agent-planner/core/storage/sessions.ts';
import { addPlans } from '@agent-planner/core/storage/projects.ts';
import { initProjectWorld } from '@agent-planner/test-support/init-project-world.ts';
import { writeTestRegistry } from '@agent-planner/test-support/registry.ts';

const worlds: ReturnType<typeof initProjectWorld>[] = [];
afterAll(() => worlds.forEach((world) => world.remove()));
const caller = { session: 'sess-1', trace: 'tr_test' };

/** A source data folder holding project terra with plans alpha and beta, and a target set up by init.ts with the empty project terra. */
function fixture() {
	const src = initProjectWorld('transfer-src');
	const dst = initProjectWorld('transfer-dst');
	worlds.push(src, dst);
	for (const world of [src, dst]) assert.equal(world.init(world.projectArgs('terra', { names: ['workspace'] })).status, 0);
	for (const id of ['alpha', 'beta']) {
		createPlan(src.data, { id, title: id });
		writeFileSync(path.join(extraPlanDir(src.data, id), 'plan.json'), JSON.stringify({ tasks: [{ id: '1', status: 'pending', title: 'One' }] }));
		mkdirSync(path.join(extraPlanDir(src.data, id), 'notes'), { recursive: true });
		writeFileSync(path.join(extraPlanDir(src.data, id), 'notes', 'n.txt'), `hello ${id}`);
	}
	addPlans(src.data, 'terra', ['alpha', 'beta'], { session: 'sess-1', trace: 'tr_setup' });
	const request = (project = 'terra', target = dst.data) => ({ source: src.data, stateDir: path.join(src.data, '.runtime'), target, project });
	return { src, dst, request };
}

const tree = (dir: string): string[] => {
	const out: string[] = [];
	const walk = (folder: string) => {
		for (const entry of readdirSync(folder, { withFileTypes: true })) (entry.isDirectory() ? walk : (file: string) => out.push(path.relative(dir, file)))(path.join(folder, entry.name));
	};
	walk(dir);
	return out.sort();
};

describe('inspectMove', () => {
	test('a dry run lists the plans and writes nothing to either folder', () => {
		const { src, dst, request } = fixture();
		const before = [tree(src.data), tree(dst.data)];
		const plan = inspectMove(request(), 'plan');
		assert.deepEqual(plan.refusals, []);
		assert.deepEqual(plan.plans, ['alpha', 'beta']);
		assert.deepEqual([tree(src.data), tree(dst.data)], before);
		// The fixture runs init.ts twice, which passes the run's per-test timeout on a loaded machine.
	}, 120_000);

	test('a target that is not set up, or a non-empty project, is refused', () => {
		const { dst, request } = fixture();
		assert.match(inspectMove(request('terra', path.join(dst.root, 'nowhere')), 'plan').refusals.join('\n'), /target/);
		writeFileSync(path.join(dst.data, 'projects', 'terra', 'stray.md'), 'x');
		assert.match(inspectMove(request(), 'plan').refusals.join('\n'), /not empty \(stray\.md\)/);
	});

	test('a plan id that exists in the target is refused', () => {
		const { dst, request } = fixture();
		createPlan(dst.data, { id: 'alpha', title: 'other alpha' });
		assert.match(inspectMove(request(), 'plan').refusals.join('\n'), /already has a plan "alpha"/);
	});

	test('a live chat session of the project refuses; a stale one does not', () => {
		const { src, request } = fixture();
		const state = path.join(src.data, '.runtime');
		writeTestRegistry(state, { plans: {}, projects: { terra: { sessionId: 'abcdef12-1111-2222-3333-444444444444', engine: 'chat', hostPid: process.pid } }, workers: [] });
		assert.match(inspectMove(request(), 'plan').refusals.join('\n'), /main session of project terra is alive/);
		writeTestRegistry(state, { plans: {}, projects: { terra: { sessionId: 'abcdef12-1111-2222-3333-444444444444', engine: 'chat', hostPid: 2 ** 22 + 12345 } }, workers: [] });
		assert.deepEqual(inspectMove(request(), 'plan').refusals, []);
	});

	test('a symlink inside the project or a plan is refused', () => {
		const { src, request } = fixture();
		symlinkSync('/etc/hosts', path.join(extraPlanDir(src.data, 'alpha'), 'link'));
		assert.match(inspectMove(request(), 'plan').refusals.join('\n'), /symlink/);
	});

	test('an id that escapes, an unknown project and a target inside the source are refused', () => {
		const { src, request } = fixture();
		assert.match(inspectMove(request('../x'), 'plan').refusals.join('\n'), /not a project id/);
		assert.match(inspectMove(request('nope'), 'plan').refusals.join('\n'), /not a project of this dashboard/);
		assert.match(inspectMove(request('terra', path.join(src.data, 'plans')), 'plan').refusals.join('\n'), /one inside the other|different data folder/);
		assert.match(inspectMove(request('terra', src.data), 'plan').refusals.join('\n'), /different data folder/);
	});

	test('a symlinked plans/ folder in the target is refused', () => {
		const { dst, request } = fixture();
		const outside = path.join(dst.root, 'outside');
		mkdirSync(outside);
		rmSync(path.join(dst.data, 'plans'), { recursive: true, force: true });
		symlinkSync(outside, path.join(dst.data, 'plans'));
		assert.match(inspectMove(request(), 'plan').refusals.join('\n'), /plans/);
	});
});

describe('copyMove and confirmMove', () => {
	test('--copy copies and verifies, the source is untouched; a second --copy works', () => {
		const { src, dst, request } = fixture();
		const before = tree(src.data);
		const plan = inspectMove(request(), 'plan');
		const done = copyMove(plan, caller);
		assert.ok(done.files > 0);
		assert.equal(readFileSync(path.join(extraPlanDir(dst.data, 'alpha'), 'notes', 'n.txt'), 'utf8'), 'hello alpha');
		assert.deepEqual(verifyClean(plan), []);
		assert.deepEqual(tree(src.data).filter((file) => !file.startsWith('global/')), before.filter((file) => !file.startsWith('global/')));
		assert.deepEqual(copyMove(inspectMove(request(), 'plan'), caller).files, done.files, 'a second copy replaces the first');
	});

	test('--confirm removes the source and leaves one trace line', () => {
		const { src, request } = fixture();
		copyMove(inspectMove(request(), 'plan'), caller);
		const plan = inspectMove(request(), 'confirm');
		assert.deepEqual(plan.refusals, []);
		confirmMove(plan, caller);
		assert.ok(!existsSync(extraPlanDir(src.data, 'alpha')));
		assert.ok(!existsSync(path.join(src.data, 'projects', 'terra')));
		const left = tree(src.data).filter((file) => !file.startsWith('.runtime/'));
		assert.deepEqual(left, ['global/trace.jsonl']);
		const lines = readFileSync(path.join(src.data, 'global', 'trace.jsonl'), 'utf8').trim().split('\n');
		assert.equal(lines.length, 1);
		assert.equal(JSON.parse(lines[0] ?? '{}').action, 'project.move');
	});

	test('confirm without a copy is refused', () => {
		const { request } = fixture();
		assert.match(inspectMove(request(), 'confirm').refusals.join('\n'), /no verified copy/);
	});

	test('a file changed in the copy makes confirm refuse, and the source stays', () => {
		const { src, dst, request } = fixture();
		copyMove(inspectMove(request(), 'plan'), caller);
		writeFileSync(path.join(extraPlanDir(dst.data, 'alpha'), 'notes', 'n.txt'), 'tampered');
		const plan = inspectMove(request(), 'confirm');
		const problems = [...plan.refusals, ...(plan.refusals.length ? [] : verifyClean(plan, 'confirm'))];
		assert.ok(problems.length > 0, 'a changed file is caught');
		assert.ok(existsSync(extraPlanDir(src.data, 'alpha')), 'the source is kept');
	});
});

function verifyClean(plan: ReturnType<typeof inspectMove>, mode: 'strict' | 'confirm' = 'strict'): string[] {
	return verifyCopy(plan, mode);
}

describe('confirm after the target gained files (imp-53)', () => {
	const gained = (dst: { data: string }) => {
		const file = path.join(extraPlanDir(dst.data, 'alpha'), 'notes', 'filed-by-new-main.md');
		writeFileSync(file, 'the removal card');
		return file;
	};

	test('a card filed in the target after --copy is accepted, counted, and the source is removed', () => {
		const { src, dst, request } = fixture();
		copyMove(inspectMove(request(), 'plan'), caller);
		const file = gained(dst);
		const plan = inspectMove(request(), 'confirm');
		assert.deepEqual(plan.refusals, []);
		const done = confirmMove(plan, caller);
		assert.equal(done.keptExtra, 1);
		assert.ok(!existsSync(extraPlanDir(src.data, 'alpha')));
		assert.ok(existsSync(file), 'the target keeps its own file');
	});

	test('a copied file changed in the target still refuses, even with an extra file', () => {
		const { src, dst, request } = fixture();
		copyMove(inspectMove(request(), 'plan'), caller);
		gained(dst);
		writeFileSync(path.join(extraPlanDir(dst.data, 'alpha'), 'notes', 'n.txt'), 'tampered');
		assert.throws(() => confirmMove(inspectMove(request(), 'confirm'), caller), /changed or lost|does not match|differs/);
		assert.ok(existsSync(extraPlanDir(src.data, 'alpha')));
	});

	test('a copied file missing in the target still refuses, even with an extra file', () => {
		const { src, dst, request } = fixture();
		copyMove(inspectMove(request(), 'plan'), caller);
		gained(dst);
		unlinkSync(path.join(extraPlanDir(dst.data, 'alpha'), 'notes', 'n.txt'));
		assert.throws(() => confirmMove(inspectMove(request(), 'confirm'), caller), /changed or lost|missing/);
		assert.ok(existsSync(path.join(extraPlanDir(src.data, 'alpha'), 'notes', 'n.txt')));
	});

	test('a source file changed after --copy still refuses, even with an extra file in the target', () => {
		const { src, dst, request } = fixture();
		copyMove(inspectMove(request(), 'plan'), caller);
		gained(dst);
		writeFileSync(path.join(extraPlanDir(src.data, 'alpha'), 'notes', 'n.txt'), 'changed in the source');
		assert.throws(() => confirmMove(inspectMove(request(), 'confirm'), caller), /differs/);
		assert.ok(existsSync(path.join(extraPlanDir(src.data, 'alpha'), 'notes', 'n.txt')));
	});
});

describe('review fixes', () => {
	test('a source reached through a symlinked parent folder moves and is removed (paths are real paths)', () => {
		const { src, dst, request } = fixture();
		const link = path.join(dst.root, 'linked-root');
		symlinkSync(src.root, link);
		const viaLink = { ...request(), source: path.join(link, 'repos', 'workspace', '.agents', 'dashboard'), stateDir: path.join(link, 'repos', 'workspace', '.agents', 'dashboard', '.runtime') };
		copyMove(inspectMove(viaLink, 'plan'), caller);
		const plan = inspectMove(viaLink, 'confirm');
		assert.deepEqual(plan.refusals, []);
		confirmMove(plan, caller);
		assert.ok(!existsSync(extraPlanDir(src.data, 'alpha')));
		assert.ok(!existsSync(path.join(src.data, 'projects', 'terra')));
	});

	test('confirm that stops half way (an unlisted file left in a plan) resumes after the file is removed', () => {
		const { src, dst, request } = fixture();
		copyMove(inspectMove(request(), 'plan'), caller);
		const plan = inspectMove(request(), 'confirm');
		const stray = path.join(extraPlanDir(src.data, 'alpha'), 'late.txt');
		writeFileSync(stray, 'written after the verification');
		assert.throws(() => confirmMove(plan, caller), /not in the verified copy/);
		assert.ok(existsSync(stray), 'the unlisted file is never removed');
		assert.ok(existsSync(path.join(src.data, 'projects', 'terra', 'project.json')), 'the project record goes last, so the move can be resumed');
		unlinkSync(stray);
		const again = inspectMove(request(), 'confirm');
		assert.deepEqual(again.refusals, []);
		confirmMove(again, caller);
		assert.ok(!existsSync(extraPlanDir(src.data, 'alpha')) && !existsSync(path.join(src.data, 'projects', 'terra')));
		assert.ok(existsSync(extraPlanDir(dst.data, 'beta')));
	});

	test('a redo of --copy over a target that changed since is refused, naming the files, and deletes nothing', () => {
		const { dst, request } = fixture();
		copyMove(inspectMove(request(), 'plan'), caller);
		const extra = path.join(extraPlanDir(dst.data, 'alpha'), 'notes', 'mine.txt');
		writeFileSync(extra, 'work done in the target');
		const plan = inspectMove(request(), 'plan');
		assert.match(plan.refusals.join('\n'), /changed since --copy[\s\S]*plans\/alpha\/notes\/mine\.txt/);
		assert.throws(() => copyMove(plan, caller));
		assert.ok(existsSync(extra));
	});

	test('the global logs: other ids keep their lines, a rolled month left empty is unlinked, a non-JSON line and a missing last newline are kept, identical lines stay two', () => {
		const { src, dst, request } = fixture();
		const root = globalPaths(src.data).root;
		const moved = JSON.stringify({ at: '2026-11-02T00:00:00Z', plan: 'alpha', action: 'x' });
		const other = JSON.stringify({ at: '2026-11-02T00:00:01Z', plan: 'zeta', action: 'y' });
		mkdirSync(path.join(root, 'trace'), { recursive: true });
		writeFileSync(path.join(root, 'trace.jsonl'), `${moved}\n${moved}\nnot json at all\n${other}`);
		writeFileSync(path.join(root, 'trace', '2026-11.jsonl'), `${moved}\n`);
		copyMove(inspectMove(request(), 'plan'), caller);
		copyMove(inspectMove(request(), 'plan'), caller);
		const targetLog = readFileSync(path.join(globalPaths(dst.data).root, 'trace.jsonl'), 'utf8').split('\n');
		assert.equal(targetLog.filter((line) => line === moved).length, 2, 'two identical lines stay two, and a redo adds none');
		confirmMove(inspectMove(request(), 'confirm'), caller);
		const left = readFileSync(path.join(root, 'trace.jsonl'), 'utf8').split('\n').filter(Boolean);
		assert.deepEqual(left.slice(0, 2), ['not json at all', other]);
		assert.equal(JSON.parse(left[2] ?? '{}').action, 'project.move');
		assert.ok(!existsSync(path.join(root, 'trace', '2026-11.jsonl')), 'a rolled month with nothing left is removed');
	});

	test('a binary file and an empty file are copied byte for byte', () => {
		const { dst, request } = fixture();
		const request2 = request();
		const dir = path.join(request2.source, 'plans', 'alpha', 'notes');
		const bytes = randomBytes(70000);
		writeFileSync(path.join(dir, 'blob.bin'), bytes);
		writeFileSync(path.join(dir, 'empty.txt'), '');
		copyMove(inspectMove(request2, 'plan'), caller);
		const out = path.join(extraPlanDir(dst.data, 'alpha'), 'notes');
		assert.ok(readFileSync(path.join(out, 'blob.bin')).equals(bytes));
		assert.equal(readFileSync(path.join(out, 'empty.txt')).length, 0);
	});

	test('a sub plan under a root plan moves with it', () => {
		const { dst, request } = fixture();
		const { source } = request();
		createPlan(source, { id: 'alpha-sub', title: 'sub', subplanOf: { plan: 'alpha', task: '1' } });
		const plan = inspectMove(request(), 'plan');
		assert.deepEqual(plan.refusals, []);
		assert.deepEqual(plan.plans, ['alpha', 'alpha-sub', 'beta']);
		copyMove(plan, caller);
		assert.ok(existsSync(extraPlanDir(dst.data, 'alpha-sub')));
	});

	test('a source file changed after --copy makes confirm refuse and nothing is removed', () => {
		const { src, request } = fixture();
		copyMove(inspectMove(request(), 'plan'), caller);
		writeFileSync(path.join(extraPlanDir(src.data, 'alpha'), 'notes', 'n.txt'), 'changed in the source');
		const plan = inspectMove(request(), 'confirm');
		assert.throws(() => confirmMove(plan, caller), /does not match|differs/);
		assert.ok(existsSync(path.join(extraPlanDir(src.data, 'alpha'), 'notes', 'n.txt')));
	});

	test('confirm removes the registry entries of the project and its plans', () => {
		const { src, request } = fixture();
		const state = path.join(src.data, '.runtime');
		const entry = { sessionId: 'abcdef12-1111-2222-3333-444444444444', engine: 'chat' as const, hostPid: 2 ** 22 + 777 };
		writeTestRegistry(state, { plans: { alpha: entry, other: entry }, projects: { terra: entry }, workers: [] });
		copyMove(inspectMove(request(), 'plan'), caller);
		confirmMove(inspectMove(request(), 'confirm'), caller);
		const registry = readRegistry(state);
		assert.equal(registry.projects.terra, undefined);
		assert.equal(registry.plans.alpha, undefined);
		assert.ok(registry.plans.other, 'another plan\'s entry stays');
	});

	test('--copy is refused over a confirmed move, and over an interrupted copy whose target holds files the source lacks', () => {
		const { dst, request } = fixture();
		copyMove(inspectMove(request(), 'plan'), caller);
		const marker = path.join(dst.data, 'projects', 'terra', 'moved-from.json');
		const original = readFileSync(marker, 'utf8');
		const extra = path.join(extraPlanDir(dst.data, 'alpha'), 'notes', 'newer.txt');
		writeFileSync(extra, 'work done after the move');
		writeFileSync(marker, original.replace('"status": "copied"', '"status": "confirmed"'));
		const confirmed = inspectMove(request(), 'plan');
		assert.match(confirmed.refusals.join('\n'), /already confirmed/);
		assert.throws(() => copyMove(confirmed, caller));
		writeFileSync(marker, original.replace('"status": "copied"', '"status": "copying"'));
		const copying = inspectMove(request(), 'plan');
		assert.match(copying.refusals.join('\n'), /earlier --copy stopped[\s\S]*plans\/alpha\/notes\/newer\.txt/);
		assert.ok(existsSync(extra));
		rmSync(extra);
		assert.deepEqual(inspectMove(request(), 'plan').refusals, [], 'with no stray file an interrupted copy is redone');
	});
});
