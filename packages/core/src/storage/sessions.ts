// Which Claude session is the MAIN session of which plan or project, and is it still alive.
// The registry (.runtime/sessions.json) maps root plan id -> its plan session and project id -> the project's main session, so a plan follows
// its session. A crashed session leaves a stale entry; a terminal session's liveness is read from its
// transcript file mtime (Claude Code appends to it while the session works), a chat session's from
// its host process (mainSessionLiveness), and a new session may take over a plan or project whose session is not alive.
// Who handles a plan (its nudges, Complete notices, direct notes, chat, reminders) is decided in one place: mainSessionFor.
// An owner's entry also holds its Orca run and the peer sessions its main session opened (peers.ts); those stay with the owner when another
// session takes it over.

import { existsSync, readdirSync, statSync, mkdirSync } from 'node:fs';
import { readJsonFile, withFileLock, writeFileAtomic } from './fs-safe.ts';
import os from 'node:os';
import path from 'node:path';
import type { DelegateHost, LivenessProbe, MainSessionEntry, MainSessionOwner, OwnerLookup, PeerDelegate, PeerEntry, PeerLink, PeerRole, PeerState, ProjectRegistrationRequest, RegistrationBase, RegistrationRequest, RegistrationResult, ResolvedMainSession, SessionRegistry, SessionState } from '../types/sessions.ts';
import { jsonObject, objectFields } from './json-fields.ts';
import { projectOf } from './membership.ts';
import { PEER_KEY_RE } from './peer-ids.ts';
import { extraPlanDir, readPlanMeta } from './plans.ts';
import { rootPlanOf } from './subplans.ts';
import { processRunning, terminalHoldsSession } from './session-holders.ts';

export { processRunning };

export const STALE_AFTER_MS = 15 * 60 * 1000;
export const SESSION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const readJson = (file: string) => readJsonFile(file, null);

export function registryPaths(stateDir: string): { file: string } {
	return { file: path.join(stateDir, 'sessions.json') };
}

export function readRegistry(stateDir: string): SessionRegistry {
	return parseRegistry(readJson(registryPaths(stateDir).file));
}

/** sessions.json's parsed JSON as a registry; anything unreadable reads as empty. */
export function parseRegistry(parsed: unknown): SessionRegistry {
	const data = objectFields(parsed);
	// sessions.json is written only through writeRegistry (the entries planRegistration builds, the worker session ids), so its contents are
	// trusted as written; whoever uses an entry to reach a terminal checks each field against its pattern first (transports.ts).
	const plans = withPeerFields((jsonObject(data?.plans) ?? {}) as Record<string, MainSessionEntry>);
	const projects = withPeerFields((jsonObject(data?.projects) ?? {}) as Record<string, MainSessionEntry>);
	const workers = data?.workers;
	return { plans, projects, workers: Array.isArray(workers) ? (workers as string[]) : [] };
}

// --- peer fields on an owner entry ----------------------------------------------------------------------------------------

const PEER_ROLES: readonly PeerRole[] = ['plan-session', 'task-peer'];
const PEER_STATES: readonly PeerState[] = ['launching', 'opened', 'unknown'];
const OWNER_KINDS: readonly MainSessionOwner['kind'][] = ['plan', 'project'];

const stringList = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []);
const isOneOf = <T extends string>(options: readonly T[], value: unknown): value is T => options.some((option) => option === value);

const DELEGATE_HOSTS: readonly DelegateHost[] = ['orca', 'tmux', 'herdr', 'background'];

/** A stored delegate whose host and folder hold; `close` checks each id again before it reaches a command. */
function isDelegate(value: unknown): value is PeerDelegate {
	const fields = objectFields(value);
	return Boolean(fields && isOneOf(DELEGATE_HOSTS, fields.host) && typeof fields.folder === 'string' && path.isAbsolute(fields.folder) && typeof fields.branch === 'string' && typeof fields.name === 'string');
}

/**
 * One stored peer, or null when its identity is unreadable. The registry is written only by writeRegistry, so this guards against a hand edit
 * or a half-written field, not an attacker: the identity fields must hold, the lists default to empty.
 */
