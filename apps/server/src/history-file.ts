// Where a plan's history.jsonl is, shared by the Map add-on's times and the task trail.

import path from 'node:path';

/**
 * Where a plan's history.jsonl is: plan-meta.json's historyFile (relative to the project root, and only when it stays inside it), else
 * history.jsonl in the plan's folder.
 */
export function historyFileOf(planDir: string, historyFile: string, repoRoot: string): string {
	if (historyFile) {
		const resolved = path.resolve(repoRoot, historyFile);
		if (resolved.startsWith(path.resolve(repoRoot) + path.sep)) return resolved;
	}
	return path.join(planDir, 'history.jsonl');
}
