// Parallel project sessions on the one machine server (plan j-one-port, j-15): two dashboards (apd and terrarium), each with its project's main
// session registered at once in a terminal of its own (the fake Orca). From each dashboard's /d/<name>/ page, the pick-up button and the chat
// reach that dashboard's own main session only; the other session's transcript never gets a line.
import assert from 'node:assert/strict';
import { type ChildProcess, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, test } from 'bun:test';
import { addDashboard } from '@agent-planner/core/storage/dashboard-list.ts';
import { buildItem } from '@agent-planner/core/storage/pending-core.ts';
import { projectDir } from '@agent-planner/core/storage/locations.ts';
import { createProject } from '@agent-planner/core/storage/projects.ts';
import { freePort } from '@agent-planner/test-support/free-port.ts';
import { jsonBody } from '@agent-planner/test-support/json.ts';
import { writeTestRegistry } from '@agent-planner/test-support/registry.ts';
import { waitForServer } from '@agent-planner/test-support/wait-for-server.ts';
import { waitFor } from '@agent-planner/test-support/eventually.ts';
import { defined } from '@agent-planner/test-support/values.ts';

const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(path.join(os.tmpdir(), 'parallel-projects-'));
const transcripts = path.join(tmp, 'claude-projects');
const list = path.join(tmp, 'list', 'dashboards.json');
let server: ChildProcess | undefined;
let origin = '';
afterAll(() => {
	server?.kill();
	rmSync(tmp, { recursive: true, force: true });
});

const DASHBOARDS = {
	apd: { project: 'apd', session: '77777777-aaaa-bbbb-cccc-000000000001', handle: 'term_77777777-0000-4000-8000-000000000001' },
	terrarium: { project: 'terra', session: '77777777-aaaa-bbbb-cccc-000000000002', handle: 'term_77777777-0000-4000-8000-000000000002' },
} as const;
type Name = keyof typeof DASHBOARDS;
const transcriptOf = (name: Name) => path.join(transcripts, 'p1', `${DASHBOARDS[name].session}.jsonl`);
/** The user lines typed into a dashboard's main session so far. */
const typedInto = (name: Name): string[] => readFileSync(transcriptOf(name), 'utf8').split('\n').filter((line) => line.includes('"user"'));

beforeAll(async () => {
	mkdirSync(path.join(transcripts, 'p1'), { recursive: true });
	for (const [name, one] of Object.entries(DASHBOARDS) as [Name, (typeof DASHBOARDS)[Name]][]) {
		const root = path.join(tmp, name);
		const data = path.join(root, '.agents', 'dashboard');
		mkdirSync(path.join(data, 'plans'), { recursive: true });
		createProject(data, { id: one.project, title: `${name} project`, session: 'sess-1', trace: 'tr_abcdefgh1' });
		const pickup = path.join(projectDir(data, one.project), 'pickup');
		mkdirSync(pickup, { recursive: true });
		writeFileSync(path.join(pickup, `20261201-question-${name}.md`), buildItem({ kind: 'question', title: `A ${name} question`, body: 'body', trace: 'tr_abcdefgh1' }));
		writeTestRegistry(path.join(data, '.runtime'), { plans: {}, projects: { [one.project]: { sessionId: one.session, terminal: one.handle } }, workers: [] });
		writeFileSync(transcriptOf(name), '{}\n');
		addDashboard({ projectDir: root, port: 4173, name }, { ...process.env, AGENT_PLANNER_REGISTRY: list });
	}
	const terminals = Object.values(DASHBOARDS).map((one, index) => ({ handle: one.handle, tabId: `aaaaaaaa-0000-0000-0000-00000000000${index}`, leafId: `bbbbbbbb-0000-0000-0000-00000000000${index}`, writable: true, preview: '' }));
	const perHandle = Object.fromEntries((Object.keys(DASHBOARDS) as Name[]).map((name) => [DASHBOARDS[name].handle, transcriptOf(name)]));
	const port = await freePort();
	origin = `http://127.0.0.1:${port}`;
	server = spawn(process.execPath, [path.join(repo, 'apps', 'server', 'server.ts'), '--machine'], {
		env: { ...process.env, AGENT_PLANNER_REGISTRY: list, DASHBOARD_PORT: String(port), DASHBOARD_NO_POLL: '1', CLAUDE_PROJECTS_DIR: transcripts, DASHBOARD_ORCA_BIN: path.join(repo, 'packages', 'test-support', 'fake-orca.ts'), DASHBOARD_CONFIRM_MS: '600', FAKE_LOG: path.join(tmp, 'orca.log'), FAKE_TERMINALS: JSON.stringify(terminals), FAKE_TRANSCRIPTS: JSON.stringify(perHandle) },
		stdio: 'ignore',
	});
	await waitForServer(origin, { path: '/d/apd/api/project?id=apd', ready: (response) => response.ok });
	await waitFor(async () => (await jsonBody<{ pending: { status: string }[] }>(await fetch(`${origin}/d/terrarium/api/project?id=terra`))).pending.some((item) => item.status === 'pickup'), "terrarium's item in pickup");
	await waitFor(async () => (await jsonBody<{ pending: { status: string }[] }>(await fetch(`${origin}/d/apd/api/project?id=apd`))).pending.some((item) => item.status === 'pickup'), "apd's item in pickup");
});

const post = (pathname: string, body: unknown) => fetch(`${origin}${pathname}`, { method: 'POST', headers: { origin, 'x-dashboard': '1', 'content-type': 'application/json' }, body: JSON.stringify(body) });

describe("each dashboard's page reaches its own project's main session", () => {
	test("the pick-up button on /d/apd/ types into apd's main session only", async () => {
		const sent = await post('/d/apd/api/pickup/nudge', { project: 'apd' });
		assert.equal(sent.status, 200, await sent.clone().text());
		assert.equal(typedInto('apd').length, 1);
		assert.match(defined(typedInto('apd')[0], 'the nudge line'), /waiting in Ready for pickup \(project apd\)/);
		assert.deepEqual(typedInto('terrarium'), [], "terrarium's session got nothing");
	});

	test("the chat on /d/terrarium/ types into terrarium's main session only, while apd's is registered at the same time", async () => {
		const sent = await post('/d/terrarium/api/chat/send', { project: 'terra', text: 'Hello terrarium' });
		assert.equal(sent.status, 200, await sent.clone().text());
		assert.ok(typedInto('terrarium').some((line) => line.includes('Hello terrarium')));
		assert.ok(!typedInto('apd').some((line) => line.includes('Hello terrarium')), "apd's session never sees terrarium's chat");
		assert.equal((await post('/d/apd/api/chat/send', { project: 'terra', text: 'wrong dashboard' })).status, 400, "terrarium's project is not one of apd's: unknown there");
		for (const name of ['apd', 'terrarium'] as const) assert.ok(!typedInto(name).some((line) => line.includes('wrong dashboard')), `nothing reached ${name}`);
	});
});