function parsePeer(key: string, value: unknown): PeerEntry | null {
	const fields = objectFields(value);
	const owner = objectFields(fields?.owner);
	if (!fields || !owner || !PEER_KEY_RE.test(key) || fields.key !== key) return null;
	if (!isOneOf(OWNER_KINDS, owner.kind) || typeof owner.id !== 'string' || !isOneOf(PEER_ROLES, fields.role) || !isOneOf(PEER_STATES, fields.state)) return null;
	if (typeof fields.plan !== 'string' || typeof fields.openedBy !== 'string') return null;
	const { repo, delegate, ...peer } = value as PeerEntry;
	return {
		...peer,
		...(typeof repo === 'string' && { repo }),
		...(isDelegate(delegate) && { delegate }),
		owner: { kind: owner.kind, id: owner.id },
		taskPlan: typeof fields.taskPlan === 'string' ? fields.taskPlan : fields.plan,
		tasks: stringList(fields.tasks),
		dispatchIds: stringList(fields.dispatchIds),
		worktree: typeof fields.worktree === 'string' ? fields.worktree : 'current',
		mode: fields.mode === 'chat' ? 'chat' : 'terminal',
		sessionIds: stringList(fields.sessionIds),
		transcriptPaths: stringList(fields.transcriptPaths),
	};
}

function parsePeerLink(sessionId: string, value: unknown): PeerLink | null {
	const fields = objectFields(value);
	return fields && SESSION_ID_RE.test(sessionId) && fields.sessionId === sessionId ? (value as PeerLink) : null;
}

/** The readable items of a stored map; an item `parse` rejects is left out. */
function parsedMap<T>(value: unknown, parse: (key: string, item: unknown) => T | null): Record<string, T> {
	const parsed: Record<string, T> = {};
	for (const [key, item] of Object.entries(jsonObject(value) ?? {})) {
		const read = parse(key, item);
		if (read) parsed[key] = read;
	}
	return parsed;
}

/** Each entry's Orca run, peers and early links, read field by field; an entry without them stays as it was written. */
function withPeerFields(entries: Record<string, MainSessionEntry>): Record<string, MainSessionEntry> {
	const parsed: Record<string, MainSessionEntry> = {};
	for (const [id, entry] of Object.entries(entries)) {
		const { orcaRun, peers, peerLinks, ...rest } = entry;
		const peerMap = parsedMap(peers, parsePeer);
		const linkMap = parsedMap(peerLinks, parsePeerLink);
		parsed[id] = { ...rest, ...(typeof orcaRun === 'string' ? { orcaRun } : {}), ...(Object.keys(peerMap).length ? { peers: peerMap } : {}), ...(Object.keys(linkMap).length ? { peerLinks: linkMap } : {}) };
	}
	return parsed;
}

/** The fields an owner keeps whoever its main session is: its Orca run, its peers and their early links. */
export function peerFieldsOf(entry: MainSessionEntry | undefined): Pick<MainSessionEntry, 'orcaRun' | 'peers' | 'peerLinks'> {
	if (!entry) return {};
	return { ...(entry.orcaRun ? { orcaRun: entry.orcaRun } : {}), ...(entry.peers ? { peers: entry.peers } : {}), ...(entry.peerLinks ? { peerLinks: entry.peerLinks } : {}) };
}

/** The owner's entry in the registry, or undefined. */
export function ownerEntry(registry: SessionRegistry, owner: MainSessionOwner): MainSessionEntry | undefined {
	return (owner.kind === 'plan' ? registry.plans : registry.projects)[owner.id];
}

/** The registry with the owner's entry replaced (the maps are copied, never changed in place). */
export function withOwnerEntry(registry: SessionRegistry, owner: MainSessionOwner, entry: MainSessionEntry): SessionRegistry {
	return owner.kind === 'plan' ? { ...registry, plans: { ...registry.plans, [owner.id]: entry } } : { ...registry, projects: { ...registry.projects, [owner.id]: entry } };
}

/** Every peer in the registry, whatever its owner. */
export function allPeers(registry: SessionRegistry): PeerEntry[] {
	return [...Object.values(registry.plans), ...Object.values(registry.projects)].flatMap((entry) => Object.values(entry.peers ?? {}));
}

