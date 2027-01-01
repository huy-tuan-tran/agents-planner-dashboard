// Peer sessions on the pages (specs/addons/peers.md): Orca's live state of each peer, polled once per owner while a page
// that shows its peers is open and kept in memory only; the peers each page shows; a peer session's transcript, read only; and Show in Orca.
// Peers are watch-only: nothing here types into one.
// The poll runs only the reader's `orca orchestration` commands (worker-list, worker-show, task-list), without the caller's Orca identity
// (packages/core/src/integrations/orca-orchestration.ts). It writes the registry only to record what Orca already decided: a follow-up dispatch
// of a peer (`send` to a finished worker), the receipt of a reservation whose start had an unknown outcome, found by its task title, and a
// worker Orca closed, dropped as peers.ts status drops it (no longer tracked); the sessions those name that announced themselves early are
// joined then, as peers.ts open joins them to a receipt.

import { statSync } from 'node:fs';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { effectivePeerState, peerCounts, peerTaskTitle, unfinishedTasksOnDisk, type UnfinishedTasks } from '@agent-planner/core/domain/peer-state.ts';
import { ORCA_IDENTITY_VARIABLES, listRunWorkers, readTaskList, runOrchestration, showWorker } from '@agent-planner/core/integrations/orca-orchestration.ts';
import { TERMINAL_HANDLE_RE, createOrcaTransport } from '@agent-planner/core/integrations/transports.ts';
import { errorMessage } from '@agent-planner/core/storage/fs-safe.ts';
import { chatHostKey } from '@agent-planner/core/integrations/daemon.ts';
import { projectOfScope } from '@agent-planner/core/storage/locations.ts';
import { planExists } from '@agent-planner/core/storage/plans.ts';
import { plansOfProject } from '@agent-planner/core/storage/projects.ts';
import { SESSION_ID_RE, allPeers, joinEarlyLinks, ownerEntry, peerByKey, readRegistry, sessionState, transcriptMtime, transcriptPath, updateRegistry, withPeer } from '@agent-planner/core/storage/sessions.ts';
import { dropClosedPeers, linkPeerSession, markPeerTasksRunning, tracePeerLink } from '@agent-planner/core/integrations/peer-link.ts';
import { rootPlanOf } from '@agent-planner/core/storage/subplans.ts';
import type { MainSessionOwner, PeerEntry, PeerLink, SessionRegistry, WorkerObservation } from '@agent-planner/core/types/sessions.ts';
import { ChatRowLog, withImageDataCap } from '../../chat-rows.ts';
import { windowState } from './peer-window.ts';
import { gap } from '../../config.ts';
import { guardedJsonBody, sendJson } from '../../http.ts';
import { pageFromRequest, unknownPage } from '../../page-ref.ts';
import { execFileAsync, hasPlanClients } from '../../state.ts';
import type { DashboardContext } from '../../context.ts';
import { dashboardEnv, peerPollMs } from '../../switches.ts';
import { readTranscriptLines } from '../../transcript.ts';
import type { PeerChatReply, PeerCounts, PeerSummary, PlanRuntime } from '../../types.ts';

const ORCA_BIN = process.env.DASHBOARD_ORCA_BIN || 'orca';
const READER = { caller: 'reader' } as const;

// --- which peers a page shows ------------------------------------------------------------------------------------------------

/**
 * The peers a page shows: a project page every peer of the project's plans (and any its main session opened); a root plan's page its plan session
 * peer and every task peer of it and its sub plans; a sub plan's page the task peers of its own tasks.
 */
export function peersForPage(page: PlanRuntime, registry: SessionRegistry): PeerEntry[] {
	const peers = allPeers(registry);
	const { ctx } = page;
	if (page.project) {
		const roots = new Set(plansOfProject(ctx.dataDir, page.project));
		return peers.filter((peer) => (peer.owner.kind === 'project' && peer.owner.id === page.project) || roots.has(peer.plan));
	}
	const root = rootPlanOf(ctx.dataDir, page.id);
	return root === page.id ? peers.filter((peer) => peer.plan === root) : peers.filter((peer) => peer.role === 'task-peer' && peer.taskPlan === page.id);
}

