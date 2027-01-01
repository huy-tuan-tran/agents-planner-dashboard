// The machine's list of dashboards (packages/core/src/storage/dashboard-list.ts): adding, updating, removing and pruning under the lock, the
// file's modes and the temporary file, every check an entry must pass, and the caps. The CLI around it runs in e2e/dashboards/cli.test.ts.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { DASHBOARD_LIST_MAX_ENTRIES, addDashboard, checkEntry, dashboardsFile, nameFromFolder, pruneDashboards, readDashboards, removeDashboard, updateDashboards } from '@agent-planner/core/storage/dashboard-list.ts';
import { parseJson } from '@agent-planner/test-support/json.ts';

const tmp = realpathSync(mkdtempSync(path.join(tmpdir(), 'dashboard-list-')));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

let counter = 0;
/** A fresh list file in its own folder, as the environment that names it. */
const listEnv = (): NodeJS.ProcessEnv => ({ AGENT_PLANNER_REGISTRY: path.join(tmp, `lists-${(counter += 1)}`, 'dashboards.json'), HOME: tmp });

/** A repo folder with a data folder in `layout` (and its plans/), returned as real paths. */
function repo(name: string, layout = path.join('.agents', 'dashboard')): { root: string; data: string } {
	const root = path.join(tmp, `${name}-${(counter += 1)}`);
	mkdirSync(path.join(root, layout, 'plans'), { recursive: true });
	return { root, data: path.join(root, layout) };
}

type StoredList = { version: number; dashboards: Record<string, unknown>[] };
const stored = (env: NodeJS.ProcessEnv): StoredList => parseJson<StoredList>(readFileSync(dashboardsFile(env), 'utf8'));
const writeList = (env: NodeJS.ProcessEnv, dashboards: unknown[]) => {
	mkdirSync(path.dirname(dashboardsFile(env)), { recursive: true });
	writeFileSync(dashboardsFile(env), JSON.stringify({ version: 1, dashboards }));
};