/** The peer with this key, or null. */
export function peerByKey(registry: SessionRegistry, key: string): PeerEntry | null {
	return allPeers(registry).find((peer) => peer.key === key) ?? null;
}

/** The peer this Claude session is linked to, or null. */
export function peerOfSession(registry: SessionRegistry, sessionId: string): PeerEntry | null {
	return allPeers(registry).find((peer) => peer.sessionIds.includes(sessionId)) ?? null;
}

/** The registry with this peer written onto its owner's entry; null when the owner has no entry (nothing to hang it on). */
export function withPeer(registry: SessionRegistry, peer: PeerEntry): SessionRegistry | null {
	const entry = ownerEntry(registry, peer.owner);
	return entry ? withOwnerEntry(registry, peer.owner, { ...entry, peers: { ...entry.peers, [peer.key]: peer } }) : null;
}

/** The peer with one more Claude session linked: its id, and its terminal, pane and transcript when the link names them. */
export function linkSession(peer: PeerEntry, link: Pick<PeerLink, 'sessionId' | 'terminal' | 'pane' | 'transcriptPath'>): PeerEntry {
	const transcriptPaths = link.transcriptPath && !peer.transcriptPaths.includes(link.transcriptPath) ? [...peer.transcriptPaths, link.transcriptPath] : peer.transcriptPaths;
	const sessionIds = peer.sessionIds.includes(link.sessionId) ? peer.sessionIds : [...peer.sessionIds, link.sessionId];
	return { ...peer, sessionIds, transcriptPaths, ...(link.terminal ? { terminal: link.terminal } : {}), ...(link.pane ? { pane: link.pane } : {}) };
}

/**
 * Moves the owner's early links that name this peer (its Orca task, or its terminal) onto it, oldest first: a worker whose first prompt came
 * before its receipt was recorded. Returns the registry and the links it joined.
 */
export function joinEarlyLinks(registry: SessionRegistry, key: string): { registry: SessionRegistry; joined: PeerLink[] } {
	const peer = peerByKey(registry, key);
	const entry = peer ? ownerEntry(registry, peer.owner) : undefined;
	if (!peer || !entry?.peerLinks) return { registry, joined: [] };
	const names = (link: PeerLink) => (link.orcaTask !== undefined && link.orcaTask === peer.orcaTask) || (link.terminal !== undefined && link.terminal === peer.terminal);
	// A session that holds a main role is never a peer's, whatever it announced: its link is dropped, not joined.
	const mainRole = (link: PeerLink) => rolesOf(registry, link.sessionId).length > 0;
	const joined = Object.values(entry.peerLinks).filter((link) => names(link) && !mainRole(link)).sort((first, second) => first.at.localeCompare(second.at));
	const remaining = Object.fromEntries(Object.entries(entry.peerLinks).filter(([, link]) => !names(link)));
	if (Object.keys(remaining).length === Object.keys(entry.peerLinks).length) return { registry, joined: [] };
	const linked = joined.reduce(linkSession, peer);
	const { peerLinks: _joined, ...rest } = entry;
	const next: MainSessionEntry = { ...rest, peers: { ...entry.peers, [key]: linked }, ...(Object.keys(remaining).length ? { peerLinks: remaining } : {}) };
	return { registry: withoutWorkers(withOwnerEntry(registry, peer.owner, next), joined.map((link) => link.sessionId)), joined };
}

/** The registry with these sessions no longer marked dispatched workers: a session linked to a peer gets its peer line, or a plan's reminder. */
export function withoutWorkers(registry: SessionRegistry, sessionIds: readonly string[]): SessionRegistry {
	return registry.workers.some((id) => sessionIds.includes(id)) ? { ...registry, workers: registry.workers.filter((id) => !sessionIds.includes(id)) } : registry;
}

/** The registry without the peer `key` (whichever owner holds it); the same registry when no owner does. */
export function withoutPeer(registry: SessionRegistry, key: string): SessionRegistry {
	const peer = peerByKey(registry, key);
	const entry = peer ? ownerEntry(registry, peer.owner) : undefined;
	if (!peer || !entry?.peers) return registry;
	const { [key]: _dropped, ...peers } = entry.peers;
	const { peers: _old, ...rest } = entry;
	return withOwnerEntry(registry, peer.owner, Object.keys(peers).length ? { ...rest, peers } : rest);
}

