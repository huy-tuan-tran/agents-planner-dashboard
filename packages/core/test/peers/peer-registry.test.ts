// An owner's Orca run, peers and early links in the session registry (packages/core/src/storage/sessions.ts): readRegistry parses them, every
// in-process writer keeps them, a takeover keeps them, and a peer is never registered as a main session. The CLIs and hooks that write the
// registry run in e2e/peers/peer-registry.test.ts.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { clearStaleChatHosts } from '@agent-planner/core/integrations/daemon.ts';
import { STALE_AFTER_MS, allPeers, joinEarlyLinks, peerByKey, peerOfSession, planRegistration, projectRegistration, readRegistry, registryPaths, updateRegistry, withPeer, withoutClosedPeer, withoutPeer } from '@agent-planner/core/storage/sessions.ts';
import type { MainSessionEntry, PeerEntry, PeerLink, SessionRegistry } from '@agent-planner/core/types/sessions.ts';
import { writeTestRegistry } from '@agent-planner/test-support/registry.ts';
import { defined, failed, succeeded } from '@agent-planner/test-support/values.ts';

const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-peer-registry-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const MAIN = '11111111-aaaa-bbbb-cccc-000000000001';
const PROJECT_MAIN = '22222222-aaaa-bbbb-cccc-000000000002';
const PEER_SESSION = '33333333-aaaa-bbbb-cccc-000000000003';
const PLAN_SESSION_PEER = '44444444-aaaa-bbbb-cccc-000000000004';
const NEWCOMER = '55555555-aaaa-bbbb-cccc-000000000005';
const EARLY = '66666666-aaaa-bbbb-cccc-000000000006';
const TASK_KEY = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const PLAN_KEY = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const now = Date.parse('2026-11-23T12:00:00Z');

const peer = (key: string, extra: Partial<PeerEntry> = {}): PeerEntry => ({ key, owner: { kind: 'plan', id: 'alpha' }, role: 'task-peer', plan: 'alpha', taskPlan: 'alpha', tasks: ['t1'], dispatchIds: ['ctx_0123456789ab'], orcaTask: 'task_0123456789ab', worktree: 'current', mode: 'terminal', openedBy: MAIN, openedAt: '2026-11-23T11:00:00.000Z', trace: 'tr_abcdefgh1', state: 'opened', sessionIds: [PEER_SESSION], transcriptPaths: [], ...extra });
const link: PeerLink = { sessionId: EARLY, orcaTask: 'task_ffffffffffff', at: '2026-11-23T11:01:00.000Z' };
const entry = (sessionId: string, extra: Partial<MainSessionEntry> = {}): MainSessionEntry => ({ sessionId, terminal: null, registeredAt: '', ...extra });
/** alpha's main session opened a task peer; project apd's main session opened beta's plan session. */
const withPeers = (): SessionRegistry => ({
	plans: { alpha: entry(MAIN, { orcaRun: 'run_0123456789ab', peers: { [TASK_KEY]: peer(TASK_KEY) }, peerLinks: { [EARLY]: link } }) },
	projects: { apd: entry(PROJECT_MAIN, { orcaRun: 'run_aaaaaaaaaaaa', peers: { [PLAN_KEY]: peer(PLAN_KEY, { owner: { kind: 'project', id: 'apd' }, role: 'plan-session', plan: 'beta', taskPlan: 'beta', tasks: [], sessionIds: [PLAN_SESSION_PEER] }) } }) },
	workers: [],
});
const peerFields = (registry: SessionRegistry) => ({ alpha: registry.plans.alpha && { orcaRun: registry.plans.alpha.orcaRun, peers: Object.keys(registry.plans.alpha.peers ?? {}), links: Object.keys(registry.plans.alpha.peerLinks ?? {}) }, apd: registry.projects.apd && { orcaRun: registry.projects.apd.orcaRun, peers: Object.keys(registry.projects.apd.peers ?? {}) } });
const KEPT = { alpha: { orcaRun: 'run_0123456789ab', peers: [TASK_KEY], links: [EARLY] }, apd: { orcaRun: 'run_aaaaaaaaaaaa', peers: [PLAN_KEY] } };

