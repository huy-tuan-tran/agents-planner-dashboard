// GET /api/archive (the Archived list a page at a time, with search and one card by id), the archived count in the payload, the server start's migration of a
// flat done/ folder, and POST /api/data/prune (the user's click: preview, then confirm). The POST guard itself is tested once (e2e/core/hardening.test.ts).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { appendArchiveEntry } from '@agent-planner/core/storage/archive-index.ts';
import { createPendingStore } from '@agent-planner/core/storage/pending-store.ts';
import { createPlan } from '@agent-planner/core/storage/plans.ts';
import { createProject } from '@agent-planner/core/storage/projects.ts';
import { freePort } from '@agent-planner/test-support/free-port.ts';
import { jsonBody } from '@agent-planner/test-support/json.ts';
import type { ErrorReply } from '@agent-planner/test-support/payloads.ts';
import { waitFor } from '@agent-planner/test-support/eventually.ts';
import { defined } from '@agent-planner/test-support/values.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-archive-routes-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

test('the archive pages, searches and finds one card; the payload carries only a count; a flat card is migrated at start; prune previews then confirms', async () => {
	const base = mkdtempSync(path.join(tmp, 'base-'));
	const alpha = createPlan(base, { id: 'alpha', title: 'Alpha' });
	createProject(base, { id: 'apd', title: 'Apd', session: 's', trace: 'tr_archroute01' });
	const store = createPendingStore({ root: alpha, useDb: false });
	const ids: string[] = [];
	for (let n = 1; n <= 7; n += 1) {
		const id = store.addItem({ kind: 'question', title: n % 3 === 0 ? `Pricing ${n}` : `Plain ${n}`, body: 'b' });
		store.moveToPickup(id);
		store.markDone(id);
		ids.push(id);
	}
	// A card the old code left in the flat place: the server's start moves it into a month folder.
	const flat = '20261101-question-flat-from-before';
	writeFileSync(path.join(alpha, 'done', `${flat}.md`), '---\nkind: question\ntitle: From before\n---\nold body\n');
	// An old project card with a picture, for the prune.
	const project = path.join(base, 'projects', 'apd');
	mkdirSync(path.join(project, 'done', '2026-01'), { recursive: true });
	writeFileSync(path.join(project, 'done', '2026-01', 'old-project-card.md'), '---\nkind: question\ntitle: Old\n---\nb\n');
	mkdirSync(path.join(project, 'attachments', 'old-project-card'), { recursive: true });
	writeFileSync(path.join(project, 'attachments', 'old-project-card', 'p.png'), 'png');
	appendArchiveEntry(path.join(project, 'done'), { id: 'old-project-card', title: 'Old', kind: 'question', archivedAt: '2026-01-05T00:00:00.000Z', trace: '', task: '', outcome: 'resolved', scope: 'apd', month: '2026-01' });
	store.close();

	const port = await freePort();
	const origin = `http://127.0.0.1:${port}`;
	const env = { ...process.env, DASHBOARD_PORT: String(port), DASHBOARD_NO_POLL: '1', AGENT_PLANNER_DATA: base, DASHBOARD_PLANS_BASE: base, DASHBOARD_ROOT: path.join(base, 'root'), DASHBOARD_DB_PATH: path.join(base, 't.db'), DASHBOARD_COMMENTS_PATH: path.join(base, 'c.jsonl'), DASHBOARD_HOOK_STATE_DIR: path.join(base, 'hooks'), DASHBOARD_REPO_ROOT: tmp };
	const child = spawn(process.execPath, [path.join(dashboardDir, 'apps/server/server.ts')], { env, stdio: 'ignore' });
	try {
		const state = await waitFor(async () => {
			try {
				const res = await fetch(`${origin}/api/state?plan=alpha`);
				return res.ok ? await jsonBody<{ pending: unknown[]; archived: number }>(res) : null;
			} catch {
				return null;
			}
		}, 'the server');
		assert.deepEqual(state.pending, [], 'no archived card is in the refresh payload');
		assert.equal(state.archived, 8, 'only their count (7 and the migrated flat one)');
		assert.ok(existsSync(path.join(alpha, 'done', '2026-12', `${flat}.md`)) || existsSync(path.join(alpha, 'done', new Date().toISOString().slice(0, 7), `${flat}.md`)), 'the flat card moved into a month folder');
		assert.ok(!existsSync(path.join(alpha, 'done', `${flat}.md`)));

		const page = await jsonBody<{ total: number; items: { id: string; title: string }[] }>(await fetch(`${origin}/api/archive?plan=alpha&limit=3`));
		assert.deepEqual([page.total, page.items.length], [8, 3]);
		const next = await jsonBody<typeof page>(await fetch(`${origin}/api/archive?plan=alpha&limit=3&offset=3`));
		assert.equal(new Set([...page.items, ...next.items].map((item) => item.id)).size, 6);
		const whole = await jsonBody<typeof page>(await fetch(`${origin}/api/archive?plan=alpha&limit=500`));
		assert.deepEqual([whole.total, whole.items.length], [8, 8], 'the page asks for the whole archive in chunks of up to 500: no 50-card or 200-card cap');
		const beyond = await jsonBody<typeof page>(await fetch(`${origin}/api/archive?plan=alpha&limit=500&offset=2500`));
		assert.deepEqual([beyond.total, beyond.items.length], [8, 0], 'an offset past the old reach of 2000 is a valid, empty page');
		const found = await jsonBody<typeof page>(await fetch(`${origin}/api/archive?plan=alpha&q=pricing`));
		assert.deepEqual(found.items.map((item) => item.title).sort(), ['Pricing 3', 'Pricing 6']);
		const one = await jsonBody<{ item: { id: string; status: string } }>(await fetch(`${origin}/api/archive?plan=alpha&id=${flat}`));
		assert.deepEqual([one.item.id, one.item.status], [flat, 'done']);
		assert.equal((await fetch(`${origin}/api/archive?plan=alpha&id=${defined(ids[0], 'an id')}x-missing`)).status, 404);
		assert.equal((await fetch(`${origin}/api/archive?plan=alpha&id=../../etc/passwd`)).status, 400);
		assert.equal((await fetch(`${origin}/api/archive?plan=nope`)).status, 404);

		const headers = { origin, 'x-dashboard': '1', 'content-type': 'application/json' };
		const post = (body: unknown) => fetch(`${origin}/api/data/prune`, { method: 'POST', headers, body: JSON.stringify(body) });
		assert.equal((await post({ project: 'nope-project', months: 3 })).status, 404);
		assert.equal((await post({ project: 'apd', months: 0 })).status, 400);
		const preview = await jsonBody<{ dryRun: boolean; token: string; total: { cards: number; attachments: number } }>(await post({ project: 'apd', months: 3 }));
		assert.deepEqual([preview.dryRun, preview.total.cards, preview.total.attachments], [true, 1, 1]);
		assert.ok(existsSync(path.join(project, 'attachments', 'old-project-card')), 'a preview removes nothing');
		const unconfirmed = await post({ project: 'apd', months: 3, dryRun: false });
		const refusal = await jsonBody<ErrorReply>(unconfirmed);
		assert.equal(unconfirmed.status, 400, String(refusal.error));
		assert.ok(existsSync(path.join(project, 'attachments', 'old-project-card')), 'a real prune needs confirm: true');
		assert.equal((await post({ project: 'apd', months: 3, dryRun: false, confirm: true })).status, 400, 'no token');
		assert.equal((await post({ project: 'apd', months: 6, dryRun: false, confirm: true, token: preview.token })).status, 400, 'a token of another prune is refused (and spent)');
		assert.equal((await post({ project: 'apd', months: 3, dryRun: false, confirm: true, token: preview.token })).status, 400, 'a spent token is refused');
		assert.ok(existsSync(path.join(project, 'attachments', 'old-project-card')), 'nothing was removed without a good token');
		const again = await jsonBody<{ token: string }>(await post({ project: 'apd', months: 3 }));
		assert.equal((await post({ project: 'apd', months: 3, dryRun: false, confirm: true, token: again.token })).status, 200);
		assert.ok(!existsSync(path.join(project, 'attachments', 'old-project-card')) && !existsSync(path.join(project, 'done', '2026-01', 'old-project-card.md')));
	} finally {
		child.kill();
	}
});
