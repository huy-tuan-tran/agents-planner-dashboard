// What the project page and the project cards say, as plain decisions: the project snapshot in the shape the plan page's sections read (the
// sidebar's Review, the Docs and Traces tabs, the detail page and the chat are shared), each plan's row with its own plan session, Review's rollup of
// the plans' items, the header's main session chip and buttons, and a project's card on the plans page. No DOM and no state.

import { formatClock } from '../lib/format.ts';
import type { MainSessionInfo, PlanSummary, ProjectPayload, ProjectPlanSummary, ProjectSummary, StatePayload, WaitingCounts } from '../lib/types.ts';
import { chatStateLabel } from '../chat/engine-view.ts';
import { tabHash } from '../tabs/tab-route.ts';
import { type SessionButton, sessionButtons } from '../header/header-view.ts';
import { inDashboard, url } from '../lib/base.ts';
import { plural } from '@agent-planner/core/domain/plural.ts';
import { planHref } from '../lib/links.ts';

export const projectHref = (id: string): string => url(`/project/${encodeURIComponent(id)}`);
/** "2 to review, 1 in pickup, 3 open comments"; '' when nothing waits. */
export function waitingText(counts: WaitingCounts): string {
	const parts: string[] = [];
	if (counts.toReview) parts.push(`${counts.toReview} to review`);
	if (counts.pickup) parts.push(`${counts.pickup} in pickup`);
	if (counts.openComments) parts.push(plural(counts.openComments, 'open comment'));
	return parts.join(', ');
}

/** "3 tasks, 1 waiting on you" for the tasks on the project itself; '' when it has none. */
export function ownTasksText(tasks: ProjectSummary['tasks']): string {
	if (!tasks || tasks.total + tasks.draft === 0) return '';
	const count = tasks.total + tasks.draft;
	return `${plural(count, 'task')}${tasks.waitingUser ? `, ${tasks.waitingUser} waiting on you` : ''}`;
}

/**
 * The project page's snapshot in the plan page's shape, so the shared sections render it: its own review items, comments, docs and traces, and
 * its own tasks as the board (shown in the Tasks tab). Its one plan summary (the page id `project:<id>`, with the project's main session) is who Review's pick-up button tells.
 */
export function projectSnapshot(payload: ProjectPayload): StatePayload {
	const { project } = payload;
	const id = `project:${project.id}`;
	const totals = project.plans.reduce((sum, plan) => ({ total: sum.total + plan.tasks.total, done: sum.done + plan.tasks.done, draft: sum.draft + plan.tasks.draft }), { total: 0, done: 0, draft: 0 });
	const self: PlanSummary = { id, title: project.title, status: project.status === 'done' ? 'done' : 'active', tasks: totals, toReview: project.waiting.toReview, openComments: project.waiting.openComments, main: project.main };
	return {
		build: payload.build,
		cliHome: payload.cliHome,
		plan: { id, title: project.title, status: self.status },
		verifyChoice: null,
		isRootPlan: false,
		hasVerifyCard: false,
		project: { id: project.id, title: project.title },
		plans: [self],
		projects: [project],
		pending: payload.pending,
		archived: payload.archived,
		traces: payload.traces,
		attachments: payload.attachments,
		daemon: payload.daemon,
		activity: payload.activity,
		comments: payload.comments,
		docs: payload.docs ?? [],
		planDoc: null,
		meta: {},
		tasks: payload.tasks,
		findings: [],
		log: [],
		live: { git: { status: '', diffStat: '', updatedAt: null, error: null } },
		peers: payload.peers,
		serverTime: payload.serverTime,
	};
}

/** A main session chip: its state for the colour (and a chat session's) and its text. `who` names it ("Main session", "Plan session"). */
export interface SessionChip {
	state: MainSessionInfo['state'];
	text: string;
	chat?: MainSessionInfo['chatState'];
}

export function sessionChip(main: MainSessionInfo, who: string, none: string): SessionChip {
	const chat = main.chatState && main.state !== 'none' ? { chat: main.chatState } : {};
	// Another repo's card carries no session id: the chip then names the session without one.
	const name = main.sessionShort ? `${who} ${main.sessionShort}` : who;
	if (main.chatState && main.state !== 'none') return { state: main.state, text: `${name} (chat): ${chatStateLabel(main.chatState)}`, ...chat };
	if (main.state === 'alive') return { state: 'alive', text: `${name}: alive` };
	if (main.state === 'stale' || main.state === 'unknown') return { state: main.state, text: `${name}: no activity${main.lastActivityAt ? ` since ${formatClock(main.lastActivityAt)}` : ''}` };
	return { state: 'none', text: none };
}

/**
 * The chip on the project header's one row: a session that is not running says so in a few words (the buttons beside it start it, and the chat
 * card has the long sentence); a running one or none registered keeps the chip's own text.
 */
