// The `fetch` and `clone-url` subcommands of the Brainstorm workspace (apps/cli/src/brainstorm-workspace/downloads.ts): the trace line of every call (the URL without its
// query, the bytes, the result), the downloads folder, the refusal of a guarded URL, and what happens when the workspace has no room left.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { WORKSPACE_LIMITS } from '@agent-planner/core/domain/brainstorm-workspace-commands.ts';
import type { Hop, HopFn } from '@agent-planner/core/integrations/brainstorm-download.ts';
import { cloneUrlCommand, fetchCommand } from '../../src/brainstorm-workspace/downloads.ts';
import type { World } from '../../src/brainstorm-workspace/world.ts';

const base = mkdtempSync(path.join(os.tmpdir(), 'brainstorm-downloads-'));
afterAll(() => rmSync(base, { recursive: true, force: true }));
const root = path.join(base, 'projects', 'p');
const workspace = path.join(root, 'brainstorm', 'temp');
mkdirSync(workspace, { recursive: true });
const world: World = { projectId: 'p', base, root, workspace, runtime: path.join(base, 'rt'), session: 's1' };
const publicHost = async () => ['93.184.216.34'];
const reply = (status: number, parts: Uint8Array[] = []): Hop => ({ status, body: (async function* () { yield* parts; })(), abort() {} });
const traceLines = (): { action: string; target: string; detail: string; actor: string }[] => (existsSync(path.join(root, 'trace.jsonl')) ? readFileSync(path.join(root, 'trace.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : []);

describe('fetch', () => {
	test('saves into downloads/ and traces the URL without its query, the bytes and the result', async () => {
		const hop: HopFn = async () => reply(200, [Buffer.from('abc')]);
		const output = await fetchCommand(world, 'https://example.com/pkg/readme.txt?token_free=1', undefined, { hop, resolve: publicHost });
		assert.match(output, /downloaded 3 bytes/);
		assert.match(output, /untrusted/);
		assert.equal(readFileSync(path.join(workspace, 'downloads', 'readme.txt'), 'utf8'), 'abc');
		const line = traceLines().filter((entry) => entry.action === 'workspace.fetch').at(-1);
		assert.equal(line?.actor, 'ask-session');
		assert.equal(line?.target, 'https://example.com/pkg/readme.txt');
		assert.match(line?.detail ?? '', /3 bytes -> downloads\/readme\.txt, ok/);
	});
	test('a guarded URL is refused and traced as refused; nothing is requested', async () => {
		let hops = 0;
		const hop: HopFn = async () => {
			hops++;
			return reply(200);
		};
		await assert.rejects(fetchCommand(world, 'https://192.168.1.1/x', undefined, { hop, resolve: publicHost }), /LAN|private/);
		await assert.rejects(fetchCommand(world, 'http://example.com/x', undefined, { hop, resolve: publicHost }), /https/);
		assert.equal(hops, 0);
		assert.match(traceLines().filter((entry) => entry.action === 'workspace.fetch').at(-1)?.detail ?? '', /^refused: /);
	});
	test('a download over the size cap is refused, traced, and leaves no file', async () => {
		const hop: HopFn = async () => reply(200, [Buffer.alloc(60 * 1024 * 1024)]);
		await assert.rejects(fetchCommand(world, 'https://example.com/huge.bin', undefined, { hop, resolve: publicHost }), /limit/);
		assert.equal(existsSync(path.join(workspace, 'downloads', 'huge.bin')), false);
		assert.match(traceLines().filter((entry) => entry.action === 'workspace.fetch').at(-1)?.detail ?? '', /limit/);
	});
	test('a lower cap (the room left in the workspace) stops a file that does not fit', async () => {
		const full = { ...world, workspace: path.join(base, 'full') };
		mkdirSync(full.workspace, { recursive: true });
		const hop: HopFn = async () => reply(200, [Buffer.from('x')]);
		const output = await fetchCommand(full, 'https://example.com/a.txt', undefined, { hop, resolve: publicHost, maxBytes: 1 });
		assert.match(output, /downloaded 1 bytes/);
		await assert.rejects(fetchCommand(full, 'https://example.com/b.txt', undefined, { hop: async () => reply(200, [Buffer.from('xx')]), resolve: publicHost, maxBytes: 1 }), /limit/);
		assert.ok(WORKSPACE_LIMITS.totalBytes > 0);
	});
});

describe('clone-url', () => {
	test('a guarded URL is refused and traced as refused', async () => {
		await assert.rejects(cloneUrlCommand(world, 'https://nas.local/o/r.git', { resolve: publicHost }), /local or private/);
		const line = traceLines().filter((entry) => entry.action === 'workspace.clone-url').at(-1);
		assert.equal(line?.target, 'https://nas.local/o/r.git');
		assert.match(line?.detail ?? '', /^refused: /);
		assert.equal(existsSync(path.join(workspace, 'r')), false);
	});
	test('a folder that is already there is not touched', async () => {
		mkdirSync(path.join(workspace, 'taken'), { recursive: true });
		writeFileSync(path.join(workspace, 'taken', 'keep.txt'), 'keep');
		await assert.rejects(cloneUrlCommand(world, 'https://github.com/o/taken.git', { resolve: publicHost }), /already there/);
		assert.equal(readFileSync(path.join(workspace, 'taken', 'keep.txt'), 'utf8'), 'keep');
	});
});

describe('the trace of a download', () => {
	test('a URL host or path that looks like a secret is withheld from the line', async () => {
		const hop: HopFn = async () => reply(200, [Buffer.from('x')]);
		await assert.rejects(fetchCommand(world, 'https://example.com/ghp_abcdefghijklmnopqrstuvwxyz0123456789', 'secretish.txt', { hop, resolve: publicHost }), /secret/);
		const line = traceLines().filter((entry) => entry.action === 'workspace.fetch').at(-1);
		assert.equal(line?.target, '[withheld: looks like a secret]');
		assert.doesNotMatch(JSON.stringify(line), /ghp_/);
	});
});
