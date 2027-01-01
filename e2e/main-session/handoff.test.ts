// The handoff of a main session in a terminal, end to end: the real server and SessionStart hook over the fake Orca, tmux and herdr. The click files
// the card; the dashboard types only into an empty idle prompt, sends /clear only once the text is on the card, follows the registration to the new
// session and tells that one to take over. Specs: specs/core/terminal-and-chat.md, "Handoff"; specs/core/routes-and-security.md.
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, describe, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { readHandoffCard, takeHandoff, writeHandoff, finishHandoff } from '@agent-planner/core/integrations/handoff-write.ts';
import { createProject } from '@agent-planner/core/storage/projects.ts';
import { readRegistry } from '@agent-planner/core/storage/sessions.ts';
import { ledgerRuntimeFor, recordUserMessage } from '@agent-planner/core/storage/user-messages.ts';
import { waitFor } from '@agent-planner/test-support/eventually.ts';
import { freePort } from '@agent-planner/test-support/free-port.ts';
import { jsonBody, parseJsonLines } from '@agent-planner/test-support/json.ts';
import type { FakeCall } from '@agent-planner/test-support/payloads.ts';
import { writeTestRegistry } from '@agent-planner/test-support/registry.ts';
import { waitForServer } from '@agent-planner/test-support/wait-for-server.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-handoff-e2e-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const OLD = '11111111-aaaa-bbbb-cccc-000000000001';
const NEW = '22222222-aaaa-bbbb-cccc-000000000002';
const HANDLE = 'term_9f97160c-c7ee-45b4-a12c-b7c105296922';
const PANE = 'tab1:leaf1';
const RULE = '─'.repeat(40);
const IDLE = ['⏺ Done.', RULE, '❯ ', RULE, '  ? for shortcuts'];
const DIALOG = ['Do you want to proceed?', '❯ 1. Yes', '  2. No'];
const BUSY = ['✻ Cooking…', RULE, '❯ ', RULE, '  esc to interrupt'];
const HALF = ['⏺ Done.', RULE, '❯ rm -rf the', RULE];
const slow = (name: string, body: () => Promise<void>) => test(name, body, 30_000);

let child: ChildProcess | undefined;
let port = 0;
afterEach(async () => {
	const running = child;
	child = undefined;
	if (!running || running.exitCode !== null) return;
	const closed = new Promise((resolve) => running.once('close', resolve));
	running.kill();
	await closed;
});

type Transport = 'orca' | 'tmux' | 'herdr';

