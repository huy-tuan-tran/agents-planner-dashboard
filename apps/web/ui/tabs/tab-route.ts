// The tabs and the pages' deep links as plain decisions: which tabs exist, what a hash opens, which panel shows, where a comment lives, what
// each tab's badge counts and where the arrow keys go. No DOM and no state: route.svelte.ts and TabBar.svelte act on these.

import { parseInternalHref } from '@agent-planner/core/domain/summary-links.ts';
import type { DetailRoute } from '../lib/state.svelte.ts';
import type { DetailType, TabName } from '../lib/types.ts';
import { chatsRouteOf } from '../lib/peer-refs.ts';

/** A plan page's tabs in the order the tab bar shows them; the first is the one a new browser opens. Review is the right sidebar, not a tab. */
export const TABS: readonly TabName[] = ['main', 'overview', 'docs', 'plan', 'traces', 'chats'];
/** A project page's: its main session, its plans, a map of every plan and task, its own tasks, its docs, its traces, its plan sessions and task peers. */
export const PROJECT_TABS: readonly TabName[] = ['main', 'plans', 'map', 'tasks', 'docs', 'traces', 'chats'];
/** The tabs the core draws. Any other tab of the lists above is an add-on's and shows only while the registry hands it out. */
const CORE_TABS: readonly TabName[] = ['main', 'overview', 'docs', 'plan', 'traces', 'plans', 'tasks'];
const shown = (tabs: readonly TabName[], onTabs: readonly string[]): TabName[] => tabs.filter((tab) => CORE_TABS.includes(tab) || onTabs.includes(tab));

/** A project page's tabs: the core ones and the add-on tabs that are on (`onTabs`, the registry's ids), in PROJECT_TABS order. */
export const projectTabs = (onTabs: readonly string[]): TabName[] => shown(PROJECT_TABS, onTabs);

/** A plan page's tabs: the same for TABS. */
export const planTabs = (onTabs: readonly string[]): TabName[] => shown(TABS, onTabs);

export const isTabName = (value: unknown, tabs: readonly TabName[] = TABS): value is TabName => tabs.some((tab) => tab === value);

/** #review/<id>, #docs/<name> (#docs/global:<name> for a global doc), and the old #reports/<id>, which opens the doc. */
export const ROUTE_RE = /^#(reports|docs|review)\/(.+)$/;

export const hrefFor = (type: DetailType, id: string): string => `#${type}/${encodeURIComponent(id)}`;

/** The detail page a hash opens, or null for no detail page (no hash, another hash, or an id that is not valid percent-encoding). */
export function routeFromHash(hash: string): DetailRoute | null {
	const match = ROUTE_RE.exec(hash);
	const encodedId = match?.[2];
	if (!match || encodedId === undefined) return null;
	try {
		return { type: match[1] === 'review' ? 'review' : 'docs', id: decodeURIComponent(encodedId) };
	} catch {
		return null;
	}
}


/**
 * A hash that names a place rather than a detail page: a tab (#main or #chat, #<tab> for any tab of the page, #chats/<peer>), a project's task
 * (#tasks/<id>), or the sidebar's Review (#review).
 */
export type HashPlace = { kind: 'tab'; tab: TabName } | { kind: 'review' } | { kind: 'changes'; sha: string | null } | { kind: 'commit'; sha: string; repo: string; file: string } | { kind: 'task'; id: string } | { kind: 'ask-session' };

/** The hash a tab is linked by: none for Sessions (the first tab, the one a bare URL shows). */
export const tabHash = (tab: TabName): string => (tab === 'main' ? '' : `#${tab}`);

/** The hash that opens a task's dialog on the project's Tasks tab. */
export const taskHash = (id: string): string => `#tasks/${encodeURIComponent(id)}`;

/** `tabs` are the page's own: a hash naming a tab the page does not have (#plans on a plan page) is no place. */
export function placeFromHash(hash: string, tabs: readonly TabName[] = TABS): HashPlace | null {
	// #sessions is the Sessions tab (the tab was called Main session: #main and #chat keep working); #sessions/ask also brings the Brainstorm session's area into view.
	if (hash === '#sessions/ask') return { kind: 'ask-session' };
	if (hash === '#main' || hash === '#chat' || hash === '#sessions') return { kind: 'tab', tab: 'main' };
	const named = hash.slice(1);
	if (isTabName(named, tabs)) return { kind: 'tab', tab: named };
	const task = /^#tasks\/(.+)$/.exec(hash)?.[1];
	if (task !== undefined && tabs.includes('tasks')) {
		try {
			return { kind: 'task', id: decodeURIComponent(task) };
		} catch {
			return null;
		}
	}
	if (hash === '#review') return { kind: 'review' };
	// #changes opens the chat's Changes view; #changes/<sha> scrolls it to that commit.
	if (hash === '#changes') return { kind: 'changes', sha: null };
	const link = parseInternalHref(hash);
	if (link?.kind === 'commit') return { kind: 'commit', sha: link.sha, repo: link.repo, file: link.file };
	const commit = /^#changes\/([0-9a-f]{7,40})$/.exec(hash);
	if (commit) return { kind: 'changes', sha: commit[1] ?? null };
	return chatsRouteOf(hash) ? { kind: 'tab', tab: 'chats' } : null;
}

/** The tab that holds what a comment is on (a task comment is in the always-visible task board, a review item's in the sidebar: the tab stays). */
export function tabForComment(doc: string, activeTab: TabName): TabName {
	if (doc.startsWith('plan:')) return 'plan';
	if (doc.startsWith('pending:') || doc.startsWith('state:tasks:')) return activeTab;
	return doc.startsWith('state:findings:') ? 'overview' : 'docs';
}

export type TabCounts = Record<'review' | 'docs' | 'plan', number>;

/** What the badges read from a snapshot (a StatePayload has it). */
export interface CountedSnapshot {
	pending?: readonly { status: string; kind?: string }[];
	comments?: readonly { status: string; doc: string }[];
}

/** The counts: items waiting in Pending review (the header's Review chip), open comments on docs and on the plan document (their tabs' badges). */
export function tabCounts(payload: CountedSnapshot | null): TabCounts {
	const pending = payload?.pending ?? [];
	const comments = payload?.comments ?? [];
	return {
		review: pending.filter((item) => item.status === 'pending' && item.kind !== 'ask').length,
		docs: comments.filter((comment) => comment.status === 'open' && !/^(plan|pending|state):/.test(comment.doc)).length,
		plan: comments.filter((comment) => comment.doc.startsWith('plan:') && comment.status === 'open').length,
	};
}

/** Where a key moves the selection in the tab bar (ARIA tabs: arrows wrap around, Home and End jump); null for any other key. */
export function tabAfterKey(key: string, current: TabName, tabs: readonly TabName[] = TABS): TabName | null {
	const at = tabs.indexOf(current);
	const moves: Record<string, number> = { ArrowRight: (at + 1) % tabs.length, ArrowLeft: (at + tabs.length - 1) % tabs.length, Home: 0, End: tabs.length - 1 };
	const next = moves[key];
	return next === undefined ? null : (tabs[next] ?? null);
}
