// GET /api/storage on a live machine server (apps/server/src/storage-usage.ts, route-table.ts): the reply's shape, that it holds no absolute path, that the
// other dashboards of the machine are listed by name and size only, that ?refresh=1 is a read, and that the network view serves it (read-only mode too)
// and still refuses a write.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, test } from 'bun:test';
import { SERVER_NONCE_ENV } from '@agent-planner/core/integrations/machine-server.ts';
import { turnNetworkViewOn } from '@agent-planner/core/integrations/network-view.ts';
import { createProject } from '@agent-planner/core/storage/projects.ts';
import { waitFor } from '@agent-planner/test-support/eventually.ts';
import { freePort } from '@agent-planner/test-support/free-port.ts';
import { jsonBody } from '@agent-planner/test-support/json.ts';
import { type MachineServer, startMachineServer } from '@agent-planner/test-support/machine-server.ts';
import { defined } from '@agent-planner/test-support/values.ts';
import { NETWORK_COOKIE } from '../../apps/server/src/addons/network-view/gate.ts';
import type { StorageReply } from '../../apps/server/src/storage-usage.ts';

const NONCE = 'ab'.repeat(16);
let machine: MachineServer;
let netOrigin = '';
let token = '';

const put = (file: string, bytes: number) => {
	mkdirSync(path.dirname(file), { recursive: true });
	writeFileSync(file, 'x'.repeat(bytes));
};

beforeAll(async () => {
	machine = await startMachineServer({
		dashboards: ['shop', 'other'],
		env: { [SERVER_NONCE_ENV]: NONCE },
		prepare: (name, dataDir) => {
			if (name === 'other') return put(path.join(dataDir, 'plans', 'p', 'state.json'), 321);
			createProject(dataDir, { id: 'apd', title: 'The apd project', session: 's1', trace: 'tr_abcdefgh1' });
			put(path.join(dataDir, 'projects', 'apd', 'attachments', 'a.png'), 2048);
			put(path.join(dataDir, 'projects', 'apd', 'docs', 'd.md'), 100);
		},
	});
	const netPort = await freePort();
	netOrigin = `http://127.0.0.1:${netPort}`;
	token = turnNetworkViewOn({ host: '127.0.0.1', port: netPort, mode: 'read-only', allowPublic: false, server: { pid: defined(machine.process.pid, 'the server pid'), nonce: NONCE } }, { AGENT_PLANNER_REGISTRY: machine.list }).token;
});
afterAll(() => machine?.stop());

const storage = async (suffix = ''): Promise<StorageReply> => jsonBody<StorageReply>(await fetch(`${machine.origin}/d/shop/api/storage${suffix}`));
const measured = () => waitFor(async () => (await storage()).state === 'fresh', 'the first measurement');

describe('GET /api/storage', () => {
	test('answers at once (measuring) and then holds the project, its parts and the other dashboard, with no absolute path', async () => {
		const first = await storage();
		assert.ok(['measuring', 'fresh'].includes(first.state));
		await measured();
		const reply = await storage();
		assert.equal(reply.state, 'fresh');
		assert.equal(reply.name, 'shop');
		const apd = reply.projects.find((project) => project.id === 'apd');
		assert.equal(apd?.title, 'The apd project');
		assert.equal(apd?.parts.find((part) => part.key === 'attachments')?.bytes, 2048);
		assert.equal(apd?.status, 'active');
		assert.ok(apd && apd.repos.length === 1 && apd.repos[0]?.home === true);
		assert.deepEqual(reply.others, [{ name: 'other', bytes: 321, files: 1, truncated: false }]);
		assert.equal(reply.canPrune, false);
		const text = JSON.stringify(reply);
		assert.ok(!text.includes(machine.dataOf('shop')) && !text.includes(path.dirname(machine.dataOf('shop'))), 'no data folder or repo path');
		assert.ok(!/"\/[A-Za-z]/.test(text.replace(/"\/[^"]*":/g, '')), 'no string value that is an absolute path');
	});

	test('?refresh=1 is a read: it answers 200 and writes nothing the page can see change', async () => {
		const res = await fetch(`${machine.origin}/d/shop/api/storage?refresh=1`);
		assert.equal(res.status, 200);
		await waitFor(async () => (await storage()).state === 'fresh', 'the refreshed measurement');
	});

	test('a POST to it is refused (it is a read only route)', async () => {
		const res = await fetch(`${machine.origin}/d/shop/api/storage`, { method: 'POST', headers: { origin: machine.origin, 'x-dashboard': '1', 'content-type': 'application/json' }, body: '{}' });
		assert.ok(res.status >= 400);
	});
});

describe('on the network view', () => {
	const onNetwork = (route: string, init: RequestInit = {}) => fetch(`${netOrigin}${route}`, { redirect: 'manual', ...init, headers: { cookie: `${NETWORK_COOKIE}=${token}`, ...init.headers } });
	beforeAll(async () => {
		await waitFor(async () => (await onNetwork('/d/shop/api/health').catch(() => null))?.status === 200, 'the network listener');
	});

	test('the read-only mode serves it, with no absolute path', async () => {
		const res = await onNetwork('/d/shop/api/storage');
		assert.equal(res.status, 200);
		const text = JSON.stringify(await res.json());
		assert.ok(!text.includes(path.dirname(machine.dataOf('shop'))));
	});

	test('a POST on the network view is refused in read-only mode', async () => {
		const res = await onNetwork('/d/shop/api/storage', { method: 'POST', headers: { origin: netOrigin, 'x-dashboard': '1', 'content-type': 'application/json' }, body: '{}' });
		assert.equal(res.status, 403);
	});
});
