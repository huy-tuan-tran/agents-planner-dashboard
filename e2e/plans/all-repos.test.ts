// `plans.ts list --all`: the plans of every repo on the machine's list of dashboards (and of this one when it is not on it), read only, each
// line prefixed with the repo's name and every title cleaned to one line.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, test } from 'bun:test';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = realpathSync(mkdtempSync(path.join(tmpdir(), 'dashboard-plans-all-')));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const write = (file: string, text: string) => {
	mkdirSync(path.dirname(file), { recursive: true });
	writeFileSync(file, text);
};

test('lists every listed repo\'s plans with their project, progress and review items', () => {
	const own = path.join(tmp, 'own', '.agents', 'dashboard');
	const other = path.join(tmp, 'other', '.agents', 'dashboard');
	write(path.join(own, 'plans', 'alpha', 'plan-meta.json'), '{"title":"Alpha"}');
	write(path.join(other, 'plans', 'beta', 'plan-meta.json'), JSON.stringify({ title: 'Beta\n‮two', project: 'apd' }));
	write(path.join(other, 'plans', 'beta', 'state.json'), '{"tasks":[{"status":"done"},{"status":"running"}]}');
	write(path.join(other, 'plans', 'beta', 'pending', '20261120-review-x.md'), '---\nkind: review\ntitle: X\n---\n');
	write(path.join(other, 'projects', 'apd', 'project.json'), '{"title":"APD"}');
	const list = path.join(tmp, 'list', 'dashboards.json');
	write(list, JSON.stringify({ version: 1, dashboards: [{ name: 'other', dataDir: other, projectRoot: path.join(tmp, 'other'), port: 4300, addedAt: 'x' }] }));
	const result = spawnSync(process.execPath, [path.join(dashboardDir, 'apps', 'cli', 'plans.ts'), 'list', '--all'], { encoding: 'utf8', cwd: path.join(tmp, 'own'), env: { ...process.env, AGENT_PLANNER_DATA: own, AGENT_PLANNER_PROJECT: path.join(tmp, 'own'), AGENT_PLANNER_REGISTRY: list } });
	assert.equal(result.status, 0, result.stderr);
	assert.deepEqual(result.stdout.trim().split('\n'), ['[own] alpha  Alpha  | 0/0 done  | 0 to review', '[other] beta  Beta two  [project apd]  | 1/2 done  | 1 to review']);
});
