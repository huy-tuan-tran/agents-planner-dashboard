// The Now strip at the top of the project page, as plain decisions: what runs now (each running task with who works it, its plan's progress,
// its last step and how long ago; each working peer with no running task listed) and what waits on the user (the cards in Pending review and the
// tasks waiting on them). It reads the project snapshot the Sessions sidebar reads; no DOM, no state, no poller. NowStrip.svelte draws it. The
// behaviour is in specs/core/projects.md, "Pages", the Now strip.

import { url } from '../lib/base.ts';
import { SHORT, relativeTime } from '../lib/format.ts';
import type { InboxItem, PeerSummary, ProjectMapPlan, ProjectPlanInbox, ProjectSummary, Task } from '../lib/types.ts';
import { taskHash } from '../tabs/tab-route.ts';
import { plural } from '@agent-planner/core/domain/plural.ts';

/** The cards listed by name; the rest are counted. */
export const NOW_CARDS_SHOWN = 5;

export interface NowStripInput {
	project: ProjectSummary;
	map: readonly ProjectMapPlan[];
	/** The project's own tasks. */
	tasks: readonly Task[];
	peers: readonly PeerSummary[];
	/** The project's own review items. */
	pending: readonly InboxItem[];
	planInboxes: readonly ProjectPlanInbox[];
	now: number;
}

export interface NowRow {
	key: string;
	title: string;
	/** The plan it is in, or `project` for the project's own tasks (the page is the project's). */
	where: string;
	who: string;
	/** "3/7 done": its plan's tasks; '' for a peer row. */
	progress: string;
	/** Its note, the last step the board recorded; '' with none. */
	step: string;
	/** "12m ago" since its last change or activity; '' with no time on record. */
	ago: string;
	href: string;
}

export interface NowCard {
	id: string;
	title: string;
	where: string;
	href: string;
}

export interface NowStrip {
	running: NowRow[];
	runningText: string;
	waiting: { cards: NowCard[]; more: number; text: string };
}

interface RunningTask {
	id: string;
	title: string;
	agent?: string;
	agentKind?: Task['agent_kind'];
	note?: string;
	updatedAt?: string;
	at?: string;
}

function latest(times: readonly (string | null | undefined)[]): number | null {
	const parsed = times.map((time) => (time ? Date.parse(time) : NaN)).filter((time) => !Number.isNaN(time));
	return parsed.length ? Math.max(...parsed) : null;
}

const peerOf = (peers: readonly PeerSummary[], task: RunningTask): PeerSummary | null => (task.agentKind === 'peer' && task.agent ? (peers.find((peer) => peer.sessions.includes(task.agent ?? '')) ?? null) : null);

function whoOf(task: RunningTask, peer: PeerSummary | null): string {
	if (task.agentKind === 'main') return 'main session';
	if (task.agentKind === 'peer') return `peer ${peer?.short ?? SHORT(task.agent)}`;
	return task.agent ? `agent ${task.agent}` : 'nobody named';
}

function taskRow(task: RunningTask, where: string, progress: string, href: string, input: NowStripInput): NowRow {
	const peer = peerOf(input.peers, task);
	const at = latest([task.updatedAt, task.at, peer?.lastActivityAt]);
	return { key: `${where}:${task.id}`, title: task.title || task.id, where, who: whoOf(task, peer), progress, step: task.note ?? '', ago: at === null ? '' : relativeTime(input.now - at), href };
}

/** A plan's progress: a root plan's counts from the project summary (every task), a sub plan's from the map (its listed tasks and the ones past the cap). */
function progressOf(plan: ProjectMapPlan, project: ProjectSummary): string {
	const row = project.plans.find((one) => one.id === plan.id);
	const [done, total] = row ? [row.tasks.done, row.tasks.total] : [plan.tasks.filter((task) => task.status === 'done').length, plan.tasks.length + plan.more];
	return `${done}/${total} done`;
}

export function nowStrip(input: NowStripInput): NowStrip {
	const { project } = input;
	const running: NowRow[] = [];
	for (const plan of input.map) {
		for (const task of plan.tasks.filter((one) => one.status === 'running')) running.push(taskRow(task, plan.title, progressOf(plan, project), url(`/plan/${encodeURIComponent(plan.id)}#task-${encodeURIComponent(task.id)}`), input));
	}
	const own = project.tasks ? `${project.tasks.done}/${project.tasks.total} done` : '';
	for (const task of input.tasks.filter((one) => one.status === 'running')) {
		running.push(taskRow({ id: String(task.id), title: task.title ?? '', agent: task.agent, agentKind: task.agent_kind, note: task.note, updatedAt: task.updatedAt }, 'project', own, url(`/project/${encodeURIComponent(project.id)}${taskHash(String(task.id))}`), input));
	}
	const taskCount = running.length;
	// A working peer whose task is not listed (it works a task the board does not show running, or a plan session) is a row of its own.
	const listed = new Set(running.map((row) => row.who));
	for (const peer of input.peers) {
		if ((peer.state !== 'working' && peer.state !== 'launching') || listed.has(`peer ${peer.short}`)) continue;
		const at = latest([peer.lastActivityAt]);
		running.push({ key: `peer:${peer.short}`, title: peer.role === 'plan-session' ? `plan ${peer.plan}` : peer.tasks.join(', '), where: peer.role === 'plan-session' ? 'plan session' : 'peer', who: `peer ${peer.short}`, progress: '', step: '', ago: at === null ? '' : relativeTime(input.now - at), href: `#chats/${peer.short}` });
	}
	const peerCount = running.length - taskCount;
	const runningText = running.length === 0 ? 'Nothing runs now.' : `${[taskCount ? plural(taskCount, 'task') : '', peerCount ? plural(peerCount, 'peer') : ''].filter(Boolean).join(' and ')} ${running.length === 1 ? 'runs' : 'run'} now.`;

	const cardOf = (item: InboxItem, where: string): NowCard => ({ id: item.id, title: item.title, where, href: `#review/${encodeURIComponent(item.id)}` });
	const cards = [...input.pending.filter((item) => item.status === 'pending' && (item.kind as string) !== 'ask').map((item) => cardOf(item, 'project')), ...input.planInboxes.flatMap((inbox) => inbox.pending.filter((item) => item.status === 'pending' && (item.kind as string) !== 'ask').map((item) => cardOf(item, inbox.title)))];
	const waitingTasks = input.map.reduce((sum, plan) => sum + plan.tasks.filter((task) => task.status === 'waiting-user').length, 0) + input.tasks.filter((task) => task.status === 'waiting-user').length;
	const parts = [cards.length ? plural(cards.length, 'card') : '', waitingTasks ? plural(waitingTasks, 'task') : ''].filter(Boolean);
	const waits = cards.length + waitingTasks === 1 ? 'waits' : 'wait';
	return {
		running,
		runningText,
		waiting: { cards: cards.slice(0, NOW_CARDS_SHOWN), more: Math.max(0, cards.length - NOW_CARDS_SHOWN), text: parts.length ? `${parts.join(' and ')} ${waits} on you` : 'Nothing waits on you.' },
	};
}
