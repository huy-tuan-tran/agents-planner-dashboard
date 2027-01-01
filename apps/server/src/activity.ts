// Pure helpers for the live activity feed: which paths to ignore, and a small
// ring buffer of recent entries. No I/O, so the server and tests share it.

const IGNORED_SEGMENTS = new Set(['node_modules', '.git', 'dist', 'build', '.turbo', '.vite', '.next', 'coverage', '.DS_Store', '.cache']);
const IGNORED_SUFFIXES = ['.db', '.db-journal', '.db-wal', '.db-shm', '.lock', '.swp', '.tmp', '~'];
export const PATH_MAX = 300;

export function shouldIgnore(relPath: string): boolean {
	if (!relPath || relPath.length > PATH_MAX) return true;
	const segments = relPath.split(/[\\/]/);
	if (segments.some((segment) => IGNORED_SEGMENTS.has(segment) || segment.endsWith('.db.lock'))) return true;
	const name = segments.at(-1) ?? '';
	return IGNORED_SUFFIXES.some((suffix) => name.endsWith(suffix)) || /^\.#|^#.*#$/.test(name);
}

// kind: 'changed' | 'removed' (file events) or 'pending' | 'reply' | 'worker' (semantic).
/** A ring buffer of the last `max` entries; each stored entry gets a number and its time. */
export interface ActivityLog<Entry extends object> {
	push(entry: Entry): Entry & { id: number; at: string };
	snapshot(): (Entry & { id: number; at: string })[];
}

export function createActivityLog<Entry extends object>({ max = 100 }: { max?: number } = {}): ActivityLog<Entry> {
	let seq = 0;
	const entries: (Entry & { id: number; at: string })[] = [];
	return {
		push(entry) {
			const stored = { id: ++seq, at: new Date().toISOString(), ...entry };
			entries.push(stored);
			if (entries.length > max) entries.shift();
			return stored;
		},
		snapshot: () => entries.slice(),
	};
}
