// An Orca terminal that cannot be rendered (`source: screen-unavailable` or `stream`): what Orca returns is its raw output, which shows an open
// question but no input box. Specs: specs/core/terminal-and-chat.md, "Tell main session to pick up".
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { writeSetting } from '@agent-planner/core/integrations/daemon.ts';
import { createPendingStore } from '@agent-planner/core/storage/pending-store.ts';
import { createPlan } from '@agent-planner/core/storage/plans.ts';
import { freePort } from '@agent-planner/test-support/free-port.ts';
import { jsonBody, parseJsonLines } from '@agent-planner/test-support/json.ts';
import type { CloseItemReply, DeliveryReply, ErrorReply, FakeCall } from '@agent-planner/test-support/payloads.ts';
import { writeTestRegistry } from '@agent-planner/test-support/registry.ts';
import { waitForServer } from '@agent-planner/test-support/wait-for-server.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-unrendered-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const MAIN = 'abcdef12-1111-2222-3333-444444444444';
const HANDLE = 'term_9f97160c-c7ee-45b4-a12c-b7c105296922';
const RAW = ['cclclecleaclear', 'some older output'];
const QUESTION = [...RAW, 'Do you want to proceed?', '❯ 1. Yes', '  2. No'];
// Raw output that looks like a box with text in it: only Orca's `draft` says what is unsent.
const BOXLIKE = ['─'.repeat(40), '> words from an earlier frame', '─'.repeat(40)];

async function world(screen: string[], run: (w: Awaited<ReturnType<typeof setup>>) => Promise<void>, env: Record<string, string> = {}) {
	const w = await setup(screen, env);
	try {
		await run(w);
	} finally {
		w.child.kill();
	}
}

async function setup(screen: string[], env: Record<string, string>) {
	const base = mkdtempSync(path.join(tmp, 'w-'));
	const hooks = path.join(base, '.runtime');
	const projects = path.join(base, 'transcripts');
	for (const dir of [hooks, path.join(projects, 'p1')]) mkdirSync(dir, { recursive: true });
	const transcript = path.join(projects, 'p1', `${MAIN}.jsonl`);
	writeFileSync(transcript, '{}\n');
	writeTestRegistry(hooks, { plans: { alpha: { sessionId: MAIN, terminal: HANDLE } }, workers: [] });
	const dir = createPlan(base, { id: 'alpha', title: 'Alpha' });
	writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ meta: {}, tasks: [{ id: 'a-1', title: 'First', status: 'pending' }], findings: [], log: [] }));
	const screenFile = path.join(base, 'screen.json');
	const show = (lines: string[]) => writeFileSync(screenFile, JSON.stringify(lines));
	show(screen);
	const log = path.join(base, 'calls.log');
	const port = await freePort();
	const origin = `http://127.0.0.1:${port}`;
	const child = spawn(process.execPath, [path.join(dashboardDir, 'apps/server/server.ts')], {
		env: { ...process.env, DASHBOARD_PORT: String(port), DASHBOARD_NO_POLL: '1', AGENT_PLANNER_DATA: base, DASHBOARD_PLANS_BASE: base, DASHBOARD_ROOT: path.join(base, 'root'), DASHBOARD_DB_PATH: path.join(base, 't.db'), DASHBOARD_COMMENTS_PATH: path.join(base, 'c.jsonl'), DASHBOARD_HOOK_STATE_DIR: hooks, CLAUDE_PROJECTS_DIR: projects, DASHBOARD_REPO_ROOT: base, DASHBOARD_ORCA_BIN: path.join(dashboardDir, 'packages', 'test-support', 'fake-orca.ts'), DASHBOARD_CONFIRM_MS: '300', DASHBOARD_DAEMON_TICK_MS: '100', FAKE_LOG: log, FAKE_HANDLE: HANDLE, FAKE_TRANSCRIPT: transcript, FAKE_SCREEN_FILE: screenFile, FAKE_SCREEN_SOURCE: 'screen-unavailable', FAKE_MODE: 'never', ...env },
		stdio: 'ignore',
	});
	await waitForServer(origin);
	const store = createPendingStore({ root: dir, useDb: false });
	let added = 0;
	const add = () => store.addItem({ kind: 'review', title: `Item ${(added += 1)}`, body: 'Body', trace: 'tr_unrendered1', session: 'main-s' });
	const headers = { origin, 'x-dashboard': '1', 'content-type': 'application/json' };
	const post = (route: string, body: Record<string, unknown>) => fetch(`${origin}${route}`, { method: 'POST', headers, body: JSON.stringify({ plan: 'alpha', ...body }) });
	const calls = () => (existsSync(log) ? parseJsonLines<FakeCall>(readFileSync(log, 'utf8')).filter((call) => call[1] === 'send') : []);
	const complete = async () => {
		const id = add();
		await Bun.sleep(100); // the server reads the new card
		return jsonBody<CloseItemReply>(await post('/api/pending/move', { id, to: 'close' }));
	};
	const readScreen = async () => jsonBody<{ lines: string[]; id: string }>(await fetch(`${origin}/api/chat/screen?plan=alpha`));
	/** The three things the user types or clicks to send, in turn: -> each reply. */
	const userSends = async () => {
		store.moveToPickup(add());
		await Bun.sleep(100);
		return [await post('/api/chat/send', { text: 'hello' }), await post('/api/pickup/nudge', {}), await post('/api/comments/direct', { doc: 'state:tasks:a-1', block: 0, text: 'a note' })];
	};
	return { child, hooks, store, add, post, calls, show, complete, readScreen, userSends };
}

