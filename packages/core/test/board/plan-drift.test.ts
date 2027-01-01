import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { agentsOfSession, findDrift, findProjectDrift, lastRealActivity } from '@agent-planner/core/domain/plan-drift.ts';
import type { DriftFinding, ManifestTask, ManifestTaskStatus, Subagent, SubplanSummary } from '@agent-planner/core/types/plans.ts';
import { defined } from '@agent-planner/test-support/values.ts';

const NOW = Date.parse('2026-10-14T10:00:00Z');
const minutesAgo = (minutes: number) => NOW - minutes * 60000;
const task = (id: string, status: ManifestTaskStatus, extra: Partial<ManifestTask> = {}): ManifestTask => ({ id, status, updatedAt: new Date(minutesAgo(1)).toISOString(), ...extra });
const agent = (id: string, description: string, minutes: number): Subagent => ({ id, name: '', description, lastActivityAt: minutesAgo(minutes) });
const drift = (input: Parameters<typeof findDrift>[0]) => findDrift({ now: NOW, cmd: 'plan.ts', ...input });
const before = new Date(minutesAgo(30)).toISOString(); // a board update older than the agents' work
const kinds = (findings: DriftFinding[]) => findings.map((finding) => `${finding.kind}:${finding.task}`);

describe('findDrift', () => {
	test('a subagent is working on a task that is not running (matched by the first word of its description)', () => {
		const findings = drift({ tasks: [task('7-3', 'pending', { updatedAt: before })], agents: [agent('a1', '7-3 icon parity', 1)] });
		assert.deepEqual(kinds(findings), ['active-not-running:7-3']);
		assert.equal(defined(findings[0], 'a finding').fix, "plan.ts start 7-3 --agent a1   # work in progress; when the work is evidently done: plan.ts finish 7-3 '<evidence>'");
	});

	test('a task names its subagent with the agent field, whatever the description says', () => {
		const findings = drift({ tasks: [task('7-3', 'ready', { agent: 'a1', updatedAt: before })], agents: [agent('a1', 'icons', 2)] });
		assert.deepEqual(kinds(findings), ['active-not-running:7-3']);
	});

	test('a running task with an active subagent is fine; a long-quiet subagent is not an active one', () => {
		assert.deepEqual(drift({ tasks: [task('7-3', 'running')], agents: [agent('a1', '7-3 icons', 1)] }), []);
		assert.deepEqual(drift({ tasks: [task('7-3', 'pending', { updatedAt: before })], agents: [agent('a1', '7-3 icons', 30)] }), []);
	});

	test('a finished agent is not "working": a task finished after its last work is not drift, however recent that work was', () => {
		// the agent's last message was 2 min ago and the main session finished the task 1 min ago
		assert.deepEqual(drift({ tasks: [task('5-23', 'done')], agents: [agent('a1', '5-23 move sandbox top-level', 2)] }), []);
		assert.deepEqual(drift({ tasks: [task('5-23', 'pending')], agents: [agent('a1', '5-23 move sandbox', 2)] }), [], 'the same for any status the board set after the work');
	});

	test('an agent that works AFTER the board says the task is done is drift', () => {
		const findings = drift({ tasks: [task('5-23', 'done', { updatedAt: before })], agents: [agent('a1', '5-23 move sandbox top-level', 1)] });
		assert.deepEqual(kinds(findings), ['active-not-running:5-23']);
	});

	test('a running task whose subagent went quiet after the last board update is flagged with finish as the fix', () => {
		const findings = drift({ tasks: [task('7-3', 'running', { agent: 'a1', updatedAt: new Date(minutesAgo(60)).toISOString() })], agents: [agent('a1', '7-3 icons', 20)] });
		assert.deepEqual(kinds(findings), ['agent-quiet:7-3']);
		assert.match(defined(findings[0], 'a finding').fix, /plan\.ts finish 7-3/);
	});

	test('a subagent that stopped before the last board update is not news (the board already knows)', () => {
		assert.deepEqual(drift({ tasks: [task('7-3', 'running')], agents: [agent('a1', '7-3 icons', 20)] }), []);
	});

	test('a running task with no subagent and no update for a long time is stale; a recent update is not', () => {
		const old = new Date(minutesAgo(90)).toISOString();
		assert.deepEqual(kinds(drift({ tasks: [task('9-1', 'running', { updatedAt: old })] })), ['stale-running:9-1']);
		assert.deepEqual(drift({ tasks: [task('9-1', 'running')] }), []);
		assert.deepEqual(drift({ tasks: [task('9-1', 'running', { updatedAt: old })], staleMinutes: 120 }), []);
	});

	test('only an agent the task names (--agent) can be reported quiet, not one linked by its description', () => {
		const stale = new Date(minutesAgo(60)).toISOString();
		assert.deepEqual(drift({ tasks: [task('7-3', 'running', { updatedAt: stale })], agents: [agent('a1', '7-3 icons', 20)] }), []);
	});

	test('a task the user owns is skipped by every rule', () => {
		const old = new Date(minutesAgo(120)).toISOString();
		const mine = task('5-10', 'running', { owner: 'user', agent: 'a1', updatedAt: old });
		assert.deepEqual(drift({ tasks: [mine], agents: [agent('a1', '5-10 smoke', 30)] }), []);
		assert.deepEqual(drift({ tasks: [{ ...mine, status: 'pending' }], agents: [agent('a1', '5-10 smoke', 1)] }), []);
		assert.deepEqual(drift({ tasks: [{ ...mine, status: 'waiting-user' }] }), []);
	});

	test('a task with a review item, or one set to waiting-user by hand, is never drift: review items do not touch the board', () => {
		assert.deepEqual(drift({ tasks: [task('5-22', 'running')] }), []);
		assert.deepEqual(drift({ tasks: [task('5-1', 'waiting-user')] }), []);
	});
});