describe('readRegistry parses the peer fields', () => {
	test('a registry written with them reads back the same', () => {
		const state = mkdtempSync(path.join(tmp, 'state-'));
		writeTestRegistry(state, withPeers());
		assert.deepEqual(readRegistry(state), withPeers());
	});

	test('an entry without them stays as it was written', () => {
		const state = mkdtempSync(path.join(tmp, 'state-'));
		writeTestRegistry(state, { plans: { alpha: { sessionId: MAIN } }, workers: [] });
		assert.deepEqual(readRegistry(state).plans.alpha, { sessionId: MAIN });
	});

	test('an unreadable peer or link is left out; the lists of a readable one default to empty', () => {
		const state = mkdtempSync(path.join(tmp, 'state-'));
		const { tasks: _tasks, sessionIds: _sessions, ...listless } = peer(TASK_KEY);
		const peers = { [TASK_KEY]: listless, notakey: peer('notakey'), cccccccccccccccccccccccccccccccc: peer(TASK_KEY), dddddddddddddddddddddddddddddddd: { ...peer('dddddddddddddddddddddddddddddddd'), role: 'boss' } };
		writeFileSync(registryPaths(state).file, JSON.stringify({ plans: { alpha: { sessionId: MAIN, orcaRun: 7, peers, peerLinks: { [EARLY]: { sessionId: NEWCOMER, at: '' }, x: link } } }, workers: [] }));
		const alpha = defined(readRegistry(state).plans.alpha, 'alpha');
		assert.deepEqual(Object.keys(alpha.peers ?? {}), [TASK_KEY]);
		assert.deepEqual(alpha.peers?.[TASK_KEY]?.tasks, []);
		assert.deepEqual(alpha.peers?.[TASK_KEY]?.sessionIds, []);
		assert.equal(alpha.orcaRun, undefined);
		assert.equal(alpha.peerLinks, undefined);
		writeFileSync(registryPaths(state).file, JSON.stringify({ plans: { alpha: { sessionId: MAIN, peers: ['x'] } }, workers: [] }));
		assert.equal(readRegistry(state).plans.alpha?.peers, undefined);
	});
});

describe('the writers keep them', () => {
	test('updateRegistry round-trips them through a change to workers, or to another entry', () => {
		const state = mkdtempSync(path.join(tmp, 'state-'));
		writeTestRegistry(state, { ...withPeers(), plans: { ...withPeers().plans, gone: { sessionId: NEWCOMER } } });
		updateRegistry(state, (registry) => ({ ...registry, workers: [NEWCOMER] }));
		updateRegistry(state, (registry) => {
			delete registry.plans.gone;
			return registry;
		});
		assert.deepEqual(peerFields(readRegistry(state)), KEPT);
	});

	test('clearStaleChatHosts (the daemon) keeps them while it parks a dead host', async () => {
		const state = mkdtempSync(path.join(tmp, 'state-'));
		mkdirSync(path.join(state, 'chat-hosts'), { recursive: true });
		const registry = withPeers();
		writeTestRegistry(state, { ...registry, plans: { alpha: { ...defined(registry.plans.alpha, 'alpha'), engine: 'chat', hostPid: 999999 } } });
		assert.deepEqual(await clearStaleChatHosts(state), ['alpha']);
		assert.deepEqual(peerFields(readRegistry(state)), KEPT);
	});

	const request = { now, lastActivityOf: () => now - STALE_AFTER_MS - 1000, hostRunning: () => false };

	test('a takeover of a plan or a project keeps its Orca run, peers and early links', () => {
		const plan = succeeded(planRegistration({ ...request, registry: withPeers(), planId: 'alpha', sessionId: NEWCOMER }));
		assert.equal(plan.takeover, true);
		assert.equal(plan.registry.plans.alpha?.sessionId, NEWCOMER);
		const project = succeeded(projectRegistration({ ...request, registry: plan.registry, projectId: 'apd', sessionId: MAIN }));
		assert.equal(project.registry.projects.apd?.tookOverFrom, PROJECT_MAIN);
		assert.deepEqual(peerFields(project.registry), KEPT);
		const again = succeeded(planRegistration({ ...request, registry: withPeers(), planId: 'alpha', sessionId: MAIN }));
		assert.deepEqual(peerFields(again.registry), KEPT, 'the same session registering again');
	});

	test("a chat host's registration (planRegistration with engine chat) keeps them too", () => {
		const chat = succeeded(planRegistration({ ...request, registry: withPeers(), planId: 'alpha', sessionId: NEWCOMER, engine: 'chat', hostPid: 4242 }));
		assert.equal(chat.registry.plans.alpha?.engine, 'chat');
		assert.deepEqual(peerFields(chat.registry), KEPT);
	});
});

