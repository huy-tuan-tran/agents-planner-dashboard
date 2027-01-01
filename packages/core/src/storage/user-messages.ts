// The ledger of the user's own words (the user, 2026-12-09: "record my words with an id in chat to make it error free"). Every message the user types through a
// route or hook of the dashboard gets an id and one signed line here, and a gated action (delete, ready, transform, an add-on switch...) is allowed only by citing
// that id (`--user-msg <id>`), never by quoting text: the gate (domain/user-words.ts) reads the line back, it does not trust what a caller says the user said.
//
// Layout, in the dashboard's `.runtime/` (which the Brainstorm session cannot read or write):
//   user-messages/.key                           the HMAC secret (0600, made once)
//   user-messages/<scope>/<YYYY-MM-DD>.jsonl     one line per message revision, appended with one O_APPEND write: {id, at, channel, project, text, sha256, rev, sig, doc?, key?, deleted?}
//   user-messages/<scope>/.claims/<day>/<hash>   one empty file per (message, action, card), made with 'wx': a message allows each action on each card once
//   user-messages/.sends/<session>.jsonl         what the server typed into a terminal session, so the UserPromptSubmit hook records the user's own page message once
//                                                (with its id) and never records the server's own text (a nudge, a notice) as the user's
// `scope` is the project id (or the plan id of a plan with no project, or `_global`). A message id is `m_` (a chat or terminal message) or `c_` (a comment) plus its
// time in base36 (8 characters) and a random tail, so a lookup goes straight to its day file. Retention: day files older than 30 days are deleted.