/**
 * The task ids of a plan that are not done, from the plan's runtime (null when this dashboard holds none, 'gone' when the plan was deleted); a
 * project's own tasks (`project:<id>`, a project task peer's) are read from its plan.json on disk.
 */
export const unfinishedTasksOf = (ctx: DashboardContext): UnfinishedTasks => (plan) => {
	if (projectOfScope(plan)) return unfinishedTasksOnDisk(ctx.dataDir)(plan);
	if (!planExists(ctx.dataDir, plan)) return 'gone';
	const runtime = ctx.plans.get(plan);
	return runtime ? new Set(runtime.state.tasks.filter((task) => task.status !== 'done').map((task) => String(task.id))) : null;
};

/** The owner's peers that still count (a launch, or a task not done): "Continue in chat" waits for them. */
export function unfinishedPeersOf(ctx: DashboardContext, owner: MainSessionOwner, registry: SessionRegistry = readRegistry(ctx.stateDir)): PeerEntry[] {
	return Object.values(ownerEntry(registry, owner)?.peers ?? {}).filter((peer) => peerCounts(peer, unfinishedTasksOf(ctx)));
}

// --- Orca's live state, in memory -------------------------------------------------------------------------------------------

/** One owner's last poll: when, whether Orca answered, and each dispatch of its Run as Orca reported it. */
export interface OwnerLive {
	polledAt: number;
	reachable: boolean;
	workers: Map<string, WorkerObservation>;
}


/** The owners whose peers an open page shows. */
function ownersWithOpenPages(ctx: DashboardContext, registry: SessionRegistry): MainSessionOwner[] {
	const owners = new Map<string, MainSessionOwner>();
	for (const page of [...ctx.plans.values(), ...ctx.live.projects.values()]) {
		if (!hasPlanClients(ctx, page.id)) continue;
		for (const peer of peersForPage(page, registry)) owners.set(chatHostKey(peer.owner), peer.owner);
	}
	return [...owners.values()];
}

/** A follow-up or a found receipt, to write onto its peer. */
type PeerUpdate = { key: string; change: (peer: PeerEntry) => PeerEntry | null };

/**
 * Follow-ups: a dispatch no peer recorded whose `followUpOf` is one of a peer's dispatches joins that peer (a chain of follow-ups joins in order).
 * worker-list's rows do not say `followUpOf`, so each unrecorded dispatch is shown in full once.
 */
async function followUps(ctx: DashboardContext, peers: readonly PeerEntry[], workers: Map<string, WorkerObservation>): Promise<PeerUpdate[]> {
	const owning = new Map<string, string>(peers.flatMap((peer) => peer.dispatchIds.map((dispatch): [string, string] => [dispatch, peer.key])));
	const unrecorded: WorkerObservation[] = [];
	for (const worker of workers.values()) {
		if (owning.has(worker.dispatchId)) continue;
		let full = ctx.peers.shownDispatches.get(worker.dispatchId);
		if (!full) {
			full = (await showWorker(worker.dispatchId, READER)) ?? undefined;
			if (full) ctx.peers.shownDispatches.set(worker.dispatchId, full);
		}
		if (full?.followUpOf) unrecorded.push(full);
	}
	const updates: PeerUpdate[] = [];
	for (let joined = true; joined; ) {
		joined = false;
		for (const worker of unrecorded) {
			const key = worker.followUpOf ? owning.get(worker.followUpOf) : undefined;
			if (!key || owning.has(worker.dispatchId)) continue;
			owning.set(worker.dispatchId, key);
			joined = true;
			const terminal = workers.get(worker.dispatchId)?.terminal ?? worker.terminal;
			updates.push({ key, change: (peer) => (peer.dispatchIds.includes(worker.dispatchId) ? null : { ...peer, dispatchIds: [...peer.dispatchIds, worker.dispatchId], ...(terminal ? { terminal } : {}) }) });
		}
	}
	return updates;
}

