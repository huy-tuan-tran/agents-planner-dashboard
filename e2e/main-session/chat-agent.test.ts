// GET /api/chat-agent through a real dashboard started with DASHBOARD_CHAT=off (the route reads only, so it still answers): one subagent's rows
// from its own transcript file, found by the Agent call's id (the meta file's toolUseId) or by the agent id; a nested agent; `since` after an
// append; `finished` flipping; a project page; a peer's session; and the refusals (patterns, unknown ids, symlinks, a foreign Origin or Host).
// The reader is unit tested in apps/server/test/main-session/chat-agent.test.ts, the row decoder in chat-rows.test.ts.
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { appendFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, test } from 'bun:test';
import { createPlan } from '@agent-planner/core/storage/plans.ts';
import { addPlans, createProject } from '@agent-planner/core/storage/projects.ts';
import type { PeerEntry } from '@agent-planner/core/types/sessions.ts';
import { freePort } from '@agent-planner/test-support/free-port.ts';
import { jsonBody } from '@agent-planner/test-support/json.ts';
import { writeTestRegistry } from '@agent-planner/test-support/registry.ts';
import { waitForServer } from '@agent-planner/test-support/wait-for-server.ts';
import type { ChatAgentReply } from '../../apps/server/src/types.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-chat-agent-'));
let server: ChildProcess | undefined;
afterAll(() => {
	server?.kill();
	rmSync(tmp, { recursive: true, force: true });
});

const PLAN_SESSION = '66666666-aaaa-bbbb-cccc-000000000006';
const PROJECT_SESSION = '77777777-aaaa-bbbb-cccc-000000000007';
const PEER_SESSION = '88888888-aaaa-bbbb-cccc-000000000008';
const LINK_SESSION = '99999999-aaaa-bbbb-cccc-000000000009';
const AGENT = 'a0123456789abcdef';
const NESTED = 'afedcba9876543210';
const FORK = 'a1111111111111111';
const base = path.join(tmp, 'data');
const projects = path.join(base, 'transcripts', 'p1');
let origin = '';
let port = 0;

const line = (fields: Record<string, unknown>) => `${JSON.stringify(fields)}\n`;
const at = '2026-01-01T00:00:00.000Z';
const agentText = (uuid: string, text: string) => line({ type: 'assistant', uuid, isSidechain: true, timestamp: at, message: { role: 'assistant', content: [{ type: 'text', text }] } });
const agentPrompt = (uuid: string, text: string) => line({ type: 'user', uuid, isSidechain: true, timestamp: at, message: { role: 'user', content: text } });
const agentCall = (uuid: string, toolId: string) => line({ type: 'assistant', uuid, isSidechain: true, timestamp: at, message: { role: 'assistant', content: [{ type: 'tool_use', id: toolId, name: 'Agent', input: { description: 'go deeper' } }] } });
const agentResult = (uuid: string, toolId: string, agentId: string) => line({ type: 'user', uuid, isSidechain: true, timestamp: at, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolId, content: 'ok' }] }, toolUseResult: { agentId } });
const sessionCall = (uuid: string, toolId: string) => line({ type: 'assistant', uuid, timestamp: at, message: { role: 'assistant', content: [{ type: 'tool_use', id: toolId, name: 'Agent', input: { description: 'explore' } }] } });

/** A session's transcript with one Agent call, and a subagents folder with the agent, a nested agent and a fork. */
function writeSession(dir: string, sessionId: string, toolId: string): string {
	mkdirSync(dir, { recursive: true });
	writeFileSync(path.join(dir, `${sessionId}.jsonl`), sessionCall('c1', toolId));
	const agents = path.join(dir, sessionId, 'subagents');
	mkdirSync(agents, { recursive: true });
	return agents;
}

function writeAgent(agents: string, agentId: string, meta: Record<string, unknown>, ...records: string[]): void {
	writeFileSync(path.join(agents, `agent-${agentId}.jsonl`), records.join(''));
	writeFileSync(path.join(agents, `agent-${agentId}.meta.json`), JSON.stringify(meta));
}

const apiRequest = line({ type: 'api-request', requestId: 'req_1', body: 'not a message' });
let planAgents = '';