import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { appendFileSync, chmodSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { writeFileAtomic } from './fs-safe.ts';
import { GLOBAL_ID, PLAN_ID_RE } from './plans.ts';
import { projectOf } from './membership.ts';

/**
 * Where a recorded message came from. Three are the user's own typing and count as their words for a gate: `web-chat` (a dashboard chat box, the Main session chat or the
 * Brainstorm chat, through a guarded route), `terminal` (Claude Code's own terminal, through the hook of a registered main session) and `comment` (a c_ id). A fourth,
 * `injected`, is text the dashboard or a CLI typed into a session that the user did not type (a notice, the pickup nudge, a note): it is recorded with its `kind` so the
 * page can label it, and never counts as the user's words, even when a click of the user's caused it. Anything else is never recorded.
 */
export const USER_CHANNELS = ['web-chat', 'terminal', 'comment'] as const;
export type UserChannel = (typeof USER_CHANNELS)[number];
export const isUserChannel = (value: unknown): value is UserChannel => (USER_CHANNELS as readonly unknown[]).includes(value);
export type RecordedChannel = UserChannel | 'injected';
export const isRecordedChannel = (value: unknown): value is RecordedChannel => value === 'injected' || isUserChannel(value);

export const MESSAGE_TEXT_MAX = 8 * 1024;
/** A day file stops taking lines at this size (a flood cannot fill the disk). */
export const DAY_FILE_MAX_BYTES = 4 * 1024 * 1024;
export const RETENTION_DAYS = 30;
export const MESSAGE_ID_RE = /^([mc])_([0-9a-z]{8})([0-9a-z]{1,8})$/;
export const CLIENT_KEY_RE = /^[A-Za-z0-9_.:-]{8,64}$/;
/** A scope folder name: a project or plan id, or the global scope. */
const SCOPE_RE = /^_?[a-z0-9][a-z0-9-]{0,79}$/;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;

export interface UserMessage {
	id: string;
	at: string;
	channel: RecordedChannel;
	project: string;
	text: string;
	sha256: string;
	rev: number;
	sig: string;
	/** A comment's target (`pending:<id>`, a doc...), signed with it. */
	doc?: string;
	/** An `injected` message only: what typed it (`complete`, `nudge`, `approve`, `transform`, `send-now`...), and the trace of the click that caused it, when there was one. */
	kind?: string;
	trace?: string;
	/** The page's idempotency key (a chat send repeated with it returns the same id). */
	key?: string;
	/** A `terminal` message only: Claude Code's transcript of the session it was typed in, where the gate looks for proof that a person typed it. */
	transcript?: string;
	/** A deleted comment's last revision: it unlocks nothing. */
	deleted?: true;
}

/** The scope of the global folder: only comments on a global doc are recorded there. */
export const GLOBAL_SCOPE = '_global';
export const ledgerRoot = (runtime: string): string => path.join(runtime, 'user-messages');
/** The ONE place a gate reads the ledger and the dashboard writes it: `<data folder>/.runtime`, never `DASHBOARD_HOOK_STATE_DIR` (a session could point that at a key and a forged message of its own). */
export const ledgerRuntimeFor = (dataFolder: string): string => path.join(dataFolder, '.runtime');
/** The ledger folder of a data folder: `<data folder>/.runtime/user-messages`. */
export const ledgerRootFor = (dataFolder: string): string => ledgerRoot(ledgerRuntimeFor(dataFolder));
export const validScope = (scope: unknown): scope is string => typeof scope === 'string' && SCOPE_RE.test(scope);

/**
 * The ledger scope of a plan or a project: the project it belongs to, else the plan itself (the folder name is checked again on every use).
 * `base` is the dashboard's data folder.
 */
export function ledgerScopeOf(base: string, owner: { kind: 'plan' | 'project'; id: string }): string {
	if (owner.kind === 'project') return owner.id;
	if (owner.id === GLOBAL_ID) return GLOBAL_SCOPE;
	return (PLAN_ID_RE.test(owner.id) ? projectOf(base, owner.id) : '') || owner.id;
}

const hash = (text: string): string => createHash('sha256').update(text).digest('hex');
const dayOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

/** `m_` or `c_` + the time in base36 (8 characters, to year 2059) + a random tail. */
export function newMessageId(prefix: 'm' | 'c' = 'm', now: number = Date.now()): string {
	return `${prefix}_${now.toString(36).padStart(8, '0')}${randomBytes(4).readUInt32BE(0).toString(36).padStart(6, '0').slice(0, 6)}`;
}

/** The time an id was made (ms), or null for a string that is no message id. */
export function messageIdTime(id: string): number | null {
	const match = MESSAGE_ID_RE.exec(id);
	if (!match) return null;
	const time = Number.parseInt(match[2] ?? '', 36);
	return Number.isFinite(time) ? time : null;
}

const keyFile = (runtime: string): string => path.join(ledgerRoot(runtime), '.key');

/** The HMAC secret; made (0600) on first use when `create`, else null when there is none or it cannot be read. */
function secretOf(runtime: string, create: boolean): string | null {
	try {
		return readFileSync(keyFile(runtime), 'utf8').trim() || null;
	} catch {
		if (!create) return null;
	}
	try {
		mkdirSync(ledgerRoot(runtime), { recursive: true, mode: 0o700 });
		const fresh = randomBytes(32).toString('hex');
		try {
			closeSync(openSync(keyFile(runtime), 'wx', 0o600));
			writeFileSync(keyFile(runtime), fresh, { mode: 0o600 });
		} catch {
			// another writer made it first: read theirs
		}
		return readFileSync(keyFile(runtime), 'utf8').trim() || null;
	} catch {
		return null;
	}
}

const signature = (secret: string, line: Omit<UserMessage, 'sig' | 'text'>): string =>
	createHmac('sha256', secret).update(JSON.stringify([line.id, line.rev, line.at, line.channel, line.project, line.doc ?? '', line.key ?? '', line.deleted ? 1 : 0, line.sha256, line.kind ?? '', line.trace ?? '',
		// Appended only when there, so lines written before the field keep verifying.
		...(line.transcript === undefined ? [] : [line.transcript])])).digest('hex');

/** A line read back and checked: well formed, its text matches its hash, its signature is ours. Null for anything else. */
function verified(secret: string, raw: unknown): UserMessage | null {
	const line = raw as Partial<UserMessage> | null;
	if (!line || typeof line !== 'object') return null;
	const { id, at, channel, project, text, sha256, rev, sig } = line;
	if (typeof id !== 'string' || !MESSAGE_ID_RE.test(id) || typeof at !== 'string' || !isRecordedChannel(channel) || typeof project !== 'string' || typeof text !== 'string') return null;
	if (typeof sha256 !== 'string' || typeof rev !== 'number' || !Number.isInteger(rev) || rev < 1 || typeof sig !== 'string') return null;
	if (line.doc !== undefined && typeof line.doc !== 'string') return null;
	if (line.key !== undefined && typeof line.key !== 'string') return null;
	if (line.kind !== undefined && typeof line.kind !== 'string') return null;
	if (line.trace !== undefined && typeof line.trace !== 'string') return null;
	if (line.transcript !== undefined && typeof line.transcript !== 'string') return null;
	if ((channel === 'injected') !== (line.kind !== undefined)) return null;
	if (line.deleted !== undefined && line.deleted !== true) return null;
	if (hash(text) !== sha256) return null;
	const message: UserMessage = { id, at, channel, project, text, sha256, rev, sig, ...(line.doc !== undefined && { doc: line.doc }), ...(line.key !== undefined && { key: line.key }), ...(line.kind !== undefined && { kind: line.kind }), ...(line.trace !== undefined && { trace: line.trace }), ...(line.transcript !== undefined && { transcript: line.transcript }), ...(line.deleted && { deleted: true as const }) };
	const expected = Buffer.from(signature(secret, message), 'hex');
	const given = Buffer.from(sig, 'hex');
	return given.length === expected.length && timingSafeEqual(given, expected) ? message : null;
}

const scopeDir = (runtime: string, scope: string): string => path.join(ledgerRoot(runtime), scope);
const dayFile = (runtime: string, scope: string, day: string): string => path.join(scopeDir(runtime, scope), `${day}.jsonl`);

interface Lines {
	/** Every line that parsed, whether or not it verified: `bad` ids are those with a line that did not. */
	good: UserMessage[];
	bad: Set<string>;
}

function readDay(runtime: string, scope: string, day: string, secret: string): Lines {
	const out: Lines = { good: [], bad: new Set() };
	let raw: string;
	try {
		raw = readFileSync(dayFile(runtime, scope, day), 'utf8');
	} catch {
		return out;
	}
	for (const text of raw.split('\n')) {
		if (!text) continue;
		let parsed: unknown;
		try {
			parsed = JSON.parse(text);
		} catch {
			continue;
		}
		const ok = verified(secret, parsed);
		if (ok) out.good.push(ok);
		else if (parsed && typeof (parsed as { id?: unknown }).id === 'string') out.bad.add((parsed as { id: string }).id);
	}
	return out;
}

export type RecordResult = { ok: true; message: UserMessage; duplicate: boolean } | { ok: false; error: string };

export interface RecordInput {
	scope: string;
	channel: RecordedChannel;
	text: string;
	/** An `injected` message's kind (required for it, refused for any other channel) and the trace of the click that caused it. */
	kind?: string;
	trace?: string;
	/** A comment's target. */
	doc?: string;
	/** The session's transcript (a `terminal` message). */
	transcript?: string;
	/** The page's idempotency key: a repeat returns the earlier message. */
	key?: string;
	/** A comment's own id (`c_...`, made by the route): its first line, and each edit or deletion after, is a revision of it. */
	id?: string;
	deleted?: boolean;
	now?: Date;
}

/**
 * Appends one signed line for the user's message and returns it. A comment's edit or deletion (`id` of an earlier one) is a new revision of the same id, in the
 * day file of the id's time; its `at` is the time of the edit. A repeat of a `key` already recorded in this scope today or yesterday returns that message.
 * Server and hook only: the Brainstorm session cannot reach the folder.
 */
export function recordUserMessage(runtime: string, input: RecordInput): RecordResult {
	if (!validScope(input.scope)) return { ok: false, error: 'no valid scope for the message' };
	if (!isRecordedChannel(input.channel)) return { ok: false, error: 'not a channel that is recorded' };
	if ((input.channel === 'injected') !== (input.kind !== undefined) || (input.kind !== undefined && !/^[a-z][a-z0-9-]{0,31}$/.test(input.kind))) return { ok: false, error: 'an injected message needs a kind (a short lowercase name), and no other message has one' };
	if (input.trace !== undefined && !/^tr_[a-z0-9]{4,40}$/.test(input.trace)) return { ok: false, error: 'not a trace id' };
	// A terminal message belongs to the project or plan of the session it was typed in: never to the global scope.
	if (input.channel !== 'comment' && input.scope === GLOBAL_SCOPE) return { ok: false, error: 'a message typed in a chat or terminal has no global scope' };
	if (input.key !== undefined && !CLIENT_KEY_RE.test(input.key)) return { ok: false, error: 'the idempotency key is 8-64 letters, digits or . _ : -' };
	const secret = secretOf(runtime, true);
	if (!secret) return { ok: false, error: 'the ledger key cannot be made' };
	const nowMs = (input.now ?? new Date()).getTime();
	const prefix = input.channel === 'comment' ? 'c' : 'm';
	try {
		if (input.key !== undefined && !input.id) {
			for (const day of [dayOf(nowMs), dayOf(nowMs - DAY_MS)]) {
				const same = readDay(runtime, input.scope, day, secret).good.find((one) => one.key === input.key && one.channel === input.channel);
				if (same) return { ok: true, message: same, duplicate: true };
			}
		}
		let id = input.id ?? newMessageId(prefix, nowMs);
		if (!MESSAGE_ID_RE.test(id) || !id.startsWith(`${prefix}_`)) return { ok: false, error: 'not a message id of this channel' };
		const idMs = messageIdTime(id) ?? nowMs;
		const day = dayOf(idMs);
		let rev = 1;
		if (input.id) {
			// A comment's own id (made by the route): its first line is revision 1, an edit or a deletion the next. An id made far from now is no comment of today.
			if (Math.abs(idMs - nowMs) > 2 * DAY_MS && !readDay(runtime, input.scope, day, secret).good.some((one) => one.id === id)) return { ok: false, error: `${id} is not a recent message id` };
			const earlier = readDay(runtime, input.scope, day, secret).good.filter((one) => one.id === id);
			rev = earlier.length === 0 ? 1 : Math.max(...earlier.map((one) => one.rev)) + 1;
		} else if (existsSync(dayFile(runtime, input.scope, day)) && readDay(runtime, input.scope, day, secret).good.some((one) => one.id === id)) {
			id = newMessageId(prefix, nowMs + 1);
		}
		const text = input.deleted ? '' : String(input.text).slice(0, MESSAGE_TEXT_MAX);
		const base: Omit<UserMessage, 'sig' | 'text'> = {
			id,
			at: new Date(nowMs).toISOString(),
			channel: input.channel,
			project: input.scope,
			sha256: hash(text),
			rev,
			...(input.doc !== undefined && { doc: input.doc }),
			...(input.key !== undefined && { key: input.key }),
			...(input.kind !== undefined && { kind: input.kind }),
			...(input.trace !== undefined && { trace: input.trace }),
			...(input.transcript !== undefined && { transcript: input.transcript }),
			...(input.deleted && { deleted: true as const }),
		};
		const message: UserMessage = { ...base, text, sig: signature(secret, base) };
		mkdirSync(scopeDir(runtime, input.scope), { recursive: true });
		const file = dayFile(runtime, input.scope, day);
		try {
			if (statSync(file).size > DAY_FILE_MAX_BYTES) return { ok: false, error: 'the ledger file of the day is full' };
		} catch {
			// no file yet
		}
		appendFileSync(file, `${JSON.stringify(message)}\n`, { flag: 'a' });
		return { ok: true, message, duplicate: false };
	} catch (err) {
		return { ok: false, error: err instanceof Error ? err.message : 'the message could not be recorded' };
	}
}

export type ReadResult = { ok: true; message: UserMessage } | { ok: false; reason: string };

/** The latest revision of message `id`, checked. A line of that id whose text, hash or signature does not hold refuses it (fail closed), as does a deletion. */
export function readUserMessage(runtime: string, scope: string, id: string): ReadResult {
	if (!MESSAGE_ID_RE.test(id)) return { ok: false, reason: `"${id}" is not a message id (m_... for a chat or terminal message, c_... for a comment)` };
	if (!validScope(scope)) return { ok: false, reason: 'no valid scope' };
	const secret = secretOf(runtime, false);
	if (!secret) return { ok: false, reason: 'the dashboard has not recorded any message of the user\'s yet' };
	const time = messageIdTime(id);
	if (time === null) return { ok: false, reason: `"${id}" is not a message id` };
	const { good, bad } = readDay(runtime, scope, dayOf(time), secret);
	if (bad.has(id)) return { ok: false, reason: `message ${id} has a line that does not verify (altered or forged): it counts for nothing` };
	const lines = good.filter((one) => one.id === id);
	if (lines.length === 0) return { ok: false, reason: `no message ${id} was recorded for ${scope}` };
	const latest = lines.reduce((best, one) => (one.rev > best.rev ? one : best));
	if (latest.deleted) return { ok: false, reason: `message ${id} was deleted by the user` };
	if (latest.project !== scope) return { ok: false, reason: `message ${id} belongs to another scope` };
	return { ok: true, message: latest };
}

/** The message `id` in whichever scope holds it (a dashboard-wide action has no scope of its own): the first scope folder that has a valid line of it. */
export function findUserMessage(runtime: string, id: string): ReadResult {
	let last: ReadResult = { ok: false, reason: `no message ${id} was recorded` };
	for (const scope of scopesOf(runtime)) {
		const found = readUserMessage(runtime, scope, id);
		if (found.ok) return found;
		if (!found.reason.startsWith('no message')) last = found;
	}
	return last;
}

function scopesOf(runtime: string): string[] {
	try {
		return readdirSync(ledgerRoot(runtime), { withFileTypes: true }).filter((entry) => entry.isDirectory() && validScope(entry.name)).map((entry) => entry.name);
	} catch {
		return [];
	}
}

/**
 * Whether the log of a scope can be read: it can when its key is there, or when nothing was ever recorded for the scope (no folder). A folder with no readable key, or one
 * that cannot be listed, is not: a caller that must know the user's recent words (the main session's stop or clear of the Brainstorm session) then fails closed.
 */
export function ledgerReadable(runtime: string, scope: string): boolean {
	if (!validScope(scope)) return false;
	if (secretOf(runtime, false)) {
		try {
			if (existsSync(scopeDir(runtime, scope))) readdirSync(scopeDir(runtime, scope));
			return true;
		} catch {
			return false;
		}
	}
	return !existsSync(scopeDir(runtime, scope));
}

/** Every valid latest revision of the messages of a scope made at or after `since` (ISO), oldest first; deleted ones are left out. */
export function userMessagesSince(runtime: string, scope: string | null, since: string, { injected = false }: { injected?: boolean } = {}): UserMessage[] {
	const secret = secretOf(runtime, false);
	const from = Date.parse(since);
	if (!secret || !Number.isFinite(from)) return [];
	const found = new Map<string, UserMessage>();
	for (const one of scope === null ? scopesOf(runtime) : validScope(scope) ? [scope] : []) {
		for (let day = Date.parse(dayOf(from)); day <= Date.now(); day += DAY_MS) {
			for (const line of readDay(runtime, one, dayOf(day), secret).good) {
				const earlier = found.get(line.id);
				if (!earlier || line.rev > earlier.rev) found.set(line.id, line);
			}
		}
	}
	return [...found.values()].filter((one) => !one.deleted && (injected || one.channel !== 'injected') && Date.parse(one.at) >= from).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

const claimPath = (runtime: string, scope: string, message: UserMessage, action: string, card: string): string => {
	const day = dayOf(messageIdTime(message.id) ?? Date.parse(message.at));
	return path.join(scopeDir(runtime, scope), '.claims', day, hash(`${message.id}|${action}|${card}`).slice(0, 40));
};

/** Whether message `id` already allowed `action` on `card`. A claims folder that cannot be read counts as claimed (fail closed). */
export function isClaimed(runtime: string, scope: string, message: UserMessage, action: string, card: string): boolean {
	try {
		return existsSync(claimPath(runtime, scope, message, action, card));
	} catch {
		return true;
	}
}

/** Claims the message for one `action` on one `card`, atomically ('wx'): of two runs at once exactly one gets it. Any failure is a refusal. */
export function claimMessage(runtime: string, scope: string, message: UserMessage, action: string, card: string): boolean {
	try {
		const file = claimPath(runtime, scope, message, action, card);
		mkdirSync(path.dirname(file), { recursive: true });
		closeSync(openSync(file, 'wx'));
		return true;
	} catch {
		return false;
	}
}

/** Deletes the day files, claim folders and send records older than the retention. -> how many were removed. */
export function pruneUserMessages(runtime: string, now: Date = new Date()): number {
	let removed = 0;
	const cutoff = dayOf(now.getTime() - RETENTION_DAYS * DAY_MS);
	for (const scope of scopesOf(runtime)) {
		const folder = scopeDir(runtime, scope);
		try {
			for (const name of readdirSync(folder)) {
				const day = name.replace(/\.jsonl$/, '');
				if (DAY_RE.test(day) && day < cutoff) {
					rmSync(path.join(folder, name), { force: true });
					removed++;
				}
			}
			const claims = path.join(folder, '.claims');
			for (const day of existsSync(claims) ? readdirSync(claims) : []) {
				if (DAY_RE.test(day) && day < cutoff) {
					rmSync(path.join(claims, day), { recursive: true, force: true });
					removed++;
				}
			}
		} catch {
			// a folder that cannot be read keeps its files until the next run
		}
	}
	try {
		const sends = path.join(ledgerRoot(runtime), '.sends');
		for (const name of existsSync(sends) ? readdirSync(sends) : []) {
			if (now.getTime() - statSync(path.join(sends, name)).mtimeMs > DAY_MS) {
				rmSync(path.join(sends, name), { force: true });
				removed++;
			}
		}
	} catch {
		// the same
	}
	return removed;
}

// What the server typed into a terminal session, kept so the hook that sees the same text a moment later knows where it came from.
const sendsFile = (runtime: string, session: string): string => path.join(ledgerRoot(runtime), '.sends', `${session}.jsonl`);
export const SEND_MATCH_MS = 15_000;
/** A text of the dashboard's own (it has a kind) may wait in a busy session's queue until its turn ends. */
const OWN_SEND_MATCH_MS = 30 * 60 * 1000;
const SENDS_KEPT = 40;
const SESSION_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The fingerprint of a text as typed: whitespace-squashed, so a terminal's re-wrapping does not change it. */
export const fingerprint = (text: string): string => hash(String(text).replace(/\s+/g, ' ').trim()).slice(0, 32);

interface Send {
	fp: string;
	id: string | null;
	at: number;
	text?: string;
	kind?: string;
	trace?: string;
	/** Its line in the file, which names its marker once it is used. */
	line: string;
}

function parseSend(line: string): Send | null {
	try {
		const { fp, id, at, text, kind, trace } = JSON.parse(line) as Record<string, unknown>;
		if (typeof fp !== 'string' || typeof at !== 'number' || (id !== null && !(typeof id === 'string' && MESSAGE_ID_RE.test(id)))) return null;
		return {
			fp, id, at, line,
			...(typeof text === 'string' && { text }),
			...(typeof kind === 'string' && /^[a-z][a-z0-9-]{0,31}$/.test(kind) && { kind }),
			...(typeof trace === 'string' && /^tr_[a-z0-9]{4,40}$/.test(trace) && { trace }),
		};
	} catch {
		return null;
	}
}

/** Uses a registration up, once. -> false when a prompt used it already. */
function useSend(runtime: string, session: string, send: Send): boolean {
	try {
		closeSync(openSync(`${sendsFile(runtime, session)}.${hash(send.line).slice(0, 16)}.used`, 'wx'));
		return true;
	} catch {
		return false;
	}
}

const withoutSpaces = (text: string): string => text.replace(/\s+/g, '');

const isLive = (send: Send, now: Date): boolean => {
	const age = now.getTime() - send.at;
	return age >= -1000 && age <= (send.kind ? OWN_SEND_MATCH_MS : SEND_MATCH_MS);
};

/**
 * Whether the prompt holds this text of the dashboard's own among other text. A slash command is a word the user may well mention, so it never
 * counts, and neither does a send with no kind: that is a page message of the user's.
 */
function holdsSend(prompt: string, send: Send): boolean {
	const text = send.kind && !send.text?.startsWith('/') ? withoutSpaces(send.text ?? '') : '';
	return text !== '' && prompt.includes(text);
}

function readSends(runtime: string, session: string, now: Date): Send[] {
	const file = sendsFile(runtime, session);
	if (!existsSync(file)) return [];
	return readFileSync(file, 'utf8').split('\n').filter(Boolean).slice(-SENDS_KEPT).flatMap((line) => {
		const send = parseSend(line);
		return send && isLive(send, now) ? [send] : [];
	});
}

/**
 * The server is about to type `text` into terminal session `session`. With `id` it is the user's own page message (recorded under that id); with null it is the
 * server's own text (a nudge, a notice, a note), which the hook must never record as the user's. Registered BEFORE the typing, so the hook never sees it first.
 */
export function registerSend(runtime: string, session: string, text: string, id: string | null, source: { kind: string; trace?: string } | null = null, now: Date = new Date()): void {
	if (!SESSION_RE.test(session)) return;
	try {
		const file = sendsFile(runtime, session);
		mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
		closeSync(openSync(file, 'a', 0o600));
		chmodSync(file, 0o600);
		const line = JSON.stringify({ fp: fingerprint(text), id, ...(source && { kind: source.kind, text, ...(source.trace && { trace: source.trace }) }), at: now.getTime() });
		// Written whole, so a text that can no longer match does not stay on disk.
		writeFileAtomic(file, [...readSends(runtime, session, now).map((send) => send.line), line, ''].join('\n'));
	} catch {
		// the hook then records it as the user's terminal message: only the server's own text is at risk, and it cannot do that without this file
	}
}

/**
 * The hook saw `text` as a prompt of `session`: -> `{ id }` when the server typed it as the user's own page message a moment ago (reuse the id, record nothing),
 * `{ id: null }` when it was the server's own text (record nothing, print nothing), or null when nobody registered it (the user typed it in the terminal).
 * One registration answers one prompt (a marker file made with 'wx'), and only the session it names.
 * A prompt that holds the server's own text and something more is the server's too: a terminal submits whatever its input box held together, and such
 * a prompt must not pass for the user's words.
 */
export function takeSend(runtime: string, session: string, text: string, now: Date = new Date()): { id: string | null; kind?: string; trace?: string } | null {
	if (!SESSION_RE.test(session)) return null;
	let live: Send[];
	try {
		live = readSends(runtime, session, now);
	} catch {
		return null;
	}
	const answer = ({ id, kind, trace }: Send) => ({ id, ...(kind && { kind }), ...(trace && { trace }) });
	const fp = fingerprint(text);
	const whole = live.find((send) => send.fp === fp && useSend(runtime, session, send));
	if (whole) return answer(whole);
	const prompt = withoutSpaces(text);
	const [joined] = live.filter((send) => holdsSend(prompt, send) && useSend(runtime, session, send));
	if (joined) return answer(joined);
	return null;
}
