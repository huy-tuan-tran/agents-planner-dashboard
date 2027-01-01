// Linking a Claude session to the peer it runs (specs/addons/peers.md). No ORCA_* variable carries Orca's dispatch or task
// id, so the prompt hook (apps/hooks/remind.ts) finds the peer from what the session's prompt and environment say, in this order:
//   1. the session is already linked (a follow-up Orca resumed in the same Claude session);
//   2. the brief's `[agent-planner peer <key>]` marker, which arrives inside Orca's pasted preamble;
//   3. Orca's `Your task ID is: task_…` line, against the peer's recorded Orca task;
//   4. $ORCA_TERMINAL_HANDLE, against the peer's terminal (a follow-up Orca could not resume gets a new session in the same terminal).
// The marker and the task line count only inside Orca's worker preamble (isWorkerPrompt) whose coordinator line names the terminal the peer's
// owner registered, so text pasted into some other session links nothing; a prompt that holds two different markers links nothing either.
// A session that announces itself before any receipt names it waits in its owner's peerLinks; peers.ts (or the server, for a follow-up) joins
// it when the receipt arrives. A session that holds a main role is never linked, whatever its prompt says.
// The first link of a task peer marks its tasks running through `plan.ts start --peer` (`plan.ts --project <id>` for a project's own tasks), the same code a main session runs, under the peer's
// trace with its opener as the actor; a plan session peer becomes its plan's registered session, so mainSessionFor routes the plan to it.

import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { cliPath } from '../domain/commands.ts';
import { PEER_MARKER_RE } from '../domain/peer-brief.ts';
import { isClosedWorker, peerTasksLabel } from '../domain/peer-state.ts';
import { appendTraceEvent } from '../domain/trace.ts';
import { projectDir, projectOfScope } from '../storage/locations.ts';
import { extraPlanDir } from '../storage/plans.ts';
import { allPeers, isWorkerPrompt, linkSession, ownerEntry, peerByKey, peerOfSession, planRegistration, rolesOf, updateRegistry, withOwnerEntry, withPeer, withoutClosedPeer, withoutWorkers } from '../storage/sessions.ts';
import { removeChildPointer } from '../storage/worktree-pointer.ts';
import type { MainSessionEntry, PeerEntry, PeerLink, SessionRegistry, WorkerObservation } from '../types/sessions.ts';
import { ORCA_TASK_ID_RE, WORKER_HANDLE_RE } from './orca-orchestration.ts';
import { TERMINAL_HANDLE_RE } from './transports.ts';

const PANE_RE = /^[0-9a-f-]{36}:[0-9a-f-]{36}$/;
const TASK_LINE_RE = /Your task ID is:\s*(task_[0-9a-f]{8,32})\b/;
const COORDINATOR_LINE_RE = /Your coordinator's terminal handle is:\s*(term_[0-9a-f-]{36})\b/;
/** Early links an owner keeps at most, newest first; and how long one waits for its receipt. */
const MAX_EARLY_LINKS = 20;
const EARLY_LINK_TTL_MS = 24 * 60 * 60 * 1000;

/** How a session was found to be a peer's. */
export type LinkClue = 'session' | 'marker' | 'task' | 'terminal';

/**
 * What a prompt says about the worker that sent it: whether it is Orca's worker preamble, the brief's peer key, Orca's task id, and its
 * coordinator's terminal. `conflicting`: it holds two different markers, so it names no peer.
 */
export interface PromptClues {
	fromOrca: boolean;
	key: string | null;
	orcaTask: string | null;
	coordinator: string | null;
	conflicting: boolean;
}

export function promptClues(prompt: unknown): PromptClues {
	const text = typeof prompt === 'string' ? prompt : '';
	const orcaTask = text.match(TASK_LINE_RE)?.[1] ?? null;
	const keys = new Set([...text.matchAll(new RegExp(PEER_MARKER_RE.source, 'g'))].map((match) => match[1]));
	const [key] = keys;
	return { fromOrca: isWorkerPrompt(prompt), key: keys.size === 1 && key ? key : null, orcaTask: orcaTask && ORCA_TASK_ID_RE.test(orcaTask) ? orcaTask : null, coordinator: text.match(COORDINATOR_LINE_RE)?.[1] ?? null, conflicting: keys.size > 1 };
}

/** What the session's hook knows about it: its id, and its terminal, pane and transcript when they read as such. */
export interface SessionFacts {
	sessionId: string;
	terminal?: string;
	pane?: string;
	transcriptPath?: string;
}

export function sessionFacts(sessionId: string, env: NodeJS.ProcessEnv, transcriptPath: string | undefined): SessionFacts {
	const terminal = env.ORCA_TERMINAL_HANDLE;
	const pane = env.ORCA_AGENT_PANE;
	return {
		sessionId,
		...(terminal && WORKER_HANDLE_RE.test(terminal) ? { terminal } : {}),
		...(pane && PANE_RE.test(pane) ? { pane } : {}),
		...(transcriptPath && path.isAbsolute(transcriptPath) && transcriptPath.length <= 1024 ? { transcriptPath } : {}),
	};
}