/** Unknown reservations Orca did start: found by their task title in `task-list --run`, then their dispatch by its task id. */
async function foundReceipts(run: string, peers: readonly PeerEntry[], workers: Map<string, WorkerObservation>, now: number): Promise<PeerUpdate[]> {
	const unknown = peers.filter((peer) => effectivePeerState(peer, now) === 'unknown' && peer.dispatchIds.length === 0);
	if (!unknown.length) return [];
	const tasks = readTaskList(await runOrchestration({ command: 'task-list', run }, READER));
	if (!tasks) return [];
	return unknown.flatMap((peer): PeerUpdate[] => {
		const task = tasks.find((row) => row.title === peerTaskTitle(peer));
		const worker = task ? [...workers.values()].find((candidate) => candidate.taskId === task.id) : undefined;
		if (!task || !worker) return [];
		return [{ key: peer.key, change: (stored) => (effectivePeerState(stored, now) !== 'unknown' ? null : { ...stored, state: 'opened', orcaTask: task.id, dispatchIds: [worker.dispatchId], ...(worker.terminal ? { terminal: worker.terminal } : {}) }) }];
	});
}

/**
 * The registry with the early links a peer's new dispatch or terminal names joined to it (a follow-up whose new session prompted before the poll
 * adopted it), and a plan session peer registered as its plan's session for the latest one. Each join is added to `joins`.
 */
function joinedEarlyLinks(registry: SessionRegistry, key: string, joins: { peer: PeerEntry; links: PeerLink[] }[]): SessionRegistry {
	const joined = joinEarlyLinks(registry, key);
	const peer = peerByKey(joined.registry, key);
	const latest = joined.joined.at(-1);
	if (!peer || !latest) return joined.registry;
	if (peer.role !== 'plan-session') {
		joins.push({ peer, links: joined.joined });
		return joined.registry;
	}
	const linked = linkPeerSession(joined.registry, peer, latest, { lastActivityOf: (sessionId) => transcriptMtime(sessionId) });
	joins.push({ peer: linked.peer, links: joined.joined });
	return linked.registry ?? joined.registry;
}

/** One owner's poll: worker-list over its Run, worker-show for active workers, then the rare registry write. -> whether anything shown changed. */
async function pollOwner(ctx: DashboardContext, owner: MainSessionOwner, now: number): Promise<boolean> {
	const key = chatHostKey(owner);
	const entry = ownerEntry(readRegistry(ctx.stateDir), owner);
	const run = entry?.orcaRun;
	const peers = Object.values(entry?.peers ?? {});
	if (!run || !peers.length) return false;
	const before = signature(ctx, peers, now);
	const listed = await listRunWorkers(run, READER);
	if (!listed) {
		ctx.peers.ownerLive.set(key, { polledAt: now, reachable: false, workers: ctx.peers.ownerLive.get(key)?.workers ?? new Map() });
		return before !== signature(ctx, peers, now);
	}
	const workers = new Map(listed.map((worker) => [worker.dispatchId, worker]));
	for (const peer of peers) {
		const latest = peer.dispatchIds.at(-1);
		const row = latest ? workers.get(latest) : undefined;
		if (!row || row.state === 'succeeded' || row.state === 'failed') continue;
		const full = await showWorker(row.dispatchId, READER);
		if (full) workers.set(row.dispatchId, { ...row, ...full });
	}
	const updates = [...(await followUps(ctx, peers, workers)), ...(await foundReceipts(run, peers, workers, now))];
	if (updates.length) {
		const joins: { peer: PeerEntry; links: PeerLink[] }[] = [];
		updateRegistry(ctx.stateDir, (registry) => {
			joins.length = 0;
			let next: SessionRegistry | null = null;
			for (const update of updates) {
				const stored = peerByKey(next ?? registry, update.key);
				const changed = stored ? update.change(stored) : null;
				if (!changed) continue;
				next = withPeer(next ?? registry, changed) ?? next;
				if (next) next = joinedEarlyLinks(next, changed.key, joins);
			}
			return next;
		});
		// As peers.ts open does with a receipt: each session that announced itself before the poll saw its dispatch is linked now.
		for (const { peer, links } of joins) {
			for (const link of links) {
				tracePeerLink(ctx.dataDir, peer, link.sessionId, 'receipt');
				markPeerTasksRunning(ctx.dataDir, peer, link.sessionId, dashboardEnv(ctx));
			}
		}
	}
	const dropped = dropClosedPeers(ctx.stateDir, ctx.dataDir, ctx.repoRoot, (peer) => (chatHostKey(peer.owner) === key ? workers.get(peer.dispatchIds.at(-1) ?? '') : undefined));
	for (const peer of dropped) ctx.peers.lastKnown.delete(peer.key);
	ctx.peers.ownerLive.set(key, { polledAt: now, reachable: true, workers });
	const after = Object.values(ownerEntry(readRegistry(ctx.stateDir), owner)?.peers ?? {});
	for (const peer of after) ctx.peers.lastKnown.set(peer.key, windowState(peer, workers.get(peer.dispatchIds.at(-1) ?? ''), now));
	return updates.length > 0 || dropped.length > 0 || before !== signature(ctx, after, now);
}

