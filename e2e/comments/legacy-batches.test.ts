// Comments made before traces existed share their document's one comment batch with every later comment there. The start-up backfill
// files them by id (as members) or under the batch's empty trace; editing any of them, or adding a comment to that document, must
// update that one batch and never file a second one. Runs the real server on a temp plan seeded with three documents' comments.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { waitFor } from '@agent-planner/test-support/eventually.ts';
import { freePort } from '@agent-planner/test-support/free-port.ts';
import { jsonBody } from '@agent-planner/test-support/json.ts';
import { waitForServer } from '@agent-planner/test-support/wait-for-server.ts';
import type { StatePayload } from '../../apps/server/src/types.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-legacy-batches-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const comment = (id: string, doc: string, text: string, trace?: string) => ({ type: 'comment', id, ...(trace ? { trace } : {}), doc, block: 0, quote: '', text, at: '2025-01-01T00:00:00Z' });

describe('the batch of comments made before traces existed', async () => {
	const root = mkdtempSync(path.join(tmp, 'root-'));
	const commentsPath = path.join(root, 'comments.jsonl');
	mkdirSync(path.join(root, 'docs'));
	for (const name of ['solo.md', 'traced-first.md', 'legacy-first.md']) writeFileSync(path.join(root, 'docs', name), `# ${name}\n\nA paragraph.\n`);
	const seeded = [
		// Only a traceless comment: its batch has no trace.
		comment('c_solo', 'solo.md', 'an old note'),
		// A traced comment first: the batch takes its trace and the traceless one is a member.
		comment('c_t1', 'traced-first.md', 'a newer note', 'tr_first1'),
		comment('c_l1', 'traced-first.md', 'an old note'),
		// A traceless comment first: the batch has no trace and the traced one is a member.
		comment('c_l2', 'legacy-first.md', 'an old note'),
		comment('c_t2', 'legacy-first.md', 'a newer note', 'tr_second1'),
	];
	writeFileSync(commentsPath, seeded.map((line) => JSON.stringify(line)).join('\n') + '\n');
	const port = await freePort();
	const origin = `http://127.0.0.1:${port}`;
	let child: ChildProcess | undefined;

	const batchesOf = async (doc: string) => {
		const payload = await jsonBody<StatePayload>(await fetch(`${origin}/api/state`));
		return payload.pending.filter((item) => item.kind === 'comments' && item.status === 'pending' && item.title.includes(doc));
	};
	const post = (route: string, body: object) => fetch(`${origin}${route}`, { method: 'POST', headers: { origin, 'x-dashboard': '1', 'content-type': 'application/json' }, body: JSON.stringify(body) });
	/** The one waiting batch of `doc` once its body shows `text`; fails if a second batch was filed. */
	const theOneBatchShowing = async (doc: string, text: string) => {
		const batches = await waitFor(async () => {
			const found = await batchesOf(doc);
			return found.some((item) => item.body.includes(text)) ? found : null;
		}, `the batch of ${doc} showing "${text}"`);
		assert.deepEqual(batches.map((item) => item.title), [batches[0]?.title], `one waiting batch for ${doc}`);
		return batches[0];
	};

	beforeAll(async () => {
		child = spawn(process.execPath, [path.join(dashboardDir, 'apps/server/server.ts')], {
			env: { ...process.env, DASHBOARD_PORT: String(port), DASHBOARD_NO_POLL: '1', DASHBOARD_ROOT: root, DASHBOARD_COMMENTS_PATH: commentsPath, DASHBOARD_DB_PATH: path.join(root, 'dashboard.db'), DASHBOARD_PLANS_BASE: mkdtempSync(path.join(tmp, 'base-')), DASHBOARD_HOOK_STATE_DIR: mkdtempSync(path.join(tmp, 'hooks-')), DASHBOARD_DAEMON_TICK_MS: '200' },
			stdio: 'ignore',
		});
		await waitForServer(origin);
		for (const doc of ['solo.md', 'traced-first.md', 'legacy-first.md']) await waitFor(async () => ((await batchesOf(doc)).length ? true : null), `the backfilled batch of ${doc}`);
	});
	afterAll(() => child?.kill());

	test('editing the only comment, which has no trace, updates its batch', async () => {
		assert.equal((await post('/api/comments/edit', { id: 'c_solo', text: 'an old note, edited' })).status, 200);
		await theOneBatchShowing('solo.md', 'an old note, edited');
	});

	test('a new comment on that document joins the same batch', async () => {
		assert.equal((await post('/api/comments', { doc: 'solo.md', block: 0, quote: '', text: 'a brand new note' })).status, 201);
		const batch = await theOneBatchShowing('solo.md', 'a brand new note');
		assert.match(batch?.title ?? '', /\(2 open\)/);
		assert.ok(batch?.body.includes('an old note, edited'), 'the earlier comment stays in it');
	});

	test('editing a traceless comment filed as a member of a traced batch updates that batch', async () => {
		assert.equal((await post('/api/comments/edit', { id: 'c_l1', text: 'an old member note, edited' })).status, 200);
		const batch = await theOneBatchShowing('traced-first.md', 'an old member note, edited');
		assert.match(batch?.title ?? '', /\(2 open\)/);
	});

	test('editing a traced comment filed as a member of a traceless batch updates that batch', async () => {
		assert.equal((await post('/api/comments/edit', { id: 'c_t2', text: 'a newer member note, edited' })).status, 200);
		const batch = await theOneBatchShowing('legacy-first.md', 'a newer member note, edited');
		assert.match(batch?.title ?? '', /\(2 open\)/);
	});
});
