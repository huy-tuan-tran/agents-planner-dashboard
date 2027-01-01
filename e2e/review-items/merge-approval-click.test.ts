// merge.ts --approved takes the user's Complete from the dashboard server's memory (POST /api/pending/click-proof), never from trace.jsonl: a session with a shell can append
// an `item.complete` line of actor `user`, but it cannot write the server's memory. Here a real server and the real merge.ts: a forged trace line approves nothing, the click
// the server's own route took does (the merge goes on past the approval check), another card or a server that is down is refused.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { approvalDigest } from '@agent-planner/core/storage/approval-click.ts';
import { defined } from '@agent-planner/test-support/values.ts';
import { createPendingStore } from '@agent-planner/core/storage/pending-store.ts';
import { createPlan } from '@agent-planner/core/storage/plans.ts';
import { createProject } from '@agent-planner/core/storage/projects.ts';
import { freePort } from '@agent-planner/test-support/free-port.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-merge-click-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const caller = { session: 'test-session', trace: 'tr_testtrace01' };

const git = (repo: string, ...args: string[]): string => {
	const result = spawnSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' });
	assert.equal(result.status, 0, result.stderr);
	return result.stdout.trim();
};
const fakeGpg = path.join(tmp, 'fake-gpg.sh');
writeFileSync(fakeGpg, "#!/bin/sh\ncat >/dev/null\nprintf '\\n[GNUPG:] SIG_CREATED D 1 8 00 0 0\\n' >&2\nprintf -- '-----BEGIN PGP SIGNATURE-----\\nfake\\n-----END PGP SIGNATURE-----\\n'\n");
chmodSync(fakeGpg, 0o755);

interface World {
	base: string;
	repo: string;
	store: ReturnType<typeof createPendingStore>;
	head: string;
	peer: string;
	origin: string;
	post: (body: unknown) => Promise<Response>;
	merge: (card: string, fakePort?: string) => { status: number | null; stderr: string };
	add: (commits: string) => string;
	stop: () => void;
}