describe('agentsOfSession', () => {
	const root = mkdtempSync(path.join(tmpdir(), 'drift-agents-'));
	afterAll(() => rmSync(root, { recursive: true, force: true }));

	test('reads description and last activity of <session>/subagents/agent-<id>', () => {
		const transcript = path.join(root, 'sess-1.jsonl');
		const dir = path.join(root, 'sess-1', 'subagents');
		mkdirSync(dir, { recursive: true });
		writeFileSync(path.join(dir, 'agent-abc.jsonl'), '{}\n');
		writeFileSync(path.join(dir, 'agent-abc.meta.json'), JSON.stringify({ description: '7-3 icon parity', name: 'icons' }));
		writeFileSync(path.join(dir, 'agent-nometa.jsonl'), '{}\n');
		utimesSync(path.join(dir, 'agent-abc.jsonl'), new Date(NOW), new Date(NOW));
		const agents = agentsOfSession(transcript);
		assert.deepEqual(agents.map((entry) => entry.id).sort(), ['abc', 'nometa']);
		const abc = defined(agents.find((entry) => entry.id === 'abc'), 'agent abc');
		assert.deepEqual([abc.description, abc.name, abc.lastActivityAt], ['7-3 icon parity', 'icons', NOW]);
	});

	test("a subagent's activity is its last message, not its file time: attachments appended after it finished do not count", () => {
		const dir = path.join(root, 'sess-2', 'subagents');
		mkdirSync(dir, { recursive: true });
		const finishedAt = '2026-10-14T09:00:00.000Z';
		const rows = [
			{ type: 'user', timestamp: '2026-10-14T08:50:00.000Z', message: { role: 'user', content: 'go' } },
			{ type: 'assistant', timestamp: finishedAt, message: { role: 'assistant', content: [{ type: 'tool_use' }] } },
			{ type: 'user', timestamp: '2026-10-14T09:00:00.100Z', message: { role: 'user', content: [{ type: 'tool_result' }] } },
			{ type: 'attachment', timestamp: '2026-10-14T09:30:00.000Z', attachment: { type: 'hook_success' } },
			{ type: 'api-request-blob', timestamp: '2026-10-14T09:31:00.000Z' },
		];
		writeFileSync(path.join(dir, 'agent-fin.jsonl'), `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`);
		writeFileSync(path.join(dir, 'agent-fin.meta.json'), JSON.stringify({ description: '5-23 sandbox' }));
		const fin = defined(agentsOfSession(path.join(root, 'sess-2.jsonl')).find((entry) => entry.id === 'fin'), 'agent fin');
		assert.equal(fin.lastActivityAt, Date.parse('2026-10-14T09:00:00.100Z'), 'the last assistant or user message');
		assert.ok(statSync(path.join(dir, 'agent-fin.jsonl')).mtimeMs > fin.lastActivityAt + 3600_000, 'the file time is far later than the real activity');
	});

	test('lastRealActivity falls back to the file time when no message can be read, and copes with a file cut mid-line', () => {
		const dir = path.join(root, 'tail');
		mkdirSync(dir, { recursive: true });
		const none = path.join(dir, 'none.jsonl');
		writeFileSync(none, `${JSON.stringify({ type: 'attachment', timestamp: '2026-10-14T09:00:00Z' })}\nnot json\n`);
		assert.equal(lastRealActivity(none, 12345), 12345);
		assert.equal(lastRealActivity(path.join(dir, 'missing.jsonl'), 777), 777);
		const big = path.join(dir, 'big.jsonl');
		const message = JSON.stringify({ type: 'assistant', timestamp: '2026-10-14T09:10:00.000Z' });
		writeFileSync(big, `${'x'.repeat(700 * 1024)}\n${message}\n${JSON.stringify({ type: 'attachment', timestamp: '2026-10-14T10:00:00Z' })}\n`);
		assert.equal(lastRealActivity(big, 1), Date.parse('2026-10-14T09:10:00.000Z'), 'only the end of a big file is read');
	});

	test('no transcript or no subagents folder gives an empty list', () => {
		assert.deepEqual(agentsOfSession(''), []);
		assert.deepEqual(agentsOfSession(path.join(root, 'none.jsonl')), []);
	});
});

