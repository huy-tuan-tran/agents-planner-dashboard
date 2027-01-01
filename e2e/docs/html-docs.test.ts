// HTML as a format for docs: storage, CLIs, listing and the payload. The sandboxed
// rendering itself is checked in a browser (see README); here is everything the server and CLIs decide.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { buildDoc } from '@agent-planner/core/storage/docs-core.ts';
import { freePort } from '@agent-planner/test-support/free-port.ts';
import { waitForServer } from '@agent-planner/test-support/wait-for-server.ts';
import { PNG } from '@agent-planner/test-support/png.ts';
import type { ChildProcess } from 'node:child_process';
import { jsonBody, parseJson } from '@agent-planner/test-support/json.ts';
import { defined } from '@agent-planner/test-support/values.ts';
import type { StatePayload } from '../../apps/server/src/types.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-html-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const root = path.join(tmp, 'root');
const cli = (script: string, ...args: string[]) => spawnSync(process.execPath, [path.join(dashboardDir, 'apps', 'cli', script), ...args], { encoding: 'utf8', env: { ...process.env, DASHBOARD_ROOT: root, CLAUDE_CODE_SESSION_ID: 'main-s' } });
const PAGE = '<!doctype html><html><head><title>t</title><style>h1{color:red}</style></head><body><h1>Result</h1><p>All <b>12</b> done.</p><img src="assets/a.png" alt="a"></body></html>';

