// After /clear or /resume a terminal runs another conversation than the one registered there, under another session id: the registration
// follows the terminal (specs/core/daemon-and-hooks.md, "Session start hook"). session-start.ts applies it; remind.ts records the same place
// when a session registers.

import { peerOfSession, withOwnerEntry } from '@agent-planner/core/storage/sessions.ts';
import type { HerdrPane, MainSessionEntry, MainSessionOwner, SessionRegistry, TmuxPane } from '@agent-planner/core/types/sessions.ts';

/** Where a terminal session runs, as a registration records it. */
export interface TerminalPlace {
	terminal: string | null;
	pane: string | null;
	tmux: TmuxPane | null;
	herdr: HerdrPane | null;
}

// A main session running inside tmux can be reached through its pane ($TMUX_PANE, "%<n>") on the server
// $TMUX names ("<socket path>,<pid>,<n>"), with no Orca involved.
function tmuxPaneOf(env: NodeJS.ProcessEnv): TmuxPane | null {
	const pane = env.TMUX_PANE;
	const socket = (env.TMUX ?? '').split(',')[0] ?? '';
	return pane !== undefined && /^%[0-9]{1,6}$/.test(pane) ? { target: pane, ...(/^\/[A-Za-z0-9_./-]{1,200}$/.test(socket) ? { socket } : {}) } : null;
}

// Inside herdr ($HERDR_ENV=1) the pane id is $HERDR_PANE_ID, "w<workspace>:p<pane>".
function herdrPaneOf(env: NodeJS.ProcessEnv): HerdrPane | null {
	const pane = env.HERDR_PANE_ID;
	return env.HERDR_ENV === '1' && pane !== undefined && /^w[0-9]{1,6}:p[0-9]{1,6}$/.test(pane) ? { pane } : null;
}

/** The place of the session this process runs for: a hook and remind.ts inherit the session's environment. */
export function placeOfThisProcess(env: NodeJS.ProcessEnv = process.env): TerminalPlace {
	return { terminal: env.ORCA_TERMINAL_HANDLE || null, pane: env.ORCA_AGENT_PANE || null, tmux: tmuxPaneOf(env), herdr: herdrPaneOf(env) };
}

/**
 * The place SessionStart records: inside tmux the tmux pane alone. A tmux pane is the innermost terminal, and Orca or herdr variables next to
 * it were inherited from whoever started the tmux server (the dashboard's own `session.ts` sessions included), so they name another terminal.
 */
export function sessionStartPlace(env: NodeJS.ProcessEnv = process.env): TerminalPlace {
	const place = placeOfThisProcess(env);
	return place.tmux ? { terminal: null, pane: null, tmux: place.tmux, herdr: null } : place;
}

const hasPlace = (place: TerminalPlace): boolean => Boolean(place.pane || place.terminal || place.tmux || place.herdr);

/**
 * Whether an entry runs in this place, decided by the most stable handle both name: the Orca pane, a tmux pane, a herdr pane, and only then
 * the Orca terminal handle (it changes when Orca restarts). A chat session runs in no terminal.
 */
export function runsIn(entry: MainSessionEntry, place: TerminalPlace): boolean {
	if (entry.engine === 'chat') return false;
	if (entry.pane && place.pane) return entry.pane === place.pane;
	if (entry.tmux && place.tmux) return entry.tmux.target === place.tmux.target && (entry.tmux.socket ?? '') === (place.tmux.socket ?? '');
	if (entry.herdr && place.herdr) return entry.herdr.pane === place.herdr.pane;
	return Boolean(entry.terminal && place.terminal && entry.terminal === place.terminal);
}

/** The entry with no place, and no mark that another session took its place over: both described the terminal it no longer names. */
function withoutPlace(entry: MainSessionEntry): MainSessionEntry {
	const { pane, tmux, herdr, displacedBy, displacedAt, ...rest } = entry;
	return { ...rest, terminal: null };
}

function withPlace(entry: MainSessionEntry, place: TerminalPlace): MainSessionEntry {
	return { ...withoutPlace(entry), terminal: place.terminal, ...(place.pane ? { pane: place.pane } : {}), ...(place.tmux ? { tmux: place.tmux } : {}), ...(place.herdr ? { herdr: place.herdr } : {}) };
}

