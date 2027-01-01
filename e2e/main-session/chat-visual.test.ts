// The chat's visual frames end to end: `chat-visual.ts add` copies files into the root plan's chat-visuals/ folder within its limits and traces
// it; /chat-visual/<plan>/<file.html> and /chat-visual/mermaid send the frame CSP built from the origin they are served on (and may be framed);
// /vendor/mermaid.js and /vendor/chart.js are served, and the page app never names them. A project's main session has its own folder
// (projects/<id>/chat-visuals/, `add --project`), served for the project page (`project:<id>`) and for a plan its main session handles.
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, test } from 'bun:test';
import { readTraceEvents } from '@agent-planner/core/domain/trace.ts';
import { freePort } from '@agent-planner/test-support/free-port.ts';
import { PNG } from '@agent-planner/test-support/png.ts';
import { writeTestRegistry } from '@agent-planner/test-support/registry.ts';
import { waitForServer } from '@agent-planner/test-support/wait-for-server.ts';
import { FRAME_MESSAGES } from '../../apps/web/ui/addons/chat-visuals/visual-frames.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(path.join(tmpdir(), 'chat-visual-'));
const data = path.join(tmp, 'data');
const visuals = path.join(data, 'plans', 'alpha', 'chat-visuals');
const files = path.join(tmp, 'files');
let server: ChildProcess | undefined;
let origin = '';

afterAll(() => {
	server?.kill();
	rmSync(tmp, { recursive: true, force: true });
});

const cli = (...args: string[]) => spawnSync(process.execPath, [path.join(dashboardDir, 'apps', 'cli', 'chat-visual.ts'), ...args], { encoding: 'utf8', env: { ...process.env, DASHBOARD_PLANS_BASE: data, AGENT_PLANNER_PROJECT: tmp, CLAUDE_CODE_SESSION_ID: 'agent-s' } });
function file(name: string, content: string | Buffer = '<p>a visual</p>'): string {
	const at = path.join(files, name);
	writeFileSync(at, content);
	return at;
}

beforeAll(async () => {
	for (const [plan, meta] of [['alpha', { title: 'Alpha', status: 'active' }], ['beta', { title: 'Beta', status: 'active' }], ['sub', { title: 'Sub', status: 'active', kind: 'subplan', parent: 'alpha', parentTask: '1' }]] as const) {
		mkdirSync(path.join(data, 'plans', plan), { recursive: true });
		writeFileSync(path.join(data, 'plans', plan, 'state.json'), '{"meta":{},"tasks":[{"id":1,"title":"t","status":"pending"}],"findings":[],"log":[]}\n');
		writeFileSync(path.join(data, 'plans', plan, 'plan-meta.json'), JSON.stringify(meta));
	}
	// Project apd, whose main session handles plan gamma (gamma has no plan session of its own).
	mkdirSync(path.join(data, 'plans', 'gamma'), { recursive: true });
	writeFileSync(path.join(data, 'plans', 'gamma', 'state.json'), '{"meta":{},"tasks":[],"findings":[],"log":[]}\n');
	writeFileSync(path.join(data, 'plans', 'gamma', 'plan-meta.json'), JSON.stringify({ title: 'Gamma', status: 'active', project: 'apd' }));
	mkdirSync(path.join(data, 'projects', 'apd'), { recursive: true });
	writeFileSync(path.join(data, 'projects', 'apd', 'project.json'), JSON.stringify({ id: 'apd', title: 'Agent planner', status: 'active', created: '', session: 's', trace: 'tr_abcdefgh1' }));
	writeTestRegistry(path.join(tmp, 'rt'), { plans: {}, projects: { apd: { sessionId: '22222222-aaaa-bbbb-cccc-000000000002', terminal: null } }, workers: [] });
	mkdirSync(files, { recursive: true });
	const port = await freePort();
	origin = `http://127.0.0.1:${port}`;
	server = spawn(process.execPath, [path.join(dashboardDir, 'apps', 'server', 'server.ts')], {
		env: { ...process.env, DASHBOARD_PORT: String(port), DASHBOARD_NO_POLL: '1', DASHBOARD_PLANS_BASE: data, DASHBOARD_HOOK_STATE_DIR: path.join(tmp, 'rt'), DASHBOARD_DB_PATH: path.join(tmp, 't.db'), AGENT_PLANNER_PROJECT: tmp, CLAUDE_CONFIG_DIR: path.join(tmp, 'claude'), DASHBOARD_ORCA_BIN: path.join(tmp, 'no-orca') },
		stdio: 'ignore',
	});
	await waitForServer(origin);
});

