// What the other-project PreToolUse hook (apps/hooks/other-project-guard.ts) decides. A session belongs to the repo it started in, so the first
// edit of a file that lies in another listed project's repo is turned back once with a question for the user (switch to a session there, or
// confirm a one-off edit here); the answer is the user's, and a later edit of that project in the same session goes through. It is a nudge, not
// a boundary: it reads the path as given, and a project's repos from each dashboard's `projects/*/project.json` (small files, no git), and any failure (an unreadable list, an unwritable state folder) lets the call through.

import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { listProjectIds, readProject } from '@agent-planner/core/storage/projects.ts';
import type { DashboardEntry } from '@agent-planner/core/types/dashboards.ts';

const SAFE_SESSION_ID = /^[\w.-]{1,100}$/;

/** `target` with symlinks resolved as far as it exists (a file about to be created resolves through its nearest folder). */
function realish(target: string): string {
	const missing: string[] = [];
	let current = path.resolve(target);
	while (!existsSync(current) && path.dirname(current) !== current) {
		missing.unshift(path.basename(current));
		current = path.dirname(current);
	}
	try {
		return path.join(realpathSync(current), ...missing);
	} catch {
		return path.resolve(target);
	}
}

const inside = (root: string, target: string): boolean => target === root || target.startsWith(root.endsWith(path.sep) ? root : root + path.sep);

export interface OtherProjectAsk {
	project: string;
	reason: string;
}

/** The folders of every repo that the projects of the data folder `base` list; empty when nothing reads (a missing or malformed project.json drops that project only). */
function repoFolders(base: string): string[] {
	try {
		return listProjectIds(base).flatMap((id) => readProject(base, id)?.repos?.map((repo) => repo.path) ?? []);
	} catch {
		return [];
	}
}

/** The question to put to the user for an edit of `filePath`, or null: it is not in another listed project's repo, or `asked` holds that project. */
export function otherProjectAsk({ filePath, entries, ownDataDir, asked, openCommand }: { filePath: string; entries: readonly DashboardEntry[]; ownDataDir: string; asked: readonly string[]; openCommand: string }): OtherProjectAsk | null {
	if (!path.isAbsolute(filePath)) return null;
	const target = realish(filePath);
	const own = realish(ownDataDir);
	// The deepest repo holding the file decides, so a project folder inside another one is its own project. On a tie the own dashboard wins, so a repo
	// that one of this session's own projects lists is never held. Every repo of every project of a dashboard counts, not only its home.
	const claims = entries.flatMap((entry) => {
		const isOwn = realish(entry.dataDir) === own;
		return [entry.projectRoot, ...repoFolders(entry.dataDir)].map((folder) => ({ name: entry.name, own: isOwn, root: realish(folder) }));
	});
	for (const folder of repoFolders(ownDataDir)) claims.push({ name: '', own: true, root: realish(folder) });
	const holder = claims.filter(({ root }) => inside(root, target)).sort((a, b) => b.root.length - a.root.length || Number(b.own) - Number(a.own))[0];
	if (!holder || holder.own || asked.includes(holder.name)) return null;
	const { name } = holder;
	return {
		project: name,
		reason: `${filePath} is in project ${name}, not this session's project. Before editing it, ask the user: switch to a session there (give them \`! ${openCommand} ${name} --run\`), or confirm a one-off edit here.`,
	};
}

/** The file holding the projects `sessionId` was asked about, or null for an id that is not a plain name. */
export function askedFile(runtimeFolder: string, sessionId: string): string | null {
	return SAFE_SESSION_ID.test(sessionId) ? path.join(runtimeFolder, 'other-project-asked', `${sessionId}.json`) : null;
}

/** The project names this session was already asked about; none when the state cannot be read. */
export function readAsked(runtimeFolder: string, sessionId: string): string[] {
	const file = askedFile(runtimeFolder, sessionId);
	if (!file) return [];
	try {
		const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
		return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
	} catch {
		return [];
	}
}

/** Records that this session was asked about `project`. Silent when the state cannot be written (the guard then asks again, never blocks). */
export function recordAsked(runtimeFolder: string, sessionId: string, project: string): void {
	const file = askedFile(runtimeFolder, sessionId);
	if (!file) return;
	try {
		const names = readAsked(runtimeFolder, sessionId);
		if (names.includes(project)) return;
		mkdirSync(path.dirname(file), { recursive: true });
		writeFileSync(file, `${JSON.stringify([...names, project])}\n`);
	} catch {
		// a nudge never blocks on its own state
	}
}
