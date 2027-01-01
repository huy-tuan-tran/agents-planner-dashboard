// The "Autopilot trail" section of a task (the task's dialog and a review item's detail page) as plain rows: what each row says, its marks and
// its links. Pure. The server builds the trail (apps/server/src/task-trail.ts, GET /api/task-trail); its rows are core's types/payloads.ts.
// Titles and details are untrusted text: the component interpolates them as text.

import { url } from '../../lib/base.ts';
import { pageQueryOf } from '../../lib/page-ref.ts';
import { hrefFor } from '../../tabs/tab-route.ts';
import { peerWindowHref } from '../../lib/peer-refs.ts';
import type { TaskTrail, TrailEntry, TrailKind } from '@agent-planner/core/types/payloads.ts';

export type { TaskTrail, TrailEntry, TrailKind };

export interface TrailLink {
	text: string;
	href: string;
}

export interface TrailRow {
	at: string;
	kind: TrailKind;
	/** What happened, built from ids and the option. */
	label: string;
	/** The card title, commit subject or CLI note it is about (untrusted: shown as text). */
	text: string;
	detail: string;
	marks: string[];
	checks: string[];
	links: TrailLink[];
	/** Something the user may want to look at: a merge no card records, a reopened choice, a forced restart. */
	warn: boolean;
}

export const TRAIL_EMPTY_TEXT = 'Nothing has touched this task yet: no card, no take, no peer, no commit naming it.';

const ITEM_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,159}$/;
const PEER_SHORT_RE = /^[0-9a-f]{8}$/;
const short = (sha: string | undefined): string => (sha ?? '').slice(0, 8);
const cardLink = (item: string | undefined, text: string): TrailLink[] => (item && ITEM_ID_RE.test(item) ? [{ text, href: hrefFor('review', item) }] : []);

const CARD_LABEL: Record<string, string> = { question: 'Question card', review: 'Review card', ticket: 'Ticket', comments: 'Comment batch' };

/** The request for one task's trail on a page (a plan id, or `project:<id>`). */
export const taskTrailUrl = (page: string, task: string): string => url(`/api/task-trail?${pageQueryOf(page)}&task=${encodeURIComponent(task)}`);

function rowOf(entry: TrailEntry): TrailRow {
	const base: TrailRow = { at: entry.at, kind: entry.kind, label: entry.title, text: '', detail: entry.detail ?? '', marks: [], checks: [], links: [], warn: false };
	switch (entry.kind) {
		case 'card':
			return { ...base, label: CARD_LABEL[entry.detail ?? ''] ?? 'Card', text: entry.title, detail: '', links: cardLink(entry.item, 'card') };
		case 'take':
			return {
				...base,
				label: `Autopilot took "${entry.option ?? ''}"`,
				text: entry.title,
				marks: [...(entry.takeKind ? [entry.takeKind] : []), ...(entry.reopened ? ['reopened'] : [])],
				links: cardLink(entry.item, entry.reopened ? 'card' : 'card (Reopen there)'),
				warn: Boolean(entry.reopened),
			};
		case 'reopen':
			return { ...base, label: 'Reopened by the user', text: entry.detail ?? '', detail: '', links: cardLink(entry.item, 'card'), warn: true };
		case 'record':
			return { ...base, label: 'Kept as a record by autopilot', text: entry.title, checks: entry.checks ?? [], links: cardLink(entry.item, 'card (Reopen there)') };
		case 'status':
			return { ...base, label: entry.title === 'status' ? 'Status' : `Status ${entry.title}` };
		case 'peer':
			return { ...base, label: entry.sessions ? `Peer ${entry.peer ?? ''} ${entry.title}` : `Peer ${entry.peer ?? ''}: ${entry.title}`, links: entry.peer && PEER_SHORT_RE.test(entry.peer) ? [{ text: 'transcript', href: peerWindowHref(entry.peer) }] : [] };
		case 'agent':
			return { ...base, label: entry.agentKind === 'main' ? 'The main session took it' : `Subagent ${entry.agent ?? ''}`, links: entry.agentKind === 'main' ? [] : [{ text: 'transcript (its Agent row in the chat)', href: '#main' }] };
		case 'commit':
			return { ...base, label: `Commit ${short(entry.sha)}`, text: entry.title };
		case 'merge':
			return {
				...base,
				label: `Merged ${short(entry.sha)}`,
				text: entry.title,
				marks: [...(entry.noRecord ? ['no record card'] : []), ...(entry.revertedBy ? [`reverted by ${short(entry.revertedBy)}`] : []), ...(entry.reopened ? ['reopened'] : [])],
				checks: entry.checks ?? [],
				links: cardLink(entry.item, 'record card'),
				warn: Boolean(entry.noRecord || entry.revertedBy || entry.reopened),
			};
		case 'revert':
			return { ...base, label: `Reverted ${short(entry.reverts)} (${short(entry.sha)})`, text: entry.title, warn: true };
		case 'restart':
			return { ...base, label: `Restarted: ${short(entry.sha)} live`, marks: entry.forced ? ['--force'] : [], warn: Boolean(entry.forced) };
		case 'step':
			return { ...base, links: cardLink(entry.item, 'card') };
	}
}

/** The rows of a trail, in the order the server gave (oldest first). */
export const trailRows = (entries: readonly TrailEntry[]): TrailRow[] => entries.map(rowOf);

/**
 * The page and task a review item's trail is read for: its `task` names a task bare (one of this page's) or as `<plan>:<task>` (a sub plan's
 * task is read on that plan). null for an item about no task.
 */
export function trailTaskOf(itemTask: string, page: string): { page: string; task: string } | null {
	if (!itemTask) return null;
	const at = itemTask.indexOf(':');
	if (at === -1) return { page, task: itemTask };
	const plan = itemTask.slice(0, at);
	const task = itemTask.slice(at + 1);
	return plan && task ? { page: page.startsWith('project:') ? page : plan, task } : null;
}