/** What the windows show of these peers, as one string: a poll that leaves it unchanged pushes nothing. */
const signature = (ctx: DashboardContext, peers: readonly PeerEntry[], now: number): string => JSON.stringify(peers.map((peer) => summarize(ctx, peer, now)));

/**
 * Polls each owner an open page shows peers of, at most every peerPollMs (a dashboard's switch), never two polls of one owner at once. -> the owners whose windows
 * changed (the caller pushes their pages).
 */
export async function pollPeers(ctx: DashboardContext, now: number = Date.now()): Promise<MainSessionOwner[]> {
	const due = ownersWithOpenPages(ctx, readRegistry(ctx.stateDir)).filter((owner) => {
		const key = chatHostKey(owner);
		return !ctx.peers.polling.has(key) && now - (ctx.peers.ownerLive.get(key)?.polledAt ?? 0) >= peerPollMs(ctx);
	});
	const changed = await Promise.all(
		due.map(async (owner) => {
			const key = chatHostKey(owner);
			ctx.peers.polling.add(key);
			try {
				return (await pollOwner(ctx, owner, now)) ? [owner] : [];
			} catch (err) {
				console.error(`[dashboard] polling the peers of ${key} failed:`, errorMessage(err));
				return [];
			} finally {
				ctx.peers.polling.delete(key);
			}
		}),
	);
	return changed.flat();
}

/** The pages that show an owner's peers: each plan its peers work for (with its sub plans) and its project. */
export function pagesShowing(ctx: DashboardContext, owner: MainSessionOwner, registry: SessionRegistry = readRegistry(ctx.stateDir)): PlanRuntime[] {
	const peers = Object.values(ownerEntry(registry, owner)?.peers ?? {});
	return [...ctx.plans.values(), ...ctx.live.projects.values()].filter((page) => peersForPage(page, registry).some((peer) => peers.some((own) => own.key === peer.key)));
}

// --- the payload ------------------------------------------------------------------------------------------------------------

/** A transcript's last change, rounded down to the minute so a working peer does not change the payload every second. */
function lastActivityOf(peer: PeerEntry): string | null {
	const session = peer.sessionIds.at(-1);
	const file = session ? peerTranscript(peer, session) : null;
	if (!file) return null;
	try {
		return new Date(Math.floor(statSync(file).mtimeMs / 60000) * 60000).toISOString();
	} catch {
		return null;
	}
}

function summarize(ctx: DashboardContext, peer: PeerEntry, now: number): PeerSummary {
	const known = ctx.peers.ownerLive.get(chatHostKey(peer.owner));
	const latest = known?.workers.get(peer.dispatchIds.at(-1) ?? '');
	const state = known && !known.reachable ? (ctx.peers.lastKnown.get(peer.key) ?? windowState(peer, latest, now)) : windowState(peer, latest, now);
	return {
		short: peer.key.slice(0, 8),
		role: peer.role,
		owner: peer.owner,
		plan: peer.plan,
		taskPlan: peer.taskPlan,
		tasks: peer.tasks,
		// A delegated session works in an existing worktree, not the opener's: the window names that folder.
		worktree: peer.delegate ? path.basename(peer.delegate.folder) : peer.worktree,
		...(peer.repo && { repo: peer.repo }),
		mode: peer.mode,
		sessions: peer.sessionIds,
		state,
		reachable: known?.reachable ?? true,
		lastActivityAt: lastActivityOf(peer),
		unfinished: peerCounts(peer, unfinishedTasksOf(ctx), now),
		canShow: peer.mode === 'terminal' && TERMINAL_HANDLE_RE.test(peer.terminal ?? ''),
	};
}

