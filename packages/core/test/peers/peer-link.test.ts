// Linking a session to its peer (packages/core/src/integrations/peer-link.ts): the clues a prompt and the environment give, the order they are
// tried in, what a link changes (and that a later prompt changes nothing), a plan session peer becoming its plan's session, and early links
// parked on the owner that coordinates the worker. The hook and peers.ts run them in e2e/peers/peer-link.test.ts.
import assert from 'node:assert/strict';
import { describe, test } from 'bun:test';
import { findPeerOfSession, linkPeerSession, parkEarlyLink, promptClues, sessionFacts } from '@agent-planner/core/integrations/peer-link.ts';
import type { SessionFacts } from '@agent-planner/core/integrations/peer-link.ts';
import { STALE_AFTER_MS, peerByKey } from '@agent-planner/core/storage/sessions.ts';
import type { MainSessionEntry, PeerEntry, PeerLink, SessionRegistry } from '@agent-planner/core/types/sessions.ts';
import { defined } from '@agent-planner/test-support/values.ts';

const MAIN = '11111111-aaaa-bbbb-cccc-000000000001';
const PROJECT_MAIN = '22222222-aaaa-bbbb-cccc-000000000002';
const WORKER = '33333333-aaaa-bbbb-cccc-000000000003';
const FOLLOW_UP = '44444444-aaaa-bbbb-cccc-000000000004';
const BETA_OLD = '55555555-aaaa-bbbb-cccc-000000000005';
const MAIN_HANDLE = 'term_00000000-0000-4000-8000-000000000001';
const PROJECT_HANDLE = 'term_00000000-0000-4000-8000-000000000002';
const WORKER_HANDLE = 'term_00000000-0000-4000-8000-0000000000aa';
const PANE = '7bb3d851-436a-4a30-ac8c-27cdba78581a:b8d3fddc-82d6-47aa-ad14-55f0ddcc2a6b';
const TASK_KEY = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const PLAN_KEY = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const now = Date.parse('2026-11-23T12:00:00Z');

const peer = (key: string, extra: Partial<PeerEntry> = {}): PeerEntry => ({ key, owner: { kind: 'plan', id: 'alpha' }, role: 'task-peer', plan: 'alpha', taskPlan: 'alpha', tasks: ['t1'], dispatchIds: ['ctx_0123456789ab'], orcaTask: 'task_0123456789ab', worktree: 'current', mode: 'terminal', openedBy: MAIN, openedAt: '2026-11-23T11:00:00.000Z', trace: 'tr_abcdefgh1', state: 'opened', sessionIds: [], terminal: WORKER_HANDLE, transcriptPaths: [], ...extra });
const entry = (sessionId: string, extra: Partial<MainSessionEntry> = {}): MainSessionEntry => ({ sessionId, terminal: null, registeredAt: '', ...extra });
const registry = (): SessionRegistry => ({
	plans: { alpha: entry(MAIN, { terminal: MAIN_HANDLE, orcaRun: 'run_0123456789ab', peers: { [TASK_KEY]: peer(TASK_KEY) } }) },
	projects: { apd: entry(PROJECT_MAIN, { terminal: PROJECT_HANDLE, orcaRun: 'run_aaaaaaaaaaaa', peers: { [PLAN_KEY]: peer(PLAN_KEY, { owner: { kind: 'project', id: 'apd' }, role: 'plan-session', plan: 'beta', taskPlan: 'beta', tasks: [], orcaTask: 'task_bbbbbbbbbbbb', terminal: 'term_00000000-0000-4000-8000-0000000000bb' }) } }) },
	workers: [],
});
const preamble = (extra: string, coordinator = MAIN_HANDLE) => `Please carry out this task from my Orca coordinator.\n<pasted_content>\nYou are a dispatched worker.\nYour coordinator's terminal handle is: ${coordinator}\nYour task ID is: task_0123456789ab\nReport with orca orchestration send.\n=== TASK ===\n${extra}\n</pasted_content>`;
const facts = (sessionId: string, extra: Partial<SessionFacts> = {}): SessionFacts => ({ sessionId, ...extra });
const alive = { now, lastActivityOf: () => now };

