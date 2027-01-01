// GET /api/handoff against a running server: who can be handed over and why not, the running workers, the context size and the handoff under way.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, test } from 'bun:test';
import { advanceHandoffCard, createHandoff } from '@agent-planner/core/integrations/handoff-write.ts';
import { projectDir } from '@agent-planner/core/storage/locations.ts';
import { createProject } from '@agent-planner/core/storage/projects.ts';
import type { HandoffStatusReply } from '@agent-planner/core/types/handoff-status.ts';
import { freePort } from '@agent-planner/test-support/free-port.ts';
import { jsonBody } from '@agent-planner/test-support/json.ts';
import { writeTestRegistry } from '@agent-planner/test-support/registry.ts';
import { defined } from '@agent-planner/test-support/values.ts';
import { waitForServer } from '@agent-planner/test-support/wait-for-server.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-handoff-status-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const MAIN = 'abcdef12-1111-2222-3333-444444444444';

test('GET /api/handoff: no session, a live one with its workers and size, then a handoff under way, a failed one and its Discard', async () => {
	const base = path.join(tmp, 'data');
	const hooks = path.join(tmp, 'hooks');
	const projects = path.join(tmp, 'projects');
	mkdirSync(path.join(projects, 'p1'), { recursive: true });
	mkdirSync(hooks, { recursive: true });
	createProject(base, { id: 'apd', title: 'Agent planner', session: 'sess-1', trace: 'tr_abcdefgh1' });
	createProject(base, { id: 'other', title: 'Other', session: 'sess-1', trace: 'tr_abcdefgh2' });
	writeFileSync(path.join(projectDir(base, 'apd'), 'state.json'), JSON.stringify({ tasks: [
		{ id: 'apd-a', title: 'Page', status: 'running', agent: 'handoff-page' },
		{ id: 'apd-b', title: 'Mine', status: 'running', agent: 'main', agent_kind: 'main' },
		{ id: 'apd-c', title: 'Mine too', status: 'running' },
		{ id: 'apd-d', title: 'Later', status: 'pending', agent: 'handoff-later' },
	] }));
	writeTestRegistry(hooks, { plans: {}, projects: { apd: { sessionId: MAIN, terminal: 'term_1' } }, workers: [] });
	writeFileSync(path.join(projects, 'p1', `${MAIN}.jsonl`), `${JSON.stringify({ type: 'assistant', message: { model: 'claude-opus-5-5', usage: { input_tokens: 2, cache_read_input_tokens: 850_000 } } })}\n`);

	const port = await freePort();
	const origin = `http://127.0.0.1:${port}`;
	const env = { ...process.env, DASHBOARD_PORT: String(port), DASHBOARD_NO_POLL: '1', AGENT_PLANNER_DATA: base, DASHBOARD_PLANS_BASE: base, DASHBOARD_ROOT: path.join(tmp, 'root'), DASHBOARD_DB_PATH: path.join(tmp, 't.db'), DASHBOARD_HOOK_STATE_DIR: hooks, CLAUDE_PROJECTS_DIR: projects, DASHBOARD_REPO_ROOT: tmp };
	const child = spawn(process.execPath, [path.join(dashboardDir, 'apps/server/server.ts')], { env, stdio: 'ignore' });
	try {
		await waitForServer(origin);
		const read = async (query: string) => jsonBody<HandoffStatusReply>(await fetch(`${origin}/api/handoff?${query}`));

		assert.deepEqual(await read('project=other'), { main: null, brainstorm: null });
		assert.equal((await fetch(`${origin}/api/handoff?project=nope`)).status, 400);

		const live = defined((await read('project=apd')).main, 'the main session');
		assert.equal(live.available, true, live.why);
		assert.deepEqual(live.workers, [{ ref: 'project:apd/apd-a', title: 'Page', agent: 'handoff-page' }]);
		assert.deepEqual(live.context, { tokens: 850_002, limit: 1_000_000, percent: 85, basis: 'standard' });
		assert.equal(live.live, null);

		const created = createHandoff({ base, project: 'apd', kind: 'main', oldSession: MAIN }, { actor: 'daemon', session: null });
		const id = defined(created.ok ? created.card : undefined, 'the card').id;
		const underWay = defined((await read('project=apd')).main, 'under way');
		assert.deepEqual([underWay.available, underWay.why, underWay.live], [false, 'A handoff is under way.', { id, state: { step: 'requested' } }]);

		assert.ok(advanceHandoffCard({ base, project: 'apd', id }, { type: 'fail', step: 'requested', why: 'no terminal' }, { actor: 'daemon', session: null }).ok);
		const failed = defined((await read('project=apd')).main, 'failed');
		assert.equal(failed.available, false);
		assert.match(failed.why, /Complete to run it again or Discard to drop it/);

		const discarded = await fetch(`${origin}/api/pending/move`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-dashboard': '1', origin }, body: JSON.stringify({ project: 'apd', id, to: 'discard' }) });
		assert.equal(discarded.status, 200);
		const after = defined((await read('project=apd')).main, 'after Discard');
		assert.deepEqual([after.available, after.live], [true, null]);
	} finally {
		child.kill();
	}
});
