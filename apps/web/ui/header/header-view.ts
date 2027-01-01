// What the plan page's header says, as plain decisions: the live indicator, the phase / headline / progress, the next action, the attention
// banner, the comment bar, and the plan bar (status chip and buttons, the parent link, the main-session chip and its buttons, the other
// plans that wait). No DOM and no state: PlanHeader.svelte and UpdateBanner.svelte read these.

import { formatClock, relativeTime } from '../lib/format.ts';
import type { PlanStatus } from '@agent-planner/core/types/plans.ts';
import type { ItemKind } from '@agent-planner/core/types/review-items.ts';
import type { ChatControlReply, ChatStartReply, CommentFilter, DetailType, MainSessionInfo, PlanSummary, ProjectSummary, SessionReply, StatePayload } from '../lib/types.ts';
import { chatStateLabel, isRunningChat } from '../chat/engine-view.ts';
import { url } from '../lib/base.ts';
import { isAutopilotRequest } from '../review/item-tags.ts';
import { REQUEST_LABEL } from '@agent-planner/core/domain/autopilot-wait.ts';
import { plural } from '@agent-planner/core/domain/plural.ts';
import { planHref } from '../lib/links.ts';

// --- live indicator -------------------------------------------------------

export type LiveState = 'ok' | 'stale' | 'down';

export interface LiveInputs {
	sseConnected: boolean;
	/** When the last snapshot arrived (ms since the epoch); 0 before the first one. */
	lastReceivedAt: number;
	transport: '' | 'websocket' | 'sse';
	now: number;
}

/** The dot and the text next to it: fresh under 10 s, stale under 30 s, then down; the usual transport (WebSocket) is not worth saying. */
export function planLiveIndicator({ sseConnected, lastReceivedAt, transport, now }: LiveInputs): { state: LiveState; text: string } {
	const age = now - lastReceivedAt;
	let state: LiveState = 'down';
	if (sseConnected && lastReceivedAt > 0) state = age < 10000 ? 'ok' : age < 30000 ? 'stale' : 'down';
	if (lastReceivedAt === 0) return { state, text: 'waiting for first update' };
	if (!sseConnected) return { state, text: `disconnected, last update ${relativeTime(age)}` };
	return { state, text: `updated ${relativeTime(age)}${transport && transport !== 'websocket' ? ` (${transport})` : ''}` };
}

// --- update banner --------------------------------------------------------

/**
 * The page remembers the UI build it was loaded with; another build from the server means this tab runs old scripts (after a rebuild or a
 * restart). `loaded` is null until the first snapshot with a build; a snapshot without one changes nothing.
 */
export function buildCheck(loaded: string | null, incoming: string | undefined): { loaded: string | null; stale: boolean } {
	if (!incoming) return { loaded, stale: false };
	if (loaded === null) return { loaded: incoming, stale: false };
	return { loaded, stale: incoming !== loaded };
}

// --- headline and progress ------------------------------------------------

export interface HeaderView {
	phase: string;
	headline: string;
	/** 0 to 100: the share of planned (not draft) tasks that are done. */
	percent: number;
	progressLabel: string;
	/** '' hides the Next row. */
	nextAction: string;
}

export const HEADER_BEFORE_SNAPSHOT: HeaderView = { phase: 'Loading phase...', headline: 'Connecting to dashboard server...', percent: 0, progressLabel: '0 / 0 tasks done', nextAction: '' };

/** What the titles say for a plan the server does not know. */
export function missingPlanView(planId: string): { phase: string; headline: string; sub: string } {
	return { phase: planId, headline: 'This plan does not exist', sub: 'Pick one from the list of plans.' };
}

export function headerView(payload: Pick<StatePayload, 'meta' | 'tasks'> | null): HeaderView {
	if (!payload) return HEADER_BEFORE_SNAPSHOT;
	const meta = payload.meta ?? {};
	const planned = (payload.tasks ?? []).filter((task) => task.status !== 'draft');
	const total = planned.length;
	const done = planned.filter((task) => task.status === 'done').length;
	return {
		phase: meta.phase || 'Phase unknown',
		headline: meta.headline || 'No headline yet.',
		percent: total > 0 ? Math.round((done / total) * 100) : 0,
		progressLabel: `${done} / ${total} tasks done`,
		nextAction: meta.nextAction || '',
	};
}

// --- attention banner -----------------------------------------------------

export interface AttentionView {
	/** null before the first snapshot (the banner has no data-waiting then). */
	waiting: boolean | null;
	text: string;
	/** The first waiting item: the banner's button scrolls Review to it. */
	firstId: string;
	openLabel: string;
}

