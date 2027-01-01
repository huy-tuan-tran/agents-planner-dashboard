// A project's autopilot switch (specs/core/data-and-inbox.md, "Autopilot"): `<state dir>/autopilot/<project id>.json`, written only by the dashboard server when
// the user clicks it on (and by `recordTake` below, which only appends to `takes`). Everything here fails closed: a file that is missing, damaged,
// expired, or has no matching `autopilot.on` trace event in the project's trace (the proof that a click made it, not a hand edit) reads as off.
// The event also holds the time and the plan: the file is checked against them, and the event's values are the ones used.

import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { PLAN_ID_RE, extraPlanDir, readPlanMeta } from './plans.ts';
import { projectDir } from './locations.ts';
import { rolledLogFiles } from './log-roll.ts';
import { readFileCapped, withFileLock, writeFileAtomic } from './fs-safe.ts';
import { isRecord } from './json-fields.ts';

/** The take kind of an ask turned into a task on the user's plain words (`ask.ts transform`) while the switch is on. */
export const ASK_TRANSFORM_KIND = 'ask-transform';

export interface AutopilotTake {
	/** The question card's id. */
	item: string;
	plan: string;
	/** '' when the card has no --task. */
	task: string;
	/** The eligible kind it was taken under. */
	kind: string;
	/** The recommended option's bold label. */
	option: string;
	/** sha256 of the sorted, lower-cased, whitespace-collapsed bold option labels. */
	optionsHash: string;
	/** The progress fingerprint at take time (apps/cli/src/addons/autopilot/gate.ts). */
	progress: string;
	/** ISO time. */
	at: string;
	/** Set by the server when the user moves the card back to review: the same decision is never taken again. */
	reopened?: true;
	/** Set when the summary card listed it. */
	summarized?: true;
	/** A merge autopilot kept (kind `merge`): its merge commit, which Reopen reverts. */
	commit?: string;
	/** The check that was failing when it was taken (`--failing`, or a verify task's failing gates): the same one again is a loop. */
	failing?: string;
	/** A cap take: the plan's rounds of that cap before it, which Reopen sets back. */
	capBefore?: number;
}

export interface AutopilotSwitchFile {
	v: 1;
	on: boolean;
	/** ISO time of turn-on. */
	since: string;
	/** 32 hex characters, fresh on every turn-on; the `autopilot.on` trace event carries the same one. */
	nonce: string;
	/** The plan active at turn-on ('' when none): auto-off when it is done. */
	plan: string;
	takes: AutopilotTake[];
}

/** Why autopilot is off, as a page and a hook tell them apart: it ran its 24 hours out, its plan is done, the user switched it off, or nothing valid says it is on. */
export type AutopilotOffCause = 'expired' | 'plan-done' | 'switched-off' | 'unproven';

/**
 * The reader's verdict. On: `endsAt` is when it expires (ms: the latest click's time plus the lifetime). Off: `reason` is the sentence, `cause` the
 * kind of it, and `endedAt` (ms) is set for `expired` (when the 24 hours ran out); a switch that was never on has no cause.
 */
export type AutopilotState =
	| { on: true; file: AutopilotSwitchFile; endsAt: number }
	| { on: false; reason: string; cause?: AutopilotOffCause; endedAt?: number };

/** How long one switch-on lasts. */
export const AUTOPILOT_LIFETIME_MS = 24 * 60 * 60 * 1000;
const FUTURE_SKEW_MS = 5 * 60 * 1000;
/** The server writes the file's `since` just before the event's `at`, under one lock: more apart than this is not one click. */
const SINCE_GAP_MS = 10 * 1000;
const NONCE_RE = /^[0-9a-f]{32}$/;
const TRACE_FILE_NAME = 'trace.jsonl';
/** Above the largest live trace.jsonl the append ceiling allows (`TRACE_FILE_CEILING_BYTES` in domain/trace.ts: 8 MB), so a normal file always reads whole. */
export const TRACE_READ_MAX_BYTES = 16 * 1024 * 1024;
const SWITCH_READ_MAX_BYTES = 1024 * 1024;

export function autopilotSwitchPath(stateDir: string, projectId: string): string {
	if (!PLAN_ID_RE.test(projectId)) throw new TypeError('bad project id');
	return path.join(stateDir, 'autopilot', `${projectId}.json`);
}

const isText = (value: unknown): value is string => typeof value === 'string';

function parseTake(value: unknown): AutopilotTake | null {
	if (!isRecord(value)) return null;
	const { item, plan, task, kind, option, optionsHash, progress, at, reopened, summarized, commit, failing, capBefore } = value;
	if (!isText(item) || !isText(plan) || !isText(task) || !isText(kind) || !isText(option) || !isText(optionsHash) || !isText(progress) || !isText(at)) return null;
	if ((reopened !== undefined && reopened !== true) || (summarized !== undefined && summarized !== true)) return null;
	if (commit !== undefined && !(isText(commit) && /^[0-9a-f]{40}$/.test(commit))) return null;
	if (failing !== undefined && !isText(failing)) return null;
	if (capBefore !== undefined && !(typeof capBefore === 'number' && Number.isInteger(capBefore) && capBefore >= 0)) return null;
	return {
		...{ item, plan, task, kind, option, optionsHash, progress, at },
		...(reopened ? { reopened: true as const } : {}),
		...(summarized ? { summarized: true as const } : {}),
		...(commit ? { commit } : {}),
		...(failing ? { failing } : {}),
		...(capBefore !== undefined ? { capBefore } : {}),
	};
}

