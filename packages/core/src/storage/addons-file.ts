// A dashboard's add-on switch (specs/addons/README.md, "The switch"): `<data>/addons.json`, `{"v":1,"addons":{"<id>":{"on","since","nonce"}}}`,
// written only by `addons.ts on|off` once the user's own words are checked. Each write first appends a proof line to its own small file,
// `<data>/global/addons-trace.jsonl` (capped, never followed through a symlink, appended only here), carrying the entry's nonce and value and the
// user's words; addons.ts mirrors it to the global trace.jsonl for the Traces tab, but only the proof file is read back. An entry the latest proof
// line of its add-on does not match (a hand edit, a nonce replayed from an older line, a proof file that is missing, flooded or not a regular file)
// is not used, so its add-on keeps its default, and the reason is reported. addons.json is read with the capped no-follow reader: a missing,
// damaged, oversized or symlinked file means every add-on's default. Storage knows no add-on ids: domain/addon-switch.ts applies them.
// A tripwire, not a boundary: a session of the same user that writes both files passes (the same residual as storage/autopilot-switch.ts).

import { randomBytes } from 'node:crypto';
import { closeSync, constants as fsConstants, fstatSync, lstatSync, mkdirSync, openSync, writeSync } from 'node:fs';
import path from 'node:path';
import { errorCode, errorMessage, readFileCapped, withFileLock, writeFileAtomic } from './fs-safe.ts';
import { isRecord } from './json-fields.ts';

export const ADDONS_FILE_NAME = 'addons.json';
export const ADDONS_PROOF_FILE_NAME = 'addons-trace.jsonl';
/** The trace event addons.ts mirrors each switch to, and the target it names: `addon:<id>`. */
export const ADDON_SET_ACTION = 'addon.set';
const ADDONS_READ_MAX_BYTES = 64 * 1024;
/** The proof file is read whole or not at all: a larger one (flooded) proves nothing, and no line is appended to it. */
export const ADDONS_PROOF_MAX_BYTES = 1024 * 1024;
/** The user's words as the proof line keeps them. */
export const SAID_MAX_CHARACTERS = 300;
const NONCE_RE = /^[0-9a-f]{32}$/;
/** An add-on id as the files may hold it; unknown ids are ignored by the domain layer, never written. */
const ADDON_NAME_RE = /^[a-z][a-z0-9-]{0,39}$/;
/** The write sets `since` just before the proof line's `at`, under one lock: further apart than this is not one write. */
const SINCE_GAP_MS = 10 * 1000;

export interface AddonEntry {
	on: boolean;
	/** ISO time of the write. */
	since: string;
	/** 32 hex characters, fresh on every write; the proof line carries the same one. */
	nonce: string;
}

export interface AddonsFile {
	v: 1;
	addons: Record<string, AddonEntry>;
}

/** One line of the proof file. */
export interface AddonProof {
	v: 1;
	at: string;
	addon: string;
	on: boolean;
	nonce: string;
	session: string;
	trace: string;
	/** The user's words that switched it (`--user-msg`), capped. */
	said: string;
}

/** What the file says once checked: the entries its proof file proves, and why the rest (or the whole file) was not used. */
export interface AddonsRead {
	entries: Map<string, AddonEntry>;
	problems: string[];
}

export const addonsFilePath = (dataDir: string): string => path.join(dataDir, ADDONS_FILE_NAME);
/** The data folder's global folder (storage/plans.ts names it): it holds the proof file, and the trace.jsonl the switch is mirrored to. */
export const addonsTraceDir = (dataDir: string): string => path.join(dataDir, 'global');
export const addonsProofPath = (dataDir: string): string => path.join(addonsTraceDir(dataDir), ADDONS_PROOF_FILE_NAME);

const isTime = (value: unknown): value is string => typeof value === 'string' && Number.isFinite(Date.parse(value));

function parseEntry(value: unknown): AddonEntry | null {
	if (!isRecord(value)) return null;
	const { on, since, nonce } = value;
	if (typeof on !== 'boolean' || !isTime(since) || typeof nonce !== 'string' || !NONCE_RE.test(nonce)) return null;
	return { on, since, nonce };
}