describe('the clues', () => {
	test("a prompt's marker, Orca task line and coordinator line", () => {
		assert.deepEqual(promptClues(preamble(`[agent-planner peer ${TASK_KEY}]\n# Peer session`)), { fromOrca: true, key: TASK_KEY, orcaTask: 'task_0123456789ab', coordinator: MAIN_HANDLE, conflicting: false });
		assert.deepEqual(promptClues(`[agent-planner peer ${TASK_KEY}] twice: [agent-planner peer ${TASK_KEY}]`), { fromOrca: false, key: TASK_KEY, orcaTask: null, coordinator: null, conflicting: false });
		assert.deepEqual(promptClues(preamble(`[agent-planner peer ${TASK_KEY}] and [agent-planner peer ${PLAN_KEY}]`)), { fromOrca: true, key: null, orcaTask: 'task_0123456789ab', coordinator: MAIN_HANDLE, conflicting: true });
		assert.deepEqual(promptClues('hello'), { fromOrca: false, key: null, orcaTask: null, coordinator: null, conflicting: false });
		assert.deepEqual(promptClues(42), { fromOrca: false, key: null, orcaTask: null, coordinator: null, conflicting: false });
	});

	test("the session's terminal, pane and transcript, each only when it reads as one", () => {
		assert.deepEqual(sessionFacts(WORKER, { ORCA_TERMINAL_HANDLE: WORKER_HANDLE, ORCA_AGENT_PANE: PANE }, '/t/w.jsonl'), { sessionId: WORKER, terminal: WORKER_HANDLE, pane: PANE, transcriptPath: '/t/w.jsonl' });
		assert.deepEqual(sessionFacts(WORKER, { ORCA_TERMINAL_HANDLE: 'term_; rm', ORCA_AGENT_PANE: 'x' }, 'relative.jsonl'), { sessionId: WORKER });
	});
});

describe('finding the peer', () => {
	test('in order: the linked session, the marker, the Orca task, the terminal', () => {
		const linked = registry();
		const alpha = defined(linked.plans.alpha, 'alpha');
		linked.plans.alpha = { ...alpha, peers: { [TASK_KEY]: peer(TASK_KEY, { sessionIds: [WORKER] }) } };
		assert.equal(findPeerOfSession(linked, facts(WORKER), promptClues(`[agent-planner peer ${PLAN_KEY}]`))?.clue, 'session');
		const found = (prompt: string, extra: Partial<SessionFacts> = {}) => {
			const result = findPeerOfSession(registry(), facts(FOLLOW_UP, extra), promptClues(prompt));
			return result && [result.peer.key, result.clue];
		};
		assert.deepEqual(found(preamble(`[agent-planner peer ${PLAN_KEY}]`, PROJECT_HANDLE)), [PLAN_KEY, 'marker'], 'the marker wins over the task line');
		assert.deepEqual(found(preamble('no marker')), [TASK_KEY, 'task']);
		assert.deepEqual(found('a follow-up', { terminal: 'term_00000000-0000-4000-8000-0000000000bb' }), [PLAN_KEY, 'terminal']);
		assert.equal(found('nothing', { terminal: 'term_00000000-0000-4000-8000-0000000000cc' }), null);
		assert.equal(found(`[agent-planner peer ${'c'.repeat(32)}]`), null, 'an unknown key');
	});

	test("the marker and the task line count only inside Orca's preamble from the peer owner's registered terminal; two markers link nothing", () => {
		const found = (prompt: string) => findPeerOfSession(registry(), facts(FOLLOW_UP), promptClues(prompt))?.clue ?? null;
		assert.equal(found(`please read: [agent-planner peer ${TASK_KEY}]\nYour task ID is: task_0123456789ab`), null, 'not an Orca worker prompt');
		assert.equal(found(preamble(`[agent-planner peer ${TASK_KEY}]`, PROJECT_HANDLE)), null, "another owner's coordinator: neither the marker nor the task line");
		assert.equal(found(preamble(`[agent-planner peer ${TASK_KEY}]`)), 'marker');
		assert.equal(found(preamble(`[agent-planner peer ${TASK_KEY}]\n[agent-planner peer ${PLAN_KEY}]`)), null);
	});

	test('a session that holds a main role is never linked, whatever its prompt says', () => {
		assert.equal(findPeerOfSession(registry(), facts(MAIN, { terminal: WORKER_HANDLE }), promptClues(preamble(`[agent-planner peer ${TASK_KEY}]`))), null);
	});
});

