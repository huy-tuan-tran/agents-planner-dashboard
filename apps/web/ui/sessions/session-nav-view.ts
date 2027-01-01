// The Sessions sidebar as plain decisions: which active sessions the page lists (this project's main session, its plan sessions, its open peers,
// chat sessions among them, and the project main sessions of the machine server's other dashboards), the state each shows, and where one click
// goes. An ended session is not listed. It only navigates: every href is a page or a tab of the dashboard. No DOM and no state; SessionNav.svelte
// draws it. The behaviour is in specs/core/overview.md, "Sessions sidebar".

import { url } from '../lib/base.ts';
import type { ChatHostState, MainSessionInfo, OtherDashboard, PeerSummary, PeerWindowState, PlanSummary, ProjectSummary, WaitingCounts } from '../lib/types.ts';

export type NavState = 'working' | 'idle' | 'waiting';
export type NavKind = 'main' | 'plan' | 'peer' | 'chat' | 'other' | 'ask';

export const NAV_STATE_TEXT: Record<NavState, string> = { working: 'working', idle: 'idle', waiting: 'waiting on you' };

/** A terminal session whose transcript changed this recently is working; quieter, it is idle (or waits on you, with cards to review). */
export const WORKING_WITHIN_MS = 2 * 60 * 1000;

export interface NavSession {
	key: string;
	kind: NavKind;
	name: string;
	state: NavState;
	href: string;
	/** The session of the page being shown. */
	current: boolean;
}

export interface NavGroup {
	key: string;
	title: string;
	sessions: NavSession[];
}

export interface SessionNavInput {
	/** The page id: `project:<id>` or a plan id. */
	page: string;
	projects: readonly ProjectSummary[];
	/** The dashboard's plans, for a plan in no project. */
	plans: readonly PlanSummary[];
	/** The page's own peers (a project page: every plan's; a plan page: its root plan's). */
	peers: readonly PeerSummary[];
	others: readonly OtherDashboard[];
	/** The project's Brainstorm session while it runs (the chat-engine add-on is on), or null: it is listed under the main session and opens the Brainstorm session's chat in the Sessions tab. */
	ask?: NavState | null;
	now: number;
}

/** The nav state of the Brainstorm session's host status: null when it is not running. */
export function askNavState(status: { state: ChatHostState } | null): NavState | null {
	if (!status || CHAT_ENDED.includes(status.state)) return null;
	if (status.state === 'waiting') return 'waiting';
	return status.state === 'working' || status.state === 'starting' ? 'working' : 'idle';
}

/** A chat host in these states has ended: its session is not listed. */
const CHAT_ENDED: readonly ChatHostState[] = ['stopped', 'taken-over', 'crashed'];
const PEER_STATE: Record<PeerWindowState, NavState | null> = { launching: 'working', working: 'working', waiting: 'waiting', done: 'idle', unknown: 'idle', failed: null, closed: null, exited: null };

/** The cards of a project or plan that need the user: a Brainstorm ask or a summary does not make an idle session wait on you. */
const needsYou = (counts: WaitingCounts): number => counts.needsYou ?? counts.toReview;

const recently = (iso: string | null, now: number): boolean => iso !== null && now - Date.parse(iso) <= WORKING_WITHIN_MS;

/** A main or plan session's state, or null when it has ended (none registered, stale, unknown, a chat host that is gone). */
function mainState(main: MainSessionInfo, toReview: number, now: number): NavState | null {
	if (main.state !== 'alive') return null;
	if (main.chatState) {
		if (CHAT_ENDED.includes(main.chatState)) return null;
		if (main.chatState === 'waiting') return 'waiting';
		if (main.chatState === 'working' || main.chatState === 'starting') return 'working';
	} else if (recently(main.lastActivityAt, now)) return 'working';
	return toReview > 0 ? 'waiting' : 'idle';
}

const projectHref = (id: string): string => url(`/project/${encodeURIComponent(id)}#sessions`);
const planHref = (id: string): string => url(`/plan/${encodeURIComponent(id)}#sessions`);
const chatName = (name: string, main: MainSessionInfo): string => (main.chatState ? `${name} (chat)` : name);
const kindOf = (main: MainSessionInfo, kind: NavKind): NavKind => (main.chatState ? 'chat' : kind);

function peerRow(peer: PeerSummary): NavSession | null {
	const state = PEER_STATE[peer.state];
	if (!state) return null;
	const what = peer.role === 'plan-session' ? `plan ${peer.plan}` : peer.tasks.join(', ');
	const who = peer.role === 'plan-session' ? 'Plan session' : peer.mode === 'chat' ? 'Chat peer' : 'Peer';
	return { key: `peer:${peer.short}`, kind: peer.mode === 'chat' ? 'chat' : 'peer', name: `${who} ${peer.short}${what ? ` · ${what}` : ''}`, state, href: `#chats/${peer.short}`, current: false };
}

