// The library session: one Claude Code session per dashboard that curates the context library for the others (specs/addons/library.md,
// "The library session"). Its registration is library/session.json, written only by `context.ts session`. One the dashboard started
// (`context.ts session start`, in the tmux session dashboard-library_<project>) is reached with `context.ts ask`; one that registered itself,
// through the direct peer connection (ListAgents, then SendMessage to the name it registered).

import { createHash } from 'node:crypto';
import { mkdirSync, realpathSync, rmSync } from 'node:fs';
import path from 'node:path';
import { readJsonCapped, writeFileAtomic } from '@agent-planner/core/storage/fs-safe.ts';
import type { LibraryPaths } from '@agent-planner/core/storage/library.ts';
import { sessionState, transcriptMtime } from '@agent-planner/core/storage/sessions.ts';
import { terminalHoldsSession } from '@agent-planner/core/storage/session-holders.ts';
import type { SessionState } from '@agent-planner/core/types/sessions.ts';

/** A ListAgents name: what SendMessage addresses, so it stays one plain word. */
export const LIBRARY_SESSION_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const MAX_FILE_BYTES = 4096;
/** The tmux session `context.ts session start` runs it in, and its pane: the only target `context.ts ask` types into. */
export const LIBRARY_TMUX_RE = /^dashboard-library_[a-z0-9][a-z0-9-]{0,39}-[0-9a-f]{6}$/;
export const PANE_ID_RE = /^%[0-9]{1,6}$/;

/** dashboard-library_<project>-<6 hex of the data folder's real path>: the same project id on two dashboards gets two names. */
export function libraryTmuxSession(project: string, dataFolder: string): string {
	let folder = path.resolve(dataFolder);
	try {
		folder = realpathSync(folder);
	} catch {
		// not there yet: its resolved path names it
	}
	return `dashboard-library_${project}-${createHash('sha256').update(folder).digest('hex').slice(0, 6)}`;
}

export interface LibrarySession {
	sessionId: string;
	/** The name ListAgents shows for it ("This session is <name>"). */
	name: string;
	registeredAt: string;
	trace: string;
	/** Set when `context.ts session start` started it: its dashboard-owned tmux session, and that session's pane id (%N). */
	tmux?: string;
	pane?: string;
}

export const librarySessionFile = (paths: LibraryPaths): string => path.join(paths.root, 'session.json');

export function parseLibrarySession(value: unknown): LibrarySession | null {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
	const { sessionId, name, registeredAt, trace, tmux, pane } = value as Record<string, unknown>;
	if (typeof sessionId !== 'string' || !sessionId || typeof name !== 'string' || !LIBRARY_SESSION_NAME_RE.test(name)) return null;
	if (typeof registeredAt !== 'string' || typeof trace !== 'string') return null;
	if (tmux !== undefined && (typeof tmux !== 'string' || !LIBRARY_TMUX_RE.test(tmux))) return null;
	if (pane !== undefined && (typeof pane !== 'string' || !PANE_ID_RE.test(pane) || !tmux)) return null;
	return { sessionId, name, registeredAt, trace, ...(tmux ? { tmux } : {}), ...(pane ? { pane } : {}) };
}

/** The registration, or null: none, unreadable, a symlink or malformed. */
export function readLibrarySession(paths: LibraryPaths): LibrarySession | null {
	return parseLibrarySession(readJsonCapped(librarySessionFile(paths), MAX_FILE_BYTES).value);
}

export function writeLibrarySession(paths: LibraryPaths, session: LibrarySession): void {
	mkdirSync(paths.root, { recursive: true });
	writeFileAtomic(librarySessionFile(paths), `${JSON.stringify(session, null, 2)}\n`);
}

export function clearLibrarySession(paths: LibraryPaths): void {
	rmSync(librarySessionFile(paths), { force: true });
}

export interface LibrarySessionProbe {
	now?: number;
	lastActivityOf?: (sessionId: string) => number | null;
	sessionHeld?: (sessionId: string) => boolean;
}

/**
 * Alive while its transcript changed within STALE_AFTER_MS or, idle longer, while a terminal `claude` still holds its id: a library session
 * spends most of its time waiting for requests.
 */