describe('chat-visual.ts add', () => {
	test('copies an HTML page and an image into the root plan\'s chat-visuals/ (a sub plan\'s too), says how to show them, and traces visual.add', () => {
		const added = cli('add', file('chart.html', '<canvas></canvas>'), file('load.png', PNG), '--plan', 'sub', '--trace', 'new');
		assert.equal(added.status, 0, added.stderr);
		assert.match(added.stdout, /^added to chat-visuals\/ of plan alpha: chart\.html, load\.png {2}\(trace tr_[a-z0-9]+\)$/m);
		assert.match(added.stdout, /::visual\{file="chart\.html" title="<what it shows>"\}/);
		assert.deepEqual(readdirSync(visuals).sort(), ['chart.html', 'load.png']);
		const traced = readTraceEvents(path.join(data, 'plans', 'sub')).find((event) => event.action === 'visual.add');
		assert.deepEqual([traced?.session, traced?.plan, traced?.target, traced?.detail], ['agent-s', 'sub', 'plan:alpha', 'chart.html, load.png']);
	});

	test('refuses a bad name, an oversized file, more than 8 files, an existing name, and a command without a trace; nothing is copied', () => {
		const refused: [string[], number, RegExp][] = [
			[['add', file('drawing.svg'), '--plan', 'alpha', '--trace', 'new'], 1, /a visual is an \.html, \.png/],
			[['add', file('huge.html', Buffer.alloc(512 * 1024 + 1, 65)), '--plan', 'alpha', '--trace', 'new'], 1, /at most 512 KB/],
			[['add', file('huge.png', Buffer.alloc(5 * 1024 * 1024 + 1)), '--plan', 'alpha', '--trace', 'new'], 1, /at most 5 MB/],
			[['add', ...Array.from({ length: 9 }, (_, index) => file(`v${index}.png`, PNG)), '--plan', 'alpha', '--trace', 'new'], 1, /at most 8 files per add/],
			[['add', file('chart.html'), '--plan', 'alpha', '--trace', 'new'], 1, /chat-visuals\/chart\.html already exists/],
			[['add', file('fresh.html'), '--plan', 'alpha'], 2, /trace/],
			[['add', file('fresh.html'), '--global', '--trace', 'new'], 2, /use --plan/],
			[['remove', 'chart.html', '--plan', 'alpha', '--trace', 'new'], 2, /usage: chat-visual\.ts add/],
		];
		for (const [args, status, error] of refused) {
			const run = cli(...args);
			assert.equal(run.status, status, `${args.join(' ')}: ${run.stderr}`);
			assert.match(run.stderr, error);
		}
		assert.deepEqual(readdirSync(visuals).sort(), ['chart.html', 'load.png']);
	});
});

describe('the frame pages', () => {
	const frameCsp = () => `sandbox allow-scripts; default-src 'none'; script-src ${origin}/vendor/ 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; frame-ancestors ${origin}`;

	test('an HTML visual comes with the frame CSP for the origin it is served on, may be framed, and reports its height', async () => {
		for (const plan of ['alpha', 'sub']) {
			const page = await fetch(`${origin}/chat-visual/${plan}/chart.html`);
			assert.equal(page.status, 200, plan);
			assert.deepEqual([page.headers.get('content-type'), page.headers.get('content-security-policy'), page.headers.get('x-frame-options')], ['text/html; charset=utf-8', frameCsp(), null]);
			const body = await page.text();
			assert.ok(body.startsWith('<canvas></canvas>'), 'the file as written, first');
			assert.ok(body.includes(FRAME_MESSAGES.height) && body.includes('ResizeObserver'), 'then the height reporter');
		}
		const localhost = await fetch(`${origin.replace('127.0.0.1', 'localhost')}/chat-visual/alpha/chart.html`);
		assert.match(localhost.headers.get('content-security-policy') ?? '', new RegExp(`script-src ${origin.replace('127.0.0.1', 'localhost').replace(/[.:/]/g, '\\$&')}/vendor/ `), 'script-src follows the origin the page is served on');
	});

	test('the mermaid page loads mermaid from /vendor/, asks for its diagram and draws it strictly, under the same CSP', async () => {
		const page = await fetch(`${origin}/chat-visual/mermaid`);
		assert.deepEqual([page.status, page.headers.get('content-security-policy'), page.headers.get('x-frame-options')], [200, frameCsp(), null]);
		const body = await page.text();
		assert.ok(body.includes(`<script src="${origin}/vendor/mermaid.js"></script>`));
		for (const message of Object.values(FRAME_MESSAGES)) assert.ok(body.includes(message), `the page and the frame both name ${message}`);
		assert.ok(body.includes("securityLevel: 'strict'"));
		assert.ok(body.includes('event.source !== parent'));
	});

	test('anything else under /chat-visual/ is refused: an image, a missing or oversized page, a symlink, other paths and plans', async () => {
		writeFileSync(path.join(visuals, 'big.html'), Buffer.alloc(512 * 1024 + 1, 65));
		writeFileSync(path.join(tmp, 'outside.html'), 'secret');
		symlinkSync(path.join(tmp, 'outside.html'), path.join(visuals, 'link.html'));
		const refused: [string, number][] = [
			['/chat-visual/alpha/load.png', 404],
			['/chat-visual/alpha/missing.html', 404],
			['/chat-visual/alpha/big.html', 413],
			['/chat-visual/alpha/link.html', 404],
			['/chat-visual/alpha/..%2F..%2F..%2Foutside.html', 404],
			['/chat-visual/beta/chart.html', 404],
			['/chat-visual/ghost/chart.html', 404],
			['/chat-visual/alpha/chart.html/more', 404],
			['/chat-visual/alpha', 404],
			['/chat-visual/mermaid/x', 404],
		];
		for (const [route, status] of refused) {
			const res = await fetch(`${origin}${route}`);
			assert.equal(res.status, status, route);
			assert.notEqual(res.headers.get('content-security-policy'), frameCsp(), `${route}: a refusal keeps the dashboard's own CSP`);
		}
	});
});

