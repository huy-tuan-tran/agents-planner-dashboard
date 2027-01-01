// Shared front-end state: the plan this tab shows, constants, and `S`, the object that holds every value more than
// one module reads or changes (the open composer, the plan list, the active tab, the open detail page...).

import type { CommentFilter, DetailType, ListedDoc, PlanSummary, ProjectSummary, StatePayload, TabName } from './types.ts';
import { pageQueryOf } from './page-ref.ts';
import { pagePathOf } from '../lib/base.ts';
import { docKey } from './links.ts';

/** The detail page the URL hash opens: a review item or a doc. */
export interface DetailRoute {
	type: DetailType;
	id: string;
}

/** The task whose dialog is open: `mode: 'detail'` when it was opened by clicking the task (no composer until you choose to comment). */
export interface TaskDialogInfo {
	target: string;
	quote: string;
	key: string;
	taskId: string;
	mode?: 'detail';
}

/** How the Plan document tab shows the plan: rendered markdown, or numbered source lines. */
export type PlanView = 'rendered' | 'source';

/** Where the next render puts the focus: the open composer, or the comment button with this key. */
export type FocusRequest = { type: 'composer' } | { type: 'button'; key: string };

// The plan this tab shows comes from the path: /plan/<id>; '' on any other page (the entry sends a plan page without one to the plan list).
export const PLAN_ID_RE = /^[a-z0-9][a-z0-9-]{1,39}$/;
export function planIdFromPath(pathname: string): string {
	const fromPath = /^\/plan\/([^/]+)\/?$/.exec(pathname)?.[1];
	return fromPath && PLAN_ID_RE.test(fromPath) ? fromPath : '';
}
export const currentPlan = planIdFromPath(pagePathOf(location.pathname));

// A project page (/project/<id>) shows a project: its plans, its own review items and docs, and its main session's chat. Its page id, where the
// server takes a plan id (a chat push, a doc's storedOn, an image route), is `project:<id>`, which no plan id can match.
export function projectIdFromPath(pathname: string): string {
	const fromPath = /^\/project\/([^/]+)\/?$/.exec(pathname)?.[1];
	return fromPath && PLAN_ID_RE.test(fromPath) ? fromPath : '';
}
export const currentProject = projectIdFromPath(pagePathOf(location.pathname));
/** The page's id: the plan id on a plan page, `project:<id>` on a project page. */
export const pageId = currentProject ? `project:${currentProject}` : currentPlan;

/** The page as a query string: `plan=<id>` or `project=<id>` (ui/lib/page-ref.ts). */
export const pageQuery = pageQueryOf(pageId);

// Reactive, so a component reads any of these and updates when an action changes it. The latest snapshot is not here but in `live`
// (ui/lib/live.svelte.ts).
// Objects are raw state: they are replaced whole, never changed in place, so they need no deep proxy.
// activeTab, commentFilter, planView and planExpanded are set from what the browser remembers (ui/tabs/route.svelte.ts,
// ui/comments/comment-state.svelte.ts, ui/plan-doc/plan-doc-state.svelte.ts) as those modules load, before anything renders.
export class SharedState {
	/** The page's id: a plan id, or `project:<id>` on a project page (pageId). */
	readonly planId = pageId;
	latestPlans = $state.raw<PlanSummary[]>([]);
	/** Every project, as the last snapshot or `projects` frame listed them. */
	latestProjects = $state.raw<ProjectSummary[]>([]);
	/** The server answered 404 to the first fetch: this plan does not exist. */
	planMissing = $state(false);
	lastReceivedAt = $state(0);
	sseConnected = $state(false);
	/** How snapshots arrive: '' before the first connection. */
	transport = $state<'' | 'websocket' | 'sse'>('');
	/** The UI build the page was loaded with (null until the first payload). */
	loadedBuild = $state<string | null>(null);
	activeTab = $state<TabName>('main');
	detail = $state.raw<DetailRoute | null>(null);
	/** The comment key whose composer is open. */
	composerKey = $state<string | null>(null);
	/** The id of the comment whose editor is open. */
	editingComment = $state<string | null>(null);
	commentFilter = $state<CommentFilter>('all');
	/** Set by click handlers so the next render moves focus to the right place. */
	focusAfterRender = $state.raw<FocusRequest | null>(null);
	taskDialog = $state.raw<TaskDialogInfo | null>(null);
	planView = $state<PlanView>('rendered');
	planExpanded = $state(false);
	/** The plan source line a shift+click range starts from. */
	sourceAnchor = $state<number | null>(null);
	/** What had the focus when the image lightbox opened; it gets it back on close. */
	lightboxOpener = $state.raw<Element | null>(null);
}

export const S = new SharedState();

export const PHASE_ORDER = ['Phase 0', 'Phase 1', 'Phase 2', 'Phase 3', 'Phase 4', 'Phase 5'];
export const STATUS_LABEL: Record<string, string> = {
	done: 'Done',
	running: 'Running',
	'waiting-user': 'Waiting on you',
	draft: 'Draft',
	pending: 'Pending',
	blocked: 'Blocked',
	ready: 'Ready',
	'needs-rerun': 'Needs rerun',
};
export const SEVERITY_LABEL: Record<string, string> = { blocker: 'Blocker', info: 'Info', win: 'Win' };

// Generated by `plan.ts` into the dashboard's existing
// read-only docs/ folder (apps/server/server.ts's docs channel) -- rendered in its own
// "Plan" section below instead of in the Docs tab.
export const PLAN_DOC_NAME = 'plan-status.md';

export { docKey };

/** The docs the Docs tab and the detail page list, newest first (the generated Plan view is shown in its own tab). */
export function listedDocs(payload: StatePayload): ListedDoc[] {
	const stamp = (doc: ListedDoc) => doc.created || doc.updatedAt || '';
	return (payload.docs ?? []).filter((doc) => doc.name !== PLAN_DOC_NAME).sort((a, b) => (stamp(a) === stamp(b) ? (a.name < b.name ? 1 : -1) : stamp(a) < stamp(b) ? 1 : -1));
}