/** The peer this session runs, and how it was found; null for a session that holds a main role or names no peer. */
export function findPeerOfSession(registry: SessionRegistry, facts: SessionFacts, clues: PromptClues): { peer: PeerEntry; clue: LinkClue } | null {
	const linked = peerOfSession(registry, facts.sessionId);
	if (linked) return { peer: linked, clue: 'session' };
	if (rolesOf(registry, facts.sessionId).length > 0 || clues.conflicting) return null;
	// The brief's words count only as Orca delivered them, to a worker of the peer's own coordinator.
	const fromCoordinator = (peer: PeerEntry) => clues.fromOrca && clues.coordinator !== null && ownerEntry(registry, peer.owner)?.terminal === clues.coordinator;
	const byKey = clues.key ? peerByKey(registry, clues.key) : null;
	if (byKey && fromCoordinator(byKey)) return { peer: byKey, clue: 'marker' };
	const peers = allPeers(registry);
	const byTask = clues.orcaTask ? peers.find((peer) => peer.orcaTask === clues.orcaTask && fromCoordinator(peer)) : undefined;
	if (byTask) return { peer: byTask, clue: 'task' };
	// A delegated session is linked by the id it was started with; another session in its terminal is someone else.
	const byTerminal = facts.terminal ? peers.find((peer) => !peer.delegate && peer.terminal === facts.terminal) : undefined;
	return byTerminal ? { peer: byTerminal, clue: 'terminal' } : null;
}

/** The owner entry with this session's early link removed. */
function withoutEarlyLink(entry: MainSessionEntry, sessionId: string): MainSessionEntry {
	if (!entry.peerLinks?.[sessionId]) return entry;
	const { [sessionId]: _joined, ...links } = entry.peerLinks;
	const { peerLinks: _old, ...rest } = entry;
	return Object.keys(links).length ? { ...rest, peerLinks: links } : rest;
}

/** The outcome of linking: the new registry (null when nothing changed), the peer as linked, and whether this session is new to it. */
export interface LinkResult {
	registry: SessionRegistry | null;
	peer: PeerEntry;
	newSession: boolean;
	/** A plan session peer only: why it could not become its plan's session (another live session holds the plan). */
	registrationRefused?: string;
}

/**
 * The registry with the session linked to the peer: its id, terminal, pane and transcript; its early link dropped; and, for a plan session
 * peer, the plan registered to it (a stale session of the plan is taken over; a live one keeps it).
 */
export function linkPeerSession(registry: SessionRegistry, peer: PeerEntry, facts: SessionFacts, { now = Date.now(), lastActivityOf }: { now?: number; lastActivityOf: (sessionId: string) => number | null }): LinkResult {
	const newSession = !peer.sessionIds.includes(facts.sessionId);
	// Outside Orca, a delegated session's Orca variables were inherited from whoever started its tmux or herdr server: they name another pane.
	const { terminal, pane, ...elsewhere } = facts;
	const linked = linkSession(peer, peer.delegate && peer.delegate.host !== 'orca' ? elsewhere : facts);
	const changed = newSession || linked.terminal !== peer.terminal || linked.pane !== peer.pane || linked.transcriptPaths.length !== peer.transcriptPaths.length;
	let next: SessionRegistry | null = changed ? withPeer(registry, linked) : null;
	const entry = ownerEntry(next ?? registry, peer.owner);
	if (entry?.peerLinks?.[facts.sessionId]) next = withOwnerEntry(next ?? registry, peer.owner, withoutEarlyLink(entry, facts.sessionId));
	// A session first seen as a plain worker (its prompt came before the receipt) is a peer now: it gets its line, or its plan's reminder.
	if ((next ?? registry).workers.includes(facts.sessionId)) next = withoutWorkers(next ?? registry, [facts.sessionId]);
	let registrationRefused: string | undefined;
	if (peer.role === 'plan-session' && (next ?? registry).plans[peer.plan]?.sessionId !== facts.sessionId) {
		const project = peer.owner.kind === 'project' ? peer.owner.id : null;
		const registered = planRegistration({ registry: next ?? registry, planId: peer.plan, project, sessionId: facts.sessionId, terminal: facts.terminal ?? null, pane: facts.pane ?? null, now, lastActivityOf });
		if (registered.ok) next = registered.registry;
		else registrationRefused = registered.error;
	}
	return { registry: next, peer: linked, newSession, ...(registrationRefused ? { registrationRefused } : {}) };
}

/**
 * The registry with an early link parked on the owner whose main session coordinates this worker (its terminal is the preamble's coordinator
 * handle) and has opened peers; null when no such owner exists. Old links are dropped, and at most MAX_EARLY_LINKS stay.
 */