async function world(name: string, { transport = 'orca' as Transport, env = {} as Record<string, string> } = {}) {
	const base = mkdtempSync(path.join(tmp, `${name}-`));
	const stateDir = path.join(base, '.runtime');
	const transcripts = path.join(base, 'transcripts', 'p1');
	for (const dir of [stateDir, transcripts, path.join(base, 'tmux')]) mkdirSync(dir, { recursive: true });
	createProject(base, { id: 'apd', title: 'Agent planner', session: 'sess-1', trace: 'tr_abcdefgh1' });
	writeFileSync(path.join(transcripts, `${OLD}.jsonl`), '{}\n');
	const where = transport === 'orca' ? { terminal: HANDLE, pane: PANE } : transport === 'tmux' ? { terminal: null, tmux: { target: '%7', socket: '/tmp/fake' } } : { terminal: null, herdr: { pane: 'w7:p8' } };
	writeTestRegistry(stateDir, { plans: {}, projects: { apd: { sessionId: OLD, ...where } }, workers: [] });
	const log = path.join(base, 'calls.log');
	const screen = path.join(base, 'screen.json');
	const show = (lines: string[]) => writeFileSync(screen, JSON.stringify(lines));
	show(IDLE);
	const skill = path.join(base, 'SKILL.md');
	writeFileSync(skill, ['## Brainstorm', '### Write', 'write it', '### Take over', 'take it over'].join('\n'));
	port = await freePort();
	const origin = `http://127.0.0.1:${port}`;
	const fake = (file: string) => path.join(dashboardDir, 'packages', 'test-support', file);
	const onTypeScreen = path.join(base, 'screen-on-type.json');
	const lostFile = path.join(base, 'lost');
	const serverEnv = {
		...process.env,
		FAKE_TRANSCRIPT: path.join(transcripts, `${OLD}.jsonl`), FAKE_ECHO_BOX: '1', FAKE_SCREEN_ON_TYPE: onTypeScreen, FAKE_LOST_FILE: lostFile,
		DASHBOARD_PORT: String(port), DASHBOARD_NO_POLL: '1', DASHBOARD_ROOT: path.join(base, 'root'), DASHBOARD_DB_PATH: path.join(base, 't.db'), DASHBOARD_COMMENTS_PATH: path.join(base, 'c.jsonl'),
		DASHBOARD_PLANS_BASE: base, DASHBOARD_HOOK_STATE_DIR: stateDir, CLAUDE_PROJECTS_DIR: path.join(base, 'transcripts'), DASHBOARD_REPO_ROOT: base, AGENT_PLANNER_PROJECT: base, CLAUDE_CODE_SESSION_ID: '',
		DASHBOARD_ORCA_BIN: fake('fake-orca.ts'), DASHBOARD_TMUX_BIN: fake('fake-tmux.ts'), DASHBOARD_HERDR_BIN: fake('fake-herdr.ts'), FAKE_TMUX_DIR: path.join(base, 'tmux'),
		FAKE_LOG: log, FAKE_HANDLE: HANDLE, FAKE_PANE: PANE, FAKE_SCREEN_FILE: screen,
		DASHBOARD_HANDOFF_POLL_MS: '30', DASHBOARD_HANDOFF_SETTLE_MS: '20', DASHBOARD_HANDOFF_IDLE_MS: '300', DASHBOARD_HANDOFF_SKILL: skill, DASHBOARD_RATE_LIMIT_SCALE: '0.01', ...env,
	};
	const start = async () => {
		child = spawn(process.execPath, [path.join(dashboardDir, 'apps/server/server.ts')], { env: serverEnv, stdio: 'ignore' });
		await waitForServer(origin);
	};
	const stop = async () => {
		const running = child;
		child = undefined;
		if (!running) return;
		const closed = new Promise((resolve) => running.once('close', resolve));
		running.kill();
		await closed;
	};
	await start();

	const calls = () => (existsSync(log) ? parseJsonLines<FakeCall>(readFileSync(log, 'utf8')) : []);
	// Every text typed into a pane, whatever the transport's verbs.
	const typed = () =>
		calls().flatMap((call) => {
			if (call[0] === 'terminal' && call[1] === 'send') return call.includes('--text') ? [String(call[call.indexOf('--text') + 1])] : [];
			if (call[0] === 'tmux') return call.includes('-l') ? [String(call.at(-1))] : [];
			if (call[0] === 'herdr' && call[2] === 'send-text') return [String(call.at(-1))];
			return [];
		});
	// Every Enter pressed on its own, in the Orca fake.
	const enters = () => calls().filter((call) => call[0] === 'terminal' && call[1] === 'send' && call.includes('--enter') && !call.includes('--text')).length;
	/** A permission question that opens as soon as text is typed. */
	const dialogOnType = () => writeFileSync(onTypeScreen, JSON.stringify(DIALOG));
	const noDialogOnType = () => rmSync(onTypeScreen);
	/** From now on an entered prompt reaches no transcript: the send succeeds and nothing happens. */
	const loseMessages = () => writeFileSync(lostFile, '');
	const post = (route: string, body: Record<string, unknown>, headers: Record<string, string> = {}) => fetch(`${origin}${route}`, { method: 'POST', headers: { origin, 'x-dashboard': '1', 'content-type': 'application/json', ...headers }, body: JSON.stringify({ project: 'apd', ...body }) });
	const click = async () => {
		const res = await post('/api/handoff/start', { kind: 'main' });
		return { status: res.status, body: await jsonBody<{ ok: boolean; id?: string; changed?: boolean; error?: string }>(res) };
	};
	const ref = (id: string) => ({ base, project: 'apd', id });
	const card = (id: string) => {
		const read = readHandoffCard(ref(id));
		assert.ok(read, 'the card');
		return read;
	};
	const at = async (id: string, step: string) => {
		await waitFor(() => card(id).handoff.state.step === step, `the card to reach ${step}`);
		return card(id);
	};
	const sayText = (id: string) => writeHandoff({ ref: ref(id), stateDir, text: '**First step**: run plan.ts status. $(rm -rf /)' }, { actor: 'agent', session: OLD });
	/** What Claude Code does after /clear: the SessionStart hook of the new conversation, in the same pane. */
	const clearTheSession = async () => {
		const paneEnv = transport === 'orca' ? { ORCA_AGENT_PANE: PANE, ORCA_TERMINAL_HANDLE: HANDLE } : transport === 'tmux' ? { TMUX: '/tmp/fake,1,0', TMUX_PANE: '%7' } : { HERDR_ENV: '1', HERDR_PANE_ID: 'w7:p8' };
		// With the server stopped, a stand-in answers its health check, or the hook would start a server of its own on the port.
		const standIn = child ? undefined : Bun.serve({ port, hostname: '127.0.0.1', fetch: () => new Response('{}') });
		const hook = spawn(process.execPath, [path.join(dashboardDir, 'apps', 'hooks', 'session-start.ts')], { env: { ...serverEnv, ...paneEnv }, stdio: ['pipe', 'ignore', 'ignore'] });
		const closed = new Promise((resolve) => hook.once('close', resolve));
		hook.stdin?.end(JSON.stringify({ session_id: NEW, source: 'clear' }));
		await closed;
		await standIn?.stop(true);
	};
	const sent = async (predicate: (text: string) => boolean) => waitFor(() => typed().some(predicate), 'the message to be typed');
	/** Waits until the old session has taken the hand-over message that many times (typing it is not yet entering it). */
	const received = async (id: string, count = 1) => waitFor(() => readFileSync(path.join(transcripts, `${OLD}.jsonl`), 'utf8').split(handOver(id)).length > count, 'the session to get the message');
	const cards = () => (existsSync(path.join(base, 'projects', 'apd', 'pending')) ? readdirSync(path.join(base, 'projects', 'apd', 'pending')).filter((file) => file.includes('handoff')) : []);
	const discard = (id: string) => post('/api/pending/move', { id, to: 'discard' });
	const complete = (id: string) => post('/api/pending/move', { id, to: 'close' });
	/** What Claude Code writes to the old session's transcript after it took the message. */
	const record = (...records: object[]) => appendFileSync(path.join(transcripts, `${OLD}.jsonl`), records.map((one) => `${JSON.stringify({ timestamp: new Date().toISOString(), ...one })}\n`).join(''));
	/** A message the user typed to the main session, as the hook records it. */
	const userSays = (text: string) => assert.ok(recordUserMessage(ledgerRuntimeFor(base), { scope: 'apd', channel: 'terminal', text }).ok);
	const times = (text: string) => typed().filter((line) => line === text).length;
	const failure = (id: string) => JSON.stringify(card(id).handoff.state);
	return { base, stateDir, record, received, enters, dialogOnType, noDialogOnType, loseMessages, discard, complete, userSays, times, failure, show, typed, post, click, card, at, ref, sayText, clearTheSession, sent, cards, start, stop };
}