describe('a terminal Orca cannot render', () => {
	test('a notice is refused over a question in the raw output, and over raw output with none', () =>
		world(QUESTION, async (w) => {
			const asked = await w.complete();
			assert.equal(asked.notified, false);
			assert.match(asked.notifyError ?? '', /question or a permission prompt/);
			w.show(RAW);
			const unknown = await w.complete();
			assert.equal(unknown.notified, false);
			assert.match(unknown.notifyError ?? '', /does not show an input prompt/);
			assert.deepEqual(w.calls(), []);
		}));

	for (const [what, screen] of [['a question', QUESTION], ['nothing it knows', RAW]] as const) {
		test(`the auto-nudge types nothing over raw output with ${what}`, () =>
			world([...screen], async (w) => {
				await Bun.sleep(300);
				writeSetting(w.hooks, 'auto-nudge', true);
				w.store.moveToPickup(w.add());
				await Bun.sleep(1500);
				assert.deepEqual(w.calls(), []);
			}));
	}

	test('over a question in the raw output the chat box, the pick-up button and Send to agent now refuse', () =>
		world(QUESTION, async (w) => {
			for (const res of await w.userSends()) {
				assert.equal(res.status, 409);
				assert.match((await jsonBody<ErrorReply>(res)).error ?? '', /question or a permission prompt/);
			}
			assert.deepEqual(w.calls(), []);
		}));

	test('with no question and no draft, what the user sends is typed, with no second Enter', () =>
		world(BOXLIKE, async (w) => {
			for (const res of await w.userSends()) {
				assert.equal(res.status, 200);
				assert.equal((await jsonBody<DeliveryReply>(res)).enterRepeated, false);
			}
			assert.equal(w.calls().length, 3, 'one send each');
		}));

	test('a draft Orca reports refuses every send', () =>
		world(RAW, async (w) => {
			for (const res of await w.userSends()) {
				assert.equal(res.status, 409);
				assert.match((await jsonBody<ErrorReply>(res)).error ?? '', /unsent text/);
			}
			const notice = await w.complete();
			assert.match(notice.notifyError ?? '', /unsent text/, JSON.stringify(notice));
			assert.deepEqual(w.calls(), []);
		}, { FAKE_DRAFT: 'rm -rf the' }));

	test('the page shows the raw lines, draft or not, and a key is pressed only against the lines it showed', () =>
		world(BOXLIKE, async (w) => {
			const shown = await w.readScreen();
			assert.deepEqual(shown.lines, BOXLIKE);
			assert.equal((await w.post('/api/chat/key', { key: 'down', screen: shown.id })).status, 200);
			w.show(QUESTION);
			await Bun.sleep(400);
			const changed = await w.post('/api/chat/key', { key: 'enter', screen: shown.id });
			assert.equal(changed.status, 409);
			assert.deepEqual((await jsonBody<{ lines: string[] }>(changed)).lines, QUESTION);
		}, { FAKE_DRAFT: 'rm -rf the' }));
});