/** The project the page belongs to: the project page's own, or the one holding the plan page's root plan. */
function projectOf(input: SessionNavInput): ProjectSummary | null {
	const projectId = /^project:(.+)$/.exec(input.page)?.[1];
	if (projectId) return input.projects.find((project) => project.id === projectId) ?? null;
	const plan = input.plans.find((one) => one.id === input.page);
	const root = plan?.parent ? input.plans.find((one) => one.id === plan.parent) : plan;
	return input.projects.find((project) => (root?.project ? project.id === root.project : project.plans.some((row) => row.id === input.page || row.subplans.includes(input.page)))) ?? null;
}

function projectGroup(project: ProjectSummary, input: SessionNavInput): NavGroup {
	const sessions: NavSession[] = [];
	const ownToReview = needsYou(project.waiting) - project.plans.reduce((sum, plan) => sum + needsYou(plan.waiting), 0);
	const main = mainState(project.main, ownToReview, input.now);
	if (main) sessions.push({ key: `project:${project.id}`, kind: kindOf(project.main, 'main'), name: chatName('Main session', project.main), state: main, href: projectHref(project.id), current: input.page === `project:${project.id}` });
	if (input.ask) sessions.push({ key: `ask:${project.id}`, kind: 'ask', name: 'Brainstorm session', state: input.ask, href: '#sessions/ask', current: false });
	const peers = [...input.peers];
	for (const plan of project.plans) {
		let state = mainState(plan.session, needsYou(plan.waiting), input.now);
		if (!state) continue;
		// A plan session opened as a peer is this row: its prompt makes the row wait, and it is not listed again.
		const asPeer = peers.findIndex((peer) => peer.role === 'plan-session' && peer.plan === plan.id);
		if (asPeer >= 0) {
			if (peers[asPeer]?.state === 'waiting') state = 'waiting';
			peers.splice(asPeer, 1);
		}
		sessions.push({ key: `plan:${plan.id}`, kind: kindOf(plan.session, 'plan'), name: chatName(plan.title, plan.session), state, href: planHref(plan.id), current: input.page === plan.id || plan.subplans.includes(input.page) });
	}
	for (const peer of peers) {
		const row = peerRow(peer);
		if (row) sessions.push(row);
	}
	return { key: 'own', title: project.title, sessions };
}

/** A plan in no project: the live plan sessions of the dashboard's root plans that are in no project, and the page's peers. */
function loosePlansGroup(input: SessionNavInput): NavGroup {
	const sessions: NavSession[] = [];
	for (const plan of input.plans) {
		if (plan.parent || plan.project || plan.id.startsWith('project:')) continue;
		const state = mainState(plan.main, plan.toReview, input.now);
		if (state) sessions.push({ key: `plan:${plan.id}`, kind: kindOf(plan.main, 'plan'), name: chatName(plan.title, plan.main), state, href: planHref(plan.id), current: plan.id === input.page });
	}
	for (const peer of input.peers) {
		const row = peerRow(peer);
		if (row && !(peer.role === 'plan-session' && sessions.some((one) => one.key === `plan:${peer.plan}`))) sessions.push(row);
	}
	return { key: 'own', title: 'Plans', sessions };
}

/**
 * Another dashboard's live project main sessions. Its summary is read from that dashboard's disk and carries no transcript time, so working means
 * a trace written within WORKING_WITHIN_MS; cards in its Pending review make an otherwise quiet one wait on you.
 */
function otherGroup(dashboard: OtherDashboard, now: number): NavGroup {
	const sessions: NavSession[] = [];
	for (const project of dashboard.projects) {
		if (project.main.state !== 'alive') continue;
		const state: NavState = recently(project.stats.lastActivityAt, now) ? 'working' : needsYou(project.waiting) > 0 ? 'waiting' : 'idle';
		sessions.push({ key: `other:${dashboard.name}:${project.id}`, kind: 'other', name: project.title, state, href: `${project.href}#sessions`, current: false });
	}
	return { key: `other:${dashboard.name}`, title: dashboard.name, sessions };
}

/** Every group with a session in it: the page's project (or its loose plans) first, then each other dashboard. */
export function sessionNav(input: SessionNavInput): NavGroup[] {
	const project = projectOf(input);
	const own = project ? projectGroup(project, input) : loosePlansGroup(input);
	const others = input.others.filter((dashboard) => dashboard.state === 'ok').map((dashboard) => otherGroup(dashboard, input.now));
	return [own, ...others].filter((group) => group.sessions.length > 0);
}

/** The fold's count: how many sessions are listed and how many wait on you. */
export function navCount(groups: readonly NavGroup[]): { listed: number; waiting: number } {
	const all = groups.flatMap((group) => group.sessions);
	return { listed: all.length, waiting: all.filter((session) => session.state === 'waiting').length };
}
