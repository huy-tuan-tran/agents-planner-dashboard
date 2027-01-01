// Images in the chat: GET /api/chat-images/<plan>/<file> serves only a plain image name from the root plan's chat-visuals/ folder (a regular
// file under 5 MB, really inside the folder), and GET /api/chat carries the bytes of only the 12 newest images of the reply.
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, test } from 'bun:test';
import { freePort } from '@agent-planner/test-support/free-port.ts';
import { jsonBody } from '@agent-planner/test-support/json.ts';
import { PNG } from '@agent-planner/test-support/png.ts';
import { writeTestRegistry } from '@agent-planner/test-support/registry.ts';
import { waitForServer } from '@agent-planner/test-support/wait-for-server.ts';
import type { ChatReply } from '../../apps/server/src/types.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(path.join(tmpdir(), 'chat-images-'));
const data = path.join(tmp, 'data');
const visuals = path.join(data, 'plans', 'alpha', 'chat-visuals');
const state = path.join(tmp, 'rt');
const projects = path.join(tmp, 'claude', 'projects');
const SESSION = 'abcdef12-1111-2222-3333-444444444444';
const IMAGES_IN_TRANSCRIPT = 14;
let server: ChildProcess | undefined;
let origin = '';

afterAll(() => {
	server?.kill();
	rmSync(tmp, { recursive: true, force: true });
});

beforeAll(async () => {
	for (const [plan, meta] of [['alpha', { title: 'Alpha', status: 'active' }], ['beta', { title: 'Beta', status: 'active' }], ['sub', { title: 'Sub', status: 'active', kind: 'subplan', parent: 'alpha', parentTask: '1' }]] as const) {
		mkdirSync(path.join(data, 'plans', plan), { recursive: true });
		writeFileSync(path.join(data, 'plans', plan, 'state.json'), '{"meta":{},"tasks":[{"id":1,"title":"t","status":"pending"}],"findings":[],"log":[]}\n');
		writeFileSync(path.join(data, 'plans', plan, 'plan-meta.json'), JSON.stringify(meta));
	}
	mkdirSync(visuals, { recursive: true });
	writeFileSync(path.join(visuals, 'load.png'), PNG);
	writeFileSync(path.join(visuals, 'spin.gif'), Buffer.from('GIF89a'));
	writeFileSync(path.join(visuals, 'page.html'), '<p>a page</p>');
	writeFileSync(path.join(visuals, 'huge.png'), Buffer.alloc(5 * 1024 * 1024 + 1));
	writeFileSync(path.join(tmp, 'outside.png'), PNG);
	symlinkSync(path.join(tmp, 'outside.png'), path.join(visuals, 'link.png'));
	mkdirSync(path.join(visuals, 'folder.png'));

	// A terminal main session whose transcript holds one image per prompt, oldest first.
	mkdirSync(path.join(projects, 'p'), { recursive: true });
	const records = Array.from({ length: IMAGES_IN_TRANSCRIPT }, (_, index) => JSON.stringify({ type: 'user', uuid: `u${index}`, timestamp: new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString(), message: { role: 'user', content: [{ type: 'text', text: `shot ${index}` }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG.toString('base64') } }] } }));
	writeFileSync(path.join(projects, 'p', `${SESSION}.jsonl`), `${records.join('\n')}\n`);
	writeTestRegistry(state, { plans: { alpha: { sessionId: SESSION, terminal: 'term_1' } }, workers: [] });

	const port = await freePort();
	origin = `http://127.0.0.1:${port}`;
	server = spawn(process.execPath, [path.join(dashboardDir, 'apps', 'server', 'server.ts')], {
		env: { ...process.env, DASHBOARD_PORT: String(port), DASHBOARD_NO_POLL: '1', DASHBOARD_PLANS_BASE: data, DASHBOARD_HOOK_STATE_DIR: state, DASHBOARD_DB_PATH: path.join(tmp, 't.db'), AGENT_PLANNER_PROJECT: tmp, CLAUDE_CONFIG_DIR: path.join(tmp, 'claude'), CLAUDE_PROJECTS_DIR: projects, DASHBOARD_ORCA_BIN: path.join(tmp, 'no-orca') },
		stdio: 'ignore',
	});
	await waitForServer(origin);
});

const get = (route: string, method = 'GET') => fetch(`${origin}${route}`, { method });

describe('GET /api/chat-images/<plan>/<file>', () => {
	test('an image of the root plan\'s chat-visuals/ folder, with its type; a sub plan reaches its root plan\'s folder', async () => {
		const png = await get('/api/chat-images/alpha/load.png');
		assert.equal(png.status, 200);
		assert.deepEqual([png.headers.get('content-type'), png.headers.get('x-content-type-options')], ['image/png', 'nosniff']);
		assert.deepEqual(Buffer.from(await png.arrayBuffer()), PNG);
		assert.equal((await get('/api/chat-images/sub/load.png')).status, 200, 'a sub plan shows its root plan\'s chat');
		assert.equal((await get('/api/chat-images/alpha/spin.gif')).headers.get('content-type'), 'image/gif');
		const head = await get('/api/chat-images/alpha/load.png', 'HEAD');
		assert.deepEqual([head.status, head.headers.get('content-length')], [200, String(PNG.length)]);
	});

	test('anything but a plain image name of a known plan, as a regular file under the cap inside the folder, is refused', async () => {
		const refused: [string, number][] = [
			['/api/chat-images/alpha/page.html', 404],
			['/api/chat-images/alpha/missing.png', 404],
			['/api/chat-images/alpha/..%2Foutside.png', 404],
			['/api/chat-images/alpha/..%2F..%2Fplans%2Falpha%2Fstate.json', 404],
			['/api/chat-images/alpha/link.png', 404],
			['/api/chat-images/alpha/folder.png', 404],
			['/api/chat-images/alpha/huge.png', 413],
			['/api/chat-images/alpha/load.png/extra', 404],
			['/api/chat-images/alpha', 404],
			['/api/chat-images/ghost/load.png', 404],
			['/api/chat-images/beta/load.png', 404],
			['/api/chat-images/alpha/%E0%A4%A.png', 400],
		];
		for (const [route, status] of refused) assert.equal((await get(route)).status, status, route);
	});
});

describe('GET /api/chat', () => {
	test('a reply carries the bytes of the 12 newest images; older ones keep their type and size', async () => {
		const reply = await jsonBody<ChatReply>(await get('/api/chat?plan=alpha'));
		const images = reply.rows.flatMap((row) => (row.kind === 'text' ? row.images.map((image) => ({ row: row.id, data: image.data })) : []));
		assert.equal(images.length, IMAGES_IN_TRANSCRIPT);
		assert.deepEqual(images.filter((image) => image.data === undefined).map((image) => image.row), ['u0', 'u1']);
		assert.ok(images.slice(2).every((image) => image.data === PNG.toString('base64')));
	});
});