/** The peers a page shows, as their windows show them: unfinished first, then by when they were opened. */
export function peerSummaries(page: PlanRuntime, registry: SessionRegistry = readRegistry(page.ctx.stateDir), now: number = Date.now()): PeerSummary[] {
	const peers = [...peersForPage(page, registry)].sort((a, b) => (a.openedAt < b.openedAt ? -1 : 1));
	// A closed peer the poll has not dropped yet (Orca's view is newer than the registry's) is not shown either.
	const summaries = peers.map((peer) => summarize(page.ctx, peer, now)).filter((peer) => peer.state !== 'closed');
	return [...summaries.filter((peer) => peer.unfinished), ...summaries.filter((peer) => !peer.unfinished)];
}

/** A plan's peer count for the plan list and the header; undefined with no unfinished peer. */
export function peerCountsOf(page: PlanRuntime, registry: SessionRegistry, now: number = Date.now()): PeerCounts | undefined {
	const open = peerSummaries(page, registry, now).filter((peer) => peer.unfinished);
	return open.length ? { open: open.length, waiting: open.filter((peer) => peer.state === 'waiting').length } : undefined;
}

// --- a peer's transcript, read only -----------------------------------------------------------------------------------------

/** The peer a page shows that this session is linked to, or null (another plan's peer, an id no peer has, a malformed id). */
function visiblePeerOfSession(page: PlanRuntime, sessionId: string, registry: SessionRegistry): PeerEntry | null {
	if (!SESSION_ID_RE.test(sessionId)) return null;
	return peersForPage(page, registry).find((peer) => peer.sessionIds.includes(sessionId)) ?? null;
}

/**
 * The transcript of one of a peer's sessions: the path its hook input named (a child worktree writes to its own ~/.claude/projects/<slug>/), when
 * it is that session's file, else Claude Code's projects folder searched by id.
 */
function peerTranscript(peer: PeerEntry, sessionId: string): string | null {
	const named = peer.transcriptPaths.find((file) => path.isAbsolute(file) && path.basename(file) === `${sessionId}.jsonl`);
	if (named) {
		try {
			if (statSync(named).isFile()) return named;
		} catch {
			// gone: search by id below
		}
	}
	return transcriptPath(sessionId);
}

/** The transcript file of a session of a peer the page shows, or null (a peer of another page, an unknown or malformed id, no file). */
export function peerSessionTranscript(page: PlanRuntime, sessionId: string): string | null {
	const peer = visiblePeerOfSession(page, sessionId, readRegistry(page.ctx.stateDir));
	return peer ? peerTranscript(peer, sessionId) : null;
}

/** What this server has read of one peer session's transcript. Keyed by session id; the least recently read goes first past the cap. */
export interface PeerChat {
	file: string | null;
	offset: number;
	epoch: string;
	log: ChatRowLog;
}

const PEER_CHATS_KEPT = 16;
const SERVER_EPOCH = Math.random().toString(16).slice(2, 10);

function peerChatOf(ctx: DashboardContext, sessionId: string): PeerChat {
	const kept = ctx.peers.chats.get(sessionId);
	ctx.peers.chats.delete(sessionId);
	const chat = kept ?? { file: null, offset: 0, epoch: `${SERVER_EPOCH}-${sessionId.slice(0, 8)}`, log: new ChatRowLog() };
	ctx.peers.chats.set(sessionId, chat);
	for (const oldest of ctx.peers.chats.keys()) {
		if (ctx.peers.chats.size <= PEER_CHATS_KEPT) break;
		ctx.peers.chats.delete(oldest);
	}
	return chat;
}

