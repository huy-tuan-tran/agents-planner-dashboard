// Small text helpers the sections share: how a time, an id, an error and a task's worker are worded. Pure, so they are unit tested.

import type { SubplanSummary } from '@agent-planner/core/types/plans.ts';
import type { Task } from './types.ts';

/** The message of what a `catch` caught: an Error everywhere these pages throw or await. */
export const errorMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** `justNow` is how many seconds still read as "just now". */
export function relativeTime(ms: number, justNow = 5): string {
	const seconds = Math.max(0, Math.round(ms / 1000));
	if (seconds < justNow) return 'just now';
	if (seconds < 60) return `${seconds}s ago`;
	const minutes = Math.round(seconds / 60);
	if (minutes < 60) return `${minutes}m ago`;
	const hours = Math.round(minutes / 60);
	return `${hours}h ago`;
}

export function formatClock(iso: string | undefined): string {
	try {
		return new Date(iso ?? NaN).toLocaleString(undefined, {
			month: 'short',
			day: 'numeric',
			hour: '2-digit',
			minute: '2-digit',
		});
	} catch {
		return iso ?? '--';
	}
}

export const SHORT = (value: string | null | undefined): string => (value ? String(value).slice(0, 8) : '');

// Who works a task, as the board words it: a subagent, a peer session (its id, shortened) or the main session itself.
export const workerLabel = (task: Task): string => (task.agent_kind === 'main' ? 'main session' : task.agent_kind === 'peer' ? `peer ${SHORT(task.agent)}` : task.agent ? `agent ${task.agent}` : '');
export const workerTitle = (task: Task): string => (task.agent_kind === 'main' ? 'The main session works on this task itself' : task.agent_kind === 'peer' ? 'A peer session works on this task' : 'The subagent working on this task');

// "sub plan 4/9" (or "sub plan done 9/9", "sub plan closed 4/9"): the chip a task with a sub plan carries.
export const subplanLabel = (sub: SubplanSummary): string => `sub plan ${sub.closedBy ? 'closed' : sub.status === 'done' ? 'done' : ''} ${sub.done}/${sub.total}`.replace('  ', ' ');

/** A full git sha (40 or 64 hex digits) in a line on the page, cut to its first 7: a merge sha on a review card's "taken by autopilot" line would
 *  otherwise be one unbroken word wider than the Review sidebar. */
export function shortShas(text: string): string {
	return text.replace(/\b([0-9a-f]{7})(?:[0-9a-f]{33}|[0-9a-f]{57})\b/gi, '$1');
}