describe('a --force move away from an owner with peers', () => {
	const request = { now, lastActivityOf: () => now, hostRunning: () => false };

	test('is refused while one of its peers still counts, and names them', () => {
		const refusal = failed(planRegistration({ ...request, registry: withPeers(), planId: 'gamma', sessionId: MAIN, force: true }));
		assert.equal(refusal.code, 'has-peers');
		assert.match(refusal.error, /this session is the plan session of plan "alpha", whose 1 peer \(aaaaaaaa\) still has work left: moving it would drop them\. Finish or forget them first \(peers\.ts status --plan alpha\)/);
		assert.equal(failed(projectRegistration({ ...request, registry: withPeers(), projectId: 'other', sessionId: PROJECT_MAIN, force: true })).code, 'has-peers', "a project's main session too");
	});

	test("goes ahead once none counts (the caller's plan.json check), dropping the old owner's entry", () => {
		const moved = succeeded(planRegistration({ ...request, registry: withPeers(), planId: 'gamma', sessionId: MAIN, force: true, peerCounts: () => false }));
		assert.equal(moved.registry.plans.alpha, undefined);
		assert.equal(moved.registry.plans.gamma?.sessionId, MAIN);
	});

	test('a takeover is no move: the owner keeps its peers, so nothing is refused', () => {
		assert.ok(planRegistration({ ...request, registry: withPeers(), planId: 'alpha', sessionId: NEWCOMER, force: true }).ok);
	});
});

