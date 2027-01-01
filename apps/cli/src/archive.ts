// Moving a report or a doc into its folder's archive/ subfolder (and back). Nothing is deleted: the file
// keeps its content and can be restored. The server lists only the files directly in the folder, so an
// archived file simply disappears from the tab. The name is validated by the caller against a strict
// file-name pattern; here it must also be a bare name, and both ends must stay inside `dir`.
import { type Stats, existsSync, linkSync, lstatSync, mkdirSync, renameSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import type { StatusFailure } from '@agent-planner/core/types/results.ts';
import { errorCode, errorMessage } from '@agent-planner/core/storage/fs-safe.ts';

export const ARCHIVE_DIR = 'archive';

/** `assetsName` (e.g. "<stem>.assets"): that folder, if there is one, moves along with the file. */
/** direction 'archive' (dir/<name> -> dir/archive/<name>) or 'restore' (the reverse). -> { ok } | { ok: false, error, status } */
export function moveToArchive({ dir, name, direction = 'archive', assetsName = '' }: { dir: string; name: unknown; direction?: 'archive' | 'restore'; assetsName?: string }): { ok: true } | StatusFailure {
	if (typeof name !== 'string' || name !== path.basename(name) || name.startsWith('.') || name.includes('\0')) return { ok: false, status: 400, error: 'the name must be a plain file name' };
	const archive = path.join(dir, ARCHIVE_DIR);
	const [from, to] = direction === 'restore' ? [path.join(archive, name), path.join(dir, name)] : [path.join(dir, name), path.join(archive, name)];
	if (path.dirname(path.resolve(from)) !== path.resolve(direction === 'restore' ? archive : dir) || path.dirname(path.resolve(to)) !== path.resolve(direction === 'restore' ? dir : archive)) return { ok: false, status: 400, error: 'path escapes the folder' };
	let info: Stats;
	try {
		info = lstatSync(from);
	} catch {
		return { ok: false, status: 404, error: `${name} is not ${direction === 'restore' ? 'in the archive' : 'here'}` };
	}
	if (!info.isFile()) return { ok: false, status: 400, error: `${name} is not a regular file` };
	if (existsSync(to)) return { ok: false, status: 409, error: `${name} already exists in ${direction === 'restore' ? 'the folder' : 'the archive'}` };
	mkdirSync(archive, { recursive: true });
	// link then unlink: an existing target is never replaced, even in a race.
	try {
		linkSync(from, to);
	} catch (err) {
		return { ok: false, status: errorCode(err) === 'EEXIST' ? 409 : 500, error: errorCode(err) === 'EEXIST' ? `${name} already exists there` : errorMessage(err) };
	}
	unlinkSync(from);
	if (assetsName && assetsName === path.basename(assetsName)) {
		const [dirFrom, dirTo] = direction === 'restore' ? [path.join(archive, assetsName), path.join(dir, assetsName)] : [path.join(dir, assetsName), path.join(archive, assetsName)];
		try {
			if (lstatSync(dirFrom).isDirectory() && !existsSync(dirTo)) renameSync(dirFrom, dirTo);
		} catch {
			// no assets folder: nothing to move
		}
	}
	return { ok: true };
}