const handOver = (id: string) => `[dashboard] The user pressed Refresh and handoff. Hand this session over with the apd-session-handoff skill: card ${id}, project apd.`;
const takeOver = (id: string) => `[dashboard] Take over from handoff card ${id} with the apd-session-handoff skill, project apd.`;

const says = (text: string, extra: object = {}) => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] }, ...extra });
const escaped = { type: 'user', message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] } };
const turnEnd = (pendingBackgroundAgentCount?: number) => ({ type: 'system', subtype: 'turn_duration', ...(pendingBackgroundAgentCount && { pendingBackgroundAgentCount }) });
const launched = { type: 'user', toolUseResult: { status: 'async_launched', isAsync: true, agentId: 'a1b2c3' }, message: { role: 'user', content: [{ type: 'tool_result', content: 'launched' }] } };

describe('an idle session that is not finished is not cleared with the facts', () => {
	const cases: [string, object[], RegExp][] = [
		['stopped with Esc', [{ type: 'user', message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] } }], /interrupted/],
		['stopped by a usage limit', [says('You have hit your session limit', { isApiErrorMessage: true, error: 'rate_limit' })], /usage limit or an API error/],
		['waits for your answer', [says('I can do it two ways.\n\nShould I keep the old table?'), turnEnd()], /asks you something/],
		['asked a question before its closing words', [says('Which branch should I use?\n\nBoth build.\n\nI will wait for your answer.'), turnEnd()], /asks you something/],
		['waits for a background agent', [launched, says('The agent is on it.'), turnEnd(1)], /background agent/],
	];
	for (const [what, records, why] of cases) {
		slow(`one that ${what} fails the handoff, and /clear is not typed`, async () => {
			const w = await world('unfinished', { env: { DASHBOARD_HANDOFF_WRITE_MS: '600' } });
			const id = String((await w.click()).body.id);
			await w.received(id);
			w.record(...records);
			await w.at(id, 'failed');
			assert.match(w.failure(id), why);
			assert.ok(!w.typed().includes('/clear'));
		});
	}

	slow('one whose agent reported and whose last reply asks nothing is still swapped', async () => {
		const w = await world('finished', { env: { DASHBOARD_HANDOFF_WRITE_MS: '600' } });
		const id = String((await w.click()).body.id);
		await w.received(id);
		w.record(launched, turnEnd(1), { type: 'user', message: { role: 'user', content: '<task-notification><task-id>a1b2c3</task-id></task-notification>' } }, says('Why was it slow? A missing index.\n\nAdded it.\n\nTests pass.\n\nDone.'), turnEnd());
		await w.sent((text) => text === '/clear');
		assert.equal(w.card(id).handoff.textSource, 'facts');
	});
});

