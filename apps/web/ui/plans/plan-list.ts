// The plan list (the plans page) as it shows: which list each plan goes in, which sub plans sit under their parent, each card's labels,
// the plan a global doc opens in, and the live indicator. Pure, so it is unit tested; the components only render what it returns.

import { formatClock } from '../lib/format.ts';
import type { GlobalDocSummary, MainSessionInfo, PlanSummary } from '../lib/types.ts';
import { url } from '../lib/base.ts';
import { plural } from '@agent-planner/core/domain/plural.ts';
import { planHref } from '../lib/links.ts';

/** A plan as a list shows it: its card, then the cards of its sub plans from the same list. */
export interface PlanEntry {
	plan: PlanSummary;
	subPlans: PlanSummary[];
}

export interface PlanGroup {
	/** Every plan in the list, sub plans included (the count chip). */
	count: number;
	entries: PlanEntry[];
}

export interface PlanGroups {
	active: PlanGroup;
	drafts: PlanGroup;
	done: PlanGroup;
}

// A sub plan is listed under its parent when the parent is in this list too, not on its own.
function groupOf(list: PlanSummary[]): PlanGroup {
	const ids = new Set(list.map((plan) => plan.id));
	const entries = list.filter((plan) => !plan.parent || !ids.has(plan.parent)).map((plan) => ({ plan, subPlans: list.filter((entry) => entry.parent === plan.id) }));
	return { count: list.length, entries };
}

/** The three lists in the server's order: Active (every status but draft and done), Drafts and Done. */
export function groupPlans(plans: readonly PlanSummary[]): PlanGroups {
	return {
		active: groupOf(plans.filter((plan) => plan.status !== 'draft' && plan.status !== 'done')),
		drafts: groupOf(plans.filter((plan) => plan.status === 'draft')),
		done: groupOf(plans.filter((plan) => plan.status === 'done')),
	};
}

export function sessionLabel(main: MainSessionInfo): string {
	if (main.state === 'alive') return `main session ${main.sessionShort}: alive`;
	if (main.state === 'stale' || main.state === 'unknown') return `main session ${main.sessionShort}: no activity${main.lastActivityAt ? ` since ${formatClock(main.lastActivityAt)}` : ''}`;
	return 'no main session';
}

/** A plan card's text; '' (or null) for a part the card leaves out. */
export interface PlanCardView {
	href: string;
	title: string;
	statusChip: 'Draft' | 'Done' | null;
	subPlanOf: string;
	needsYou: string;
	percentDone: number;
	progress: string;
	/** null on a sub plan: its main session is its root plan's, shown on that plan's card. */
	session: { state: MainSessionInfo['state']; label: string } | null;
	draftTasks: string;
	/** The id, shown only when the title does not already say it. */
	planId: string;
}

export function planCardView(plan: PlanSummary): PlanCardView {
	const { total, done, draft } = plan.tasks;
	const needs: string[] = [];
	if (plan.toReview) needs.push(`${plan.toReview} to review`);
	if (plan.openComments) needs.push(plural(plan.openComments, 'open comment'));
	return {
		href: planHref(plan.id),
		title: plan.title,
		statusChip: plan.status === 'draft' ? 'Draft' : plan.status === 'done' ? 'Done' : null,
		subPlanOf: plan.parent ? `sub plan of ${plan.parent}:${plan.parentTask}${plan.closedBy ? ' (closed)' : ''}` : '',
		needsYou: needs.join(', '),
		percentDone: total > 0 ? Math.round((done / total) * 100) : 0,
		progress: total ? `${done} / ${total} tasks done` : 'no tasks yet',
		session: plan.parent ? null : { state: plan.main.state, label: sessionLabel(plan.main) },
		draftTasks: draft ? plural(draft, 'draft task') : '',
		planId: plan.id === plan.title.toLowerCase() ? '' : plan.id,
	};
}

/** A global doc opens inside a plan page (that page can show and comment on it): a plan it relates to, else the first plan that is not done, else the first plan. */
export function globalDocHome(doc: GlobalDocSummary, plans: readonly PlanSummary[]): string | undefined {
	const known = new Set(plans.map((plan) => plan.id));
	return doc.related.find((id) => known.has(id)) ?? (plans.find((plan) => plan.status !== 'done') ?? plans[0])?.id;
}

export interface GlobalDocCardView {
	/** null when there is no plan to open it in: the card is not a link. */
	href: string | null;
	title: string;
	kind: string;
	format: string;
	related: string;
	date: string;
}

export function globalDocCardView(doc: GlobalDocSummary, plans: readonly PlanSummary[]): GlobalDocCardView {
	const home = globalDocHome(doc, plans);
	return {
		href: home ? url(`/plan/${encodeURIComponent(home)}#docs/${encodeURIComponent(`global:${doc.name}`)}`) : null,
		title: doc.title,
		kind: doc.kind,
		format: doc.format,
		related: doc.related.length ? `related: ${doc.related.join(', ')}` : 'all plans',
		date: formatClock(doc.created || doc.updatedAt),
	};
}

/** The header's dot and text: `reachable` is null until the first /api/plans reply or failure. */
export function liveIndicator(reachable: boolean | null): { state: 'ok' | 'down'; text: string } {
	if (reachable === null) return { state: 'down', text: 'connecting' };
	return reachable ? { state: 'ok', text: 'live' } : { state: 'down', text: 'server not reachable' };
}