function peerEntry(): PeerEntry {
	return { key: 'b'.repeat(32), owner: { kind: 'plan', id: 'alpha' }, role: 'task-peer', plan: 'alpha', taskPlan: 'alpha', tasks: ['1'], dispatchIds: [], worktree: 'current', mode: 'terminal', openedBy: PLAN_SESSION, openedAt: new Date().toISOString(), trace: 'tr_abcdefgh1', state: 'opened', sessionIds: [PEER_SESSION], transcriptPaths: [] };
}

beforeAll(async () => {
	createPlan(base, { id: 'alpha', title: 'Alpha' });
	createPlan(base, { id: 'linky', title: 'Linky' });
	createPlan(base, { id: 'quiet', title: 'Quiet' });
	createProject(base, { id: 'apd', title: 'Agent planner', session: 's', trace: 'tr_abcdefgh1' });
	addPlans(base, 'apd', ['alpha'], { session: 's', trace: 'tr_abcdefgh1' });
	planAgents = writeSession(projects, PLAN_SESSION, 'toolu_plan');
	writeAgent(planAgents, AGENT, { agentType: 'Explore', description: 'look around', model: 'm1', finished: false, toolUseId: 'toolu_plan' }, agentPrompt('u1', 'find the thing'), apiRequest, agentText('a1', 'first finding'), agentCall('a2', 'toolu_nested'), agentResult('r2', 'toolu_nested', NESTED));
	writeAgent(planAgents, NESTED, { agentType: 'general-purpose', description: 'go deeper', finished: true, toolUseId: 'toolu_nested' }, agentPrompt('n1', 'dig'), agentText('n2', 'dug'));
	writeAgent(planAgents, FORK, { agentType: 'fork', finished: true }, agentPrompt('f1', 'forked prompt'), agentText('f2', 'forked answer'));

	const projectAgents = writeSession(projects, PROJECT_SESSION, 'toolu_proj');
	writeAgent(projectAgents, AGENT, { agentType: 'Plan', finished: true, toolUseId: 'toolu_proj' }, agentText('p1', 'project agent'));
	const peerAgents = writeSession(projects, PEER_SESSION, 'toolu_peer');
	writeAgent(peerAgents, AGENT, { agentType: 'Explore', finished: true, toolUseId: 'toolu_peer' }, agentText('q1', 'peer agent'));

	// Symlinks: an agent file that points outside, and a whole subagents folder that does.
	const linkAgents = writeSession(projects, LINK_SESSION, 'toolu_link');
	writeFileSync(path.join(tmp, 'outside.jsonl'), agentText('x1', 'outside'));
	symlinkSync(path.join(tmp, 'outside.jsonl'), path.join(linkAgents, `agent-${AGENT}.jsonl`));
	writeFileSync(path.join(linkAgents, `agent-${AGENT}.meta.json`), JSON.stringify({ toolUseId: 'toolu_link' }));
	const linkedFolderSession = '12121212-aaaa-bbbb-cccc-000000000012';
	mkdirSync(path.join(projects, linkedFolderSession), { recursive: true });
	writeFileSync(path.join(projects, `${linkedFolderSession}.jsonl`), sessionCall('c1', 'toolu_folder'));
	const outsideAgents = path.join(tmp, 'outside-agents');
	mkdirSync(outsideAgents);
	writeAgent(outsideAgents, AGENT, { toolUseId: 'toolu_folder' }, agentText('y1', 'outside folder'));
	symlinkSync(outsideAgents, path.join(projects, linkedFolderSession, 'subagents'));
	createPlan(base, { id: 'folder', title: 'Folder' });

	const state = path.join(base, '.runtime');
	writeTestRegistry(state, { plans: { alpha: { sessionId: PLAN_SESSION, terminal: null, peers: { [peerEntry().key]: peerEntry() } }, linky: { sessionId: LINK_SESSION, terminal: null }, folder: { sessionId: linkedFolderSession, terminal: null } }, projects: { apd: { sessionId: PROJECT_SESSION, terminal: null } }, workers: [] });
	port = await freePort();
	server = spawn(process.execPath, [path.join(dashboardDir, 'apps', 'server', 'server.ts')], {
		env: { ...process.env, DASHBOARD_PORT: String(port), DASHBOARD_NO_POLL: '1', DASHBOARD_CHAT: 'off', DASHBOARD_PLANS_BASE: base, DASHBOARD_HOOK_STATE_DIR: state, CLAUDE_PROJECTS_DIR: path.join(base, 'transcripts'), CLAUDE_CONFIG_DIR: path.join(base, 'claude'), AGENT_PLANNER_PROJECT: base },
		stdio: 'ignore',
	});
	origin = `http://127.0.0.1:${port}`;
	await waitForServer(origin);
}, 30_000);