/** The file as written, or why it cannot be used whole: missing (no problem), a symlink, not a regular file, too large, not JSON, a wrong version. */
export function readAddonsFile(dataDir: string): { file: AddonsFile | null; problem: string | null } {
	const read = readFileCapped(addonsFilePath(dataDir), ADDONS_READ_MAX_BYTES);
	if (read.status === 'missing') return { file: null, problem: null };
	if (read.status === 'too-large') return { file: null, problem: `${ADDONS_FILE_NAME} is larger than ${ADDONS_READ_MAX_BYTES} bytes` };
	if (read.status === 'refused') return { file: null, problem: `${ADDONS_FILE_NAME} cannot be read (${read.reason})` };
	let parsed: unknown;
	try {
		parsed = JSON.parse(read.text);
	} catch {
		return { file: null, problem: `${ADDONS_FILE_NAME} is not JSON` };
	}
	if (!isRecord(parsed) || parsed.v !== 1 || !isRecord(parsed.addons)) return { file: null, problem: `${ADDONS_FILE_NAME} is not version 1 ({"v":1,"addons":{...}})` };
	const addons: Record<string, AddonEntry> = {};
	for (const [name, value] of Object.entries(parsed.addons)) {
		const entry = ADDON_NAME_RE.test(name) ? parseEntry(value) : null;
		if (entry) addons[name] = entry;
	}
	return { file: { v: 1, addons }, problem: null };
}

function parseProof(value: unknown): AddonProof | null {
	if (!isRecord(value) || value.v !== 1) return null;
	const { at, addon, on, nonce, session, trace, said } = value;
	if (!isTime(at) || typeof addon !== 'string' || !ADDON_NAME_RE.test(addon) || typeof on !== 'boolean' || typeof nonce !== 'string' || !NONCE_RE.test(nonce)) return null;
	if (typeof session !== 'string' || typeof trace !== 'string' || typeof said !== 'string') return null;
	return { v: 1, at, addon, on, nonce, session, trace, said };
}

/**
 * The latest proof line of each add-on, or why the proof file cannot be read: it is read whole, by the no-follow reader, so a file over the cap
 * (flooded), a symlink or a FIFO proves nothing rather than only its tail. A later line replaces an earlier one, so an older nonce never proves
 * an entry again. `missing` is a file that does not exist (no add-on was ever switched).
 */
function latestProofs(dataDir: string): { proofs: Map<string, AddonProof>; status: 'read' | 'missing' | 'unreadable'; reason?: string } {
	const proofs = new Map<string, AddonProof>();
	const read = readFileCapped(addonsProofPath(dataDir), ADDONS_PROOF_MAX_BYTES);
	if (read.status === 'missing') return { proofs, status: 'missing' };
	if (read.status === 'too-large') return { proofs, status: 'unreadable', reason: `${ADDONS_PROOF_FILE_NAME} is larger than ${ADDONS_PROOF_MAX_BYTES} bytes` };
	if (read.status === 'refused') return { proofs, status: 'unreadable', reason: `${ADDONS_PROOF_FILE_NAME} cannot be read (${read.reason})` };
	for (const line of read.text.split('\n')) {
		if (!line.trim()) continue;
		let parsed: unknown;
		try {
			parsed = JSON.parse(line);
		} catch {
			continue;
		}
		const proof = parseProof(parsed);
		if (proof) proofs.set(proof.addon, proof);
	}
	return { proofs, status: 'read' };
}

/**
 * The entries of addons.json that the latest proof line of their add-on proves (same nonce, same value, `since` within the write gap).
 * A name `isKnown` refuses (a removed add-on's entry in an old file) is skipped with one warning and its proof is not checked.
 */
export function readProvedAddons(dataDir: string, isKnown: (name: string) => boolean = () => true): AddonsRead {
	const { file, problem } = readAddonsFile(dataDir);
	const entries = new Map<string, AddonEntry>();
	if (!file) return { entries, problems: problem ? [problem] : [] };
	const problems: string[] = [];
	const { proofs, status, reason } = latestProofs(dataDir);
	for (const [name, entry] of Object.entries(file.addons)) {
		if (!isKnown(name)) {
			problems.push(`${name}: not an add-on (any more), ignored`);
			continue;
		}
		const proof = proofs.get(name);
		if (status !== 'read') {
			problems.push(`${name}: its proof cannot be checked (${status === 'missing' ? `${ADDONS_PROOF_FILE_NAME} is missing` : reason}), so its default is used`);
			continue;
		}
		if (!proof || proof.nonce !== entry.nonce || proof.on !== entry.on || Math.abs(Date.parse(entry.since) - Date.parse(proof.at)) > SINCE_GAP_MS) {
			problems.push(`${name}: no proof line in ${ADDONS_PROOF_FILE_NAME} matches it (a hand edit of ${ADDONS_FILE_NAME}?), so its default is used`);
			continue;
		}
		entries.set(name, entry);
	}
	return { entries, problems };
}