describe('the list file', () => {
	test('AGENT_PLANNER_REGISTRY names it, else ~/.config/agent-planner/dashboards.json', () => {
		assert.equal(dashboardsFile({ AGENT_PLANNER_REGISTRY: '/x/list.json', HOME: '/home/u' }), '/x/list.json');
		assert.equal(dashboardsFile({ HOME: '/home/u' }), '/home/u/.config/agent-planner/dashboards.json');
	});

	test('add writes a 0600 file in a 0700 folder, leaves no temporary file, and keeps the version', () => {
		const env = listEnv();
		const { root, data } = repo('alpha');
		const added = addDashboard({ projectDir: root, port: 4300 }, env, new Date('2026-11-25T00:00:00Z'));
		assert.deepEqual(added, { created: true, entry: { name: nameFromFolder(root), dataDir: data, projectRoot: root, port: 4300, addedAt: '2026-11-25T00:00:00.000Z' } });
		const file = dashboardsFile(env);
		assert.equal(statSync(file).mode & 0o777, 0o600);
		assert.equal(statSync(path.dirname(file)).mode & 0o777, 0o700);
		assert.deepEqual(readdirSync(path.dirname(file)), ['dashboards.json'], 'no temporary file and no lock left behind');
		assert.equal(stored(env).version, 1);
	});

	test('adding the same data folder again updates its port and keeps its name and addedAt', () => {
		const env = listEnv();
		const { root } = repo('beta');
		const first = addDashboard({ projectDir: root, port: 4300, name: 'mine' }, env, new Date('2026-01-01T00:00:00Z'));
		const again = addDashboard({ projectDir: root, port: 4301 }, env);
		assert.equal(again.created, false);
		assert.deepEqual(again.entry, { ...first.entry, port: 4301 });
		assert.equal(stored(env).dashboards.length, 1);
	});

	test('names come from the folder name, cleaned, and stay unique', () => {
		assert.equal(nameFromFolder('/x/My Repo!'), 'my-repo');
		assert.equal(nameFromFolder('/x/...'), 'repo');
		assert.equal(nameFromFolder(`/x/${'a'.repeat(60)}`), 'a'.repeat(40));
		const env = listEnv();
		const one = repo('same');
		const two = repo('same');
		const a = addDashboard({ projectDir: one.root, port: 4300, name: 'shared' }, env);
		assert.throws(() => addDashboard({ projectDir: two.root, port: 4301, name: 'shared' }, env), /taken/);
		assert.throws(() => addDashboard({ projectDir: two.root, port: 4301, name: 'Bad Name' }, env), /name must be/);
		assert.equal(a.entry.name, 'shared');
	});

	test('the .agents/planner layout is accepted; a folder with neither layout needs --data', () => {
		const env = listEnv();
		const planner = repo('old', path.join('.agents', 'planner'));
		assert.equal(addDashboard({ projectDir: planner.root, port: 4300 }, env).entry.dataDir, planner.data);
		const bare = path.join(tmp, `bare-${(counter += 1)}`);
		mkdirSync(path.join(bare, 'data', 'plans'), { recursive: true });
		assert.throws(() => addDashboard({ projectDir: bare, port: 4301 }, env), /no \.agents\/dashboard or \.agents\/planner/);
		const custom = addDashboard({ projectDir: bare, dataDir: path.join(bare, 'data'), port: 4301 }, env);
		assert.equal(custom.entry.custom, true);
		assert.equal(readDashboards(env).entries.length, 2);
	});

	test('remove takes an entry out; prune drops the entries whose data folder is gone', () => {
		const env = listEnv();
		const keep = repo('keep');
		const gone = repo('gone');
		addDashboard({ projectDir: keep.root, port: 4300 }, env);
		const goneEntry = addDashboard({ projectDir: gone.root, port: 4301 }, env).entry;
		assert.equal(removeDashboard('no-such', env), false);
		rmSync(gone.root, { recursive: true, force: true });
		assert.deepEqual(readDashboards(env).skipped.map((item) => item.reason), ['the data folder is gone']);
		const dropped = pruneDashboards(env);
		assert.deepEqual(dropped.map((item) => item.name), [goneEntry.name]);
		assert.deepEqual(pruneDashboards(env), [], 'a second prune finds nothing');
		assert.equal(removeDashboard(nameFromFolder(keep.root), env), true);
		assert.deepEqual(stored(env).dashboards, []);
	});

	test('a change runs under the lock, and a lock a dead writer left behind is broken', () => {
		const env = listEnv();
		const { root } = repo('locked');
		const lock = `${dashboardsFile(env)}.lock`;
		updateDashboards(() => {
			assert.ok(existsSync(lock), 'the lock is held during the change');
			return { stored: null, result: null };
		}, env);
		assert.equal(existsSync(lock), false, 'and released after it');
		mkdirSync(lock, { recursive: true });
		const longAgo = new Date(Date.now() - 60_000);
		utimesSync(lock, longAgo, longAgo);
		addDashboard({ projectDir: root, port: 4300 }, env);
		assert.equal(readDashboards(env).entries.length, 1);
		assert.equal(existsSync(lock), false);
	});

	test('a list file that is a symlink is neither read nor written', () => {
		const env = listEnv();
		const real = path.join(tmp, `elsewhere-${(counter += 1)}.json`);
		writeFileSync(real, JSON.stringify({ version: 1, dashboards: [] }));
		mkdirSync(path.dirname(dashboardsFile(env)), { recursive: true });
		symlinkSync(real, dashboardsFile(env));
		assert.match(readDashboards(env).problem, /not a regular file/);
		assert.throws(() => addDashboard({ projectDir: repo('sym').root, port: 4300 }, env), /not a regular file/);
	});

});

