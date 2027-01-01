// `pending.ts edit` and `reports.ts edit`: the creator updates what it made, keeping id, deep link, comments and trace.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { createPendingStore } from '@agent-planner/core/storage/pending-store.ts';
import { readTraceEvents } from '@agent-planner/core/domain/trace.ts';
import { PNG } from '@agent-planner/test-support/png.ts';
import { runtimeDir } from '@agent-planner/core/storage/runtime-dir.ts';
import { writeRegistry } from '@agent-planner/core/storage/sessions.ts';
import { captured, defined } from '@agent-planner/test-support/values.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-edit-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const root = path.join(tmp, 'root');
for (const dir of ['pending', 'pickup', 'done']) mkdirSync(path.join(root, dir), { recursive: true });
const pic = (name: string) => {
	const file = path.join(tmp, name);
	writeFileSync(file, PNG);
	return file;
};
let bodies = 0;
const body = (text: string) => {
	const file = path.join(tmp, `body-${(bodies += 1)}.md`);
	writeFileSync(file, text);
	return file;
};
const run = (script: string, session: string, ...args: string[]) => spawnSync(process.execPath, [path.join(dashboardDir, 'apps', 'cli', script), ...args], { encoding: 'utf8', env: { ...process.env, DASHBOARD_ROOT: root, CLAUDE_CODE_SESSION_ID: session } });
const store = () => createPendingStore({ root, dbPath: '', useDb: false });
// The registry the CLI reads is the test data folder's .runtime/sessions.json: "tera" is the plan every test process holds.
const entry = (sessionId: string, extra: Record<string, unknown> = {}) => ({ sessionId, terminal: null, registeredAt: '', ...extra });
const register = (plans: Record<string, unknown>, projects: Record<string, unknown> = {}) => writeRegistry(runtimeDir(), { plans, projects, workers: [] } as never);
const addItem = (session: string, title: string, ...extra: string[]) => captured(/added (\S+)/, run('pending.ts', session, 'add', 'review', title, '--body', 'first body', '--trace', 'new', '--root', ...extra).stdout);

