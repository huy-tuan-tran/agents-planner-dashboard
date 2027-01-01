// /clear and /resume of a chat session are one switch at a time per owner, and the key route limits a press before it looks the session up.
// Without the Agent SDK no real chat host runs, so the routes run in this process against a pool of fake hosts (ctx.chat.hosts).
// Specs: specs/core/routes-and-security.md, "/api/chat/clear", "/api/chat/resume-conversation" and "/api/chat/key".
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, test } from 'bun:test';
import { globalPaths, planPaths } from '@agent-planner/core/storage/plans.ts';
import type { MainSessionOwner } from '@agent-planner/core/types/sessions.ts';
import { jsonBody } from '@agent-planner/test-support/json.ts';
import type { ErrorReply } from '@agent-planner/test-support/payloads.ts';
import { writeTestRegistry } from '@agent-planner/test-support/registry.ts';
import { afterGap } from '@agent-planner/test-support/timing.ts';
import { ChatHostConnection, ChatHostPool, type ChatDelivery, type ChatHostStarted } from '../../src/addons/chat-engine/chat-host/client.ts';
import type { ChatHostStatus } from '../../src/types.ts';
import { createDashboardContext, type DashboardContext } from '../../src/context.ts';
import { createPlanRuntime } from '../../src/plan-runtime.ts';
import { handleChatClear, handleChatResumeConversation } from '../../src/addons/chat-engine/routes/chat-host.ts';
import { handleChatKey } from '../../src/routes/terminal.ts';

const OLD_SESSION = 'abcdef12-1111-4222-8333-444444444444';
const folders: string[] = [];
afterAll(() => {
	for (const folder of folders) rmSync(folder, { recursive: true, force: true });
});

const headless = process.env.DASHBOARD_HEADLESS;
beforeAll(() => {
	process.env.DASHBOARD_HEADLESS = 'on';
});
afterAll(() => {
	if (headless === undefined) delete process.env.DASHBOARD_HEADLESS;
	else process.env.DASHBOARD_HEADLESS = headless;
});

/** A connection to a host that is not there: what the routes read (status, stop, deliver, interrupt) and nothing else. */
function fakeConnection(owner: MainSessionOwner, sessionId: string, behaviour: { deliver?: () => Promise<ChatDelivery> } = {}): ChatHostConnection {
	const status = { sessionId, epoch: `epoch-${sessionId.slice(0, 4)}` } as ChatHostStatus;
	return Object.assign(Object.create(ChatHostConnection.prototype), {
		owner,
		status,
		prompts: [],
		stop: async () => true,
		interrupt: async () => ({ type: 'reply' as const, id: '', ok: true as const }),
		deliver: behaviour.deliver ?? (async () => ({ state: 'delivered' as const, uuid: 'u1' })),
	});
}

/** The hosts of one fake dashboard: `running` is the host of the owner, `starts` every host the routes started. */
class FakePool extends ChatHostPool {
	running: ChatHostConnection | undefined;
	readonly starts: string[] = [];
	deliver: (() => Promise<ChatDelivery>) | undefined;
	constructor() {
		super('unused', () => undefined);
	}
	override get(): ChatHostConnection | undefined {
		return this.running;
	}
	override async ensure(): Promise<ChatHostConnection | undefined> {
		return this.running;
	}
	override async start({ owner, sessionId }: { owner: MainSessionOwner; sessionId: string }): Promise<ChatHostStarted> {
		this.starts.push(sessionId);
		this.running = fakeConnection(owner, sessionId, { deliver: this.deliver });
		return { ok: true, connection: this.running, status: this.running.status as ChatHostStatus };
	}
}

async function dashboard(): Promise<{ ctx: DashboardContext; pool: FakePool; origin: string; server: Server }> {
	const repoRoot = mkdtempSync(path.join(os.tmpdir(), 'chat-switch-'));
	folders.push(repoRoot);
	const dataDir = path.join(repoRoot, '.agents', 'dashboard');
	const stateDir = path.join(dataDir, '.runtime');
	const paths = planPaths(dataDir, 'alpha');
	mkdirSync(paths.root, { recursive: true });
	writeFileSync(path.join(paths.stateDir, 'state.json'), JSON.stringify({ meta: {}, tasks: [], findings: [], log: [] }));
	writeFileSync(path.join(paths.root, 'plan-meta.json'), JSON.stringify({ title: 'alpha', status: 'active' }));
	const ctx = createDashboardContext({ name: 'switch', dataDir, stateDir, repoRoot }, { switchesFromEnv: true });
	const runtime = createPlanRuntime({ ctx, id: 'alpha', title: 'alpha', stateDir: paths.stateDir, docsDir: paths.docsDir, globalDocsDir: globalPaths(dataDir).docsDir, commentsPath: paths.commentsPath, pendingRoot: paths.pendingRoot, dbPath: paths.dbPath });
	await runtime.loadState();
	ctx.plans.set('alpha', runtime);
	writeTestRegistry(stateDir, { plans: { alpha: { sessionId: OLD_SESSION, engine: 'chat', hostPid: process.pid, terminal: null } }, workers: [] });
	const pool = new FakePool();
	pool.running = fakeConnection({ kind: 'plan', id: 'alpha' }, OLD_SESSION);
	ctx.chat.hosts = pool;
	const server = createServer((req, res) => {
		const handlers: Record<string, typeof handleChatClear> = { '/clear': handleChatClear, '/resume': handleChatResumeConversation, '/key': handleChatKey };
		const handler = handlers[req.url ?? ''];
		if (handler) handler(ctx, req, res).catch(() => res.destroy());
		else res.writeHead(404).end();
	});
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	return { ctx, pool, origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, server };
}