describe('every entry is checked before it is used', () => {
	const env = listEnv();
	const good = repo('good');
	const valid = { name: 'good', dataDir: good.data, projectRoot: good.root, port: 4300, addedAt: '2026-11-25T00:00:00Z' };
	const reasonOf = (entry: unknown, checkEnv: NodeJS.ProcessEnv = env): string => {
		const checked = checkEntry(entry, checkEnv);
		return 'reason' in checked ? checked.reason : '';
	};

	test('a valid entry passes', () => {
		assert.deepEqual(checkEntry(valid, env), { entry: valid });
	});

	test('each broken field is refused with its reason', () => {
		const symlinked = path.join(tmp, `link-${(counter += 1)}`);
		symlinkSync(good.root, symlinked);
		const noPlans = path.join(tmp, `empty-${(counter += 1)}`);
		mkdirSync(path.join(noPlans, '.agents', 'dashboard'), { recursive: true });
		const wrongLayout = path.join(tmp, `layout-${(counter += 1)}`);
		mkdirSync(path.join(wrongLayout, 'data', 'plans'), { recursive: true });
		const plansLink = path.join(tmp, `plans-link-${(counter += 1)}`);
		mkdirSync(path.join(plansLink, '.agents', 'dashboard'), { recursive: true });
		symlinkSync(path.join(good.data, 'plans'), path.join(plansLink, '.agents', 'dashboard', 'plans'));
		const cases: [string, unknown, RegExp][] = [
			['not an object', 'x', /not an object/],
			['bad name', { ...valid, name: '../x' }, /name/],
			['upper case name', { ...valid, name: 'Good' }, /name/],
			['port too low', { ...valid, port: 80 }, /port/],
			['port not whole', { ...valid, port: 4300.5 }, /port/],
			['port as text', { ...valid, port: '4300' }, /port/],
			['no addedAt', { ...valid, addedAt: undefined }, /addedAt/],
			['relative path', { ...valid, dataDir: '.agents/dashboard' }, /absolute/],
			['not normalized', { ...valid, dataDir: `${good.root}/./.agents/dashboard` }, /normalized/],
			['trailing slash', { ...valid, dataDir: `${good.data}/` }, /normalized/],
			['through a symlink', { ...valid, dataDir: path.join(symlinked, '.agents', 'dashboard'), projectRoot: symlinked }, /symlink/],
			['gone', { ...valid, dataDir: path.join(tmp, 'nope', '.agents', 'dashboard'), projectRoot: path.join(tmp, 'nope') }, /gone/],
			['no plans or .runtime', { ...valid, dataDir: path.join(noPlans, '.agents', 'dashboard'), projectRoot: noPlans }, /no plans/],
			['plans/ is a symlink', { ...valid, dataDir: path.join(plansLink, '.agents', 'dashboard'), projectRoot: plansLink }, /no plans/],
			['another layout', { ...valid, dataDir: path.join(wrongLayout, 'data'), projectRoot: wrongLayout }, /neither/],
			['wrong project root', { ...valid, projectRoot: tmp }, /grandparent/],
		];
		for (const [label, entry, reason] of cases) assert.match(reasonOf(entry), reason, label);
	});

	test('a linked worktree is refused (it uses its main checkout\'s data folder)', () => {
		// The layout git leaves (no git run): the worktree's .git file names its gitdir, whose commondir is the main checkout's .git.
		const main = path.join(tmp, `main-${(counter += 1)}`);
		const linked = path.join(tmp, `linked-${(counter += 1)}`);
		const gitdir = path.join(main, '.git', 'worktrees', 'linked');
		mkdirSync(gitdir, { recursive: true });
		writeFileSync(path.join(gitdir, 'commondir'), '../..\n');
		mkdirSync(linked);
		writeFileSync(path.join(linked, '.git'), `gitdir: ${gitdir}\n`);
		mkdirSync(path.join(linked, '.agents', 'dashboard', 'plans'), { recursive: true });
		assert.match(reasonOf({ ...valid, dataDir: path.join(linked, '.agents', 'dashboard'), projectRoot: linked }), /linked git worktree/);
		assert.throws(() => addDashboard({ projectDir: linked, port: 4300 }, env), /linked git worktree/);
	});

	test('with the default list file, a data folder under the temporary folder is refused', () => {
		assert.match(reasonOf(valid, { HOME: tmp }), /temporary folder/);
	});

	test('readDashboards skips duplicates, junk and everything past 100 entries', () => {
		const capped = listEnv();
		writeList(capped, [valid, { ...valid }, 'junk', ...Array.from({ length: DASHBOARD_LIST_MAX_ENTRIES }, (_, n) => ({ ...valid, name: `n${n}` }))]);
		const read = readDashboards(capped);
		assert.equal(read.entries.length, DASHBOARD_LIST_MAX_ENTRIES - 2, 'the first 100 stored entries, less the duplicate and the junk');
		assert.deepEqual(read.skipped.slice(0, 2).map((item) => item.reason), ['another entry has the same name', 'not an object']);
		assert.ok(read.skipped.some((item) => /past the first 100/.test(item.reason)));
	});

	test('a file over 64 KB or not JSON is not read, and no change overwrites it', () => {
		const big = listEnv();
		mkdirSync(path.dirname(dashboardsFile(big)), { recursive: true });
		writeFileSync(dashboardsFile(big), `{"dashboards":[],"pad":"${'x'.repeat(70 * 1024)}"}`);
		assert.match(readDashboards(big).problem, /larger than 64 KB/);
		assert.throws(() => addDashboard({ projectDir: good.root, port: 4300 }, big), /larger than 64 KB/);
		const junk = listEnv();
		mkdirSync(path.dirname(dashboardsFile(junk)), { recursive: true });
		writeFileSync(dashboardsFile(junk), '{nope');
		assert.match(readDashboards(junk).problem, /not JSON/);
	});
});