export function headerChipText(chip: SessionChip): string {
	return !chip.chat && (chip.state === 'stale' || chip.state === 'unknown') ? 'Main session not running' : chip.text;
}

/** A plan's own plan session: a stale one or none means the project's main session handles the plan meanwhile. */
export function planSessionChip(session: MainSessionInfo): SessionChip {
	const chip = sessionChip(session, 'Plan session', 'No plan session: the project\'s main session handles it');
	return session.state === 'alive' || session.state === 'none' ? chip : { ...chip, text: `${chip.text} (the project's main session handles it)` };
}

/** One plan of a project, as its row on the project page and its line on the project's card. */
export interface ProjectPlanRow {
	id: string;
	href: string;
	title: string;
	statusChip: 'Draft' | 'Done' | null;
	percentDone: number;
	progress: string;
	session: SessionChip;
	waiting: string;
	subplans: string;
}

export function projectPlanRow(plan: ProjectPlanSummary): ProjectPlanRow {
	const { total, done } = plan.tasks;
	return {
		id: plan.id,
		href: planHref(plan.id),
		title: plan.title,
		statusChip: plan.status === 'draft' ? 'Draft' : plan.status === 'done' ? 'Done' : null,
		percentDone: total > 0 ? Math.round((done / total) * 100) : 0,
		progress: total ? `${done} / ${total} tasks done` : 'no tasks yet',
		session: planSessionChip(plan.session),
		waiting: waitingText(plan.waiting),
		subplans: plan.subplans.length ? `sub plans: ${plan.subplans.join(', ')}` : '',
	};
}

/**
 * How many of a project's open (not done) plans have a live plan session: "2 of 3 plan sessions alive". A done plan is not counted, its
 * session alive or not. With plans but none open, `allDone` says so ("all 17 plans done"); '' when it is not given, or there are no plans.
 */
export function planSessionsText(plans: readonly Pick<ProjectPlanSummary, 'status' | 'session'>[], allDone = false): string {
	const open = plans.filter((plan) => plan.status !== 'done');
	if (open.length === 0) return allDone && plans.length ? (plans.length === 1 ? 'the plan is done' : `all ${plans.length} plans done`) : '';
	const alive = open.filter((plan) => plan.session.state === 'alive').length;
	return `${alive} of ${plural(open.length, 'plan session')} alive`;
}

/** A project's card on the plans page: only its unfinished plans (the project page's Plans tab lists every plan). */
export interface ProjectCardView {
	href: string;
	title: string;
	statusChip: 'Done' | null;
	main: SessionChip;
	/** "2 of 3 plan sessions alive", over the plans the card shows (`planSessionsText`); '' when it shows none. */
	planSessions: string;
	waiting: string;
	/** "3 tasks, 1 waiting on you": the tasks on the project itself; '' when it has none. */
	tasks: string;
	/** The link of the tasks line: the project's Tasks tab. */
	tasksHref: string;
	plans: ProjectPlanRow[];
	/** What the card says under its header when it lists no plan: only a project with no plans at all says anything. */
	emptyText: string;
}

/** A project's card; `base` (`/d/<name>`) for another dashboard's project on the machine server, whose links go to that dashboard's pages. */
export function projectCardView(project: ProjectSummary, base = ''): ProjectCardView {
	// A done plan leaves the card (the user's call, 2026-11-26); the project page still lists it.
	const shown = project.plans.filter((plan) => plan.status !== 'done');
	const link = (href: string) => (base ? inDashboard(base, href) : href);
	const emptyText = project.plans.length ? '' : base ? 'No plans yet.' : `No plans yet: add them with projects.ts add ${project.id} <plan>... --trace new.`;
	return {
		href: link(projectHref(project.id)),
		title: project.title,
		statusChip: project.status === 'done' ? 'Done' : null,
		main: sessionChip(project.main, 'Main session', 'No main session registered'),
		planSessions: planSessionsText(project.plans),
		waiting: waitingText(project.waiting),
		tasks: ownTasksText(project.tasks),
		tasksHref: `${link(projectHref(project.id))}${tabHash('tasks')}`,
		plans: shown.map((plan) => ({ ...projectPlanRow(plan), href: link(planHref(plan.id)) })),
		emptyText,
	};
}

/** The project page's header: its main session chip and the buttons that start, resume or stop it (the plan page's, for the project). */
export interface ProjectHeaderView {
	title: string;
	statusChip: 'Done' | null;
	main: SessionChip;
	sessionButtons: SessionButton[];
	planSessions: string;
}

export function projectHeaderView(project: ProjectSummary | null, chatAvailable: boolean): ProjectHeaderView | null {
	if (!project) return null;
	const card = projectCardView(project);
	// The header counts the open plans, as the card does; with every plan done it says that instead of "0 of 17 alive".
	return { title: card.title, statusChip: card.statusChip, main: card.main, sessionButtons: sessionButtons(project.main, chatAvailable), planSessions: planSessionsText(project.plans, true) };
}