/** GET /api/chat?plan=<id>&session=<id>: a linked peer session of a peer the page shows, or null when it is none. */
export function peerChatPayload(page: PlanRuntime, sessionId: string, { since = 0, epoch = '' }: { since?: number; epoch?: string } = {}): PeerChatReply | null {
	const peer = visiblePeerOfSession(page, sessionId, readRegistry(page.ctx.stateDir));
	if (!peer) return null;
	const chat = peerChatOf(page.ctx, sessionId);
	chat.file ??= peerTranscript(peer, sessionId);
	if (chat.file) {
		const { lines, nextOffset } = readTranscriptLines(chat.file, chat.offset);
		chat.offset = nextOffset;
		for (const line of lines) chat.log.ingestLine(line);
	}
	let mtime: number | null = null;
	try {
		mtime = chat.file ? statSync(chat.file).mtimeMs : null;
	} catch {
		mtime = null;
	}
	const reset = epoch !== chat.epoch;
	return { session: sessionId, state: sessionState(mtime), epoch: chat.epoch, reset, rows: withImageDataCap(reset ? chat.log.rows() : chat.log.since(since)) };
}

/** Whether a session id is a registered peer's (the chat's send, key and screen refuse one: peers are watch-only). */
export function isPeerSession(ctx: DashboardContext, sessionId: unknown): boolean {
	return typeof sessionId === 'string' && SESSION_ID_RE.test(sessionId) && allPeers(readRegistry(ctx.stateDir)).some((peer) => peer.sessionIds.includes(sessionId));
}

// --- Show in Orca --------------------------------------------------------------------------------------------------------------

export const PEER_SHOW_MIN_GAP_MS = gap(1000);
/** The server inherits the main session's environment; Orca reads its terminal handle as the caller, so Show in Orca's calls drop it. */
const withoutOrcaIdentity = (): NodeJS.ProcessEnv => Object.fromEntries(Object.entries(process.env).filter(([name]) => !ORCA_IDENTITY_VARIABLES.some((identity) => identity === name)));
const runOrca = (args: readonly string[]) => execFileAsync(ORCA_BIN, args, { timeout: 15000, env: withoutOrcaIdentity() });
const orcaTerminals = createOrcaTransport(runOrca);

/**
 * POST /api/peers/show { plan | project, session }: switches Orca to a peer's terminal, on the user's click only. The terminal is found again by
 * the peer's pane, then its handle (handles go stale when Orca restarts), checked as a terminal handle; a chat-mode peer has none to show.
 */
export async function handlePeerShow(ctx: DashboardContext, req: IncomingMessage, res: ServerResponse): Promise<void> {
	const body = await guardedJsonBody(req, res);
	if (!body) return;
	const page = pageFromRequest(ctx, body);
	if (!page) return sendJson(res, 404, { error: unknownPage(body) });
	const sessionId = typeof body.session === 'string' ? body.session : '';
	const registry = readRegistry(ctx.stateDir);
	const peer = visiblePeerOfSession(page, sessionId, registry);
	if (!peer) return sendJson(res, 404, { error: 'no peer of this page has that session' });
	if (peer.mode === 'chat') return sendJson(res, 409, { error: 'this peer runs as an Orca chat: open it from Orca\'s chat list' });
	const now = Date.now();
	if (now - (ctx.limits.peerShow.get(page.id) ?? 0) < PEER_SHOW_MIN_GAP_MS) return sendJson(res, 429, { error: 'wait a moment before switching again' });
	ctx.limits.peerShow.set(page.id, now);
	const resolved = await orcaTerminals.resolve({ sessionId, terminal: peer.terminal ?? null, pane: peer.pane });
	if ('error' in resolved) return sendJson(res, 409, { error: resolved.error.replace('the main session terminal', 'the peer\'s terminal').replace(/: run `remind\.ts --register-main`.*$/, '') });
	if (!TERMINAL_HANDLE_RE.test(resolved.target)) return sendJson(res, 409, { error: 'the peer\'s terminal handle is not an Orca terminal' });
	const switched = await runOrca(['terminal', 'switch', '--terminal', resolved.target, '--json']);
	if (!switched.ok) return sendJson(res, 502, { error: 'Orca did not switch to the peer\'s terminal' });
	return sendJson(res, 200, { done: true });
}