const post = (origin: string, route: string, body: Record<string, unknown>) => fetch(`${origin}${route}`, { method: 'POST', headers: { origin, 'x-dashboard': '1', 'content-type': 'application/json' }, body: JSON.stringify({ plan: 'alpha', ...body }) });
const gate = () => {
	let open: () => void = () => undefined;
	const opened = new Promise<void>((resolve) => (open = resolve));
	return { opened, open };
};

describe('/clear and /resume run one at a time per owner', () => {
	let fake: Awaited<ReturnType<typeof dashboard>>;
	beforeEach(async () => {
		fake = await dashboard();
	});
	afterEach(() => fake.server.close());

	test('a second /clear while the first one delivers its prompt gets 429 and starts no second host', async () => {
		const release = gate();
		fake.pool.deliver = async () => (await release.opened, { state: 'delivered', uuid: 'u1' });
		const first = post(fake.origin, '/clear', {});
		await Bun.sleep(50);
		await afterGap(3000);
		const second = await post(fake.origin, '/clear', {});
		assert.equal(second.status, 429);
		assert.match((await jsonBody<ErrorReply>(second)).error ?? '', /still running/);
		release.open();
		assert.equal((await first).status, 200);
		assert.equal(fake.pool.starts.length, 1, 'exactly one host started');
	});

	test('a /resume pick while a /clear delivers gets 429, and the flag is released afterwards', async () => {
		const release = gate();
		fake.pool.deliver = async () => (await release.opened, { state: 'delivered', uuid: 'u1' });
		const first = post(fake.origin, '/clear', {});
		await Bun.sleep(50);
		await afterGap(3000);
		const resume = await post(fake.origin, '/resume', { session: 'bbbbbbbb-1111-4222-8333-444444444444' });
		assert.equal(resume.status, 429);
		release.open();
		await first;
		await afterGap(3000);
		const again = await post(fake.origin, '/clear', {});
		assert.equal(again.status, 200, 'the next switch runs once the first is done');
	});

	test('a first prompt that was not delivered is reported in the reply', async () => {
		fake.pool.deliver = async () => ({ state: 'failed', error: 'the chat host went away' });
		const reply = await post(fake.origin, '/clear', {});
		assert.equal(reply.status, 200);
		assert.equal((await jsonBody<{ promptError?: string }>(reply)).promptError, 'the chat host went away');
	});

	test('the flag is released when the switch throws', async () => {
		fake.pool.deliver = async () => {
			throw new Error('socket exploded');
		};
		await post(fake.origin, '/clear', {}).catch(() => undefined);
		await afterGap(3000);
		fake.pool.deliver = undefined;
		assert.equal((await post(fake.origin, '/clear', {})).status, 200);
	});
});

describe('POST /api/chat/key limits a press before it looks the session up', () => {
	let fake: Awaited<ReturnType<typeof dashboard>>;
	beforeEach(async () => {
		fake = await dashboard();
	});
	afterEach(() => fake.server.close());

	test('two interrupts of a chat session in a row: the second is 429', async () => {
		assert.equal((await post(fake.origin, '/key', { key: 'interrupt' })).status, 200);
		assert.equal((await post(fake.origin, '/key', { key: 'interrupt' })).status, 429);
		await afterGap(150);
		assert.equal((await post(fake.origin, '/key', { key: 'interrupt' })).status, 200, 'the 150 ms gap, not the 1.5 s Stop gap, holds for a chat session');
	});

	test('a rate-limited key never reaches the session lookup', async () => {
		let lookups = 0;
		const ensure = fake.pool.ensure.bind(fake.pool);
		fake.pool.ensure = async () => (lookups++, ensure());
		await post(fake.origin, '/key', { key: 'interrupt' });
		const before = lookups;
		assert.equal((await post(fake.origin, '/key', { key: 'interrupt' })).status, 429);
		assert.equal(lookups, before, 'the lookup did not run for the refused key');
	});
});