const get = (query: string, init?: RequestInit) => fetch(`${origin}/api/chat-agent?${query}`, init);
const read = async (query: string) => jsonBody<ChatAgentReply>(await get(query));
const shape = (reply: ChatAgentReply) => reply.rows.map((row) => (row.kind === 'text' ? `${row.role}:${row.text}` : row.kind === 'tool' ? `tool:${row.name}:${row.agentId ?? ''}` : row.kind));

describe('GET /api/chat-agent', () => {
	test('found by the Agent call id: the meta, and the subagent rows (no api-request record), a nested agent with its id', async () => {
		const reply = await read('plan=alpha&tool=toolu_plan');
		assert.equal(reply.agentId, AGENT);
		assert.deepEqual(reply.meta, { agentType: 'Explore', description: 'look around', model: 'm1', finished: false });
		assert.deepEqual(shape(reply), ['user:find the thing', 'assistant:first finding', `tool:Agent:${NESTED}`]);
		assert.equal(reply.reset, true);
		assert.equal(reply.cut, false);
	});

	test('a nested agent opens onward by its own call id, a fork by its agent id', async () => {
		const nested = await read('plan=alpha&tool=toolu_nested');
		assert.deepEqual([nested.agentId, nested.meta.finished, shape(nested)], [NESTED, true, ['user:dig', 'assistant:dug']]);
		const fork = await read(`plan=alpha&tool=toolu_fork&agent=${FORK}`);
		assert.deepEqual([fork.agentId, shape(fork)], [FORK, ['user:forked prompt', 'assistant:forked answer']]);
	});

	test('since after an append returns only the new rows, and finished flips with the meta file', async () => {
		const first = await read('plan=alpha&tool=toolu_plan');
		const since = Math.max(...first.rows.map((row) => row.rev));
		appendFileSync(path.join(planAgents, `agent-${AGENT}.jsonl`), agentText('a3', 'a later finding'));
		writeFileSync(path.join(planAgents, `agent-${AGENT}.meta.json`), JSON.stringify({ agentType: 'Explore', description: 'look around', model: 'm1', finished: true, toolUseId: 'toolu_plan' }));
		const next = await read(`plan=alpha&tool=toolu_plan&since=${since}&epoch=${encodeURIComponent(first.epoch)}`);
		assert.equal(next.reset, false);
		assert.deepEqual(shape(next), ['assistant:a later finding']);
		assert.equal(next.meta.finished, true);
		const unchanged = await read(`plan=alpha&tool=toolu_plan&since=${Math.max(...next.rows.map((row) => row.rev))}&epoch=${encodeURIComponent(first.epoch)}`);
		assert.deepEqual(unchanged.rows, []);
		const another = await read('plan=alpha&tool=toolu_plan&since=0&epoch=other');
		assert.equal(another.reset, true, 'an epoch the server does not know replaces the page copy');
	});

	test('a long running agent past the row cap sends only its new rows after an append', async () => {
		const long = 'a2222222222222222';
		writeAgent(planAgents, long, { agentType: 'fork', finished: false }, ...Array.from({ length: 1100 }, (_, index) => agentText(`long-${index}`, `row ${index}`)));
		const first = await read(`plan=alpha&tool=toolu_long&agent=${long}`);
		assert.equal(first.rows.length, 1000, 'the log keeps its newest 1000 rows');
		const since = Math.max(...first.rows.map((row) => row.rev));
		appendFileSync(path.join(planAgents, `agent-${long}.jsonl`), agentText('long-new', 'one more'));
		const next = await read(`plan=alpha&tool=toolu_long&agent=${long}&since=${since}&epoch=${encodeURIComponent(first.epoch)}`);
		assert.deepEqual(shape(next), ['assistant:one more']);
	});

	test('a truncated or replaced agent file starts a new epoch, so the page resets', async () => {
		const fork = 'a3333333333333333';
		writeAgent(planAgents, fork, { agentType: 'fork', finished: false }, agentText('t1', 'first long text of the file'), agentText('t2', 'second'));
		const first = await read(`plan=alpha&tool=toolu_trunc&agent=${fork}`);
		const same = await read(`plan=alpha&tool=toolu_trunc&agent=${fork}&since=0&epoch=${encodeURIComponent(first.epoch)}`);
		assert.equal(same.epoch, first.epoch);
		writeFileSync(path.join(planAgents, `agent-${fork}.jsonl`), agentText('t3', 'new'));
		const shrunk = await read(`plan=alpha&tool=toolu_trunc&agent=${fork}&since=0&epoch=${encodeURIComponent(first.epoch)}`);
		assert.notEqual(shrunk.epoch, first.epoch);
		assert.deepEqual([shrunk.reset, shrunk.rows.map((row) => row.id)], [true, ['t3']]);
		// A replacement of the same size is a new inode.
		writeFileSync(path.join(planAgents, `agent-${fork}.next`), agentText('t4', 'new'));
		renameSync(path.join(planAgents, `agent-${fork}.next`), path.join(planAgents, `agent-${fork}.jsonl`));
		const replaced = await read(`plan=alpha&tool=toolu_trunc&agent=${fork}&since=0&epoch=${encodeURIComponent(shrunk.epoch)}`);
		assert.notEqual(replaced.epoch, shrunk.epoch);
		assert.deepEqual(replaced.rows.map((row) => row.id), ['t4']);
	});

	test('a project page reads the project main session; a peer form reads the peer session of a page that shows it', async () => {
		assert.deepEqual(shape(await read('project=apd&tool=toolu_proj')), ['assistant:project agent']);
		assert.deepEqual(shape(await read(`plan=alpha&tool=toolu_peer&session=${PEER_SESSION}`)), ['assistant:peer agent']);
		assert.equal((await get(`plan=quiet&tool=toolu_peer&session=${PEER_SESSION}`)).status, 404, 'a page that does not show that peer');
		assert.equal((await get(`plan=alpha&tool=toolu_plan&session=${PEER_SESSION}`)).status, 404, 'the plan tool id is not in the peer session');
	});

	test('400 for a pattern a request may not carry, 404 for an unknown page, session, tool or agent', async () => {
		assert.equal((await get('plan=alpha')).status, 400, 'tool is required');
		assert.equal((await get('plan=alpha&tool=../etc/passwd')).status, 400);
		assert.equal((await get(`plan=alpha&tool=${'a'.repeat(129)}`)).status, 400);
		assert.equal((await get('plan=alpha&tool=toolu_plan&agent=agent-x')).status, 400);
		assert.equal((await get('plan=alpha&tool=toolu_plan&agent=../a0123456789abcdef')).status, 400);
		assert.equal((await get('plan=alpha&tool=toolu_plan&session=not-a-session')).status, 400);
		assert.equal((await get('plan=ghost&tool=toolu_plan')).status, 404);
		assert.equal((await get('project=ghost&tool=toolu_plan')).status, 404);
		assert.equal((await get('plan=quiet&tool=toolu_plan')).status, 404, 'a page with no session');
		assert.equal((await get('plan=alpha&tool=toolu_unknown')).status, 404);
		assert.equal((await get('plan=alpha&tool=toolu_unknown&agent=affffffffffffffff')).status, 404);
	});

	test('a symlinked agent file or a symlinked subagents folder is not followed', async () => {
		assert.equal((await get('plan=linky&tool=toolu_link')).status, 404);
		assert.equal((await get(`plan=linky&tool=toolu_link&agent=${AGENT}`)).status, 404);
		assert.equal((await get('plan=folder&tool=toolu_folder')).status, 404);
	});

	test('refusals: a foreign Origin, a foreign Host, and a write', async () => {
		assert.equal((await get('plan=alpha&tool=toolu_plan', { headers: { origin: 'http://evil.example' } })).status, 403);
		const status = await new Promise((resolve, reject) => {
			const req = request({ host: '127.0.0.1', port, path: '/api/chat-agent?plan=alpha&tool=toolu_plan', headers: { host: 'evil.example' } }, (res) => {
				res.resume();
				resolve(res.statusCode);
			});
			req.on('error', reject);
			req.end();
		});
		assert.equal(status, 400);
		assert.equal((await fetch(`${origin}/api/chat-agent?plan=alpha&tool=toolu_plan`, { method: 'POST', headers: { origin, 'x-dashboard': '1', 'content-type': 'application/json' }, body: '{}' })).status, 405);
	});
});
