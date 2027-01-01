// `pending.ts withdraw`: the creator takes back an item the user has not moved yet. It goes to Archived as
// "withdrawn" with the reason; nothing is deleted, and nobody else's items (or ones already moved) can be withdrawn.
import { findArchivedCard } from '@agent-planner/core/storage/archive-index.ts';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { createPendingStore } from '@agent-planner/core/storage/pending-store.ts';
import { readTraceEvents } from '@agent-planner/core/domain/trace.ts';
import { runtimeDir } from '@agent-planner/core/storage/runtime-dir.ts';
import { writeRegistry } from '@agent-planner/core/storage/sessions.ts';
import { captured, defined } from '@agent-planner/test-support/values.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-withdraw-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const root = path.join(tmp, 'root');
for (const dir of ['pending', 'pickup', 'done']) mkdirSync(path.join(root, dir), { recursive: true });
const cli = (session: string, ...args: string[]) => spawnSync(process.execPath, [path.join(dashboardDir, 'apps', 'cli', 'pending.ts'), ...args], { encoding: 'utf8', env: { ...process.env, DASHBOARD_ROOT: root, CLAUDE_CODE_SESSION_ID: session } });
// The registry the CLI reads is the test data folder's .runtime/sessions.json: "tera" is the plan every test process holds.
const entry = (sessionId: string, extra: Record<string, unknown> = {}) => ({ sessionId, terminal: null, registeredAt: '', ...extra });
const register = (plans: Record<string, unknown>, projects: Record<string, unknown> = {}) => writeRegistry(runtimeDir(), { plans, projects, workers: [] } as never);
const addAs = (session: string, title: string) => captured(/added (\S+)/, cli(session, 'add', 'review', title, '--body', 'body', '--trace', 'new', '--root').stdout);

test('only the creator can withdraw, only while the item is still pending, and a reason is required', () => {
	const mine = addAs('main-s', 'Mine');
	const theirs = addAs('other-s', 'Theirs');
	assert.equal(cli('main-s', 'withdraw', mine).status, 2, 'a reason is required');
	assert.equal(cli('main-s', 'withdraw', mine, '--reason', 'dup').status, 0, 'the trace is inherited from the item');
	const other = cli('main-s', 'withdraw', theirs, '--reason', 'not mine');
	assert.equal(other.status, 1);
	assert.match(other.stderr, /created by another session/);
	assert.ok(existsSync(path.join(root, 'pending', `${theirs}.md`)), 'the other session\'s item is untouched');
	assert.equal(cli('main-s', 'withdraw', '20200101-review-ghost', '--reason', 'x').status, 1);
	assert.equal(cli('main-s', 'withdraw').status, 2);
	// an item the user already moved to pickup (or archived) cannot be withdrawn
	const moved = addAs('main-s', 'Moved');
	assert.ok(createPendingStore({ root, dbPath: '', useDb: false }).moveToPickup(moved).ok);
	const late = cli('main-s', 'withdraw', moved, '--reason', 'too late');
	assert.equal(late.status, 1);
	assert.match(late.stderr, /is in pickup.*only an item still waiting in Pending review/);
});

test('the item is archived with outcome and reason, traced, listed, and coming back clears the mark', () => {
	const id = addAs('main-s', 'Parts');
	const done = cli('main-s', 'withdraw', id, '--reason', '  superseded   by the   main one ');
	assert.equal(done.status, 0, done.stderr);
	assert.match(done.stdout, /withdrawn \S+ {2}\(trace tr_\w+\) {2}reason: superseded by the main one/);
	const file = readFileSync((findArchivedCard(path.join(root, 'done'), id) ?? 'no-card'), 'utf8');
	assert.match(file, /outcome: withdrawn\nreason: superseded by the main one\n/);
	assert.ok(!existsSync(path.join(root, 'pending', `${id}.md`)), 'moved, not copied');
	const store = createPendingStore({ root, dbPath: '', useDb: false });
	const item = defined(store.scanWithArchive().find((entry) => entry.id === id), 'item');
	assert.deepEqual([item.status, item.outcome, item.reason], ['done', 'withdrawn', 'superseded by the main one']);
	const event = defined(readTraceEvents(root).find((entry) => entry.action === 'item.withdraw' && entry.target === `pending:${id}`), 'event');
	assert.deepEqual([event.actor, event.session, event.detail], ['agent', 'main-s', 'superseded by the main one']);
	assert.ok(store.moveToReview(id).ok, 'the user can bring it back');
	const back = defined(store.scanWithArchive().find((entry) => entry.id === id), 'back');
	assert.deepEqual([back.status, back.outcome, back.reason], ['pending', '', '']);
	assert.equal(store.discard(id).ok, true, 'and the user\'s own Discard still works (outcome discarded)');
	assert.equal(store.scanWithArchive().find((entry) => entry.id === id)?.outcome, 'discarded');
});

test('--trace new on withdraw is accepted as the item\'s own trace, with a note, not a second trace', () => {
	const item = addAs('main-s', 'Withdraw with new');
	const itemTrace = captured(/^trace: (tr_[a-z0-9]+)/m, readFileSync(path.join(root, 'pending', `${item}.md`), 'utf8'));
	const withdrawn = cli('main-s', 'withdraw', item, '--reason', 'dup', '--trace', 'new');
	assert.equal(withdrawn.status, 0, withdrawn.stderr);
	assert.match(withdrawn.stderr, new RegExp(`note: ${item} already belongs to trace ${itemTrace}; it is used`));
	assert.ok(readTraceEvents(root).some((event) => event.action === 'item.withdraw' && event.trace === itemTrace));
});

test('a new main session withdraws a card its ended predecessor wrote; a non-main caller or a live creator stays refused', () => {
	const id = addAs('old-main', 'Stale card');
	register({ tera: { sessionId: 'new-main', terminal: null, registeredAt: '' } });
	const subagent = cli('sub-s', 'withdraw', id, '--reason', 'not mine');
	assert.equal(subagent.status, 1);
	assert.match(subagent.stderr, /you are not the main session of plan tera/);
	assert.ok(existsSync(path.join(root, 'pending', `${id}.md`)));
	const handed = cli('new-main', 'withdraw', id, '--reason', 'superseded');
	assert.equal(handed.status, 0, handed.stderr);
	assert.ok(!existsSync(path.join(root, 'pending', `${id}.md`)));
	const event = defined(readTraceEvents(root).find((entry) => entry.action === 'item.withdraw' && entry.target === `pending:${id}`), 'event');
	assert.deepEqual([event.session, event.detail], ['new-main', 'superseded (handover: created by earlier session old-main)']);
	const liveId = addAs('live-s', 'Live creator card');
	register({ tera: { sessionId: 'new-main', terminal: null, registeredAt: '' } }, { other: { sessionId: 'live-s', terminal: null, registeredAt: '', engine: 'chat', hostPid: process.pid } });
	const refused = cli('new-main', 'withdraw', liveId, '--reason', 'take over');
	assert.equal(refused.status, 1);
	assert.match(refused.stderr, /its creator live-s is still live/);
	assert.ok(existsSync(path.join(root, 'pending', `${liveId}.md`)));
	register({});
});
