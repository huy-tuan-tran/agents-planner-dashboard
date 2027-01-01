// The plans page's other dashboards (the machine server serves them all on one port), as plain decisions: the filter bar (all, this one, needs
// me), each other dashboard's section (its name and whether it is in use, its project cards linking to its pages under /d/<name>/, its plans in
// no project as one line), and each card's joined numbers. No DOM and no state.

import { dashboardHome } from '../lib/base.ts';
import { relativeTime } from '../lib/format.ts';
import type { DashboardProjectStats, OtherDashboard, OtherProjectSummary, PlanSummary, ProjectSummary } from '../lib/types.ts';
import { plural } from '@agent-planner/core/domain/plural.ts';

export type RepoFilter = 'all' | 'this' | 'needs-me';

export const REPO_FILTERS: readonly { value: RepoFilter; label: string }[] = [
	{ value: 'all', label: 'All dashboards' },
	{ value: 'this', label: 'This dashboard' },
	{ value: 'needs-me', label: 'Needs me' },
];

export const isRepoFilter = (value: unknown): value is RepoFilter => REPO_FILTERS.some((filter) => filter.value === value);

/** This repo's project needs the user when a review item waits in it. */
export const projectNeedsMe = (project: ProjectSummary): boolean => project.waiting.toReview > 0;
/** This repo's plan needs the user when a review item waits in it. */
export const planNeedsMe = (plan: PlanSummary): boolean => plan.toReview > 0;
/** Another repo's project needs the user when a review item waits in it or a task waits on the user. */
export const otherProjectNeedsMe = (project: OtherProjectSummary): boolean => project.stats.toReview > 0 || project.stats.waitingUser > 0;

/** Whether another dashboard is in the server's memory now: its chip's colour and text. */
export interface ServerChip {
	state: 'alive' | 'none';
	text: string;
}

export const loadedChip = (other: Pick<OtherDashboard, 'loaded'>): ServerChip => (other.loaded ? { state: 'alive', text: 'in use' } : { state: 'none', text: 'idle' });

/** "2 days", "5 hours", "12 minutes": how long ago, for the oldest review item. */
function age(iso: string, now: number): string {
	const minutes = Math.max(0, Math.round((now - Date.parse(iso)) / 60_000));
	if (minutes < 60) return plural(minutes, 'minute');
	const hours = Math.round(minutes / 60);
	if (hours < 48) return plural(hours, 'hour');
	const days = Math.round(hours / 24);
	return `${days} days`;
}

/**
 * The joined numbers of another repo's project card, one short phrase each ('' parts left out). The plan sessions alive are not among them:
 * the card's own line counts them over the open plans (`planSessionsText` in ui/project/project-view.ts), the same as this repo's cards.
 */
export function statsParts(stats: DashboardProjectStats, now: number = Date.now()): string[] {
	const parts: string[] = [];
	if (stats.toReview) parts.push(`${stats.toReview} to review${stats.oldestToReviewAt ? ` (oldest ${age(stats.oldestToReviewAt, now)})` : ''}`);
	if (stats.waitingUser) parts.push(`${plural(stats.waitingUser, 'task')} waiting on you`);
	if (stats.blocked) parts.push(`${stats.blocked} blocked`);
	if (stats.tasksTotal) parts.push(`${stats.tasksDone} / ${stats.tasksTotal} tasks done`);
	if (stats.taskPeersRunning) parts.push(`${plural(stats.taskPeersRunning, 'task peer')} running`);
	if (stats.lastActivityAt) parts.push(`last activity ${relativeTime(now - Date.parse(stats.lastActivityAt))}`);
	return parts;
}

/** One other dashboard's section. */
export interface RepoSection {
	name: string;
	/** Its base on this server, `/d/<name>`: its cards link there. */
	base: string;
	chip: ServerChip;
	/** Why the section has no cards: its entry was skipped; '' otherwise. */
	notice: string;
	projects: OtherProjectSummary[];
	/** "3 plans in no project", linked to its plans page; '' when there are none (or the filter hides them). */
	loosePlans: string;
}

function loosePlansLine(other: OtherDashboard, filter: RepoFilter): string {
	const { count, toReview, waitingUser } = other.loosePlans;
	if (count === 0 || (filter === 'needs-me' && toReview === 0 && waitingUser === 0)) return '';
	const needs = [toReview ? `${toReview} to review` : '', waitingUser ? `${waitingUser} waiting on you` : ''].filter(Boolean).join(', ');
	return `${plural(count, 'plan')} in no project${needs ? `: ${needs}` : ''}`;
}

/** The other dashboards' sections the filter shows: none for `this`; for `needs-me`, only the ones with a card or line that needs the user. */
export function repoSections(others: readonly OtherDashboard[], filter: RepoFilter): RepoSection[] {
	if (filter === 'this') return [];
	return others.flatMap((other) => {
		const projects = filter === 'needs-me' ? other.projects.filter(otherProjectNeedsMe) : other.projects;
		const loosePlans = loosePlansLine(other, filter);
		if (filter === 'needs-me' && projects.length === 0 && !loosePlans) return [];
		const notice = other.state === 'skipped' ? 'Skipped: its entry on the list of dashboards fails a check (dashboards.ts list says why).' : '';
		return [{ name: other.name, base: other.state === 'skipped' ? '' : dashboardHome(other.name).slice(0, -1), chip: loadedChip(other), notice, projects, loosePlans }];
	});
}