/**
 * The registry without a closed peer and, for a plan session, without its plan's registration when that is the peer's own session and it holds no
 * peers of its own: a closed plan session hands its plan back to the project's main session at once, instead of reading as alive until its
 * transcript goes stale.
 */
export function withoutClosedPeer(registry: SessionRegistry, peer: PeerEntry): SessionRegistry {
	const next = withoutPeer(registry, peer.key);
	if (peer.role !== 'plan-session') return next;
	const registration = next.plans[peer.plan];
	if (!registration || !peer.sessionIds.includes(registration.sessionId)) return next;
	return withoutPlanRegistration(next, peer.plan);
}

/**
 * The registry without plan `plan`'s registration, which ends its plan session's role: a closed plan session peer (withoutClosedPeer) and
 * `plans.ts status <plan> done`. An entry that still holds peers is kept as it is: they live on it, and dropping it would forget workers that
 * may still run. Its main session closes them with peers.ts close; meanwhile the done plan reads as having no plan session once that session
 * is not alive (endedPlanSession).
 */
export function withoutPlanRegistration(registry: SessionRegistry, plan: string): SessionRegistry {
	const registration = registry.plans[plan];
	if (!registration || Object.keys(registration.peers ?? {}).length) return registry;
	const { [plan]: _ended, ...plans } = registry.plans;
	return { ...registry, plans };
}

export function writeRegistry(stateDir: string, registry: SessionRegistry): void {
	mkdirSync(stateDir, { recursive: true });
	writeFileAtomic(registryPaths(stateDir).file, `${JSON.stringify(registry, null, 2)}\n`);
}

/** Read-modify-write of the registry under a lock; `mutate(registry)` returns the new registry (or null to skip). */
export function updateRegistry(stateDir: string, mutate: (registry: SessionRegistry) => SessionRegistry | null): SessionRegistry | null {
	mkdirSync(stateDir, { recursive: true });
	return withFileLock(path.join(stateDir, '.sessions.lock'), () => {
		const next = mutate(readRegistry(stateDir));
		if (next) writeRegistry(stateDir, next);
		return next;
	});
}

export function defaultProjectsDir(): string {
	return process.env.CLAUDE_PROJECTS_DIR || path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects');
}

/** Where to look for a transcript: Claude Code's projects folder, or one folder to try first. */
export interface TranscriptSearch {
	projectsDir?: string;
	hintDir?: string;
}

// Where each transcript was last found, so a liveness check does not list the whole projects folder again. Only hits are kept, and one is used
// only while its file is still there.
/** Keeps, on every entry this session is the main session of, where its transcript is (the prompt hook's own input). */
export function recordMainTranscript(stateDir: string, sessionId: string, file: string | undefined): void {
	if (!file || !path.isAbsolute(file) || path.basename(file) !== `${sessionId}.jsonl`) return;
	const outdated = (registry: SessionRegistry) => [...Object.values(registry.plans), ...Object.values(registry.projects)].filter((entry) => entry.sessionId === sessionId && entry.transcriptPath !== file);
	if (!outdated(readRegistry(stateDir)).length) return;
	updateRegistry(stateDir, (registry) => {
		const entries = outdated(registry);
		for (const entry of entries) entry.transcriptPath = file;
		return entries.length ? registry : null;
	});
}

const foundTranscripts = new Map<string, string>();

// Absolute path of the session's transcript, or null when it cannot be found.
export function transcriptPath(sessionId: string, { projectsDir = defaultProjectsDir(), hintDir }: TranscriptSearch = {}): string | null {
	if (!SESSION_ID_RE.test(sessionId)) return null;
	const name = `${sessionId}.jsonl`;
	const hinted = hintDir ? path.join(hintDir, name) : '';
	if (hinted && existsSync(hinted)) return hinted;
	const key = `${projectsDir}\0${sessionId}`;
	const found = foundTranscripts.get(key);
	if (found && existsSync(found)) return found;
	let folders: string[] = [];
	try {
		folders = readdirSync(projectsDir);
	} catch {
		// no projects dir
	}
	for (const folder of folders) {
		const file = path.join(projectsDir, folder, name);
		if (!existsSync(file)) continue;
		foundTranscripts.set(key, file);
		return file;
	}
	return null;
}