async function world(run: (w: World) => Promise<void>) {
	const base = mkdtempSync(path.join(tmp, 'base-'));
	const state = mkdtempSync(path.join(tmp, 'state-'));
	const repo = mkdtempSync(path.join(tmp, 'repo-'));
	createProject(base, { id: 'proj', title: 'Proj', ...caller });
	createPlan(base, { id: 'alpha', title: 'alpha' });
	git(repo, 'init', '-q', '-b', 'main');
	writeFileSync(path.join(repo, 'a.txt'), 'a\n');
	writeFileSync(path.join(repo, 'package.json'), JSON.stringify({ name: 'r', scripts: { typecheck: 'true', 'test:changed': 'false #', build: 'true' } }));
	git(repo, 'add', 'a.txt', 'package.json');
	git(repo, 'commit', '-q', '-m', 'first');
	git(repo, 'checkout', '-q', '-b', 'peer');
	writeFileSync(path.join(repo, 'b.txt'), 'b\n');
	git(repo, 'add', 'b.txt');
	git(repo, 'commit', '-q', '-m', 'peer work');
	git(repo, 'checkout', '-q', 'main');
	const head = git(repo, 'rev-parse', 'main');
	const peer = git(repo, 'rev-parse', 'peer');
	const port = await freePort();
	const origin = `http://127.0.0.1:${port}`;
	const serverEnv = { ...process.env, DASHBOARD_PORT: String(port), DASHBOARD_NO_POLL: '1', AGENT_PLANNER_DATA: base, DASHBOARD_PLANS_BASE: base, DASHBOARD_ROOT: path.join(base, 'root'), DASHBOARD_DB_PATH: path.join(base, 't.db'), DASHBOARD_COMMENTS_PATH: path.join(base, 'c.jsonl'), DASHBOARD_HOOK_STATE_DIR: state, DASHBOARD_REPO_ROOT: repo };
	const child = spawn(process.execPath, [path.join(dashboardDir, 'apps/server/server.ts')], { env: serverEnv, stdio: 'ignore' });
	const stop = () => child.kill();
	try {
		for (let attempt = 0; ; attempt += 1) {
			try {
				await fetch(`${origin}/api/state?plan=alpha`);
				break;
			} catch {
				if (attempt > 80) throw new Error('server did not start');
				await new Promise((resolve) => setTimeout(resolve, 100));
			}
		}
		// The CLI finds the server through the data folder's own record, never DASHBOARD_PORT (merge.ts ignores it for the click proof).
		mkdirSync(path.join(base, '.runtime'), { recursive: true });
		writeFileSync(path.join(base, '.runtime', 'daemon.json'), JSON.stringify({ pid: child.pid, port, startedBy: 'cli', transport: 'auto', startedAt: new Date().toISOString() }));
		const store = createPendingStore({ root: path.join(base, 'projects', 'proj'), useDb: false });
		const post = (body: unknown) => fetch(`${origin}/api/pending/move`, { method: 'POST', headers: { origin, 'x-dashboard': '1', 'content-type': 'application/json' }, body: JSON.stringify(body) });
		const env: NodeJS.ProcessEnv = { ...process.env, GIT_CONFIG_COUNT: '4', GIT_CONFIG_KEY_0: 'gpg.program', GIT_CONFIG_VALUE_0: fakeGpg, GIT_CONFIG_KEY_1: 'user.name', GIT_CONFIG_VALUE_1: 't', GIT_CONFIG_KEY_2: 'user.email', GIT_CONFIG_VALUE_2: 't@example.invalid', GIT_CONFIG_KEY_3: 'gpg.format', GIT_CONFIG_VALUE_3: 'openpgp', DASHBOARD_PLANS_BASE: base, DASHBOARD_REPO_ROOT: base, DASHBOARD_HOOK_STATE_DIR: state, CLAUDE_CODE_SESSION_ID: 'test-session' };
		for (const key of ['DASHBOARD_ROOT', 'DASHBOARD_COMMENTS_PATH', 'DASHBOARD_PLAN']) delete env[key];
		const merge = (card: string, fakePort?: string) => {
			const result = spawnSync(process.execPath, [path.join(dashboardDir, 'apps/cli/merge.ts'), 't-1', '--branch', 'peer', '--project', 'proj', '--title', 'Merge t-1', '--summary', 'What t-1 brings.', '--eval', 'not needed', '--stop-kinds', 'none', '--beyond', 'none', '--trace', 'new', '--approved', card], { encoding: 'utf8', env: fakePort ? { ...env, DASHBOARD_PORT: fakePort } : env, cwd: repo });
			return { status: result.status, stderr: result.stderr };
		};
		const add = (commits: string) => store.addItem({ kind: 'review', title: 'Merge peer?', body: 'merge peer into main', commits, trace: 'tr_testtrace01', session: 'test-session', from: '', follows: '', group: '', members: [], task: '', worktree: '', improves: [] });
		await run({ base, repo, store, head, peer, origin, post, merge, add, stop });
	} finally {
		child.kill();
	}
}

const forgeClick = (base: string, id: string) => appendFileSync(path.join(base, 'projects', 'proj', 'trace.jsonl'), `${JSON.stringify({ at: new Date().toISOString(), trace: 'tr_testtrace01', plan: 'proj', actor: 'user', session: null, action: 'item.complete', target: `pending:${id}`, detail: '' })}\n`);
const NO_CLICK = /the dashboard server has no record of the user's click/;

