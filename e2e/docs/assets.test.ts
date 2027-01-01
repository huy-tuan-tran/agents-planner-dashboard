// Images in docs: <name>.assets/ folders, the strict read-only route, the --attach CLIs, and
// archiving that takes the images along.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { freePort } from '@agent-planner/test-support/free-port.ts';
import { PNG } from '@agent-planner/test-support/png.ts';
import { waitForServer } from '@agent-planner/test-support/wait-for-server.ts';
import type { ChildProcess } from 'node:child_process';
import { captured, defined } from '@agent-planner/test-support/values.ts';
import { jsonBody } from '@agent-planner/test-support/json.ts';
import type { StatePayload } from '../../apps/server/src/types.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-assets-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const root = path.join(tmp, 'root');
const pic = (name: string) => {
	const file = path.join(tmp, name);
	writeFileSync(file, PNG);
	return file;
};
const cli = (script: string, ...args: string[]) => spawnSync(process.execPath, [path.join(dashboardDir, 'apps', 'cli', script), ...args], { encoding: 'utf8', env: { ...process.env, DASHBOARD_ROOT: root, CLAUDE_CODE_SESSION_ID: 'main-s' } });
const REPORT = '20261013-0700-shots';
const idOf = (result: { stdout: string }) => captured(/([^/\s]+)\.md {2}\[/, result.stdout);

describe('CLIs', () => {
	test('docs.ts add --attach stores images next to the doc and prints the lines to embed; attach adds more', () => {
		const added = cli('docs.ts', 'add', '--title', 'Shots', '--body', '## Result\n\nok', '--attach', pic('before-home.png'), '--attach', pic('after-home.png'), '--trace', 'new');
		assert.equal(added.status, 0, added.stderr);
		const id = idOf(added);
		assert.deepEqual(readdirSync(path.join(root, 'docs', `${id}.assets`)).sort(), ['after-home.png', 'before-home.png']);
		assert.match(added.stdout, /!\[before: home\]\(assets\/before-home\.png\)\n!\[after: home\]\(assets\/after-home\.png\)/);
		const more = cli('docs.ts', 'attach', id, pic('extra.png'));
		assert.equal(more.status, 0, more.stderr);
		assert.match(more.stdout, /!\[extra\]\(assets\/extra\.png\)/);
		assert.equal(cli('docs.ts', 'attach', id, pic('extra.png')).status, 1, 'never replaces');
		assert.equal(cli('docs.ts', 'attach', '20200101-0000-nope', pic('z.png')).status, 1);
		assert.equal(cli('docs.ts', 'attach', '../x', pic('z.png')).status, 2);
		assert.equal(cli('docs.ts', 'attach', id).status, 2);
		// remove takes the images with it, restore brings them back
		assert.equal(cli('docs.ts', 'remove', id, '--trace', 'new').status, 0);
		assert.ok(existsSync(path.join(root, 'docs', 'archive', `${id}.assets`, 'before-home.png')) && !existsSync(path.join(root, 'docs', `${id}.assets`)));
		assert.equal(cli('docs.ts', 'restore', id, '--trace', 'new').status, 0);
		assert.ok(existsSync(path.join(root, 'docs', `${id}.assets`, 'after-home.png')));
	});
	test('docs.ts edit --attach / --detach changes the images of a doc, and a retarget takes them along', () => {
		const id = idOf(cli('docs.ts', 'add', '--title', 'Edited shots', '--body', 'text', '--attach', pic('one-e.png'), '--trace', 'new'));
		const edited = cli('docs.ts', 'edit', id, '--attach', pic('two-e.png'), '--detach', 'one-e.png', '--trace', 'new');
		assert.equal(edited.status, 0, edited.stderr);
		assert.deepEqual(readdirSync(path.join(root, 'docs', `${id}.assets`)), ['two-e.png']);
		assert.equal(cli('docs.ts', 'edit', id, '--detach', 'ghost.png', '--trace', 'new').status, 2);
	});
	test('docs.ts add of a markdown file with --attach, attach, remove', () => {
		const md = path.join(tmp, 'notes.md');
		writeFileSync(md, '# Notes\n\n![shot](assets/s.png)\n');
		const added = cli('docs.ts', 'add', md, '--attach', pic('s.png'), '--trace', 'new');
		assert.equal(added.status, 0, added.stderr);
		assert.ok(existsSync(path.join(root, 'docs', 'notes.assets', 's.png')));
		assert.equal(cli('docs.ts', 'attach', 'notes.md', pic('t.png')).status, 0);
		assert.equal(cli('docs.ts', 'attach', 'ghost.md', pic('t2.png')).status, 1);
		assert.equal(cli('docs.ts', 'attach', '../x.md', pic('t2.png')).status, 2);
		assert.equal(cli('docs.ts', 'remove', 'notes.md', '--trace', 'new').status, 0);
		assert.ok(existsSync(path.join(root, 'docs', 'archive', 'notes.assets', 's.png')));
	});
});

describe('GET /api/assets/<plan>/<doc|global>/<stem>/<file>', async () => {
	const port = await freePort();
	const origin = `http://127.0.0.1:${port}`;
	let child: ChildProcess | undefined;
	const root2 = path.join(tmp, 'srv');
	beforeAll(async () => {
		for (const dir of ['pending', 'pickup', 'done', path.join('docs', `${REPORT}.assets`), path.join('docs', 'notes.assets')]) mkdirSync(path.join(root2, dir), { recursive: true }); // the default plan's docs live under DASHBOARD_ROOT
		writeFileSync(path.join(root2, 'docs', `${REPORT}.md`), '---\ntitle: Shots\nkind: report\ncreated: 2026-10-13T07:00:00Z\n---\n\n![a](assets/a.png)\n');
		writeFileSync(path.join(root2, 'docs', `${REPORT}.assets`, 'a.png'), PNG);
		mkdirSync(path.join(tmp, 'base', 'global', 'docs', 'shared.assets'), { recursive: true });
		writeFileSync(path.join(tmp, 'base', 'global', 'docs', 'shared.md'), '# Shared\n');
		writeFileSync(path.join(tmp, 'base', 'global', 'docs', 'shared.assets', 'g.png'), PNG);
		writeFileSync(path.join(root2, 'docs', 'notes.md'), '# Notes\n');
		writeFileSync(path.join(root2, 'docs', 'notes.assets', 'n.png'), PNG);
		mkdirSync(path.join(tmp, 'hk'), { recursive: true });
		child = spawn(process.execPath, [path.join(dashboardDir, 'apps/server/server.ts')], { env: { ...process.env, DASHBOARD_PORT: String(port), DASHBOARD_NO_POLL: '1', DASHBOARD_ROOT: root2, DASHBOARD_DB_PATH: path.join(tmp, 's.db'), DASHBOARD_COMMENTS_PATH: path.join(tmp, 'c.jsonl'), DASHBOARD_PLANS_BASE: path.join(tmp, 'base'), DASHBOARD_HOOK_STATE_DIR: path.join(tmp, 'hk') }, stdio: 'ignore' });
		await waitForServer(origin);
	});
	afterAll(() => child?.kill());
	const get = (route: string, init?: RequestInit) => fetch(`${origin}/api/assets/${route}`, init);
	test('serves the image with its own type and the usual security headers, read-only', async () => {
		const res = await get(`tera/doc/${REPORT}/a.png`);
		assert.deepEqual([res.status, res.headers.get('content-type'), res.headers.get('x-content-type-options')], [200, 'image/png', 'nosniff']);
		assert.deepEqual(Buffer.from(await res.arrayBuffer()), PNG);
		assert.equal((await get('tera/doc/notes/n.png')).status, 200);
		assert.equal((await get('tera/global/shared/g.png')).status, 200, 'a global doc\'s image is served under any plan');
		assert.equal((await get(`tera/doc/${REPORT}/a.png`, { method: 'HEAD' })).status, 200);
		assert.equal((await get(`tera/doc/${REPORT}/a.png`, { method: 'POST', headers: { origin, 'x-dashboard': '1' } })).status, 405);
	});
	test('the payload counts the images of every doc, for the lists', async () => {
		let state: StatePayload | undefined;
		for (let attempt = 0; attempt < 40 && !(state?.docs.some((doc) => doc.name === 'notes.md') && state.docs.some((doc) => doc.name === 'shared.md')); attempt += 1) {
			state = await jsonBody<StatePayload>(await fetch(`${origin}/api/state`));
			await new Promise((resolve) => setTimeout(resolve, 100));
		}
		const docs = defined(state, 'the plan state').docs;
		assert.equal(docs.find((doc) => doc.name === `${REPORT}.md`)?.assetCount, 1);
		assert.equal(docs.find((doc) => doc.name === 'notes.md')?.assetCount, 1);
		assert.equal(docs.find((doc) => doc.name === 'shared.md')?.assetCount, 1);
	});
	test('traversal, wrong kinds, unknown plans, foreign origins: nothing is served', async () => {
		for (const route of [`tera/doc/${REPORT}/..%2Fa.png`, `tera/doc/..%2F${REPORT}/a.png`, `tera/doc/${REPORT}/a.svg`, `tera/report/${REPORT}/a.png`, `tera/global/${REPORT}/a.png`, 'ghost/doc/notes/n.png', 'tera/doc/x/y/z/w.png', 'tera/%00/notes/n.png', `tera/doc/${REPORT}`, 'tera']) assert.equal((await get(route)).status, 404, route);
		assert.equal((await get('tera/doc/notes/n.png', { headers: { origin: 'http://evil.example' } })).status, 403);
	});
});
