// apps/cli/src/addons/autopilot/merge-record-repo.ts: the repo merge.ts names to the record (`--repo`), decided before anything is merged.
// The session's own repo (CLAUDE_PROJECT_DIR) is never the answer: the record reads git where the merge ran.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { recordRepoOf } from '../../src/addons/autopilot/merge-record-repo.ts';
import { DASHBOARD_REPO_FLAG } from '../../src/dashboard-repo.ts';

const scratch = mkdtempSync(path.join(os.tmpdir(), 'merge-record-repo-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const home = path.join(scratch, 'workspace');
const fe = path.join(scratch, 'game-fe');
const dashboard = path.join(scratch, 'dashboard');
const stranger = path.join(scratch, 'stranger');
for (const folder of [home, fe, dashboard, stranger]) mkdirSync(folder, { recursive: true });
const base = path.join(home, '.agents', 'dashboard');
mkdirSync(path.join(base, 'projects', 'terrarium'), { recursive: true });
writeFileSync(path.join(base, 'projects', 'terrarium', 'project.json'), JSON.stringify({ id: 'terrarium', title: 'Terrarium', repos: [{ name: 'workspace', path: home, home: true }, { name: 'fe', path: fe }] }));
// The session is in the home repo while the merge runs in another one.
const env = { CLAUDE_PROJECT_DIR: home, DASHBOARD_REPO_ROOT: home };
const decide = (repoDir: string, project = 'terrarium') => recordRepoOf({ base, project, repoDir, env, dashboard });

describe('the repo the record reads git in', () => {
	test('a repo of the project is named, even when the session is in another one (case a)', () => {
		assert.deepEqual(decide(fe), { ok: true, flag: 'fe' });
		assert.deepEqual(decide(home), { ok: true, flag: 'workspace' });
	});

	test("the dashboard's own checkout, outside the project's repos, is named with the one dashboard flag (case b)", () => {
		assert.deepEqual(decide(dashboard), { ok: true, flag: DASHBOARD_REPO_FLAG });
	});

	test('any other repo is recorded by its own folder: no repo name, the real path for pending.ts --merge-repo', () => {
		assert.deepEqual(decide(stranger), { ok: true, flag: null, mergeRepo: realpathSync(stranger) });
	});

	test('a project with no repo list records its home by folder, and still names the dashboard checkout', () => {
		const plain = path.join(base, 'projects', 'plain');
		mkdirSync(plain, { recursive: true });
		writeFileSync(path.join(plain, 'project.json'), JSON.stringify({ id: 'plain', title: 'Plain' }));
		assert.deepEqual(decide(home, 'plain'), { ok: true, flag: null, mergeRepo: realpathSync(home) });
		assert.deepEqual(decide(dashboard, 'plain'), { ok: true, flag: DASHBOARD_REPO_FLAG });
		assert.equal(decide(stranger, 'plain').ok, true);
	});
});