describe('a session that filed its text and is not finished is not cleared', () => {
	const cases: [string, object[], RegExp][] = [
		['ends with a question', [says('Filed.\n\nShould I also push the branch?'), turnEnd()], /asks you something.*Answer it in the session, then press Complete/],
		['asked before answering a Stop hook', [says('Should I also push the branch?'), turnEnd(), { type: 'user', isMeta: true, message: { role: 'user', content: 'Stop hook feedback:\n[dashboard] leftovers' } }, says('A handoff is under way.'), turnEnd()], /asks you something/],
		['was stopped with Esc', [escaped], /interrupted.*Press Complete/],
		['still has a background agent working', [launched, says('Filed.'), turnEnd(1)], /background agent.*press Complete/],
	];
	for (const [what, records, why] of cases) {
		slow(`one that ${what} fails the handoff, and /clear is not typed`, async () => {
			const w = await world('filed-unfinished');
			const id = String((await w.click()).body.id);
			await w.received(id);
			w.record(...records);
			w.sayText(id);
			await w.at(id, 'failed');
			assert.match(w.failure(id), why);
			assert.equal(w.times('/clear'), 0);
			assert.equal(w.card(id).handoff.textSource, 'session', 'the text stays on the card');
		});
	}

	slow('a text filed before the session was asked clears nothing', async () => {
		const w = await world('never-asked');
		w.show(DIALOG);
		const id = String((await w.click()).body.id);
		w.sayText(id);
		w.show(IDLE);
		await w.at(id, 'failed');
		assert.match(w.failure(id), /cannot see that the old session was asked/);
		assert.deepEqual(w.typed(), []);
		assert.equal((await w.complete(id)).status, 200);
		await w.received(id);
		w.sayText(id);
		await w.sent((text) => text === '/clear');
	});

	slow('a question asked between the check and /clear is seen by the second look', async () => {
		const w = await world('second-look', { env: { DASHBOARD_HANDOFF_POLL_MS: '400' } });
		const id = String((await w.click()).body.id);
		await w.received(id);
		w.sayText(id);
		await w.at(id, 'clearing');
		w.record(says('Which branch should stay?'), turnEnd());
		await w.at(id, 'failed');
		assert.match(w.failure(id), /asks you something/);
		assert.equal(w.times('/clear'), 0);
	});

	slow('one whose agent reported after it filed fails, and after Complete it files again and is cleared', async () => {
		const w = await world('late-report');
		const id = String((await w.click()).body.id);
		await w.received(id);
		w.show(BUSY);
		w.record(launched);
		w.sayText(id);
		await Bun.sleep(5);
		w.record({ type: 'user', message: { role: 'user', content: '<task-notification><task-id>a1b2c3</task-id></task-notification>' } }, says('The agent found a bug.'), turnEnd());
		w.show(IDLE);
		await w.at(id, 'failed');
		assert.match(w.failure(id), /reported after it filed its text\. Press Complete/);
		assert.equal(w.times('/clear'), 0);
		assert.equal((await w.complete(id)).status, 200);
		await w.received(id, 2);
		w.sayText(id);
		await w.sent((text) => text === '/clear');
		assert.equal(w.times(handOver(id)), 2, 'asked once more, not in a loop');
	});

	slow('once the question is answered, Complete asks again and the old question no longer counts', async () => {
		const w = await world('answered');
		const id = String((await w.click()).body.id);
		await w.received(id);
		w.record(says('Should I also push the branch?'), turnEnd());
		w.sayText(id);
		await w.at(id, 'failed');
		w.userSays('no, do not push');
		assert.equal((await w.complete(id)).status, 200);
		await w.received(id, 2);
		w.record(says('The handoff is filed.'), turnEnd());
		w.sayText(id);
		await w.sent((text) => text === '/clear');
	});
});

