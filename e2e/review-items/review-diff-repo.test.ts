// GET /api/review-diff for an item that names a project repo: its commits are read in that repo (an item with repo fe shows fe's commits); an item
// with no repo, or one the project does not list, reads the home repo as before.
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, test } from 'bun:test';
import { buildItem } from '@agent-planner/core/storage/pending-core.ts';
import { extraPlanDir } from '@agent-planner/core/storage/plans.ts';
import { freePort } from '@agent-planner/test-support/free-port.ts';
import { jsonBody } from '@agent-planner/test-support/json.ts';
import { repoWorld } from '@agent-planner/test-support/repo-world.ts';
import { waitForServer } from '@agent-planner/test-support/wait-for-server.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-review-diff-repo-'));
let server: ChildProcess | undefined;
afterAll(() => {
	server?.kill();
	rmSync(tmp, { recursive: true, force: true });
});

interface Diff {
	files: { path: string }[];
	commits: { subject: string }[];
	problems: string[];
}

const world = repoWorld(tmp, 'diff');
const commit = (repo: 'fe' | 'workspace', file: string, subject: string): string => {
	const git = (...args: string[]) => {
		const run = spawnSync('git', ['-C', world.repos[repo], '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' });
		assert.equal(run.status, 0, `${args.join(' ')}: ${run.stderr}`);
		return run.stdout.trim();
	};
	writeFileSync(path.join(world.repos[repo], file), `${subject}\n`);
	git('add', file);
	git('commit', '-qm', subject);
	return git('rev-parse', 'HEAD');
};

const ITEMS = { fe: '20260101-review-fe', none: '20260101-review-none', ghost: '20260101-review-ghost' };
let origin = '';

beforeAll(async () => {
	const feSha = commit('fe', 'app.tsx', 'fe change');
	commit('workspace', 'README.md', 'home change');
	const pending = path.join(extraPlanDir(world.data, 'alpha'), 'pending');
	mkdirSync(pending, { recursive: true });
	const write = (id: string, fields: { repo?: string }) => writeFileSync(path.join(pending, `${id}.md`), buildItem({ kind: 'review', title: id, body: 'body', trace: 'tr_abcdefgh1', commits: feSha, ...fields }));
	write(ITEMS.fe, { repo: 'fe' });
	write(ITEMS.none, {});
	write(ITEMS.ghost, { repo: 'ghost' });
	const port = await freePort();
	server = spawn(process.execPath, [path.join(dashboardDir, 'apps', 'server', 'server.ts')], { env: { ...world.env('workspace'), DASHBOARD_PORT: String(port), DASHBOARD_NO_POLL: '1' }, cwd: world.root, stdio: 'ignore' });
	origin = `http://127.0.0.1:${port}`;
	await waitForServer(origin);
}, 30_000);

const diff = async (item: string) => jsonBody<Diff>(await fetch(`${origin}/api/review-diff?plan=alpha&item=${item}`));

describe('GET /api/review-diff with a repo', () => {
	test('an item with repo fe shows the commits of fe', async () => {
		const body = await diff(ITEMS.fe);
		assert.deepEqual(body.commits.map((entry) => entry.subject), ['fe change']);
		assert.deepEqual(body.files.map((file) => file.path), ['app.tsx']);
		assert.deepEqual(body.problems, []);
	});

	test('an item with no repo, or an unlisted one, reads the home repo, where the sha is not', async () => {
		for (const item of [ITEMS.none, ITEMS.ghost]) {
			const body = await diff(item);
			assert.deepEqual(body.files, []);
			assert.match(body.problems.join('\n'), /is not in this repository/);
		}
	});
});
