// Small helpers so several local writers (CLIs, hooks, parallel agents) can share one JSON file
// without losing each other's updates or leaving a half-written file behind.
//
//   writeFileAtomic: write to a temp file in the same folder, then rename over the target, so a
//                    reader (or a crash) never sees a truncated file. Follows a symlink to its
//                    target first, so the compatibility links keep pointing at the real file.
//   withFileLock:    run a read-modify-write while holding an exclusive lock (mkdir is atomic),
//                    waiting briefly for another holder and breaking a lock a dead process left.

import { chmodSync, closeSync, constants as fsConstants, fstatSync, lstatSync, mkdirSync, openSync, opendirSync, readFileSync, readSync, realpathSync, renameSync, rmSync, rmdirSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export function writeFileAtomic(file: string, data: string | NodeJS.ArrayBufferView): void {
	let target = file;
	try {
		target = realpathSync(file);
	} catch {
		// the file does not exist yet: write it where it was asked for
	}
	// A rename replaces the file with the temp one, so an existing file's mode (a 0600 settings file holding tokens) is carried over by hand.
	let mode: number | null = null;
	try {
		mode = statSync(target).mode & 0o7777;
	} catch {
		// new file: it keeps the umask's mode
	}
	const temp = path.join(path.dirname(target), `.${path.basename(target)}.${process.pid}.${Date.now().toString(36)}.tmp`);
	try {
		writeFileSync(temp, data, mode === null ? undefined : { mode: 0o600 });
		if (mode !== null) chmodSync(temp, mode);
		renameSync(temp, target);
	} catch (err) {
		rmSync(temp, { force: true });
		throw err;
	}
}

// A command that calls process.exit() while holding a lock (validation errors) must not leave it behind.
const held = new Set<string>();
process.on('exit', () => {
	for (const lockPath of held) {
		try {
			rmdirSync(lockPath);
		} catch {
			// already released
		}
	}
});

const sleep = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

export function withFileLock<T>(lockPath: string, fn: () => T, { timeoutMs = 10000, staleMs = 30000 }: { timeoutMs?: number; staleMs?: number } = {}): T {
	const deadline = Date.now() + timeoutMs;
	for (;;) {
		try {
			mkdirSync(lockPath);
			break;
		} catch (err) {
			if (errorCode(err) !== 'EEXIST') throw err;
			try {
				if (Date.now() - statSync(lockPath).mtimeMs > staleMs) {
					rmdirSync(lockPath); // a holder that died without releasing
					continue;
				}
			} catch {
				continue; // released between our attempt and the stat
			}
			if (Date.now() > deadline) throw new Error(`could not get the lock ${path.basename(lockPath)} within ${timeoutMs / 1000}s (another command is writing; try again)`);
			sleep(20);
		}
	}
	held.add(lockPath);
	try {
		return fn();
	} finally {
		held.delete(lockPath);
		try {
			rmdirSync(lockPath);
		} catch {
			// already gone
		}
	}
}

/** Parsed JSON of `file`, or `fallback` when it is missing or not JSON. */
export function readJsonFile(file: string, fallback: unknown = null): unknown {
	try {
		return JSON.parse(readFileSync(file, 'utf8'));
	} catch {
		return fallback;
	}
}

/** The folder or file by its real path (symlinks followed), or null when it cannot be read. */
export function realOrNull(folder: string): string | null {
	try {
		return realpathSync(folder);
	} catch {
		return null;
	}
}

/** The same, falling back to the resolved path when it is not on disk. */
export const realOrResolved = (folder: string): string => realOrNull(folder) ?? path.resolve(folder);

export const sleepAsync = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** The `code` of a system error (ENOENT, EEXIST, ...), or undefined for anything else. */
export function errorCode(err: unknown): string | undefined {
	return typeof err === 'object' && err !== null && 'code' in err && typeof err.code === 'string' ? err.code : undefined;
}

/** The message of a thrown value, as `err.message` reads it for an Error. */
export function errorMessage(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

// --- reading another repo's folders ----------------------------------------------------------------------------------------
// Another repo's plans/ and projects/ can arrive through git, so their files are untrusted: a symlink could point anywhere and a FIFO would block a
// synchronous read for ever. These readers never follow a symlink, open only regular files and stop at a size cap.

/** A capped read: the text, or why there is none. */
export type CappedRead = { status: 'read'; text: string } | { status: 'missing' } | { status: 'refused'; reason: string } | { status: 'too-large'; size: number };

/** Opens `file` for reading only when it is a regular file and no symlink. */
function openRegular(file: string): { status: 'open'; fd: number } | Exclude<CappedRead, { status: 'read' } | { status: 'too-large' }> {
	let before: ReturnType<typeof lstatSync>;
	try {
		before = lstatSync(file);
	} catch (err) {
		return errorCode(err) === 'ENOENT' || errorCode(err) === 'ENOTDIR' ? { status: 'missing' } : { status: 'refused', reason: errorMessage(err) };
	}
	if (before.isSymbolicLink()) return { status: 'refused', reason: 'a symlink' };
	if (!before.isFile()) return { status: 'refused', reason: 'not a regular file' };
	let fd: number;
	try {
		// O_NOFOLLOW: the file cannot be swapped for a symlink between the lstat and the open; O_NONBLOCK: nor a FIFO block the open.
		fd = openSync(file, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK);
	} catch (err) {
		return { status: 'refused', reason: errorMessage(err) };
	}
	return { status: 'open', fd };
}

/**
 * Reads a regular file of at most `maxBytes`. With `part`, a larger file is not refused: its first (`head`, a front matter) or last (`tail`, a
 * JSON-lines log whose newest line is wanted) `maxBytes` are read instead. A symlink, a FIFO, a socket or a folder is refused without being
 * opened for reading.
 */
export function readFileCapped(file: string, maxBytes: number, { part = 'whole' }: { part?: 'whole' | 'head' | 'tail' } = {}): CappedRead {
	const open = openRegular(file);
	if (open.status !== 'open') return open;
	const { fd } = open;
	try {
		const opened = fstatSync(fd);
		if (!opened.isFile()) return { status: 'refused', reason: 'not a regular file' };
		if (opened.size > maxBytes && part === 'whole') return { status: 'too-large', size: opened.size };
		const length = Math.min(opened.size, maxBytes);
		const buffer = Buffer.alloc(length);
		let filled = 0;
		const start = part === 'tail' ? opened.size - length : 0;
		while (filled < length) {
			const count = readSync(fd, buffer, filled, length - filled, start + filled);
			if (count === 0) break;
			filled += count;
		}
		return { status: 'read', text: buffer.subarray(0, filled).toString('utf8') };
	} catch (err) {
		return { status: 'refused', reason: errorMessage(err) };
	} finally {
		closeSync(fd);
	}
}

/**
 * Hands `each` the lines of a file from its end, a chunk at a time (the lines of a chunk in file order), until it returns false, the start is
 * reached or `maxBytes` were read. false when the file cannot be read.
 */
export function readLinesBackward(file: string, { chunkBytes, maxBytes }: { chunkBytes: number; maxBytes: number }, each: (lines: string[]) => boolean): boolean {
	const open = openRegular(file);
	if (open.status !== 'open') return false;
	try {
		const size = fstatSync(open.fd).size;
		const floor = Math.max(0, size - maxBytes);
		let rest = Buffer.alloc(0);
		for (let end = size; end > floor; ) {
			const start = Math.max(floor, end - chunkBytes);
			const chunk = Buffer.alloc(end - start);
			let filled = 0;
			while (filled < chunk.length) {
				const count = readSync(open.fd, chunk, filled, chunk.length - filled, start + filled);
				if (count === 0) return false;
				filled += count;
			}
			end = start;
			const data = Buffer.concat([chunk, rest]);
			// Above the file's start the first line may be cut: it is kept for the chunk before.
			const cut = start === 0 ? -1 : data.indexOf(0x0a);
			if (start > 0 && cut === -1) {
				rest = data;
				continue;
			}
			rest = data.subarray(0, Math.max(0, cut));
			if (!each(data.subarray(cut + 1).toString('utf8').split('\n').filter(Boolean))) break;
		}
		return true;
	} catch {
		return false;
	} finally {
		closeSync(open.fd);
	}
}

/** Parsed JSON of a capped read, or null (missing, refused, too large or not JSON). `tooLarge` says a cap was the reason. */
export function readJsonCapped(file: string, maxBytes: number): { value: unknown; tooLarge: boolean } {
	const read = readFileCapped(file, maxBytes);
	if (read.status !== 'read') return { value: null, tooLarge: read.status === 'too-large' };
	try {
		return { value: JSON.parse(read.text), tooLarge: false };
	} catch {
		return { value: null, tooLarge: false };
	}
}

/** One entry of a folder, by its own type: a symlink is `other`, never what it points at. */
export interface SafeDirEntry {
	name: string;
	kind: 'file' | 'dir' | 'other';
}

/** The entries of a real folder (not a symlink to one), at most `maxEntries`; `truncated` when more were there. A missing folder lists nothing. */
export function listDirNoFollow(dir: string, maxEntries: number): { entries: SafeDirEntry[]; truncated: boolean } {
	try {
		if (!lstatSync(dir).isDirectory()) return { entries: [], truncated: false };
	} catch {
		return { entries: [], truncated: false };
	}
	const entries: SafeDirEntry[] = [];
	let handle: ReturnType<typeof opendirSync> | null = null;
	try {
		handle = opendirSync(dir);
		for (let dirent = handle.readSync(); dirent; dirent = handle.readSync()) {
			if (entries.length === maxEntries) return { entries, truncated: true };
			entries.push({ name: dirent.name, kind: dirent.isSymbolicLink() ? 'other' : dirent.isFile() ? 'file' : dirent.isDirectory() ? 'dir' : 'other' });
		}
		return { entries, truncated: false };
	} catch {
		return { entries, truncated: false };
	} finally {
		handle?.closeSync();
	}
}

/** Whether `dir` is a real folder: it exists and is not a symlink. */
export function isRealDir(dir: string): boolean {
	try {
		return lstatSync(dir).isDirectory();
	} catch {
		return false;
	}
}
