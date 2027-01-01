// askClickProof (merge.ts --approved): the server's answer is the only proof, every failure to get one is "not clicked", the listener must be a dashboard server,
// and the target never comes from DASHBOARD_PORT.
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, test } from 'bun:test';
import { freePort } from '@agent-planner/test-support/free-port.ts';
import { askClickProof, clickProofTarget, listenerProblem } from '../../src/addons/autopilot/click-proof.ts';

const ok = () => null;
const Q = { root: '/data/projects/p', card: 'r-1', digest: 'd' };
const serve = (reply: (body: string, url: string) => { status: number; text: string }) =>
	new Promise<{ port: number; close: () => void }>((resolve) => {
		const server = http.createServer((req, res) => {
			const chunks: Buffer[] = [];
			req.on('data', (chunk: Buffer) => chunks.push(chunk));
			req.on('end', () => {
				const out = reply(Buffer.concat(chunks).toString('utf8'), req.url ?? '');
				res.writeHead(out.status, { 'content-type': 'application/json' });
				res.end(out.text);
			});
		});
		server.listen(0, '127.0.0.1', () => resolve({ port: (server.address() as AddressInfo).port, close: () => server.close() }));
	});

describe('askClickProof', () => {
	test("sends the page, the owner folder, the digest and the card and returns the server's answer", async () => {
		const seen: string[] = [];
		const server = await serve((body, url) => {
			seen.push(url, body);
			return { status: 200, text: '{"clicked":true}' };
		});
		const result = await askClickProof({ port: server.port, prefix: '/d/x', header: 'x' }, { page: { project: 'p' }, ...Q }, { checkListener: ok });
		server.close();
		assert.deepEqual(result, { clicked: true });
		assert.deepEqual(seen, ['/d/x/api/pending/click-proof', '{"project":"p","id":"r-1","root":"/data/projects/p","digest":"d"}']);
	});

	test('a no, an edited card and a used click are carried through as a no', async () => {
		const server = await serve(() => ({ status: 200, text: '{"clicked":false,"changed":true,"used":true}' }));
		assert.deepEqual(await askClickProof({ port: server.port, prefix: '', header: '1' }, { page: { plan: 'a' }, ...Q }, { checkListener: ok }), { clicked: false, changed: true, used: true });
		server.close();
	});

	test('an error status, a malformed answer, a non-boolean and a server that is down are refusals that say they could not confirm', async () => {
		for (const [status, text] of [[500, '{"clicked":true}'], [200, 'nope'], [200, '{"clicked":"yes"}']] as const) {
			const server = await serve(() => ({ status, text }));
			const result = await askClickProof({ port: server.port, prefix: '', header: '1' }, { page: { plan: 'a' }, ...Q }, { checkListener: ok });
			server.close();
			assert.equal(result.clicked, false);
			assert.match('unknown' in result ? result.unknown : '', /could not confirm the user's click/);
		}
		const down = await askClickProof({ port: await freePort(), prefix: '', header: '1' }, { page: { plan: 'a' }, ...Q }, { checkListener: ok });
		assert.equal(down.clicked, false);
		assert.match('unknown' in down ? down.unknown : '', /could not confirm the user's click \(not running\)/);
	});
});

describe('the listener check and the target', () => {
	test('a listener that is not apps/server/server.ts is refused before any request is sent', async () => {
		let sent = false;
		const server = await serve(() => {
			sent = true;
			return { status: 200, text: '{"clicked":true}' };
		});
		const result = await askClickProof({ port: server.port, prefix: '', header: '1' }, { page: { plan: 'a' }, ...Q }, { checkListener: () => 'the process listening on port 1 (pid 2) is not the dashboard server' });
		server.close();
		assert.equal(sent, false);
		assert.match('unknown' in result ? result.unknown : '', /not the dashboard server/);
	});

	test('listenerProblem: argv[1] of the listener must resolve exactly to this install\'s server.ts', () => {
		const dir = mkdtempSync(path.join(tmpdir(), 'click-listener-'));
		const script = path.join(dir, 'server.ts');
		const other = path.join(dir, 'other', 'apps', 'server', 'server.ts');
		const link = path.join(dir, 'link.ts');
		mkdirSync(path.dirname(other), { recursive: true });
		writeFileSync(script, '');
		writeFileSync(other, '');
		symlinkSync(script, link);
		const fake = (command: string, cwd = '') => (name: string, args: string[]) => {
			if (name === 'ps') return { status: 0, stdout: command };
			return args.includes('cwd') ? { status: 0, stdout: `n${cwd}\n` } : { status: 0, stdout: 'p123\n' };
		};
		const check = (command: string, cwd = '') => listenerProblem(4173, fake(command, cwd), () => realpathSync(script));
		assert.equal(check(`/usr/bin/bun ${script} --machine\n`), null);
		assert.equal(check(`/usr/bin/bun ${link}\n`), null, 'a symlink to it');
		assert.equal(check('bun server.ts\n', dir), null, 'a relative script, resolved against the process cwd');
		assert.match(check(`/usr/bin/bun ${other}\n`) ?? '', /not this install's dashboard server/, 'another file named server.ts');
		assert.match(check(`python3 fake.py ${script}\n`) ?? '', /not this install's/, 'the path anywhere but argv[1]');
		assert.match(check(`/usr/bin/bun /tmp/x${script}\n`) ?? '', /not this install's/);
		assert.match(check('bun\n') ?? '', /not this install's/, 'no script argument');
		const none = (status: number, stdout: string) => () => ({ status, stdout });
		assert.match(listenerProblem(4173, none(0, '')) ?? '', /no process listens/);
		assert.match(listenerProblem(4173, none(1, '')) ?? '', /no process listens/);
	});

	test("the target comes from fixed places: no environment variable moves it, only the tests' explicit parameter", () => {
		const data = mkdtempSync(path.join(tmpdir(), 'click-target-'));
		mkdirSync(path.join(data, '.runtime'));
		writeFileSync(path.join(data, '.runtime', 'daemon.json'), JSON.stringify({ pid: 1, port: 5123, startedBy: 'cli', transport: 'auto', startedAt: '' }));
		const registry = path.join(data, 'dashboards.json');
		writeFileSync(registry, JSON.stringify({ version: 1, dashboards: [{ name: 'd1', dataDir: data }] }));
		const saved = { ...process.env };
		try {
			Object.assign(process.env, { DASHBOARD_PORT: '6000', AGENT_PLANNER_SERVER_PORT: '6001', AGENT_PLANNER_REGISTRY: registry });
			assert.equal(clickProofTarget(data).port, 5123, 'the process environment is not read');
			assert.equal(clickProofTarget(data).prefix, '');
		} finally {
			for (const key of ['DASHBOARD_PORT', 'AGENT_PLANNER_SERVER_PORT', 'AGENT_PLANNER_REGISTRY']) {
				if (saved[key] === undefined) delete process.env[key];
				else process.env[key] = saved[key];
			}
		}
	});
});