describe('a peer is never registered as a main session', () => {
	const request = { now, lastActivityOf: () => now, hostRunning: () => false, registry: withPeers() };

	test('a task peer is refused for any plan or project, even with force', () => {
		for (const result of [planRegistration({ ...request, planId: 'gamma', sessionId: PEER_SESSION }), planRegistration({ ...request, planId: 'alpha', sessionId: PEER_SESSION, force: true }), projectRegistration({ ...request, projectId: 'other', sessionId: PEER_SESSION, force: true })]) {
			const refusal = failed(result);
			assert.equal(refusal.code, 'peer');
			assert.match(refusal.error, /this session is a peer session working tasks t1 of plan "alpha", opened by plan "alpha"'s main session/);
		}
	});

	test('a plan session peer registers as its own plan only', () => {
		const own = succeeded(planRegistration({ ...request, planId: 'beta', sessionId: PLAN_SESSION_PEER, project: 'apd' }));
		assert.equal(own.registry.plans.beta?.sessionId, PLAN_SESSION_PEER);
		assert.equal(own.registry.plans.beta?.project, 'apd');
		assert.equal(failed(planRegistration({ ...request, planId: 'gamma', sessionId: PLAN_SESSION_PEER })).code, 'peer');
		assert.match(failed(projectRegistration({ ...request, projectId: 'apd', sessionId: PLAN_SESSION_PEER, force: true })).error, /the plan session peer of plan "beta"/);
	});
});

describe('peer lookups and changes', () => {
	test('peers are found by key and by linked session, whatever their owner', () => {
		const registry = withPeers();
		assert.deepEqual(allPeers(registry).map((found) => found.key).sort(), [TASK_KEY, PLAN_KEY]);
		assert.equal(peerByKey(registry, PLAN_KEY)?.owner.id, 'apd');
		assert.equal(peerOfSession(registry, PEER_SESSION)?.key, TASK_KEY);
		assert.equal(peerOfSession(registry, NEWCOMER), null);
	});

	test("joinEarlyLinks moves the owner's links that name the peer (its Orca task or its terminal) onto it, oldest first", () => {
		const TERMINAL = 'term_00000000-0000-4000-8000-000000000009';
		const LATER = '77777777-aaaa-bbbb-cccc-000000000007';
		const registry = withPeers();
		const alpha = defined(registry.plans.alpha, 'alpha');
		const links: Record<string, PeerLink> = {
			[LATER]: { sessionId: LATER, terminal: TERMINAL, pane: 'p2', transcriptPath: '/t/later.jsonl', at: '2026-11-23T11:03:00.000Z' },
			[EARLY]: { sessionId: EARLY, orcaTask: 'task_ffffffffffff', terminal: 'term_00000000-0000-4000-8000-000000000008', transcriptPath: '/t/early.jsonl', at: '2026-11-23T11:01:00.000Z' },
			[NEWCOMER]: { sessionId: NEWCOMER, orcaTask: 'task_eeeeeeeeeeee', at: '2026-11-23T11:02:00.000Z' },
		};
		const opened = peer('cccccccccccccccccccccccccccccccc', { orcaTask: 'task_ffffffffffff', terminal: TERMINAL, sessionIds: [] });
		const start = defined(withPeer({ ...registry, plans: { alpha: { ...alpha, peerLinks: links } } }, opened), 'the registry');
		const { registry: joined, joined: moved } = joinEarlyLinks(start, opened.key);
		assert.deepEqual(moved.map((link) => link.sessionId), [EARLY, LATER]);
		const linked = defined(peerByKey(joined, opened.key), 'the joined peer');
		assert.deepEqual([linked.sessionIds, linked.transcriptPaths, linked.terminal, linked.pane], [[EARLY, LATER], ['/t/early.jsonl', '/t/later.jsonl'], TERMINAL, 'p2']);
		assert.deepEqual(Object.keys(joined.plans.alpha?.peerLinks ?? {}), [NEWCOMER], 'the link that names another task stays');
		assert.deepEqual(joinEarlyLinks(joined, opened.key).joined, [], 'nothing left to join');
	});

	test('a joined session is a plain worker no longer; a session that holds a main role is dropped, never joined', () => {
		const registry = withPeers();
		const alpha = defined(registry.plans.alpha, 'alpha');
		const TERMINAL = 'term_00000000-0000-4000-8000-000000000009';
		const links: Record<string, PeerLink> = {
			[EARLY]: { sessionId: EARLY, terminal: TERMINAL, at: '2026-11-23T11:01:00.000Z' },
			[PROJECT_MAIN]: { sessionId: PROJECT_MAIN, terminal: TERMINAL, at: '2026-11-23T11:02:00.000Z' },
		};
		const opened = peer('cccccccccccccccccccccccccccccccc', { terminal: TERMINAL, sessionIds: [] });
		const start = defined(withPeer({ ...registry, plans: { alpha: { ...alpha, peerLinks: links } }, workers: [EARLY, NEWCOMER] }, opened), 'the registry');
		const { registry: joined, joined: moved } = joinEarlyLinks(start, opened.key);
		assert.deepEqual(moved.map((link) => link.sessionId), [EARLY]);
		assert.deepEqual(peerByKey(joined, opened.key)?.sessionIds, [EARLY]);
		assert.equal(joined.plans.alpha?.peerLinks, undefined, "the main session's link is dropped too");
		assert.deepEqual(joined.workers, [NEWCOMER]);
	});

	test('withPeer writes onto its owner, and needs that owner to have an entry; withoutPeer drops one', () => {
		const added = defined(withPeer(withPeers(), peer('cccccccccccccccccccccccccccccccc', { state: 'launching' })), 'the registry with the peer');
		assert.deepEqual(Object.keys(added.plans.alpha?.peers ?? {}).sort(), [TASK_KEY, 'cccccccccccccccccccccccccccccccc']);
		assert.equal(withPeer(withPeers(), peer('cccccccccccccccccccccccccccccccc', { owner: { kind: 'plan', id: 'nobody' } })), null);
		const dropped = withoutPeer(added, TASK_KEY);
		assert.deepEqual(Object.keys(dropped.plans.alpha?.peers ?? {}), ['cccccccccccccccccccccccccccccccc']);
		assert.equal(withoutPeer(withoutPeer(dropped, 'cccccccccccccccccccccccccccccccc'), 'cccccccccccccccccccccccccccccccc').plans.alpha?.peers, undefined);
		assert.equal(dropped.plans.alpha?.orcaRun, 'run_0123456789ab', 'the run stays');
	});

	test("withoutClosedPeer also ends a closed plan session's registration, so its plan stops reading as alive at once", () => {
		const planSession = defined(peerByKey(withPeers(), PLAN_KEY), 'the plan session peer');
		const registered: SessionRegistry = { ...withPeers(), plans: { ...withPeers().plans, beta: entry(PLAN_SESSION_PEER, { project: 'apd' }) } };
		const closed = withoutClosedPeer(registered, planSession);
		assert.equal(closed.plans.beta, undefined, "beta goes back to the project's main session");
		assert.equal(peerByKey(closed, PLAN_KEY), null);
		assert.ok(closed.plans.alpha, 'other plans stay');
		const takenOver: SessionRegistry = { ...registered, plans: { ...registered.plans, beta: entry(NEWCOMER, { project: 'apd' }) } };
		assert.equal(withoutClosedPeer(takenOver, planSession).plans.beta?.sessionId, NEWCOMER, "another session's registration stays");
		const withOwnPeers: SessionRegistry = { ...registered, plans: { ...registered.plans, beta: entry(PLAN_SESSION_PEER, { project: 'apd', peers: { [TASK_KEY]: peer(TASK_KEY, { owner: { kind: 'plan', id: 'beta' } }) } }) } };
		assert.ok(withoutClosedPeer(withOwnPeers, planSession).plans.beta, 'a plan session that still holds peers of its own keeps its registration');
		const taskPeer = defined(peerByKey(registered, TASK_KEY), 'the task peer');
		assert.deepEqual(withoutClosedPeer(registered, taskPeer).plans.beta, registered.plans.beta, 'a task peer ends no registration');
	});
});
