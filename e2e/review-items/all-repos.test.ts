// `pending.ts list --all`: every repo on the machine's list of dashboards, read only. It needs no --plan, creates no folder and opens no index,
// prefixes each line with the repo's name, and cleans another repo's titles to one line. The reads are unit tested in
// packages/core/test/dashboards/summary.test.ts.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, test } from 'bun:test';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = realpathSync(mkdtempSync(path.join(tmpdir(), 'dashboard-pending-all-')));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const item = (title: string) => `---\nkind: review\ntitle: ${title}\ncreated: 2026-11-20T00:00:00Z\n---\n\nbody\n`;
const write = (file: string, text: string) => {
	mkdirSync(path.dirname(file), { recursive: true });
	writeFileSync(file, text);
};

test('lists the items of every listed repo, read only, with no plan named', () => {
	const own = path.join(tmp, 'own', '.agents', 'dashboard');
	const other = path.join(tmp, 'other', '.agents', 'dashboard');
	write(path.join(own, 'plans', 'alpha', 'pending', '20261120-review-mine.md'), item('Mine'));
	write(path.join(other, 'plans', 'beta', 'pickup', '20261120-review-theirs.md'), item('Theirs ‮evil'));
	write(path.join(other, 'projects', 'apd', 'project.json'), '{"title":"APD"}');
	write(path.join(other, 'projects', 'apd', 'pending', '20261120-question-scope.md'), item('Scope?'));
	const list = path.join(tmp, 'list', 'dashboards.json');
	write(list, JSON.stringify({ version: 1, dashboards: [{ name: 'other', dataDir: other, projectRoot: path.join(tmp, 'other'), port: 4300, addedAt: 'x' }] }));
	const before = readdirSync(other).sort();
	const result = spawnSync(process.execPath, [path.join(dashboardDir, 'apps', 'cli', 'pending.ts'), 'list', '--all'], { encoding: 'utf8', cwd: path.join(tmp, 'own'), env: { ...process.env, AGENT_PLANNER_DATA: own, AGENT_PLANNER_PLAN: '', AGENT_PLANNER_PROJECT: path.join(tmp, 'own'), AGENT_PLANNER_REGISTRY: list } });
	assert.equal(result.status, 0, result.stderr);
	assert.deepEqual(result.stdout.trim().split('\n'), [
		'[own] [pending] plan:alpha  20261120-review-mine  review  Mine  created 2026-11-20T00:00:00.000Z',
		'[other] [pending] project:apd  20261120-question-scope  review  Scope?  created 2026-11-20T00:00:00.000Z',
		'[other] [pickup] plan:beta  20261120-review-theirs  review  Theirs evil  created 2026-11-20T00:00:00.000Z',
	]);
	assert.deepEqual(readdirSync(other).sort(), before, 'nothing created in the other repo');
	assert.equal(existsSync(path.join(other, 'plans', 'beta', 'dashboard.db')), false);
	assert.equal(existsSync(path.join(other, 'global')), false);
	const misuse = spawnSync(process.execPath, [path.join(dashboardDir, 'apps', 'cli', 'pending.ts'), 'add', 'review', 'x', '--all'], { encoding: 'utf8', env: { ...process.env, AGENT_PLANNER_DATA: own, AGENT_PLANNER_PLAN: '', AGENT_PLANNER_REGISTRY: list } });
	assert.equal(misuse.status, 2);
	assert.match(misuse.stderr, /--all goes with list only/);
});