export interface TerminalSwitch {
	registry: SessionRegistry;
	/** The roles this session took over, each with the session that held it. */
	moved: { owner: MainSessionOwner; from: string }[];
	/** The roles this session already held that now name this terminal. */
	placed: MainSessionOwner[];
}

/**
 * A terminal session that started from /clear or /resume runs where another conversation ran, so the registration follows the terminal.
 * A session that holds roles gets this terminal recorded (a resume in a new terminal). One that holds none takes every role of the one
 * session registered in this terminal (after /clear, or a /resume of another conversation there), keeping its peers, its Orca run and its
 * repo. Any other entry still naming this terminal loses it, so the dashboard never types into the wrong conversation. Null when nothing
 * changes: no place, a peer session, nobody registered here, or two sessions registered here.
 */
export function followTerminalSwitch(registry: SessionRegistry, sessionId: string, place: TerminalPlace, now = Date.now()): TerminalSwitch | null {
	if (!sessionId || !hasPlace(place) || peerOfSession(registry, sessionId)) return null;
	const entries = [
		...Object.entries(registry.plans).map(([id, entry]) => ({ owner: { kind: 'plan', id } as MainSessionOwner, entry })),
		...Object.entries(registry.projects).map(([id, entry]) => ({ owner: { kind: 'project', id } as MainSessionOwner, entry })),
	];
	const mine = entries.filter(({ entry }) => entry.sessionId === sessionId && entry.engine !== 'chat');
	const others = entries.filter(({ entry }) => entry.sessionId !== sessionId && runsIn(entry, place));
	let next = registry;
	if (mine.length > 0) {
		// Also an entry already in this place whose Orca handle changed (Orca restarted, the pane kept), or that another session's start marked
		// displaced: the session runs here again.
		const moving = mine.filter(({ entry }) => !runsIn(entry, place) || entry.displacedBy !== undefined || (place.terminal !== null && entry.terminal !== place.terminal));
		for (const { owner, entry } of moving) next = withOwnerEntry(next, owner, withPlace(entry, place));
		for (const { owner, entry } of others) next = withOwnerEntry(next, owner, withoutPlace(entry));
		return moving.length > 0 || others.length > 0 ? { registry: next, moved: [], placed: moving.map(({ owner }) => owner) } : null;
	}
	const previous = [...new Set(others.map(({ entry }) => entry.sessionId))];
	if (previous.length !== 1) return null;
	const from = previous[0] ?? '';
	const roles = entries.filter(({ entry }) => entry.sessionId === from);
	for (const { owner, entry } of roles) next = withOwnerEntry(next, owner, { ...withPlace(entry, place), sessionId, registeredAt: new Date(now).toISOString(), tookOverFrom: from });
	return { registry: next, moved: roles.map(({ owner }) => ({ owner, from })), placed: [] };
}

/**
 * A session started in this place: every other session's terminal entry that names it no longer runs there, whatever dashboard it is in. Each
 * is marked displaced by this session (mainSessionLiveness reads it stale, so nothing is typed into it and its page offers a resume or a
 * takeover); its place is kept, so the mark says where it ran. Null when nothing changes: no place, or no other entry here. A chat session runs
 * in no terminal and is never marked.
 */
export function markDisplaced(registry: SessionRegistry, sessionId: string, place: TerminalPlace, now = Date.now()): SessionRegistry | null {
	if (!sessionId || !hasPlace(place)) return null;
	let next = registry;
	let changed = false;
	for (const kind of ['plan', 'project'] as const) {
		for (const [id, entry] of Object.entries(kind === 'plan' ? registry.plans : registry.projects)) {
			if (entry.sessionId === sessionId || entry.displacedBy === sessionId || !runsIn(entry, place)) continue;
			next = withOwnerEntry(next, { kind, id }, { ...entry, displacedBy: sessionId, displacedAt: new Date(now).toISOString() });
			changed = true;
		}
	}
	return changed ? next : null;
}