describe('a project\'s chat visuals', () => {
	const projectVisuals = path.join(data, 'projects', 'apd', 'chat-visuals');

	test('add --project copies into projects/<id>/chat-visuals/ and traces it on the project; an unknown project is refused', () => {
		const added = cli('add', file('board.html', '<p>project board</p>'), file('team.png', PNG), '--project', 'apd', '--trace', 'new');
		assert.equal(added.status, 0, added.stderr);
		assert.match(added.stdout, /^added to chat-visuals\/ of project apd: board\.html, team\.png {2}\(trace tr_[a-z0-9]+\)$/m);
		assert.deepEqual(readdirSync(projectVisuals).sort(), ['board.html', 'team.png']);
		const traced = readTraceEvents(path.join(data, 'projects', 'apd')).find((event) => event.action === 'visual.add');
		assert.deepEqual([traced?.plan, traced?.target, traced?.detail], ['project:apd', 'project:apd', 'board.html, team.png']);
		const unknown = cli('add', file('other.html'), '--project', 'nope', '--trace', 'new');
		assert.equal(unknown.status, 2);
		assert.match(unknown.stderr, /unknown project "nope"/);
	});

	test('the project page (`project:<id>`) and a plan its main session handles read its folder; nothing else does', async () => {
		const frameCsp = `sandbox allow-scripts; default-src 'none'; script-src ${origin}/vendor/ 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; frame-ancestors ${origin}`;
		for (const page of [encodeURIComponent('project:apd'), 'project:apd', 'gamma']) {
			const frame = await fetch(`${origin}/chat-visual/${page}/board.html`);
			assert.deepEqual([frame.status, frame.headers.get('content-security-policy')], [200, frameCsp], page);
			assert.ok((await frame.text()).startsWith('<p>project board</p>'));
			const image = await fetch(`${origin}/api/chat-images/${page}/team.png`);
			assert.deepEqual([image.status, image.headers.get('content-type')], [200, 'image/png'], page);
		}
		const refused = ['/chat-visual/alpha/board.html', '/api/chat-images/alpha/team.png', '/chat-visual/project%3Anope/board.html', '/chat-visual/project%3AApd/board.html', '/chat-visual/project%3A..%2Fapd/board.html', '/api/chat-images/project%3A/team.png', '/chat-visual/project%3Aapd/..%2F..%2Fproject.json', '/api/chat-images/project%3Aapd/board.html', '/chat-visual/_global/board.html'];
		for (const route of refused) assert.equal((await fetch(`${origin}${route}`)).status, 404, route);
	});
});

describe('the vendor files', () => {
	test('/vendor/mermaid.js and /vendor/chart.js are served as scripts, and the page app never names /vendor/', async () => {
		assert.ok(existsSync(path.join(dashboardDir, 'apps', 'web', 'public', 'dist', 'vendor', 'mermaid.js')), 'bun run build makes the vendor files');
		for (const [route, global] of [['/vendor/mermaid.js', 'mermaid'], ['/vendor/chart.js', 'Chart']] as const) {
			const res = await fetch(`${origin}${route}`);
			assert.deepEqual([res.status, res.headers.get('content-type'), res.headers.get('cache-control')], [200, 'text/javascript; charset=utf-8', 'private, max-age=3600'], route);
			assert.ok((await res.text()).includes(global), `${route} defines ${global}`);
		}
		const app = await (await fetch(`${origin}/app.js`)).text();
		assert.ok(!app.includes('/vendor/'), 'only the frames load the vendor files');
		assert.equal((await fetch(`${origin}/vendor/other.js`)).status, 404);
	});
});