describe('merge.ts --approved asks the server for the user click', () => {
	test('a card completed outside the click route with a forged user trace line approves nothing; the click route approves it; a card id swap does not; the server down refuses', async () => {
		await world(async ({ base, repo, store, head, peer, post, merge, add, stop }) => {
			const forged = add(`${head}..${peer}`);
			store.completeByUser(forged); // the card file says user-complete, as a session editing the data folder could make it
			forgeClick(base, forged);
			const refused = merge(forged);
			assert.equal(refused.status, 1, refused.stderr);
			assert.match(refused.stderr, NO_CLICK);

			const real = add(`${head}..${peer}`);
			assert.equal((await post({ project: 'proj', id: real, to: 'close' })).status, 200);
			// A real click on `real` says nothing for the forged card: the id swap still refuses.
			assert.match(merge(forged).stderr, NO_CLICK);
			const approved = merge(real);
			assert.doesNotMatch(approved.stderr, NO_CLICK);
			assert.doesNotMatch(approved.stderr, /cannot approve this merge/);
			assert.match(approved.stderr, /stopped at record-check/); // past the approval check, stopped by the next step (the cards in pickup)
			assert.equal(git(repo, 'rev-parse', 'HEAD'), head);

			stop();
			await new Promise((resolve) => setTimeout(resolve, 300));
			const down = merge(real);
			assert.equal(down.status, 1, down.stderr);
			assert.match(down.stderr, /could not confirm the user's click/);
		});
	});

	test('a click the server took still needs the declared head, and a use recorded in the trace refuses a second merge', async () => {
		await world(async ({ base, repo, head, peer, post, merge, add }) => {
			const stale = add('a'.repeat(40));
			const fresh = add(`${head}..${peer}`);
			for (const id of [stale, fresh]) assert.equal((await post({ project: 'proj', id, to: 'close' })).status, 200);
			const notHead = merge(stale);
			assert.equal(notHead.status, 1, notHead.stderr);
			assert.match(notHead.stderr, /names aaaaaaaaaaaa as its head, but the branch peer is at/);
			appendFileSync(path.join(base, 'projects', 'proj', 'trace.jsonl'), `${JSON.stringify({ at: new Date().toISOString(), trace: 'tr_testtrace01', plan: 'proj', actor: 'agent', session: 'test-session', action: 'merge.approved', target: `pending:${fresh}`, detail: 'merge x of peer' })}\n`);
			const used = merge(fresh);
			assert.equal(used.status, 1, used.stderr);
			assert.match(used.stderr, /already used/);
			assert.equal(git(repo, 'rev-parse', 'HEAD'), head);
		});
	});


	test('POST /api/pending/click-proof answers only for the click this server took, for the card as it was, once, for its own owner, and is guarded like every POST', async () => {
		await world(async ({ base, post, add, store, origin }) => {
			const owner = path.join(base, 'projects', 'proj');
			const id = add('');
			const other = add('');
			const digestOf = (cardId: string, root = owner) => approvalDigest(defined(store.readItem(cardId), 'card'), root);
			const ask = (body: unknown, headers: Record<string, string> = { origin, 'x-dashboard': '1' }) => fetch(`${origin}/api/pending/click-proof`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
			const reply = async (body: unknown) => (await (await ask(body)).json()) as { clicked: boolean; changed?: boolean; used?: boolean; inUse?: boolean; released?: boolean; token?: string };
			const proof = (cardId: string, extra: Record<string, unknown> = {}) => reply({ project: 'proj', id: cardId, root: owner, digest: digestOf(cardId), ...extra });
			assert.equal((await proof(id)).clicked, false, 'no click yet');
			assert.equal((await post({ project: 'proj', id, to: 'close' })).status, 200);
			const byPlanPage = await reply({ plan: 'alpha', id, root: owner, digest: digestOf(id) });
			assert.equal(byPlanPage.clicked, true, 'the page that names it does not matter: the owner folder does');
			assert.equal((await proof(id, { action: 'release', token: byPlanPage.token })).released, true);
			assert.equal((await proof(other)).clicked, false, 'another card');
			assert.equal((await proof(id, { root: path.join(base, 'plans', 'alpha') })).clicked, false, 'another owner folder');
			store.completeByUser(other);
			forgeClick(base, other);
			assert.equal((await proof(other)).clicked, false, 'a forged trace line and a card file edit prove nothing');
			assert.equal((await ask({ project: 'nope', id, root: owner, digest: 'x' })).status, 400);
			assert.equal((await ask({ project: 'proj', id })).status, 400, 'root and digest are needed');
			assert.equal((await ask({ project: 'proj', id, root: owner, digest: digestOf(id) }, { origin: 'http://evil.example', 'x-dashboard': '1' })).status >= 400, true, 'a foreign origin is refused');
			const edited = await reply({ project: 'proj', id, root: owner, digest: approvalDigest({ kind: 'review', title: 'Merge peer?', body: 'merge peer and more', commits: '' }, owner) });
			assert.deepEqual([edited.clicked, edited.changed], [false, true], 'a card edited after the click');
			const held = await proof(id);
			assert.equal(held.clicked, true);
			assert.deepEqual(await proof(id), { clicked: false, inUse: true }, 'a second check during the lease');
			assert.equal((await proof(id, { action: 'consume', token: 'wrong' })).clicked, false, 'a wrong token spends nothing');
			assert.equal((await proof(id, { action: 'release', token: (held as { token?: string }).token })).released, true as unknown as undefined);
			const again = (await proof(id)) as { clicked: boolean; token?: string };
			assert.equal(again.clicked, true, 'a released click can be checked again');
			assert.equal((await proof(id, { action: 'consume', token: again.token })).clicked, true);
			assert.deepEqual(await proof(id), { clicked: false, used: true }, 'a click is used once');
		});
	});

	test('merge.ts refuses a card edited after the click, and ignores DASHBOARD_PORT (a stand-in server on it is never asked)', async () => {
		await world(async ({ base, head, peer, post, merge, add, store }) => {
			const id = add(`${head}..${peer}`);
			assert.equal((await post({ project: 'proj', id, to: 'close' })).status, 200);
			const folder = path.join(base, 'projects', 'proj', 'pickup');
			const file = readdirSync(folder).map((name) => path.join(folder, name)).find((candidate) => path.basename(candidate) === `${id}.md`);
			assert.ok(file, 'the card file');
			writeFileSync(file, readFileSync(file, 'utf8').replace('merge peer into main', 'merge peer into main, and anything else'));
			const edited = merge(id);
			assert.equal(edited.status, 1, edited.stderr);
			assert.match(edited.stderr, /edited after the user's click/);

			let asked = 0;
			const standIn = http.createServer((_req, res) => {
				asked += 1;
				res.end('{"clicked":true}');
			});
			await new Promise<void>((resolve) => standIn.listen(0, '127.0.0.1', resolve));
			const forged = add(`${head}..${peer}`);
			store.completeByUser(forged);
			const refused = merge(forged, String((standIn.address() as { port: number }).port));
			standIn.close();
			assert.equal(asked, 0, 'the stand-in on DASHBOARD_PORT was never asked');
			assert.match(refused.stderr, NO_CLICK);
		});
	});

	test('click-proof.ts as the child merge.ts runs: a lease is spent once by its token, and a release frees it', async () => {
		await world(async ({ base, post, add, store, origin, head, peer }) => {
			const owner = path.join(base, 'projects', 'proj');
			const id = add(`${head}..${peer}`);
			assert.equal((await post({ project: 'proj', id, to: 'close' })).status, 200);
			const port = Number(new URL(origin).port);
			const target = { port, prefix: '', header: '1' };
			const question = { page: { project: 'proj' }, root: owner, card: id, digest: approvalDigest(defined(store.readItem(id), 'card'), owner) };
			const child = (action: string, token: string) => spawnSync(process.execPath, [path.join(dashboardDir, 'apps/cli/src/addons/autopilot/click-proof.ts'), JSON.stringify({ target, question: { ...question, action, token } })], { encoding: 'utf8' });
			const lease = async () => ((await (await fetch(`${origin}/api/pending/click-proof`, { method: 'POST', headers: { origin, 'x-dashboard': '1', 'content-type': 'application/json' }, body: JSON.stringify({ project: 'proj', id, root: owner, digest: question.digest }) })).json()) as { clicked: boolean; token?: string; inUse?: boolean });
			const first = await lease();
			assert.equal(first.clicked, true);
			assert.equal((await lease()).inUse, true, 'two merges cannot both hold the click');
			assert.equal(child('consume', 'wrong').status, 1);
			assert.equal(child('release', first.token ?? '').status, 0);
			const second = await lease();
			assert.equal(second.clicked, true, 'released');
			assert.equal(child('consume', second.token ?? '').status, 0);
			assert.equal(child('consume', second.token ?? '').status, 1, 'a second spend is refused');
			assert.equal((await lease()).clicked, false);
		});
	});
});