/**
 * The time the user's words must come after to switch the add-on: its latest proof line, else (the proof lost) the `since` of the entry addons.json
 * still holds, whichever is later; null when neither exists. A proof file that cannot be read throws: switching then waits until it is fixed.
 */
export function lastAddonSet(dataDir: string, name: string): string | null {
	const { proofs, status, reason } = latestProofs(dataDir);
	if (status === 'unreadable') throw new Error(`${reason}: the last switch cannot be known; the user removes or repairs it by hand`);
	const times = [proofs.get(name)?.at, readAddonsFile(dataDir).file?.addons[name]?.since].filter(isTime).map((time) => Date.parse(time));
	return times.length ? new Date(Math.max(...times)).toISOString() : null;
}

// Appends one line to the proof file: created if missing, never through a symlink (O_NOFOLLOW), only to a regular file under the cap.
function appendProofLine(dataDir: string, proof: AddonProof): void {
	const file = addonsProofPath(dataDir);
	mkdirSync(path.dirname(file), { recursive: true });
	const line = `${JSON.stringify(proof)}\n`;
	let fd: number;
	try {
		fd = openSync(file, fsConstants.O_WRONLY | fsConstants.O_APPEND | fsConstants.O_CREAT | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK, 0o644);
	} catch (err) {
		throw new Error(`${ADDONS_PROOF_FILE_NAME} cannot be opened (${errorMessage(err)})`);
	}
	try {
		const opened = fstatSync(fd);
		if (!opened.isFile()) throw new Error(`${ADDONS_PROOF_FILE_NAME} is not a regular file`);
		if (opened.size + Buffer.byteLength(line) > ADDONS_PROOF_MAX_BYTES) throw new Error(`${ADDONS_PROOF_FILE_NAME} is full (${ADDONS_PROOF_MAX_BYTES} bytes)`);
		writeSync(fd, line);
	} finally {
		closeSync(fd);
	}
}

/**
 * Sets one add-on on or off: under the file's lock, the proof line is appended first (a proof file that cannot be read or written stops it, and
 * nothing changes), then `mirror` (the trace event for the Traces tab; its failure changes nothing), then the file is rewritten with the entries
 * the proof file still proves plus the new one. A symlinked addons.json is refused, never written through. Throws with the reason.
 */
export function writeAddonEntry(dataDir: string, name: string, on: boolean, who: { session: string; trace: string; said: string }, mirror: (proof: AddonProof) => void = () => {}): AddonEntry {
	if (!ADDON_NAME_RE.test(name)) throw new Error(`bad add-on name: ${name}`);
	const file = addonsFilePath(dataDir);
	mkdirSync(dataDir, { recursive: true });
	return withFileLock(`${file}.lock`, () => {
		try {
			if (!lstatSync(file).isFile()) throw new Error(`${file} is not a regular file (a symlink?): remove it by hand, then switch again`);
		} catch (err) {
			if (errorCode(err) !== 'ENOENT') throw err;
		}
		const { status, reason } = latestProofs(dataDir);
		if (status === 'unreadable') throw new Error(`${reason}: the user removes or repairs it by hand, then switches again`);
		const kept = readProvedAddons(dataDir).entries;
		const nonce = randomBytes(16).toString('hex');
		const entry: AddonEntry = { on, since: new Date().toISOString(), nonce };
		const proof: AddonProof = { v: 1, at: entry.since, addon: name, on, nonce, session: who.session, trace: who.trace, said: who.said.slice(0, SAID_MAX_CHARACTERS) };
		appendProofLine(dataDir, proof);
		mirror(proof);
		kept.set(name, entry);
		const addons = Object.fromEntries([...kept.entries()].sort(([a], [b]) => a.localeCompare(b)));
		writeFileAtomic(file, `${JSON.stringify({ v: 1, addons } satisfies AddonsFile, null, '\t')}\n`);
		return entry;
	});
}
