// `harness-eval.ts list` warns about a case whose fixture board holds a task that looks stale to the dashboard's drift hook (imp-49): the Stop hook
// then holds the session until it fixes the board, and the final-message graders read that instead of the case's own claim.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

export const STALE_TASK_DAYS = 2;
const STALE_STATUSES = new Set(['running', 'waiting-user']);
const BOARD_FILES = new Set(['plan.json', 'state.json']);
const MAX_DEPTH = 8;
const SKIPPED_FOLDERS = new Set(['.git', 'node_modules']);

function boardFiles(dir: string, depth = 0): string[] {
	if (depth > MAX_DEPTH) return [];
	const found: string[] = [];
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		if (entry.isDirectory()) {
			if (!SKIPPED_FOLDERS.has(entry.name)) found.push(...boardFiles(path.join(dir, entry.name), depth + 1));
		} else if (entry.isFile() && BOARD_FILES.has(entry.name)) found.push(path.join(dir, entry.name));
	}
	return found;
}

function hasStaleTask(file: string, now: number): boolean {
	let parsed: unknown;
	try {
		parsed = JSON.parse(readFileSync(file, 'utf8'));
	} catch {
		return false;
	}
	const tasks = (parsed as { tasks?: unknown })?.tasks;
	if (!Array.isArray(tasks)) return false;
	const limit = STALE_TASK_DAYS * 86_400_000;
	for (const task of tasks as { id?: unknown; status?: unknown; updatedAt?: unknown }[]) {
		if (typeof task?.status !== 'string' || !STALE_STATUSES.has(task.status)) continue;
		const updated = typeof task.updatedAt === 'string' ? Date.parse(task.updatedAt) : Number.NaN;
		if (Number.isFinite(updated) && now - updated > limit) return true;
	}
	return false;
}

/** One warning per fixture board file holding a stale running or waiting-user task, unless the case's scaffold script stamps `updatedAt`. */
export function staleFixtureWarnings(caseDir: string, caseName: string, scaffoldScript: string | null, now = Date.now()): string[] {
	const filesDir = path.join(caseDir, 'files');
	if (!existsSync(filesDir)) return [];
	for (const script of new Set(['place-files.sh', scaffoldScript].filter((name): name is string => !!name))) {
		const scriptPath = path.join(caseDir, script);
		if (existsSync(scriptPath) && readFileSync(scriptPath, 'utf8').includes('updatedAt')) return [];
	}
	const stale = boardFiles(filesDir)
		.filter((file) => hasStaleTask(file, now))
		.map((file) => path.relative(caseDir, file));
	if (!stale.length) return [];
	return [`case ${caseName}: ${stale.join(', ')} hold a running or waiting-user task with updatedAt over ${STALE_TASK_DAYS} days old; stamp the time in place-files.sh (the drift hook would hold the Stop)`];
}