/** What waits for your review: every item still in the inbox's pending folder; hidden at zero. */
export function attentionView(payload: Pick<StatePayload, 'pending'> | null): AttentionView {
	if (!payload) return { waiting: null, text: '', firstId: '', openLabel: 'Open review' };
	const items = (payload.pending ?? []).filter((item) => item.status === 'pending' && (item.kind as string) !== 'ask');
	const first = items[0];
	if (!first) return { waiting: false, text: '', firstId: '', openLabel: 'Open review' };
	const count = (kind: ItemKind) => items.filter((item) => item.kind === kind).length;
	const parts: string[] = [];
	// Cards autopilot handed to the user: the banner says so, so a request for you is not mistaken for a routine card.
	const requests = items.filter((item) => isAutopilotRequest(item));
	if (count('question')) parts.push(plural(count('question'), 'question', 'questions'));
	if (count('review')) parts.push(plural(count('review'), 'review', 'reviews'));
	if (count('comments')) parts.push(plural(count('comments'), 'comment batch', 'comment batches'));
	if (count('summary')) parts.push(plural(count('summary'), 'session summary', 'session summaries'));
	const waitingText = `${parts.join(' and ')} waiting for your review`;
	const text = requests.length === 0 ? waitingText : requests.length === items.length ? `${REQUEST_LABEL}: ${waitingText}` : `${waitingText} (${requests.length} ${REQUEST_LABEL})`;
	return { waiting: true, text, firstId: (requests[0] ?? first).id, openLabel: items.length === 1 ? 'Open it' : 'Open review' };
}

/** The header's Review chip (shown while the sidebar is stacked below the main column): "Review", with the count of items to review. */
export function reviewChipView(toReview: number): { text: string; title: string } {
	if (toReview === 0) return { text: 'Review', title: 'Scroll to Review' };
	return { text: `Review (${toReview})`, title: `${plural(toReview, 'item waits', 'items wait')} for your review: scroll to Review` };
}

// --- comment bar ----------------------------------------------------------

export const COMMENT_FILTERS: readonly { filter: CommentFilter; label: string }[] = [
	{ filter: 'open', label: 'Open' },
	{ filter: 'resolved', label: 'Resolved' },
	{ filter: 'all', label: 'All' },
];

/** The open-comments badge: its count, and whether it jumps (it is disabled at zero). */
export function openCommentCount(payload: Pick<StatePayload, 'comments'> | null): number {
	return (payload?.comments ?? []).filter((comment) => comment.status === 'open').length;
}

/** Where the badge takes you: a doc or a review item lives on its detail page; the plan, the task board and the findings are in a tab. */
export type CommentJump = { kind: 'detail'; type: DetailType; id: string } | { kind: 'tab'; doc: string };

export function commentJump(doc: string): CommentJump {
	if (doc.startsWith('pending:')) return { kind: 'detail', type: 'review', id: doc.slice('pending:'.length) };
	if (/^(state|plan):/.test(doc)) return { kind: 'tab', doc };
	return { kind: 'detail', type: 'docs', id: doc };
}

// --- plan bar ---------------------------------------------------------------

/** The main session as the chip knows it: only `state` when none is registered. */
export type MainSessionView = Pick<MainSessionInfo, 'state'> & Partial<MainSessionInfo>;

/** One button beside the main-session chip: it POSTs `body` (with the plan) to `path`. */
export interface SessionButton {
	label: string;
	/** The label on the project header's one row (the plan bar keeps `label`). */
	short: string;
	path: string;
	body: { resume?: true; mode?: 'new' | 'resume'; action?: 'stop' };
	title: string;
}

const START_CHAT: SessionButton = { label: 'Start chat session', short: 'Start chat', path: url('/api/chat/start'), body: { mode: 'new' }, title: "Starts Claude in a chat session the dashboard runs (no terminal) and makes it this plan's main session" };
const RESUME_IN_CHAT: SessionButton = { label: 'Resume in chat', short: 'Resume chat', path: url('/api/chat/start'), body: { mode: 'resume' }, title: "Continues the registered session's conversation in a chat session (its terminal must be closed first)" };
const STOP_CHAT: SessionButton = { label: 'Stop chat session', short: 'Stop chat', path: url('/api/chat/control'), body: { action: 'stop' }, title: 'Stops the chat session and waits until it has exited; then shows the command that continues it in a terminal' };

/**
 * Start / Resume / Stop. A running chat session can be stopped; a running session the dashboard owns can be stopped; any other state can start
 * one (and a known one resumes), in a dashboard-owned tmux session and, where the chat engine is on, in a chat session.
 */