describe('CLIs', () => {
	test('docs.ts add --body-file x.html stores an html doc, list shows the format, one id is never two files', () => {
		const file = path.join(tmp, 'page.html');
		writeFileSync(file, PAGE);
		const added = cli('docs.ts', 'add', '--title', 'Visual run', '--body-file', file, '--kind', 'report', '--trace', 'new');
		assert.equal(added.status, 0, added.stderr);
		assert.match(added.stdout, /\.html {2}\[html, report, plan\]/);
		const md = cli('docs.ts', 'add', '--title', 'Visual run', '--body', 'plain', '--kind', 'report', '--name', 'visual-run.md', '--trace', 'new');
		assert.match(md.stdout, /\[md, report, plan\]/);
		const ids = [...(added.stdout + md.stdout).matchAll(/([^/\s]+)\.(?:md|html) {2}\[/g)].map((m) => m[1]);
		assert.equal(new Set(ids).size, 2);
		const htmlId = defined(ids[0], 'the html doc id');
		assert.ok(existsSync(path.join(root, 'docs', `${ids[0]}.html`)) && existsSync(path.join(root, 'docs', `${ids[1]}.md`)));
		const clash = cli('docs.ts', 'add', '--title', 'Visual run', '--body', 'plain', '--name', `${ids[0]}.md`, '--trace', 'new');
		assert.equal(clash.status, 1, 'the markdown doc did not reuse the html doc id');
		assert.match(clash.stderr, /one id is one file/);
		const listed = cli('docs.ts', 'list').stdout;
		assert.match(listed, new RegExp(`${ids[0]} {2}\\[html, report\\] {2}plan {2}Visual run`));
		assert.match(listed, new RegExp(`${ids[1]} {2}\\[md, report\\] {2}plan {2}Visual run`));
		assert.deepEqual(parseJson<{ format: string }[]>(cli('docs.ts', 'list', '--json').stdout).map((doc) => doc.format).sort(), ['html', 'md']);
		const big = path.join(tmp, 'big.html');
		writeFileSync(big, `<p>${'x'.repeat(1024 * 1024 + 10)}</p>`);
		assert.equal(cli('docs.ts', 'add', '--title', 'Too big', '--body-file', big, '--trace', 'new').status, 1);
		// attach + remove + restore work for html docs too
		const pic = path.join(tmp, 'a.png');
		writeFileSync(pic, PNG);
		const attached = cli('docs.ts', 'attach', htmlId, pic);
		assert.equal(attached.status, 0, attached.stderr);
		assert.match(attached.stdout, /<img src="assets\/<file>">[\s\S]*a\.png/);
		assert.equal(cli('docs.ts', 'remove', htmlId, '--trace', 'new').status, 0);
		assert.ok(existsSync(path.join(root, 'docs', 'archive', `${ids[0]}.html`)) && existsSync(path.join(root, 'docs', 'archive', `${ids[0]}.assets`, 'a.png')));
		assert.equal(cli('docs.ts', 'restore', htmlId, '--trace', 'new').status, 0);
		assert.ok(existsSync(path.join(root, 'docs', `${ids[0]}.html`)));
	});
	test('docs.ts add x.html, list shows the format, attach and remove follow it', () => {
		const file = path.join(tmp, 'layout.html');
		writeFileSync(file, PAGE);
		assert.equal(cli('docs.ts', 'add', file, '--trace', 'new').status, 0);
		assert.match(cli('docs.ts', 'list').stdout, /layout {2}\[html, decision\]/);
		const pic = path.join(tmp, 'b.png');
		writeFileSync(pic, PNG);
		assert.equal(cli('docs.ts', 'attach', 'layout.html', pic).status, 0);
		assert.ok(existsSync(path.join(root, 'docs', 'layout.assets', 'b.png')));
		assert.equal(cli('docs.ts', 'remove', 'layout.html', '--trace', 'new').status, 0);
		assert.ok(existsSync(path.join(root, 'docs', 'archive', 'layout.html')) && existsSync(path.join(root, 'docs', 'archive', 'layout.assets', 'b.png')));
		assert.equal(cli('docs.ts', 'add', path.join(tmp, 'x.htm'), '--trace', 'new').status, 1);
	});
});

describe('the payload', async () => {
	const port = await freePort();
	const origin = `http://127.0.0.1:${port}`;
	let child: ChildProcess | undefined;
	beforeAll(async () => {
		const root2 = path.join(tmp, 'srv');
		for (const dir of ['pending', 'pickup', 'done', 'docs']) mkdirSync(path.join(root2, dir), { recursive: true });
		mkdirSync(path.join(tmp, 'hk'), { recursive: true });
		writeFileSync(path.join(root2, 'docs', '20261013-0700-visual.html'), buildDoc({ title: 'Visual', body: PAGE, format: 'html', kind: 'report', created: '2026-10-13T07:00:00Z' }));
		writeFileSync(path.join(root2, 'docs', '20261013-0701-notes.md'), buildDoc({ title: 'Notes', body: 'text', kind: 'report', created: '2026-10-13T07:01:00Z' }));
		writeFileSync(path.join(root2, 'docs', 'layout.html'), PAGE);
		writeFileSync(path.join(root2, 'docs', 'notes.md'), '# n\n');
		child = spawn(process.execPath, [path.join(dashboardDir, 'apps/server/server.ts')], { env: { ...process.env, DASHBOARD_PORT: String(port), DASHBOARD_NO_POLL: '1', DASHBOARD_ROOT: root2, DASHBOARD_DB_PATH: path.join(tmp, 's.db'), DASHBOARD_COMMENTS_PATH: path.join(tmp, 'c.jsonl'), DASHBOARD_PLANS_BASE: path.join(tmp, 'base'), DASHBOARD_HOOK_STATE_DIR: path.join(tmp, 'hk') }, stdio: 'ignore' });
		await waitForServer(origin);
	});
	afterAll(() => child?.kill());
	test('docs carry their format; html bodies are the raw page', async () => {
		let state: StatePayload | undefined;
		for (let attempt = 0; attempt < 40 && !((state?.docs.length ?? 0) >= 4); attempt += 1) {
			state = await jsonBody<StatePayload>(await fetch(`${origin}/api/state`));
			await new Promise((resolve) => setTimeout(resolve, 100));
		}
		const listed = defined(state, 'the plan state').docs;
		const names = listed.map((d) => d.name);
		assert.deepEqual([...names].sort(), ['20261013-0700-visual.html', '20261013-0701-notes.md', 'layout.html', 'notes.md']);
		assert.ok(names.indexOf('20261013-0701-notes.md') < names.indexOf('20261013-0700-visual.html'), 'newest first');
		assert.deepEqual(listed.filter((d) => d.name.startsWith('2026')).map((d) => [d.format, d.kind]), [['md', 'report'], ['html', 'report']]);
		assert.equal(listed.find((d) => d.name === '20261013-0700-visual.html')?.content, PAGE);
	});
	test('a comment on an html doc or report is accepted (whole page), an unknown one is refused', async () => {
		const post = (doc: string) => fetch(`${origin}/api/comments`, { method: 'POST', headers: { origin, 'x-dashboard': '1', 'content-type': 'application/json' }, body: JSON.stringify({ plan: 'tera', doc, block: 0, quote: '', text: 'looks wrong' }) });
		assert.ok((await post('layout.html')).ok);
		assert.ok((await post('20261013-0700-visual.html')).ok);
		assert.ok((await post('report:20261013-0700-visual')).ok, 'the old report name still works');
		assert.equal((await post('ghost.html')).status, 400);
	});
});