describe('the swap of a terminal main session', () => {
	for (const transport of ['orca', 'tmux', 'herdr'] as const) {
		slow(`${transport}: ask, /clear, follow the new session, take over; only the three fixed messages are typed`, async () => {
			const w = await world(transport, { transport });
			const first = await w.click();
			assert.equal(first.status, 200, String(first.body.error));
			const id = String(first.body.id);
			assert.equal((await w.click()).body.changed, false, 'a second click while it is under way changes nothing');
			await w.received(id);
			assert.equal(w.card(id).handoff.state.step, 'writing');
			w.sayText(id);
			await w.sent((text) => text === '/clear');
			assert.equal(w.card(id).handoff.state.step, 'clearing');
			assert.ok(!w.typed().includes(takeOver(id)), 'nothing more goes to the old session');
			await w.clearTheSession();
			assert.equal(readRegistry(w.stateDir).projects.apd?.sessionId, NEW, 'the registration followed /clear');
			await w.sent((text) => text === takeOver(id));
			assert.deepEqual(w.typed(), [handOver(id), '/clear', takeOver(id)], 'the text on the card is never typed');
			assert.ok(takeHandoff(w.ref(id), { session: NEW, note: 'taken' }, { actor: 'agent', session: NEW }).ok);
			assert.ok(finishHandoff(w.ref(id), { actor: 'agent', session: NEW }).ok);
		});
	}

	slow('the hand-over message is queued to a busy session; a question and unsent text are never typed into, and /clear waits for an idle prompt', async () => {
		const w = await world('waits');
		w.show(DIALOG);
		const id = String((await w.click()).body.id);
		await Bun.sleep(200);
		w.show(HALF);
		await Bun.sleep(200);
		assert.deepEqual(w.typed(), []);
		w.show(BUSY);
		await w.received(id);
		w.sayText(id);
		await Bun.sleep(300);
		for (const screen of [DIALOG, HALF]) {
			w.show(screen);
			await Bun.sleep(150);
		}
		assert.deepEqual(w.typed(), [handOver(id)], 'no /clear into a busy session, a dialog or a half-typed line');
		assert.equal(w.card(id).handoff.state.step, 'written');
		w.show(IDLE);
		await w.sent((text) => text === '/clear');
	});

	slow('a terminal whose screen cannot be read is never typed into', async () => {
		const w = await world('unreadable', { env: { FAKE_SCREEN_SOURCE: 'screen-unavailable', DASHBOARD_HANDOFF_WRITE_MS: '600' } });
		const id = String((await w.click()).body.id);
		await w.at(id, 'failed');
		assert.deepEqual(w.typed(), []);
	});

	slow('a session never asked is never cleared, however its terminal looks later', async () => {
		const w = await world('unasked', { env: { DASHBOARD_HANDOFF_WRITE_MS: '600', DASHBOARD_HANDOFF_POLL_MS: '400' } });
		const id = String((await w.click()).body.id);
		await w.at(id, 'writing');
		w.show(HALF);
		await w.at(id, 'failed');
		assert.match(w.failure(id), /never asked: there is unsent text/);
		w.show(IDLE);
		await Bun.sleep(1000);
		assert.deepEqual(w.typed(), []);
		assert.equal(w.card(id).handoff.textSource, '');
	});

	slow('no text in time: facts are filed only for a session that stays idle; a working one is waited for and then failed, a stuck one failed', async () => {
		const w = await world('silent', { env: { DASHBOARD_HANDOFF_WRITE_MS: '600', DASHBOARD_HANDOFF_IDLE_MS: '900', DASHBOARD_HANDOFF_MAX_MS: '6000' } });
		const id = String((await w.click()).body.id);
		await w.received(id);
		w.show(BUSY);
		await Bun.sleep(1000);
		assert.equal(w.card(id).handoff.state.step, 'writing', 'still working past the limit: nothing is filed for it');
		w.show(IDLE);
		await Bun.sleep(500);
		w.show(BUSY);
		await Bun.sleep(200);
		w.show(IDLE);
		await Bun.sleep(500);
		assert.equal(w.card(id).handoff.state.step, 'writing', 'one idle stretch broken by a turn proves nothing');
		await w.sent((text) => text === '/clear');
		assert.equal(w.card(id).handoff.textSource, 'facts');
		await w.stop();

		for (const [name, screen, reason] of [['stuck', DIALOG, /question or a permission prompt/], ['typing', HALF, /unsent text/], ['working', BUSY, /longest wait/]] as const) {
			const other = await world(name, { env: { DASHBOARD_HANDOFF_WRITE_MS: '600', DASHBOARD_HANDOFF_MAX_MS: '1500' } });
			const card = String((await other.click()).body.id);
			await other.received(card);
			other.show(screen);
			await other.at(card, 'failed');
			assert.match(other.failure(card), reason);
			other.show(IDLE);
			await Bun.sleep(500);
			assert.deepEqual(other.typed(), [handOver(card)], `${name}: nothing was cleared`);
			await other.stop();
		}
	});

	slow('Discard cancels: nothing is typed afterwards, before the first message or before /clear', async () => {
		const w = await world('discard-early', { env: { DASHBOARD_HANDOFF_POLL_MS: '400' } });
		const id = String((await w.click()).body.id);
		await w.at(id, 'writing');
		w.show(HALF);
		assert.equal((await w.discard(id)).status, 200);
		w.show(IDLE);
		await Bun.sleep(1000);
		assert.deepEqual(w.typed(), []);
		await w.stop();

		const late = await world('discard-late', { env: { DASHBOARD_HANDOFF_POLL_MS: '400' } });
		const other = String((await late.click()).body.id);
		await late.received(other);
		late.sayText(other);
		await late.at(other, 'clearing');
		late.show(DIALOG);
		assert.equal((await late.discard(other)).status, 200);
		late.show(IDLE);
		await Bun.sleep(1200);
		assert.deepEqual(late.typed(), [handOver(other)]);
	});

	slow('a message of the user\'s after the text was filed asks the old session again instead of clearing', async () => {
		const w = await world('words');
		const id = String((await w.click()).body.id);
		await w.received(id);
		w.show(BUSY);
		w.sayText(id);
		await Bun.sleep(150);
		w.userSays('also remember the release on Friday');
		w.show(IDLE);
		await w.received(id, 2);
		assert.equal(w.times(handOver(id)), 2);
		assert.equal(w.times('/clear'), 0);
		w.sayText(id);
		await w.sent((text) => text === '/clear');
	});

	slow('a message that never reaches the session fails the handoff, and nothing is cleared', async () => {
		const w = await world('lost', { env: { DASHBOARD_HANDOFF_WRITE_MS: '600' } });
		w.loseMessages();
		const id = String((await w.click()).body.id);
		await w.sent((text) => text === handOver(id));
		await w.at(id, 'failed');
		assert.match(w.failure(id), /cannot see that the old session got the message/);
		await Bun.sleep(500);
		assert.deepEqual(w.typed(), [handOver(id)]);
		assert.equal(w.card(id).handoff.textSource, '');
	});

	slow('a question that opens while the message is typed gets no Enter; once it closes the typed message is entered, not typed again', async () => {
		const w = await world('under-keys');
		w.dialogOnType();
		w.show(BUSY);
		const id = String((await w.click()).body.id);
		await w.sent((text) => text === handOver(id));
		await Bun.sleep(400);
		assert.equal(w.enters(), 0, 'no Enter into the question');
		w.noDialogOnType();
		w.show(BUSY);
		await waitFor(() => w.enters() === 1, 'Enter for the message left in the box');
		await Bun.sleep(300);
		assert.deepEqual([w.typed(), w.enters()], [[handOver(id)], 1]);
		assert.equal(w.card(id).handoff.state.step, 'writing');
		w.sayText(id);
		w.show(IDLE);
		await w.sent((text) => text === '/clear');
	});

	slow('a message left in the box by a failed card is entered after Complete, not reported as unsent text or typed twice', async () => {
		const w = await world('left-in-box', { env: { DASHBOARD_HANDOFF_WRITE_MS: '600' } });
		w.dialogOnType();
		const id = String((await w.click()).body.id);
		await w.at(id, 'failed');
		w.noDialogOnType();
		w.show(IDLE);
		assert.equal((await w.complete(id)).status, 200);
		await waitFor(() => w.enters() === 1, 'Enter for the message left in the box');
		w.sayText(id);
		await w.sent((text) => text === '/clear');
		assert.equal(w.times(handOver(id)), 1);
	});

	slow('a session the user went on talking to after it was asked is not cleared with the facts alone', async () => {
		const w = await world('talked', { env: { DASHBOARD_HANDOFF_WRITE_MS: '900' } });
		const id = String((await w.click()).body.id);
		await w.received(id);
		w.userSays('wait, use B, not A');
		await w.at(id, 'failed');
		assert.match(w.failure(id), /you wrote to the old session after it was asked/);
		assert.deepEqual(w.typed(), [handOver(id)]);
	});

	slow('a session asked again that takes the message and files nothing keeps its text and is not cleared', async () => {
		const w = await world('again', { env: { DASHBOARD_HANDOFF_SWAP_MS: '500', DASHBOARD_HANDOFF_WRITE_MS: '900' } });
		const id = String((await w.click()).body.id);
		await w.received(id);
		w.show(DIALOG);
		w.sayText(id);
		await w.at(id, 'failed');
		w.show(IDLE);
		assert.equal((await w.complete(id)).status, 200);
		await w.received(id, 2);
		assert.equal(w.times(handOver(id)), 2);
		await waitFor(() => w.card(id).handoff.state.step === 'failed', 'the unanswered ask to fail');
		assert.match(w.failure(id), /asked to bring its text up to date and did not/);
		assert.match(w.card(id).body, /^\*\*First step\*\*: run plan\.ts status/);
		assert.equal(w.times('/clear'), 0);
	});

	slow('a /clear that worked but was not followed: Complete never clears the fresh conversation', async () => {
		const w = await world('unfollowed', { env: { DASHBOARD_HANDOFF_SWAP_MS: '600', DASHBOARD_HANDOFF_WRITE_MS: '600' } });
		const id = String((await w.click()).body.id);
		await w.received(id);
		w.sayText(id);
		await w.sent((text) => text === '/clear');
		await w.at(id, 'failed');
		// The pane now holds a conversation the registry does not know: what is typed there is not in the old transcript.
		w.loseMessages();
		assert.equal((await w.complete(id)).status, 200);
		await waitFor(() => w.times(handOver(id)) === 2, 'the pane to be asked');
		await waitFor(() => w.card(id).handoff.state.step === 'failed', 'the unanswered ask to fail');
		assert.match(w.failure(id), /cannot see that the old session got the message/);
		assert.equal(w.times('/clear'), 1);
	});

	slow('a failed card whose session is gone says to discard it, and after Discard a new handoff starts', async () => {
		const w = await world('gone');
		w.show(DIALOG);
		const id = String((await w.click()).body.id);
		writeTestRegistry(w.stateDir, { plans: {}, projects: { apd: { sessionId: NEW, terminal: HANDLE, pane: PANE } }, workers: [] });
		writeFileSync(path.join(w.base, 'transcripts', 'p1', `${NEW}.jsonl`), '{}\n');
		await w.at(id, 'failed');
		const retry = await w.complete(id);
		assert.equal(retry.status, 409);
		assert.match((await jsonBody<{ error: string }>(retry)).error, /press Discard/);
		assert.match((await w.click()).body.error ?? '', /press Discard/);
		assert.equal((await w.discard(id)).status, 200);
		assert.equal((await w.click()).status, 200);
	});

	slow('with the skill file missing the click is refused and nothing is filed', async () => {
		const w = await world('no-skill', { env: { DASHBOARD_HANDOFF_SKILL: path.join(tmp, 'none.md') } });
		const res = await w.click();
		assert.equal(res.status, 409);
		assert.match(res.body.error ?? '', /skill file is missing/);
		assert.deepEqual([w.cards(), w.typed()], [[], []]);
	});

	slow('refusals: no live session, a bad kind, another origin, and a Complete on a card under way', async () => {
		const w = await world('refusals');
		assert.equal((await w.post('/api/handoff/start', { kind: 'peer' })).status, 400);
		const brainstorm = await w.post('/api/handoff/start', { kind: 'brainstorm' });
		assert.equal(brainstorm.status, 409);
		assert.equal((await w.post('/api/handoff/start', { kind: 'main' }, { origin: 'http://evil.example' })).status, 403);
		writeTestRegistry(w.stateDir, { plans: {}, projects: {}, workers: [] });
		const none = await w.click();
		assert.equal(none.status, 409);
		assert.match(none.body.error ?? '', /no main session is registered/);
		assert.deepEqual([w.cards(), w.typed()], [[], []]);
		writeTestRegistry(w.stateDir, { plans: {}, projects: { apd: { sessionId: OLD, terminal: HANDLE, pane: PANE } }, workers: [] });
		w.show(BUSY);
		const id = String((await w.click()).body.id);
		assert.equal((await w.post('/api/pending/move', { id, to: 'close' })).status, 409, 'not failed: Complete stays refused');
		assert.equal((await w.post('/api/pending/move', { id, to: 'pickup' })).status, 409);
	});

	slow('with chat off the click is refused and nothing is filed', async () => {
		const w = await world('chat-off', { env: { DASHBOARD_CHAT: 'off' } });
		assert.equal((await w.click()).status, 404);
		assert.deepEqual([w.cards(), w.typed()], [[], []]);
	});

	slow('a session registered from elsewhere while clearing is never told to take over', async () => {
		const w = await world('elsewhere');
		const id = String((await w.click()).body.id);
		await w.received(id);
		w.sayText(id);
		await w.sent((text) => text === '/clear');
		writeTestRegistry(w.stateDir, { plans: {}, projects: { apd: { sessionId: NEW, terminal: HANDLE, pane: PANE } }, workers: [] });
		await w.at(id, 'failed');
		assert.deepEqual(w.typed(), [handOver(id), '/clear']);
	});

	slow('Complete runs a failed card again: the old session is asked again, and the new one is not cleared twice', async () => {
		const w = await world('retry', { env: { DASHBOARD_HANDOFF_SWAP_MS: '700', DASHBOARD_HANDOFF_CONFIRM_MS: '700' } });
		const id = String((await w.click()).body.id);
		await w.received(id);
		w.sayText(id);
		await w.sent((text) => text === '/clear');
		await w.at(id, 'failed');
		assert.match((await w.click()).body.error ?? '', /press Complete/);

		assert.equal((await w.complete(id)).status, 200);
		await w.received(id, 2);
		assert.equal(w.times(handOver(id)), 2);
		w.sayText(id);
		await waitFor(() => w.times('/clear') === 2, 'a second /clear');

		await w.clearTheSession();
		await w.sent((line) => line === takeOver(id));
		const failed = await w.at(id, 'failed');
		assert.equal(failed.handoff.state.step === 'failed' && failed.handoff.state.failedStep, 'starting');
		assert.equal((await w.complete(id)).status, 200);
		await waitFor(() => w.times(takeOver(id)) === 2, 'a second take over');
		assert.equal(w.times('/clear'), 2, '/clear is not typed again once the new session is there');
	});

	slow('a restarted server carries on and types no message twice', async () => {
		const w = await world('restart');
		const id = String((await w.click()).body.id);
		await w.received(id);
		await w.stop();
		await w.start();
		await Bun.sleep(200);
		assert.deepEqual(w.typed(), [handOver(id)]);
		await w.stop();
		// A server stopped inside a write of the run record leaves its lock behind (this one may have, too).
		mkdirSync(path.join(w.stateDir, '.handoff-runs.lock'), { recursive: true });
		await w.start();
		w.sayText(id);
		await w.sent((text) => text === '/clear');
		await w.stop();
		await w.clearTheSession();
		await w.start();
		await w.sent((text) => text === takeOver(id));
		await w.stop();
		await w.start();
		await Bun.sleep(200);
		assert.deepEqual(w.typed(), [handOver(id), '/clear', takeOver(id)]);
	});
});