export function sessionButtons(main: MainSessionView, chatAvailable = false): SessionButton[] {
	if (isRunningChat(main)) return [STOP_CHAT];
	if (main.state === 'alive') return main.owned ? [{ label: 'Stop session', short: 'Stop', path: url('/api/session/stop'), body: {}, title: 'Stops the dashboard-owned tmux session; Resume continues the conversation' }] : [];
	const known = main.state === 'stale' || main.state === 'unknown';
	const buttons: SessionButton[] = [{ label: 'Start Claude session', short: 'Start', path: url('/api/session/start'), body: {}, title: "Starts claude in a tmux session the dashboard owns and registers it as this plan's main session" }];
	if (known) buttons.push({ label: 'Resume', short: 'Resume', path: url('/api/session/start'), body: { resume: true }, title: "Continue the registered session's conversation in a dashboard-owned tmux session" });
	if (chatAvailable) buttons.push(START_CHAT, ...(known ? [RESUME_IN_CHAT] : []));
	return buttons;
}

/** What a session button's answer says beside it: the server's message or error, a started chat session, or how to continue a stopped one. */
export function sessionReplyText(button: SessionButton, ok: boolean, status: number, reply: SessionReply & ChatStartReply & ChatControlReply): string {
	if (!ok) return reply.error ?? `request failed (${status})`;
	if (button.path === url('/api/chat/start')) return `Chat session ${reply.session ?? ''} ${button.body.mode === 'resume' ? 'resumed' : 'started'}.`;
	if (button.path === url('/api/chat/control')) return reply.resumeCommand ? `Stopped. Continue in a terminal: ${reply.resumeCommand}` : 'Stopped.';
	return reply.message ?? '';
}

const STATUS_ACTIONS: Record<PlanStatus, { target: PlanStatus; label: string }[]> = {
	active: [
		{ target: 'draft', label: 'Make draft' },
		{ target: 'done', label: 'Mark plan done' },
	],
	draft: [
		{ target: 'active', label: 'Activate plan' },
		{ target: 'done', label: 'Mark plan done' },
	],
	done: [{ target: 'active', label: 'Reopen plan' }],
};

export interface PlanBarView {
	/** The browser tab's title; null while the plan is unknown (no plan list yet, or this plan is not in it). */
	title: string | null;
	status: PlanStatus;
	statusChip: { hidden: boolean; text: string; done: boolean };
	/** The buttons that move the plan between active, draft and done; none while the plan is unknown. */
	statusActions: { target: PlanStatus; label: string }[];
	/** The link back to a sub plan's parent task; null on a plan without a parent. */
	parentLink: { href: string; text: string } | null;
	/**
	 * The way back: the plan's project page, named by its title (a sub plan's: its root plan's project), or the list of plans for a plan in no
	 * project. The project has no breadcrumb of its own, so it is not shown twice.
	 */
	backLink: { href: string; text: string };
	/** `chat`: a chat session's state, for the chip's colour; absent for a terminal session. */
	mainChip: { state: MainSessionInfo['state']; text: string; chat?: MainSessionInfo['chatState'] };
	/** null on a sub plan (its main session is the root plan's: start, stop and attach are done there) and before the plan list arrives. */
	sessionButtons: SessionButton[] | null;
	/** The "Copy attach command" button: no main session running, on a plan that has its own. */
	showCopyAttach: boolean;
	/** The plans of this plan's project come first (`sameProject`); a plan in no project gets today's list, none of it marked. */
	otherPlans: OtherPlanLink[];
}

export interface OtherPlanLink {
	id: string;
	href: string;
	text: string;
	sameProject: boolean;
}

/**
 * What the plan bar needs besides the plans: whether a chat session can start here (GET /api/chat's engine part), and the projects (the
 * breadcrumb's title, and a plan's own plan session while its project's main session handles it).
 */
export interface ChatBarInputs {
	chatAvailable: boolean;
	projects?: readonly ProjectSummary[];
}

/** A plan's own plan session, from its project's summary; none when the project does not list it. */
function ownPlanSession(projects: readonly ProjectSummary[], project: string, planId: string): MainSessionView {
	return projects.find((entry) => entry.id === project)?.plans.find((plan) => plan.id === planId)?.session ?? { state: 'none' };
}