// mtime (ms) of the session's transcript, or null when it cannot be found.
export function transcriptMtime(sessionId: string, options?: TranscriptSearch): number | null {
	const file = transcriptPath(sessionId, options);
	if (!file) return null;
	try {
		return statSync(file).mtimeMs;
	} catch {
		return null;
	}
}

export function sessionState(lastActivityMs: number | null | undefined, now: number = Date.now()): SessionState {
	if (lastActivityMs == null) return 'unknown';
	return now - lastActivityMs <= STALE_AFTER_MS ? 'alive' : 'stale';
}

/**
 * The one liveness rule for a main session. A chat session is alive while its host process runs: a prompt may wait on the user for an
 * hour with no transcript change. A terminal session is alive while its transcript changed within STALE_AFTER_MS, or, idle longer (waiting for
 * the user), while it still names a terminal and a terminal `claude` holds its id (session-holders.ts); and only while no other session
 * started in its terminal since it registered (displacedBy): its transcript may still be fresh, but its terminal runs someone else.
 */
export function mainSessionLiveness(entry: MainSessionEntry, { now = Date.now(), lastActivityOf = (sessionId) => transcriptMtime(sessionId), hostRunning = processRunning, sessionHeld = (sessionId) => terminalHoldsSession(sessionId) }: LivenessProbe = {}): SessionState {
	if (entry.engine === 'chat') return entry.hostPid != null && hostRunning(entry.hostPid) ? 'alive' : 'stale';
	if (entry.displacedBy) return 'stale';
	const state = sessionState(lastActivityOf(entry.sessionId), now);
	if (state === 'alive') return state;
	const namesTerminal = Boolean(entry.terminal || entry.pane || entry.tmux || entry.herdr);
	return namesTerminal && sessionHeld(entry.sessionId) ? 'alive' : state;
}

const ownerMap = (registry: SessionRegistry, owner: MainSessionOwner): Record<string, MainSessionEntry> => (owner.kind === 'plan' ? registry.plans : registry.projects);
const ownerLabel = (owner: MainSessionOwner): string => `${owner.kind} "${owner.id}"`;
const roleLabel = (owner: MainSessionOwner): string => (owner.kind === 'plan' ? `the plan session of plan "${owner.id}"` : `the main session of project "${owner.id}"`);

/** Every role a session holds in the registry: the plans it is the plan session of and the projects it is the main session of (one, normally). */
export function rolesOf(registry: SessionRegistry, sessionId: string): MainSessionOwner[] {
	const held = (kind: MainSessionOwner['kind'], map: Record<string, MainSessionEntry>) => Object.entries(map).flatMap(([id, entry]) => (entry.sessionId === sessionId ? [{ kind, id }] : []));
	return [...held('plan', registry.plans), ...held('project', registry.projects)];
}

/**
 * The one registration rule, for a plan session and for a project's main session. One session holds one role: a session that is main of another
 * plan or project is refused (already-main for the same kind, other-role for the other), unless `force` moves it. A live session of the owner
 * blocks a takeover unless `force`. The same session id running in a chat host may be registered again only by that host.
 */