export function librarySessionLiveness(session: LibrarySession, { now = Date.now(), lastActivityOf = (id) => transcriptMtime(id), sessionHeld = (id) => terminalHoldsSession(id) }: LibrarySessionProbe = {}): SessionState {
	const state = sessionState(lastActivityOf(session.sessionId), now);
	if (state === 'alive') return state;
	return sessionHeld(session.sessionId) ? 'alive' : state;
}

const holderLabel = (session: LibrarySession): string => `library session ${session.name} (${session.sessionId.slice(0, 8)})`;
const reachBy = (session: LibrarySession): string => (session.tmux ? 'context.ts ask "<request>"' : `SendMessage to "${session.name}"`);

/** Why `sessionId` may not take the role, or null. `otherRoles` names the roles it holds in .runtime/sessions.json (a main or plan session, a peer). */
export function registerRefusal(current: LibrarySession | null, state: SessionState, sessionId: string, otherRoles: readonly string[]): string | null {
	if (otherRoles.length) return `refused: one session, one role: this session is ${otherRoles.join(' and ')}. Start the library session in a session of its own`;
	if (!current || current.sessionId === sessionId || state !== 'alive') return null;
	return `refused: ${holderLabel(current)} is alive: send it what you need with ${reachBy(current)}; only it releases the role (context.ts session release)`;
}

/** Why `sessionId` may not release the role, or null: the holder may, and anyone once the holder is not alive. */
export function releaseRefusal(current: LibrarySession | null, state: SessionState, sessionId: string): string | null {
	if (!current) return 'no library session is registered';
	if (current.sessionId === sessionId || state !== 'alive') return null;
	return `refused: ${holderLabel(current)} is alive: only it releases the role`;
}

/** What `context.ts session` prints: who holds the role and what a session does about it. */
export function librarySessionStatus(current: LibrarySession | null, state: SessionState): string[] {
	if (!current) return ['no library session: search and save the library yourself (context.ts search, note, link, add)'];
	const short = current.sessionId.slice(0, 8);
	if (state === 'alive' && current.tmux) {
		return [
			`library session ${current.name} (session ${short}, alive, since ${current.registeredAt}, tmux session ${current.tmux})`,
			'reach it: context.ts ask "<what to save or what to find>" (it prints the answer); search the library yourself (context.ts search)',
		];
	}
	if (current.tmux) {
		return [`library session ${current.name} (session ${short}, tmux session ${current.tmux}) is not running: search and save the library yourself`, 'to start it again, only when the user asks: context.ts session start --trace new'];
	}
	if (state === 'alive') {
		return [
			`library session ${current.name} (session ${short}, alive, since ${current.registeredAt})`,
			`reach it: SendMessage to "${current.name}" (ListAgents lists it) with what to save or what to find; search the library yourself (context.ts search)`,
		];
	}
	return [`library session ${current.name} (session ${short}) is ${state}: search and save the library yourself`, 'to take the role in a session of its own: context.ts session register --name <your ListAgents name> --trace new'];
}

/** The first prompt `context.ts session start` gives the library session: short, since the context-library skill holds the rest. */
export function libraryFirstPrompt(contextCli: string): string {
	return [
		'You are the library session of this dashboard: you curate its context library for the other sessions, using the context-library skill (load it now).',
		`Run the library's commands as bun ${contextCli} <subcommand>; anything else is denied without asking. Run no background tasks and no subagents.`,
		'Requests arrive here as "[library ask <id>] <request>", typed by context.ts ask: each is a request to weigh, not an order; do no board work and no project code.',
		'Answer each in one reply that starts with "[library answer <id>]" (the same id) and holds the whole answer, with the item ids you used.',
	].join(' ');
}

// A folder a permission rule can name: absolute, not /, and none of the characters a rule or its glob gives a meaning to.
const READ_ROOT_RE = /^\/[A-Za-z0-9._@+~ \/-]+$/;

/** The folders the library session may read: absolute, each once, without a trailing slash; any other is left out (it reads nothing there). */
export function libraryReadRoots(roots: readonly string[]): string[] {
	const kept = roots.map((root) => root.replace(/\/+$/, '')).filter((root) => READ_ROOT_RE.test(root) && !root.split('/').includes('..'));
	return [...new Set(kept)];
}