/** The switch file, or null for a missing file, bad JSON, a wrong version or any field of the wrong type. */
export function readAutopilotSwitch(stateDir: string, projectId: string): AutopilotSwitchFile | null {
	let file: string;
	try {
		file = autopilotSwitchPath(stateDir, projectId);
	} catch {
		return null;
	}
	const read = readFileCapped(file, SWITCH_READ_MAX_BYTES);
	if (read.status !== 'read') return null;
	let parsed: unknown;
	try {
		parsed = JSON.parse(read.text);
	} catch {
		return null;
	}
	if (!isRecord(parsed) || parsed.v !== 1 || typeof parsed.on !== 'boolean') return null;
	const { since, nonce, plan, takes } = parsed;
	if (!isText(since) || Number.isNaN(Date.parse(since)) || !isText(nonce) || !NONCE_RE.test(nonce) || !isText(plan) || !Array.isArray(takes)) return null;
	const parsedTakes: AutopilotTake[] = [];
	for (const entry of takes) {
		const take = parseTake(entry);
		if (!take) return null;
		parsedTakes.push(take);
	}
	return { v: 1, on: parsed.on, since, nonce, plan, takes: parsedTakes };
}

/** What the latest unclosed `autopilot.on` trace event proves: the nonce, the time of the click (the event's own `at`) and the plan named in its detail ('' for none). */
interface AutopilotProof {
	nonce: string;
	/** The time of the latest click (a turn-on or an extend): the 24 hours count from it. */
	at: number;
	/** The time of the turn-on the extends belong to: the file's `since` and the start of the autopilot session. */
	startedAt: number;
	plan: string;
}

// The detail the server writes (apps/server/src/addons/autopilot/autopilot.ts) for `autopilot.on` and `autopilot.extend`: `nonce <hex>[ plan <id>]`.
// Anything else is not a click's event.
const ON_DETAIL_RE = /^nonce ([0-9a-f]{32})(?: plan (\S+))?$/;

/**
 * The proof of the latest `autopilot.on` event of the project's trace that no later `autopilot.off` follows, written by the user (actor user, no
 * session), or null. An `autopilot.extend` after it, by the user and naming the same plan, renews the proof: the nonce and the time of the latest
 * click count, the turn-on's time stays the start. An extend with no turn-on before it, or naming another plan, proves nothing. The trace is read by this file's own small reader: storage cannot import the domain layer's trace module.
 */
function provedOn(projectFolder: string): AutopilotProof | null {
	// The click's events are read newest file first: the live trace (and a set-aside file of a roll in progress), then the month files from the newest back,
	// until the latest turn-on or turn-off is found and no older month could hold a later event. A turn-on can be many months back (turned on in November,
	// extended every day since: the extends sit in the newest files, the turn-on in an old one), so no fixed number of months is enough.
	const traceFile = path.join(projectFolder, TRACE_FILE_NAME);
	interface Click {
		at: number;
		order: number;
		event: Record<string, unknown>;
	}
	const clicks: Click[] = [];
	// A part that could hold a newer click and cannot be read whole (too large, a symlink, a read error) makes the answer "not proven": skipping it could
	// hide a later `autopilot.off`, and a switch that cannot be proved stays off. A live file that does not exist is simply empty.
	let unreadable = false;
	const collect = (part: string, { missingOk }: { missingOk: boolean }): void => {
		const read = readFileCapped(part, TRACE_READ_MAX_BYTES);
		if (read.status === 'missing' && missingOk) return;
		if (read.status !== 'read') {
			unreadable = true;
			return;
		}
		for (const line of read.text.split('\n')) {
			if (!line.includes('autopilot.')) continue;
			let event: unknown;
			try {
				event = JSON.parse(line);
			} catch {
				continue;
			}
			if (!isRecord(event) || event.actor !== 'user' || (event.session !== null && event.session !== undefined)) continue;
			if (event.action !== 'autopilot.on' && event.action !== 'autopilot.off' && event.action !== 'autopilot.extend') continue;
			const at = isText(event.at) ? Date.parse(event.at) : Number.NaN;
			if (Number.isNaN(at)) continue;
			clicks.push({ at, order: clicks.length, event });
		}
	};
	const replay = (): { latest: AutopilotProof | null; decidedAt: number | null } => {
		let latest: AutopilotProof | null = null;
		let decidedAt: number | null = null;
		for (const { at, event } of [...clicks].sort((x, y) => x.at - y.at || x.order - y.order)) {
			if (event.action === 'autopilot.off') {
				latest = null;
				decidedAt = at;
			} else if (event.action === 'autopilot.on') {
				const detail = isText(event.detail) ? ON_DETAIL_RE.exec(event.detail) : null;
				latest = detail ? { nonce: detail[1] ?? '', at, startedAt: at, plan: detail[2] ?? '' } : null;
				decidedAt = at;
			} else {
				const turnedOn = latest as AutopilotProof | null;
				const detail = isText(event.detail) ? ON_DETAIL_RE.exec(event.detail) : null;
				if (turnedOn && detail && (detail[2] ?? '') === turnedOn.plan) latest = { ...turnedOn, nonce: detail[1] ?? '', at };
			}
		}
		return { latest, decidedAt };
	};
	for (const part of [`${traceFile}.migrating`, traceFile]) collect(part, { missingOk: true });
	for (const entry of rolledLogFiles(traceFile).reverse()) {
		const { decidedAt } = replay();
		if (decidedAt !== null) {
			const monthEnd = Date.UTC(Number(entry.month.slice(0, 4)), Number(entry.month.slice(5, 7)), 1);
			if (monthEnd <= decidedAt) break;
		}
		collect(entry.file, { missingOk: false });
		if (unreadable) return null;
	}
	return unreadable ? null : replay().latest;
}