/** Before the plan list arrives the markup's own defaults stay: the plan bar draws nothing. */
export function planBarView(plans: readonly PlanSummary[], planId: string, { chatAvailable, projects = [] }: ChatBarInputs = { chatAvailable: false }): PlanBarView {
	const current = plans.find((plan) => plan.id === planId);
	const parent = current?.parent ? (plans.find((plan) => plan.id === current.parent) ?? null) : null;
	const status = current?.status ?? 'active';
	const main: MainSessionView = current?.main ?? { state: 'none' };
	const ready = plans.length > 0;
	// While the plan's project's main session handles it, the chip names that session; the buttons still start or stop the plan's own.
	const project = current?.project ?? '';
	const byProject = main.owner?.kind === 'project';
	const own: MainSessionView = byProject ? ownPlanSession(projects, project, parent?.id ?? planId) : main;
	const whose = byProject ? ` (project ${main.owner?.id}'s main session)` : parent ? ` (${parent.title}'s)` : '';

	let mainText: string;
	if (main.chatState && main.state !== 'none') mainText = `Chat session ${main.sessionShort}: ${chatStateLabel(main.chatState)}${whose}`;
	else if (main.state === 'alive') mainText = `Main session ${main.sessionShort}: alive${whose}`;
	else if (main.state === 'stale' || main.state === 'unknown') mainText = `Main session ${main.sessionShort}: no activity${main.lastActivityAt ? ` since ${formatClock(main.lastActivityAt)}` : ''}${byProject ? whose : ''}`;
	else mainText = parent ? `No main session registered for ${parent.title}` : 'No main session registered';

	return {
		title: ready && current ? `${current.title} - Dashboard` : null,
		status,
		statusChip: { hidden: status === 'active', text: status === 'done' ? 'Done plan' : 'Draft plan', done: status === 'done' },
		statusActions: ready && current ? (STATUS_ACTIONS[status] ?? []) : [],
		parentLink: current?.parent ? { href: planHref(current.parent), text: `← ${parent?.title ?? current.parent}, task ${current.parentTask}` } : null,
		backLink: project ? { href: url(`/project/${encodeURIComponent(project)}`), text: `← ${projects.find((entry) => entry.id === project)?.title ?? project}` } : { href: url('/'), text: '← All plans' },
		mainChip: { state: ready ? main.state : 'none', text: ready ? mainText : 'No main session registered', ...(ready && main.chatState && { chat: main.chatState }) },
		sessionButtons: ready && !current?.parent ? sessionButtons(own, chatAvailable) : null,
		// The attach command makes a terminal session the main session: not offered while a chat session runs or is parked.
		showCopyAttach: ready && !current?.parent && own.state !== 'alive' && !own.chatState,
		otherPlans: ready ? otherPlanLinks(plans, planId) : [],
	};
}

/** The root plan of a plan in the list (a sub plan's chat session is its root plan's). */
function rootPlanOf(plans: readonly PlanSummary[], planId: string): string {
	let id = planId;
	for (let depth = 0; depth < 10; depth += 1) {
		const parent = plans.find((plan) => plan.id === id)?.parent;
		if (!parent) break;
		id = parent;
	}
	return id;
}

/**
 * The other plans that wait for you (something to review, an open comment, or a chat session waiting on a prompt), each a link:
 * "Parent › Title: 2 to review, 1 open comment". The plans of this plan's project are listed first. A chat session waits on the root plan's link only, and never on this page's own chat.
 */
export function otherPlanLinks(plans: readonly PlanSummary[], planId: string): OtherPlanLink[] {
	const links: OtherPlanLink[] = [];
	const ownProject = plans.find((plan) => plan.id === planId)?.project ?? '';
	const ownRoot = rootPlanOf(plans, planId);
	for (const plan of plans) {
		const chatWaiting = !plan.parent && plan.id !== ownRoot && plan.main.chatState === 'waiting';
		if (plan.id === planId || (plan.toReview === 0 && plan.openComments === 0 && !chatWaiting)) continue;
		const parts: string[] = [];
		if (chatWaiting) parts.push('chat waiting on you');
		if (plan.toReview) parts.push(`${plan.toReview} to review`);
		if (plan.openComments) parts.push(plural(plan.openComments, 'open comment'));
		const parentTitle = plan.parent ? `${plans.find((entry) => entry.id === plan.parent)?.title ?? plan.parent} › ` : '';
		links.push({ id: plan.id, href: planHref(plan.id), text: `${parentTitle}${plan.title}: ${parts.join(', ')}`, sameProject: Boolean(ownProject) && plan.project === ownProject });
	}
	// Stable: each group keeps the plan list's order.
	return [...links.filter((link) => link.sameProject), ...links.filter((link) => !link.sameProject)];
}