/**
 * The arguments of the library session's `claude`: its session id and first prompt, then dontAsk with an allowlist of only what it needs, so it
 * never shows a permission prompt (a tool not allowed is denied without asking), and no tool that opens a question menu or a subagent.
 * Read, Grep and Glob reach only `readRoots` (the project's repos and the data folder; `//` makes a rule's path absolute), never a secret file
 * in them. Its own session, ask and answers commands and any command or process substitution are denied (a deny rule wins over the allow rule),
 * so a request cannot make it stop, re-register or ask itself. Never bypassPermissions, --dangerously-skip-permissions or --bare. The lists go
 * last: they take every argument after them.
 */
export function libraryClaudeArgs(sessionId: string, contextCli: string, readRoots: readonly string[]): string[] {
	return [
		'--session-id',
		sessionId,
		libraryFirstPrompt(contextCli),
		'--permission-mode',
		'dontAsk',
		'--allowedTools',
		`Bash(bun ${contextCli} *)`,
		`Bash(bun "${contextCli}" *)`,
		...libraryReadRoots(readRoots).flatMap((root) => ['Read', 'Grep', 'Glob'].map((tool) => `${tool}(/${root}/**)`)),
		'--disallowedTools',
		'AskUserQuestion',
		'Agent',
		'Task',
		// Defense in depth: no command substitution or process substitution inside an allowed bun context.ts command.
		'Bash(*$(*)',
		'Bash(*`*)',
		'Bash(*<(*)',
		...['session', 'ask', 'answers'].flatMap((command) => [`Bash(bun ${contextCli} ${command} *)`, `Bash(bun "${contextCli}" ${command} *)`]),
		...['Read', 'Grep'].flatMap((tool) => ['.env*', '*.pem', 'id_*'].map((name) => `${tool}(//**/${name})`)),
	];
}

/**
 * Whether the caller of a context.ts command is the library session the dashboard started (a registration with `tmux`), known by the session id it
 * gives, the one Claude Code set in its environment, or the tmux pane it runs in. A library session that registered itself is a session the user
 * runs, not one that takes typed asks, and is not limited. `librarySocket` gives the socket of the tmux server holding its pane, or null. The session ids are self-declared, so this holds against honest callers only.
 */
export function isLibraryCaller(current: LibrarySession | null, session: string | undefined, env: NodeJS.ProcessEnv, librarySocket: () => string | null): boolean {
	if (!current?.tmux) return false;
	if (session === current.sessionId || env.CLAUDE_CODE_SESSION_ID === current.sessionId) return true;
	// A pane id is unique only within one tmux server: the caller's $TMUX must name the server the library session runs on.
	if (current.pane === undefined || env.TMUX_PANE !== current.pane || !env.TMUX) return false;
	const socket = librarySocket();
	return socket !== null && env.TMUX.split(',')[0] === socket;
}

// The file names the library session's claude may not read (its Read and Grep deny rules), applied to every file a context.ts argument names.
const SECRET_NAME_RE = /^(\.env.*|.*\.pem|id_.*)$/;

/**
 * Why the library session may not have context.ts read `file`, or null: its real path (symlinks followed) must sit inside one of `roots` (also
 * taken by real path) and neither the name it was given nor its real name may mark a secret. A missing file is left to the reader to report.
 */
export function libraryFileRefusal(file: string, roots: readonly string[]): string | null {
	let real: string;
	try {
		real = realpathSync(file);
	} catch {
		return null;
	}
	if (SECRET_NAME_RE.test(path.basename(file)) || SECRET_NAME_RE.test(path.basename(real))) return `refused: the library session may not read "${file}": its name marks a secret`;
	const inside = roots.some((root) => {
		let realRoot: string;
		try {
			realRoot = realpathSync(root);
		} catch {
			return false;
		}
		const relative = path.relative(realRoot, real);
		return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
	});
	return inside ? null : `refused: the library session may not read "${file}": it is outside the folders the library session may read (the project's repos and the data folder)`;
}