function registerOwner(owner: MainSessionOwner, request: RegistrationBase, extra: Pick<MainSessionEntry, 'project'> = {}): RegistrationResult {
	const { registry, sessionId, terminal = null, pane = null, tmux = null, herdr = null, cwd = null, engine, hostPid, force = false, now = Date.now(), lastActivityOf, hostRunning, peerCounts = () => true } = request;
	if (!sessionId) return { ok: false, code: 'no-session', error: 'no session id (run this from the Claude session, or pass the id)' };
	// A peer reports to the main session that opened it; it never becomes one. A plan session peer is registered as its own plan's session when
	// it links, and only as that.
	const peer = peerOfSession(registry, sessionId);
	if (peer && (peer.role === 'task-peer' || owner.kind !== 'plan' || owner.id !== peer.plan)) {
		const what = peer.role === 'task-peer' ? `a peer session working tasks ${peer.tasks.join(', ')} of ${peer.taskPlan.startsWith('project:') ? `project "${peer.taskPlan.slice('project:'.length)}"` : `plan "${peer.taskPlan}"`}` : `the plan session peer of plan "${peer.plan}"`;
		return { ok: false, code: 'peer', error: `this session is ${what}, opened by ${ownerLabel(peer.owner)}'s main session: a peer reports to that main session through Orca and is never registered as ${roleLabel(owner)} (force does not change this)` };
	}
	const others = rolesOf(registry, sessionId).filter((role) => role.kind !== owner.kind || role.id !== owner.id);
	const [other] = others;
	if (other && !force) {
		if (other.kind === owner.kind) return { ok: false, code: 'already-main', error: `this session is already ${roleLabel(other)} (one main session per ${owner.kind}; use --force to move it)` };
		return { ok: false, code: 'other-role', error: `this session is already ${roleLabel(other)}: one session holds one role (a project's main session or one plan's session), so it cannot also be ${roleLabel(owner)} (use --force to move it)` };
	}
	// A move deletes the entry the session leaves, and its Orca run and peers with it: refused while one of them still has work left.
	for (const left of others) {
		// A delegated session is ended only by close, whatever its tasks say: moving must never drop it.
		const working = Object.values(ownerMap(registry, left)[left.id]?.peers ?? {}).filter((each) => each.delegate || peerCounts(each));
		if (working.length) return { ok: false, code: 'has-peers', error: `this session is ${roleLabel(left)}, whose ${working.length} peer${working.length === 1 ? '' : 's'} (${working.map((each) => each.key.slice(0, 8)).join(', ')}) still ${working.length === 1 ? 'has' : 'have'} work left: moving it would drop them. Finish${working.some((each) => each.delegate) ? ', close' : ''} or forget them first (peers.ts status --${left.kind} ${left.id})` };
	}
	const current = ownerMap(registry, owner)[owner.id];
	// The same session id is no proof that nothing else writes it: while a chat host runs it, a terminal registering that id (a resume, a
	// --register-main) would start a second `claude` on one transcript. Only the running host itself may register it again.
	const sameHost = current?.engine === 'chat' && engine === 'chat' && current.hostPid === hostPid;
	if (current && current.sessionId === sessionId && current.engine === 'chat' && !sameHost && !force && mainSessionLiveness(current, { now, lastActivityOf, hostRunning }) === 'alive') {
		return { ok: false, code: 'alive', error: `session ${sessionId.slice(0, 8)}... of ${ownerLabel(owner)} runs in a dashboard chat session: stop the chat session first (or use --force)` };
	}
	let takeover = false;
	if (current && current.sessionId !== sessionId) {
		const state = mainSessionLiveness(current, { now, lastActivityOf, hostRunning });
		if (state === 'alive' && !force) return { ok: false, code: 'alive', error: `${ownerLabel(owner)} has a live main session (${current.sessionId.slice(0, 8)}...); use --force to take over anyway` };
		takeover = true;
	}
	const plans = { ...registry.plans };
	const projects = { ...registry.projects };
	for (const role of others) delete (role.kind === 'plan' ? plans : projects)[role.id];
	// Built afresh, never spread from the old entry: a terminal registration clears engine and hostPid, a chat one sets both. Only the owner's
	// Orca run and peers carry over: they belong to the plan or project, and a takeover resumes them (`run-use`).
	const entry: MainSessionEntry = { sessionId, ...(engine === 'chat' ? { engine, hostPid } : {}), terminal, ...(pane ? { pane } : {}), ...(tmux ? { tmux } : {}), ...(herdr ? { herdr } : {}), ...(cwd ? { cwd } : {}), registeredAt: new Date(now).toISOString(), ...(takeover && current ? { tookOverFrom: current.sessionId } : {}), ...(extra.project ? { project: extra.project } : {}), ...peerFieldsOf(current) };
	(owner.kind === 'plan' ? plans : projects)[owner.id] = entry;
	return { ok: true, takeover, registry: { ...registry, plans, projects } };
}

/** Pure decision for `--register-main --plan` and the chat host's registration: a plan session. `project` (the plan's) is kept on the entry. */
export function planRegistration({ planId, project, ...request }: RegistrationRequest): RegistrationResult {
	return registerOwner({ kind: 'plan', id: planId }, request, project ? { project } : {});
}