describe('sub plans and who works a task', () => {
	const sub = (extra: Partial<SubplanSummary> = {}): SubplanSummary => ({ id: 'ui', title: 'UI', status: 'active', done: 1, total: 2, running: 0, closedBy: null, keptBy: null, ...extra });
	const old = new Date(minutesAgo(120)).toISOString();

	test('a finished sub plan under a task that is not done, and an open one under a done task', () => {
		const finished = drift({ tasks: [task('1-1', 'running')], subplans: new Map([['1-1', sub({ done: 2 })]]), plansCmd: 'plans.ts' });
		assert.deepEqual(kinds(finished), ['subplan-finished:1-1']);
		assert.match(defined(finished[0], 'a finding').fix, /plan\.ts finish 1-1/);
		assert.deepEqual(kinds(drift({ tasks: [task('1-1', 'running')], subplans: new Map([['1-1', sub({ status: 'done', done: 1 })]]) })), ['subplan-finished:1-1'], 'a sub plan set to done counts as finished');
		const open = drift({ tasks: [task('1-1', 'done')], subplans: new Map([['1-1', sub()]]), plansCmd: 'plans.ts' });
		assert.deepEqual(kinds(open), ['subplan-open:1-1']);
		assert.match(defined(open[0], 'a finding').fix, /plans\.ts status ui done/);
	});

	test('separate statuses are fine: a done task with a closed or deliberately kept sub plan, a running task with an open one', () => {
		assert.deepEqual(drift({ tasks: [task('1-1', 'done')], subplans: new Map([['1-1', sub({ status: 'done', closedBy: { plan: 'p', task: '1-1', at: '' } })]]) }), []);
		assert.deepEqual(drift({ tasks: [task('1-1', 'done')], subplans: new Map([['1-1', sub({ keptBy: { plan: 'p', task: '1-1', at: '' } })]]) }), []);
		assert.deepEqual(drift({ tasks: [task('1-1', 'running')], subplans: new Map([['1-1', sub()]]) }), []);
	});

	test('a running task with an open sub plan is not "stale": its work is checked inside the sub plan', () => {
		const tasks = [task('1-1', 'running', { updatedAt: old })];
		assert.deepEqual(kinds(drift({ tasks })), ['stale-running:1-1']);
		assert.deepEqual(drift({ tasks, subplans: new Map([['1-1', sub()]]) }), []);
		assert.deepEqual(kinds(drift({ tasks, subplans: new Map([['1-1', sub({ status: 'done', done: 1 })]]) })), ['subplan-finished:1-1'], 'a finished one is reported once, as that');
	});

	test('in a sub plan only the explicit --agent link counts, never the first word of a description', () => {
		const tasks = [task('1-1', 'pending', { updatedAt: before })];
		const agents = [agent('a1', '1-1 something of the root plan', 1)];
		assert.deepEqual(kinds(drift({ tasks, agents })), ['active-not-running:1-1']);
		assert.deepEqual(drift({ tasks, agents, strictAgents: true }), []);
		assert.deepEqual(kinds(drift({ tasks: [task('1-1', 'pending', { agent: 'a1', updatedAt: before })], agents, strictAgents: true })), ['active-not-running:1-1']);
	});

	test('a peer session is watched through its own transcript; a task the main session works itself has no one to be quiet', () => {
		const peerTask = task('1-1', 'running', { agent: 'peer-session', agent_kind: 'peer', updatedAt: before });
		assert.deepEqual(kinds(drift({ tasks: [peerTask], peers: { 'peer-session': minutesAgo(15) } })), ['agent-quiet:1-1']);
		assert.deepEqual(drift({ tasks: [peerTask], peers: { 'peer-session': minutesAgo(2) } }), [], 'recent work is fine');
		assert.deepEqual(drift({ tasks: [{ ...peerTask, updatedAt: new Date(minutesAgo(1)).toISOString() }], peers: { 'peer-session': minutesAgo(15) } }), [], 'quiet after the board was updated is news the board has');
		assert.deepEqual(drift({ tasks: [task('1-1', 'running', { agent: 'main', agent_kind: 'main', updatedAt: new Date(minutesAgo(30)).toISOString() })] }), [], 'main works it: no agent can be quiet');
	});

	test('a peer or main task never matches a subagent of the same name', () => {
		const tasks = [task('1-1', 'pending', { agent: 'a1', agent_kind: 'peer', updatedAt: before })];
		assert.deepEqual(drift({ tasks, agents: [agent('a1', 'icons', 1)] }), []);
	});
});

describe('the plan\'s project field', () => {
	const exists = (id: string) => id === 'apd';
	const projectDrift = (meta: { project: string; parent: string }) => findProjectDrift({ planId: 'alpha', meta, projectExists: exists });

	test('no field, or one that names a project that exists, is no drift', () => {
		assert.deepEqual(projectDrift({ project: '', parent: '' }), []);
		assert.deepEqual(projectDrift({ project: 'apd', parent: '' }), []);
	});

	test('a field that names no project is flagged, with the command that clears it', () => {
		const [finding] = projectDrift({ project: 'ghost', parent: '' });
		assert.equal(finding?.kind, 'project-unknown');
		assert.equal(finding?.task, '');
		assert.match(finding?.text ?? '', /plan alpha names project "ghost", which does not exist/);
		assert.match(finding?.fix ?? '', /^projects\.ts remove ghost alpha/);
	});

	test('a sub plan carrying a field is flagged even when the project exists: it follows its root plan', () => {
		const [finding] = projectDrift({ project: 'apd', parent: 'gamma' });
		assert.equal(finding?.kind, 'project-on-subplan');
		assert.equal(finding?.fix, 'projects.ts remove apd alpha');
	});
});