describe('linking', () => {
	test("a new session joins the peer with its terminal, pane and transcript, and its early link goes; a later prompt changes nothing", () => {
		const start = registry();
		const alpha = defined(start.plans.alpha, 'alpha');
		start.plans.alpha = { ...alpha, peerLinks: { [WORKER]: { sessionId: WORKER, orcaTask: 'task_0123456789ab', at: '2026-11-23T11:30:00.000Z' } } };
		const first = linkPeerSession(start, defined(peerByKey(start, TASK_KEY), 'the peer'), facts(WORKER, { terminal: WORKER_HANDLE, pane: PANE, transcriptPath: '/t/w.jsonl' }), alive);
		assert.equal(first.newSession, true);
		const linked = defined(peerByKey(defined(first.registry, 'the new registry'), TASK_KEY), 'the linked peer');
		assert.deepEqual([linked.sessionIds, linked.pane, linked.transcriptPaths], [[WORKER], PANE, ['/t/w.jsonl']]);
		assert.equal(first.registry?.plans.alpha?.peerLinks, undefined);
		const again = linkPeerSession(defined(first.registry, 'the registry'), linked, facts(WORKER, { terminal: WORKER_HANDLE, pane: PANE, transcriptPath: '/t/w.jsonl' }), alive);
		assert.deepEqual([again.registry, again.newSession], [null, false]);
		const marked = { ...defined(first.registry, 'the registry'), workers: [WORKER, FOLLOW_UP] };
		assert.deepEqual(linkPeerSession(marked, linked, facts(WORKER, { terminal: WORKER_HANDLE, pane: PANE, transcriptPath: '/t/w.jsonl' }), alive).registry?.workers, [FOLLOW_UP], 'a session first marked a plain worker is one no longer');
		const followUp = linkPeerSession(defined(first.registry, 'the registry'), linked, facts(FOLLOW_UP, { terminal: WORKER_HANDLE }), alive);
		assert.deepEqual(peerByKey(defined(followUp.registry, 'the registry'), TASK_KEY)?.sessionIds, [WORKER, FOLLOW_UP], "a follow-up Orca could not resume adds its session");
	});

	test("a plan session peer becomes its plan's session, in its project; a live session of the plan keeps it", () => {
		const start = registry();
		const planSession = defined(peerByKey(start, PLAN_KEY), 'the plan session peer');
		const linked = linkPeerSession(start, planSession, facts(WORKER, { terminal: 'term_00000000-0000-4000-8000-0000000000bb' }), alive);
		const beta = defined(linked.registry?.plans.beta, 'the plan session');
		assert.deepEqual([beta.sessionId, beta.project, beta.terminal, linked.registrationRefused], [WORKER, 'apd', 'term_00000000-0000-4000-8000-0000000000bb', undefined]);
		const held = { ...start, plans: { ...start.plans, beta: entry(BETA_OLD) } };
		const refused = linkPeerSession(held, planSession, facts(WORKER), alive);
		assert.match(refused.registrationRefused ?? '', /has a live main session/);
		assert.equal(refused.registry?.plans.beta?.sessionId, BETA_OLD);
		const stale = linkPeerSession(held, planSession, facts(WORKER), { now, lastActivityOf: (id) => (id === BETA_OLD ? now - STALE_AFTER_MS - 1000 : now) });
		assert.deepEqual([stale.registry?.plans.beta?.sessionId, stale.registry?.plans.beta?.tookOverFrom], [WORKER, BETA_OLD]);
	});
});

describe('early links', () => {
	const clues = promptClues(preamble('no marker, a task no receipt names yet').replace('task_0123456789ab', 'task_ffffffffffff'));

	test("park on the owner whose main session is the preamble's coordinator and has opened peers", () => {
		const parked = defined(parkEarlyLink(registry(), facts(WORKER, { terminal: 'term_00000000-0000-4000-8000-0000000000dd' }), clues, now), 'the registry');
		const link = defined(parked.plans.alpha?.peerLinks?.[WORKER], 'the link');
		assert.deepEqual([link.orcaTask, link.terminal, link.at], ['task_ffffffffffff', 'term_00000000-0000-4000-8000-0000000000dd', new Date(now).toISOString()]);
	});

	test('nowhere when no owner coordinates it, it says nothing to match it by, it is not an Orca prompt, or the session holds a main role', () => {
		assert.equal(parkEarlyLink(registry(), facts(WORKER), { ...clues, coordinator: 'term_00000000-0000-4000-8000-0000000000ee' }, now), null);
		assert.equal(parkEarlyLink(registry(), facts(WORKER), { ...clues, orcaTask: null }, now), null);
		assert.equal(parkEarlyLink(registry(), facts(WORKER), { ...clues, fromOrca: false }, now), null);
		assert.equal(parkEarlyLink(registry(), facts(WORKER), { ...clues, conflicting: true }, now), null);
		assert.equal(parkEarlyLink(registry(), facts(PROJECT_MAIN), clues, now), null);
		const noRun = registry();
		noRun.plans.alpha = { ...defined(noRun.plans.alpha, 'alpha'), orcaRun: undefined };
		assert.equal(parkEarlyLink(noRun, facts(WORKER), clues, now), null);
	});

	test('old links are dropped and at most 20 stay, newest first', () => {
		const many: Record<string, PeerLink> = {};
		for (let index = 0; index < 25; index++) {
			const sessionId = `66666666-aaaa-bbbb-cccc-${String(index).padStart(12, '0')}`;
			many[sessionId] = { sessionId, orcaTask: 'task_cccccccccccc', at: new Date(now - (index + 1) * 60000).toISOString() };
		}
		const old = '77777777-aaaa-bbbb-cccc-000000000007';
		many[old] = { sessionId: old, orcaTask: 'task_cccccccccccc', at: new Date(now - 2 * 24 * 60 * 60 * 1000).toISOString() };
		const start = registry();
		start.plans.alpha = { ...defined(start.plans.alpha, 'alpha'), peerLinks: many };
		const links = Object.keys(defined(parkEarlyLink(start, facts(WORKER), clues, now), 'the registry').plans.alpha?.peerLinks ?? {});
		assert.equal(links.length, 20);
		assert.equal(links[0], WORKER);
		assert.ok(!links.includes(old));
	});
});