/** Pure decision for `--register-main --project`: a project's main session, with the same takeover rules as a plan session. */
export function projectRegistration({ projectId, ...request }: ProjectRegistrationRequest): RegistrationResult {
	return registerOwner({ kind: 'project', id: projectId }, request);
}

/**
 * Is a done plan's registration over? A done plan whose session is not alive has no plan session, whatever the registry still holds: a plan
 * marked done before `plans.ts status <plan> done` ended registrations, or one whose entry was kept for its peers (withoutPlanRegistration).
 */
export function endedPlanSession(entry: MainSessionEntry, planDone: boolean, probe: LivenessProbe = {}): boolean {
	return planDone && mainSessionLiveness(entry, probe) !== 'alive';
}

/** A root plan's plan session: its registry entry, or undefined when it has none or its registration is over (endedPlanSession). */
export function planSessionEntry(registry: SessionRegistry, plan: string, planDone: boolean, probe: LivenessProbe = {}): MainSessionEntry | undefined {
	const entry = registry.plans[plan];
	return entry?.sessionId && !endedPlanSession(entry, planDone, probe) ? entry : undefined;
}

/** Is this plan done, by its plan-meta.json in the data folder `base`. */
export const planIsDone = (base: string, plan: string): boolean => readPlanMeta(extraPlanDir(base, plan)).status === 'done';

/** Is this root plan done? Unset, no plan is: a done plan's session that is not alive is no plan session (endedPlanSession). */
export type DoneLookup = { isDone?: (rootPlan: string) => boolean };

/**
 * Who handles a plan: its nudges, Complete notices, direct notes, chat and reminders. Pure: the root plan, its project, its status and liveness
 * are injected.
 *   1. a sub plan resolves to its root plan;
 *   2. the root plan's own plan session, while it is alive (a done root plan's session that is not alive is none: endedPlanSession);
 *   3. otherwise its project's main session, alive or not (a plan session that ends hands its plan back with no step by hand);
 *   4. otherwise the plan's own session even when it is not alive (a plan in no project keeps today's single entry: its page shows it stale and
 *      offers to resume it);
 *   5. otherwise none.
 */
export function mainSessionFor(registry: SessionRegistry, plan: string, { rootOf, projectOf: projectOfRoot, isDone = () => false, ...probe }: OwnerLookup & DoneLookup & LivenessProbe): ResolvedMainSession | null {
	const root = rootOf(plan);
	const own = planSessionEntry(registry, root, isDone(root), probe);
	const ownSession: ResolvedMainSession | null = own?.sessionId ? { owner: { kind: 'plan', id: root }, entry: own } : null;
	if (own && ownSession && mainSessionLiveness(own, probe) === 'alive') return ownSession;
	const project = projectOfRoot(root);
	const projectEntry = project ? registry.projects[project] : undefined;
	if (projectEntry?.sessionId) return { owner: { kind: 'project', id: project }, entry: projectEntry };
	return ownSession;
}

/** mainSessionFor, read from disk: the registry in `stateDir`, the plans and projects in the data folder `base`. */
export function resolveMainSession(base: string, stateDir: string, plan: string, probe: LivenessProbe = {}, registry: SessionRegistry = readRegistry(stateDir)): ResolvedMainSession | null {
	return mainSessionFor(registry, plan, { rootOf: (id) => rootPlanOf(base, id), projectOf: (id) => projectOf(base, id), isDone: (id) => planIsDone(base, id), ...probe });
}

/** The plans (of `planIds`) whose handler is this session: what its reminders and Stop check cover. */
export function plansHandledBy(registry: SessionRegistry, sessionId: string, planIds: readonly string[], lookup: OwnerLookup & DoneLookup & LivenessProbe): string[] {
	return planIds.filter((plan) => mainSessionFor(registry, plan, lookup)?.entry.sessionId === sessionId);
}

// First-prompt marker of an Orca-dispatched worker. Such sessions never get reminders.
export function isWorkerPrompt(prompt: unknown): boolean {
	return typeof prompt === 'string' && /dispatched worker/i.test(prompt) && /orca orchestration/i.test(prompt);
}