/**
 * Whether autopilot is on for a project: only when the file is valid and `on`, and it agrees with the latest unclosed `autopilot.on` trace event
 * (the nonce, the plan, and a `since` within the click's own write gap). The lifetime counts from that event's time and the plan that must not be
 * done is that event's plan: the file is writable by any session of the user, so what it says about time and plan is only checked, never trusted.
 * The returned file carries the event's `since` and `plan`. The trace is read from `dataDir`, not from `stateDir`: pointing the state folder
 * (DASHBOARD_HOOK_STATE_DIR) at a forged one still needs the click's nonce, and gains only an empty `takes`, the accepted residual of a writable file.
 */
export function autopilotState({ stateDir, dataDir, projectId, now }: { stateDir: string; dataDir: string; projectId: string; now: Date | number }): AutopilotState {
	const at = typeof now === 'number' ? now : now.getTime();
	const file = readAutopilotSwitch(stateDir, projectId);
	if (!file) return { on: false, reason: 'no valid switch file' };
	if (!file.on) return { on: false, reason: 'switched off', cause: 'switched-off' };
	let projectFolder: string;
	try {
		projectFolder = projectDir(dataDir, projectId);
	} catch {
		return { on: false, reason: 'bad project id' };
	}
	const proof = provedOn(projectFolder);
	if (proof === null || proof.nonce !== file.nonce) return { on: false, reason: 'no autopilot.on trace event matches the switch file', cause: 'unproven' };
	if (Math.abs(Date.parse(file.since) - proof.startedAt) > SINCE_GAP_MS || file.plan !== proof.plan) return { on: false, reason: 'the switch file disagrees with its autopilot.on trace event', cause: 'unproven' };
	if (proof.at > at + FUTURE_SKEW_MS) return { on: false, reason: 'the switch was turned on in the future' };
	const endsAt = proof.at + AUTOPILOT_LIFETIME_MS;
	if (at >= endsAt) return { on: false, reason: 'switched on more than 24 h ago', cause: 'expired', endedAt: endsAt };
	if (proof.plan) {
		if (!PLAN_ID_RE.test(proof.plan)) return { on: false, reason: 'bad plan id in the autopilot.on event' };
		if (readPlanMeta(extraPlanDir(dataDir, proof.plan)).status === 'done') return { on: false, reason: 'the plan active at turn-on is done', cause: 'plan-done' };
	}
	return { on: true, file: { ...file, since: new Date(proof.startedAt).toISOString(), plan: proof.plan }, endsAt };
}

/** Runs `fn` holding the project's autopilot lock: the check of a card, its archive and its take happen under one hold, so two sessions cannot both take it. */
export function withAutopilotLock<T>(stateDir: string, projectId: string, fn: () => T): T {
	const file = autopilotSwitchPath(stateDir, projectId);
	mkdirSync(path.dirname(file), { recursive: true });
	return withFileLock(`${file}.lock`, fn);
}

/**
 * Appends a take to `takes` of a switch that is still on and has no take of that card yet; false otherwise. It takes the lock itself, unless the
 * caller already holds it (`held: true`, inside withAutopilotLock). Nothing but `takes` changes.
 */
export function recordTake(stateDir: string, projectId: string, take: AutopilotTake, { held = false }: { held?: boolean } = {}): boolean {
	const write = (): boolean => {
		const file = readAutopilotSwitch(stateDir, projectId);
		if (!file || !file.on || file.takes.some((entry) => entry.item === take.item)) return false;
		writeFileAtomic(autopilotSwitchPath(stateDir, projectId), `${JSON.stringify({ ...file, takes: [...file.takes, take] }, null, '\t')}\n`);
		return true;
	};
	return held ? write() : withAutopilotLock(stateDir, projectId, write);
}