export function parkEarlyLink(registry: SessionRegistry, facts: SessionFacts, clues: PromptClues, now: number = Date.now()): SessionRegistry | null {
	if (!clues.fromOrca || clues.conflicting || !clues.coordinator || !TERMINAL_HANDLE_RE.test(clues.coordinator) || (!clues.orcaTask && !facts.terminal)) return null;
	if (rolesOf(registry, facts.sessionId).length > 0) return null;
	const owners = [...Object.entries(registry.plans).map(([id, entry]) => ({ owner: { kind: 'plan' as const, id }, entry })), ...Object.entries(registry.projects).map(([id, entry]) => ({ owner: { kind: 'project' as const, id }, entry }))];
	const coordinating = owners.find(({ entry }) => entry.terminal === clues.coordinator && entry.orcaRun);
	if (!coordinating) return null;
	const link: PeerLink = { ...facts, ...(clues.orcaTask ? { orcaTask: clues.orcaTask } : {}), at: new Date(now).toISOString() };
	const kept = Object.values(coordinating.entry.peerLinks ?? {}).filter((other) => other.sessionId !== facts.sessionId && now - Date.parse(other.at) < EARLY_LINK_TTL_MS);
	const links = [link, ...kept.sort((first, second) => second.at.localeCompare(first.at))].slice(0, MAX_EARLY_LINKS);
	return withOwnerEntry(registry, coordinating.owner, { ...coordinating.entry, peerLinks: Object.fromEntries(links.map((each) => [each.sessionId, each])) });
}

/** The trace folders of a peer: its tasks' plan (or the project, for a project's own tasks), and its owner's folder when that is a project. */
export function peerTraceFolders(base: string, peer: Pick<PeerEntry, 'owner' | 'taskPlan'>): string[] {
	const project = projectOfScope(peer.taskPlan);
	if (project) return [projectDir(base, project)];
	return [extraPlanDir(base, peer.taskPlan), ...(peer.owner.kind === 'project' ? [projectDir(base, peer.owner.id)] : [])];
}

/**
 * Drops every peer whose latest dispatch Orca reports closed (`latestOf` answers for the peers the caller asked Orca about), under the registry
 * lock, with its child-worktree pointer, and records `peer.drop` in its trace with its opener as the session, as `peer.link` does. -> the peers
 * dropped.
 */
export function dropClosedPeers(stateDir: string, base: string, checkout: string, latestOf: (peer: PeerEntry) => WorkerObservation | null | undefined): PeerEntry[] {
	const dropped: PeerEntry[] = [];
	updateRegistry(stateDir, (registry) => {
		dropped.length = 0;
		const closed = allPeers(registry).filter((peer) => {
			// A delegated session is ended only by peers.ts close: its report stays readable after Orca settled its worker.
			if (peer.delegate) return false;
			const latest = latestOf(peer);
			// Only Orca's view of the dispatch the registry holds as latest: a follow-up recorded since then is a live worker again.
			return latest?.dispatchId === peer.dispatchIds.at(-1) && isClosedWorker(latest);
		});
		dropped.push(...closed);
		return closed.length ? closed.reduce(withoutClosedPeer, registry) : null;
	});
	for (const peer of dropped) {
		if (peer.worktree !== 'current') removeChildPointer(checkout, peer.worktree);
		const what = peer.role === 'plan-session' ? `plan session for plan ${peer.plan}` : `peer for ${peerTasksLabel(peer.taskPlan)}, ${peer.tasks.join(', ')}`;
		for (const folder of peerTraceFolders(base, peer)) appendTraceEvent(folder, { trace: peer.trace, plan: peer.taskPlan, actor: 'agent', session: peer.openedBy, action: 'peer.drop', target: `peer:${peer.key}`, detail: `${what}: Orca closed it (terminal released), so it is no longer tracked` });
	}
	return dropped;
}

/** `peer.link` in the peer's trace, with its opener as the session: the main session that opened it is the one acting through it. */
export function tracePeerLink(base: string, peer: PeerEntry, sessionId: string, clue: LinkClue | 'receipt'): void {
	for (const folder of peerTraceFolders(base, peer)) appendTraceEvent(folder, { trace: peer.trace, plan: peer.taskPlan, actor: 'agent', session: peer.openedBy, action: 'peer.link', target: `peer:${peer.key}`, detail: `session ${sessionId} linked (by ${clue})${peer.role === 'plan-session' ? `: plan ${peer.plan}'s plan session` : `: tasks ${peer.tasks.join(', ')} running`}` });
}

/**
 * Marks a task peer's tasks running in plan.json through `plan.ts start --peer`, run as its own process (the hooks may not import the CLI), with
 * the opener as the session and the peer's trace. Returns whether plan.ts accepted it.
 */
export function markPeerTasksRunning(base: string, peer: PeerEntry, sessionId: string, env: NodeJS.ProcessEnv = process.env): boolean {
	if (peer.role !== 'task-peer' || peer.tasks.length === 0) return true;
	const project = projectOfScope(peer.taskPlan);
	const scope = project ? ['--project', project] : ['--plan', peer.taskPlan];
	const started = spawnSync(process.execPath, [cliPath('plan'), ...scope, 'start', ...peer.tasks, '--peer', sessionId, '--session', peer.openedBy, '--trace', peer.trace], { env: { ...env, DASHBOARD_DATA_DIR: base }, encoding: 'utf8', timeout: 30000 });
	return started.status === 0;
}
