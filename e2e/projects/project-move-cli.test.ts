// projects.ts move <id> --to <data folder>, run as a process: the dry run (writes nothing), --copy (copies and verifies), --confirm (re-verifies,
// removes the source, one trace line stays) and the refusals through the CLI's exit code. The core is packages/core/src/integrations/project-transfer.ts.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, test } from 'bun:test';
import { createPlan, extraPlanDir } from '@agent-planner/core/storage/plans.ts';
import { initProjectWorld } from '@agent-planner/test-support/init-project-world.ts';
import { writeTestRegistry } from '@agent-planner/test-support/registry.ts';

const cli = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'apps', 'cli', 'projects.ts');
const worlds: ReturnType<typeof initProjectWorld>[] = [];
afterAll(() => worlds.forEach((world) => world.remove()));

function fixture() {
	const src = initProjectWorld('move-src');
	const dst = initProjectWorld('move-dst');
	worlds.push(src, dst);
	for (const world of [src, dst]) assert.equal(world.init(world.projectArgs('terra', { names: ['workspace'] })).status, 0);
	const env = { ...src.gitEnv(), DASHBOARD_PLANS_BASE: src.data, DASHBOARD_HOOK_STATE_DIR: path.join(src.data, '.runtime'), AGENT_PLANNER_DATA: src.data, CLAUDE_CODE_SESSION_ID: 'sess-1' };
	const run = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', env, cwd: src.root });
	for (const id of ['alpha', 'beta']) {
		createPlan(src.data, { id, title: id });
		writeFileSync(path.join(extraPlanDir(src.data, id), 'plan.json'), JSON.stringify({ tasks: [{ id: '1', status: 'pending', title: 'One' }] }));
		mkdirSync(path.join(extraPlanDir(src.data, id), 'notes'), { recursive: true });
		writeFileSync(path.join(extraPlanDir(src.data, id), 'notes', 'n.txt'), `hello ${id}`);
	}
	assert.equal(run('add', 'terra', 'alpha', 'beta', '--trace', 'new').status, 0);
	return { src, dst, run, move: (...flags: string[]) => run('move', 'terra', '--to', dst.data, ...flags) };
}

const files = (dir: string): string[] => (readdirSync(dir, { recursive: true, withFileTypes: true }) as import('node:fs').Dirent[]).filter((entry) => entry.isFile()).map((entry) => path.join(entry.parentPath, entry.name).slice(dir.length)).sort();

describe('projects.ts move <id> --to <data folder>', () => {
	test('a dry run names the plans and writes nothing', () => {
		const { src, dst, move } = fixture();
		const before = [files(src.data), files(dst.data)];
		const dry = move();
		assert.equal(dry.status, 0, dry.stderr);
		assert.match(dry.stdout, /project terra: 2 plans \(alpha, beta\)/);
		assert.match(dry.stdout, /dry run: nothing was written/);
		assert.deepEqual([files(src.data), files(dst.data)], before);
	});

	test('--copy copies and verifies, a second --copy works, --confirm removes the source and leaves one trace line', () => {
		const { src, dst, move } = fixture();
		const copied = move('--copy', '--trace', 'new');
		assert.equal(copied.status, 0, copied.stderr);
		assert.match(copied.stdout, /copied and verified: \d+ files .* match by sha256.*the source is untouched/);
		assert.equal(readFileSync(path.join(extraPlanDir(dst.data, 'beta'), 'notes', 'n.txt'), 'utf8'), 'hello beta');
		assert.ok(existsSync(extraPlanDir(src.data, 'beta')), 'the source stays after --copy');
		assert.equal(move('--copy', '--trace', 'new').status, 0, 'a second copy');
		const confirmed = move('--confirm', '--trace', 'new');
		assert.equal(confirmed.status, 0, confirmed.stderr);
		assert.match(confirmed.stdout, /verified again and removed/);
		assert.ok(!existsSync(extraPlanDir(src.data, 'alpha')) && !existsSync(path.join(src.data, 'projects', 'terra')));
		assert.deepEqual(files(src.data).filter((file) => !file.startsWith('/.runtime/')), ['/global/trace.jsonl']);
		assert.equal(readFileSync(path.join(src.data, 'global', 'trace.jsonl'), 'utf8').trim().split('\n').length, 1);
		assert.equal(readFileSync(path.join(extraPlanDir(dst.data, 'alpha'), 'notes', 'n.txt'), 'utf8'), 'hello alpha');
	});

	test('a file changed in the copy makes --confirm refuse and the source stays', () => {
		const { src, dst, move } = fixture();
		assert.equal(move('--copy', '--trace', 'new').status, 0);
		writeFileSync(path.join(extraPlanDir(dst.data, 'alpha'), 'notes', 'n.txt'), 'tampered');
		const refused = move('--confirm', '--trace', 'new');
		assert.notEqual(refused.status, 0);
		assert.ok(existsSync(path.join(extraPlanDir(src.data, 'alpha'), 'notes', 'n.txt')));
	});

	test('refusals: a non-empty target, a plan id collision, a live session, a symlink, an escaping id and --confirm with no copy', () => {
		const a = fixture();
		writeFileSync(path.join(a.dst.data, 'projects', 'terra', 'stray.md'), 'x');
		const stray = a.move('--copy', '--trace', 'new');
		assert.notEqual(stray.status, 0);
		assert.match(stray.stderr, /not empty/);
		assert.ok(!existsSync(extraPlanDir(a.dst.data, 'alpha')), 'a refused copy writes nothing');

		const b = fixture();
		createPlan(b.dst.data, { id: 'beta', title: 'other' });
		assert.match(b.move().stderr, /already has a plan "beta"/);

		const c = fixture();
		writeTestRegistry(path.join(c.src.data, '.runtime'), { plans: {}, projects: { terra: { sessionId: 'abcdef12-1111-2222-3333-444444444444', engine: 'chat', hostPid: process.pid } }, workers: [] });
		const live = c.move('--copy', '--trace', 'new');
		assert.notEqual(live.status, 0);
		assert.match(live.stderr, /alive/);

		const d = fixture();
		symlinkSync('/etc/hosts', path.join(extraPlanDir(d.src.data, 'alpha'), 'link'));
		assert.match(d.move().stderr, /symlink/);

		const e = fixture();
		const escaped = e.run('move', '../../x', '--to', e.dst.data);
		assert.notEqual(escaped.status, 0);
		const noCopy = e.move('--confirm', '--trace', 'new');
		assert.notEqual(noCopy.status, 0);
		assert.match(noCopy.stderr, /no verified copy/);
		assert.ok(existsSync(extraPlanDir(e.src.data, 'alpha')));
	}, 60_000);
});
