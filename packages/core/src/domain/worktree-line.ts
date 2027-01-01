// The line `plan.ts drift` and the session-start hook print when recorded worktrees are left over (specs/setup/worktrees.md, "Worktree lifecycle"):
// read only and cheap (the record file and the boards, no git), so a hook can run it. The sweep itself is `worktree.ts sweep`.

import path from 'node:path';
import { cliCommand } from './commands.ts';
import { ownerIsDone } from './worktree-lifecycle.ts';
import type { OpenTasks } from './worktree-lifecycle.ts';
import { readWorktreeRecords } from '../storage/worktree-records.ts';

/** The records whose owner task (or parent's) is done or gone: each is waiting for a sweep. */
export function leftoverWorktrees(base: string, openTasks: (scope: string) => OpenTasks, scope?: string) {
	return readWorktreeRecords(base).records.filter((record) => (scope === undefined || record.scope === scope) && ownerIsDone(record, openTasks));
}

/** [what is wrong, the exact fix] for `plan.ts drift`, or null when nothing is waiting. */
export function worktreeDriftLines(base: string, openTasks: (scope: string) => OpenTasks, scope?: string): [string, string] | null {
	const left = leftoverWorktrees(base, openTasks, scope);
	if (!left.length) return null;
	const shown = left.slice(0, 3).map((record) => record.path).join(', ');
	return [
		`- ${left.length} recorded worktree${left.length === 1 ? '' : 's'} left behind, whose owner task is done (${shown}${left.length > 3 ? ', ...' : ''})`,
		`    fix: ${cliCommand('worktree')} sweep --trace new (removes the ones that hold nothing but setup output and ignored .temp scratch, files a question card for any that hold a commit outside main or another file, ignored ones included; --dry-run shows it first). Nobody has to ask for this cleanup.`,
	];
}

/** The one line the SessionStart hook prints, or null. */
export function worktreeSessionLine(base: string, openTasks: (scope: string) => OpenTasks): string | null {
	const left = leftoverWorktrees(base, openTasks);
	if (!left.length) return null;
	return `WORKTREES LEFT OVER: ${left.length} recorded worktree${left.length === 1 ? '' : 's'} (${left.slice(0, 3).map((record) => record.path).join(', ')}${left.length > 3 ? ', ...' : ''}) belong to finished tasks. Run \`${cliCommand('worktree')} sweep --trace new\` now, without asking the user: it removes the clean ones and files a card for any that hold work.`;
}

/** What `tellUserLine` reads of one teardown entry (the shape of `TeardownEntry` in `integrations/worktree-sweep.ts`, which the domain layer cannot import). */
export interface TellEntry {
	path: string;
	branch: string;
	action: 'removed' | 'kept' | 'card' | 'dropped';
	reason: string;
	card?: string;
	tasks?: string[];
}

/** A kept worktree's reason in a few plain words (the full reason stays on its own `worktree:` line). */
export function shortKeepReason(reason: string): string {
	if (/\bis locked\b/.test(reason)) return 'a worker still holds it (locked)';
	if (/still running|holds its own lease|cannot be read from the board/.test(reason)) return 'its task still runs';
	const filed = /card (\S+) was filed/.exec(reason);
	if (filed) return `it holds work that is not in main, and card ${filed[1]} asks you`;
	const first = (reason.split(/;| \(/)[0] ?? '').trim();
	return first.length > 80 ? `${first.slice(0, 77)}...` : first;
}

/**
 * The line after the counts line of a teardown (`worktree: N removed, M kept, ...`): what the session says to the user in its final message, one plain
 * sentence per worktree removed, kept or carded, or null when none of those happened (a dropped record alone is not worth the user's attention).
 */
export function tellUserLine(entries: TellEntry[]): string | null {
	const sentences = entries.flatMap((entry) => {
		const name = `worktree ${path.basename(entry.path)} (branch ${entry.branch})`;
		const tasks = entry.tasks?.length ? ` with task${entry.tasks.length === 1 ? '' : 's'} ${entry.tasks.join(', ')}` : '';
		if (entry.action === 'removed') return [`${name} was removed${tasks}; its branch is kept.`];
		if (entry.action === 'card') {
			const holds = /but it holds (.+)$/.exec(entry.reason)?.[1];
			return [`${name} was kept because it holds ${holds ?? 'work that is not in main'}; card ${entry.card ?? '(not filed)'} asks you what to do.`];
		}
		if (entry.action === 'kept') return [`${name} was kept: ${shortKeepReason(entry.reason)}.`];
		return [];
	});
	return sentences.length ? `tell the user: ${sentences.join(' ')}` : null;
}