describe('pending.ts edit', () => {
	test('the creator changes title and body: same id and trace, an "edited" mark, a trace entry', () => {
		const id = addItem('main-s', 'Original title');
		const before = defined(store().readItem(id), 'before');
		const edited = run('pending.ts', 'main-s', 'edit', id, '--title', '  New   title ', '--body', '## Summary\n\nsecond body', '--trace', 'new');
		assert.equal(edited.status, 0, edited.stderr);
		assert.match(edited.stdout, new RegExp(`edited ${id} {2}\\(trace ${before.trace}\\) {2}changed: title, body {2}deep link: #review/${id}`));
		const after = defined(store().readItem(id), 'after');
		assert.deepEqual([after.id, after.trace, after.created, after.session, after.title, after.body], [id, before.trace, before.created, 'main-s', 'New title', '## Summary\n\nsecond body']);
		assert.ok(Date.parse(after.edited) > 0, 'the item records when it was edited');
		assert.equal(store().scanWithArchive().find((item) => item.id === id)?.edited, after.edited, 'and the payload carries it');
		const event = defined(readTraceEvents(root).find((entry) => entry.action === 'item.edit' && entry.target === `pending:${id}`), 'event');
		assert.deepEqual([event.actor, event.session, event.trace, event.detail], ['agent', 'main-s', before.trace, 'title, body']);
		assert.equal(run('pending.ts', 'main-s', 'edit', id, '--title', 'Again', '--trace', before.trace).status, 0, 'its own trace id is accepted too');
		assert.equal(run('pending.ts', 'main-s', 'edit', id, '--title', 'Again', '--trace', 'tr_other00001').status, 2, 'a different trace is not');
	});

	test('only the creator, only while pending, and something to change', () => {
		const id = addItem('main-s', 'Guarded');
		assert.equal(run('pending.ts', 'main-s', 'edit', id, '--trace', 'new').status, 2, 'nothing to change');
		assert.equal(run('pending.ts', 'main-s', 'edit', id, '--title', ' ', '--trace', 'new').status, 2, 'empty title');
		assert.equal(run('pending.ts', 'main-s', 'edit', id, '--body', '  ', '--trace', 'new').status, 2, 'empty body');
		const other = run('pending.ts', 'other-s', 'edit', id, '--title', 'Hijack', '--trace', 'new');
		assert.equal(other.status, 1);
		assert.match(other.stderr, /created by another session/);
		assert.equal(store().readItem(id)?.title, 'Guarded');
		assert.equal(run('pending.ts', 'main-s', 'edit', '20200101-review-ghost', '--title', 'x', '--trace', 'new').status, 1);
		assert.ok(store().moveToPickup(id).ok);
		const late = run('pending.ts', 'main-s', 'edit', id, '--title', 'Too late', '--trace', 'new');
		assert.equal(late.status, 1);
		assert.match(late.stderr, /is in pickup: only an item still waiting in Pending review can be edited/);
		assert.equal(store().readItem(id)?.title, 'Guarded');
	});

	test('a new main session edits a card its ended predecessor wrote; a non-main caller or a live creator stays refused', () => {
		const id = addItem('old-main', 'Stale card');
		register({ tera: entry('new-main') });
		const subagent = run('pending.ts', 'sub-s', 'edit', id, '--title', 'Hijack', '--trace', 'new');
		assert.equal(subagent.status, 1);
		assert.match(subagent.stderr, /you are not the main session of plan tera/);
		assert.match(subagent.stderr, /Add your own review instead/);
		assert.equal(store().readItem(id)?.title, 'Stale card');
		const handed = run('pending.ts', 'new-main', 'edit', id, '--title', 'Fresh title', '--trace', 'new');
		assert.equal(handed.status, 0, handed.stderr);
		const after = defined(store().readItem(id), 'after');
		assert.deepEqual([after.title, after.session], ['Fresh title', 'old-main']);
		const event = defined(readTraceEvents(root).find((entry) => entry.action === 'item.edit' && entry.target === `pending:${id}`), 'event');
		assert.deepEqual([event.session, event.detail], ['new-main', 'title (handover: created by earlier session old-main)']);
		// the creator is still live (a main session of another project whose host runs): the current main may not take its card
		const liveId = addItem('live-s', 'Live creator card');
		register({ tera: entry('new-main') }, { other: entry('live-s', { engine: 'chat', hostPid: process.pid }) });
		const refused = run('pending.ts', 'new-main', 'edit', liveId, '--title', 'Take over', '--trace', 'new');
		assert.equal(refused.status, 1);
		assert.match(refused.stderr, /its creator live-s is still live/);
		assert.equal(store().readItem(liveId)?.title, 'Live creator card');
		register({});
	});

	test('images in the body: copied on add, kept or pruned on edit, and a failing call changes nothing', () => {
		const id = addItem('main-s', 'Pictures', '--body-file', body(`first\n\n![before](${pic('before-a.png')})\n`));
		const folder = path.join(root, 'attachments', id);
		assert.deepEqual(readdirSync(folder), ['before-a.png']);
		assert.match(store().readItem(id)?.body ?? '', /!\[before\]\(attachments\/before-a\.png\)/);
		const more = run('pending.ts', 'main-s', 'edit', id, '--body-file', body(`second\n\n![before](attachments/before-a.png)\n\n![after](${pic('after-a.png')})\n`), '--trace', 'new');
		assert.equal(more.status, 0, more.stderr);
		assert.deepEqual(readdirSync(folder).sort(), ['after-a.png', 'before-a.png']);
		assert.match(more.stdout, /changed: body, \+1 image\(s\)/);
		const again = run('pending.ts', 'main-s', 'edit', id, '--body-file', body(`third\n\n![before](${pic('before-a.png')})\n\n![after](${pic('after-a.png')})\n`), '--trace', 'new');
		assert.equal(again.status, 0, again.stderr);
		assert.deepEqual(readdirSync(folder).sort(), ['after-a.png', 'before-a.png'], 'the same files again are reused, not copied twice');
		const drop = run('pending.ts', 'main-s', 'edit', id, '--body-file', body('fourth\n\n![after](attachments/after-a.png)\n'), '--trace', 'new');
		assert.equal(drop.status, 0, drop.stderr);
		assert.match(drop.stdout, /-1 image\(s\)/);
		assert.deepEqual(readdirSync(folder), ['after-a.png'], 'an image the new body no longer shows is removed');
		// a title-only edit leaves the images alone; a bad image in the body changes nothing
		assert.equal(run('pending.ts', 'main-s', 'edit', id, '--title', 'Retitled', '--trace', 'new').status, 0);
		assert.deepEqual(readdirSync(folder), ['after-a.png']);
		const bad = run('pending.ts', 'main-s', 'edit', id, '--title', 'Should not apply', '--body-file', body('x\n\n![gone](attachments/ghost.png)\n'), '--trace', 'new');
		assert.equal(bad.status, 2);
		assert.match(bad.stderr, /ghost\.png is not in this item's attachments/);
		assert.equal(store().readItem(id)?.title, 'Retitled');
	});

	test('the user can still move it back and forth, and comments stay on the same id', () => {
		const id = addItem('main-s', 'Keeps comments');
		writeFileSync(path.join(root, 'comments.jsonl'), `${JSON.stringify({ type: 'comment', id: 'c_1', doc: `pending:${id}`, block: 0, quote: '', text: 'a comment', at: '2026-10-13T00:00:00Z' })}\n`);
		assert.equal(run('pending.ts', 'main-s', 'edit', id, '--body', 'changed body', '--trace', 'new').status, 0);
		assert.match(readFileSync(path.join(root, 'comments.jsonl'), 'utf8'), new RegExp(`pending:${id}`));
		assert.ok(store().moveToPickup(id).ok);
		assert.ok(store().moveToReview(id).ok);
		assert.ok(store().readItem(id)?.edited, 'the edited mark survives moves');
	});
});

describe('pending.ts edit of a merge record', () => {
	const record = '## Beyond the request\n\n- added a fallback\n\n## Summary\n\nwhat it brings\n\n## Checks\n\n- stop kinds: none\n- beyond: added a fallback\n';
	const added = (session: string, text: string) => captured(/added (\S+)/, run('pending.ts', session, 'add', 'review', 'Merge', '--body', text, '--trace', 'new', '--root').stdout);

	test('keeps the Beyond section and check line: an edit that drops them exits 2 and writes nothing, another edit passes', () => {
		const id = added('main-s', record);
		const dropped = run('pending.ts', 'main-s', 'edit', id, '--body', record.slice(record.indexOf('## Summary')), '--trace', 'new');
		assert.equal(dropped.status, 2);
		assert.match(dropped.stderr, /Put back this section:\n\n## Beyond the request\n\n- added a fallback/);
		assert.equal(store().readItem(id)?.body.trim(), record.trim());
		const noted = run('pending.ts', 'main-s', 'edit', id, '--body', `${record}\n## Revert\n\nreverted\n`, '--trace', 'new');
		assert.equal(noted.status, 0, noted.stderr);
		assert.match(store().readItem(id)?.body ?? '', /reverted/);
	});

	test('a record of the older shape, with no beyond line, is still edited', () => {
		const id = added('main-s', '## Summary\n\nold\n\n## Checks\n\n- typecheck: pass\n- stop kinds: none\n');
		const edited = run('pending.ts', 'main-s', 'edit', id, '--body', '## Summary\n\nnew', '--trace', 'new');
		assert.equal(edited.status, 0, edited.stderr);
		assert.equal(store().readItem(id)?.body.trim(), '## Summary\n\nnew');
	});
});
