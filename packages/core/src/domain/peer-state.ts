// The rules every reader of a peer applies the same way (peers.ts, the server's poll and the Sub chats tab): the state a peer is in now, whether it
// still counts (toward the cap and as the owner of its tasks), and the Orca task title by which an unknown reservation is found.

import { existsSync } from 'node:fs';
import path from 'node:path';
import { readJsonFile } from '../storage/fs-safe.ts';
import { jsonObject, listField } from '../storage/json-fields.ts';
import { projectDir, projectOfScope } from '../storage/locations.ts';
import { extraPlanDir, planExists } from '../storage/plans.ts';
import type { PeerEntry, PeerState, WorkerObservation } from '../types/sessions.ts';

/**
 * Orca released the worker's terminal: the worker can do nothing more, so nothing tracks it (the user's call, 2026-11-26). The main session
 * resumes its session itself if it wants it back.
 */
export const isClosedWorker = (latest: WorkerObservation | null | undefined): boolean => latest?.terminalState === 'released';

/** A reservation with no receipt after this long is `unknown`: it may have started, so its tasks stay held until it is found or forgotten. */
export const LAUNCH_WINDOW_MS = 10 * 60 * 1000;

const withinWindow = (at: string | undefined, now: number): boolean => {
	const started = at === undefined ? Number.NaN : Date.parse(at);
	return !Number.isFinite(started) || now - started <= LAUNCH_WINDOW_MS;
};

/**
 * The state a peer is in now: a launch older than the window is unknown, and a peer whose start `peers.ts open` is retrying reads as launching
 * for the window, so a second open at the same time does not retry it too.
 */
export function effectivePeerState(peer: PeerEntry, now: number = Date.now()): PeerState {
	if (peer.state !== 'opened' && peer.retryingAt !== undefined && withinWindow(peer.retryingAt, now)) return 'launching';
	if (peer.state !== 'launching') return peer.state;
	return withinWindow(peer.openedAt, now) ? 'launching' : 'unknown';
}

/**
 * The task ids of a plan that are not done; null when the plan cannot be read, 'gone' when it no longer exists (deleted). `plan` may be a
 * project's `project:<id>` scope: the tasks on the project itself (a project task peer's).
 */
export type UnfinishedTasks = (plan: string) => ReadonlySet<string> | null | 'gone';

/** The folder that holds the plan.json of a plan, or of a project's own tasks for a `project:<id>` scope; null when it no longer exists. */
function taskFolder(base: string, plan: string): string | null {
	const project = projectOfScope(plan);
	if (project) {
		const folder = projectDir(base, project);
		return existsSync(path.join(folder, 'project.json')) ? folder : null;
	}
	return planExists(base, plan) ? extraPlanDir(base, plan) : null;
}

/** UnfinishedTasks read from each plan's plan.json on disk (the CLIs and the hooks; the server reads its runtimes). */
export function unfinishedTasksOnDisk(base: string): UnfinishedTasks {
	return (plan) => {
		const folder = taskFolder(base, plan);
		if (!folder) return 'gone';
		// A project starts with no tasks and no plan.json (its first `plan.ts --project <id> task add` writes it).
		const manifest = jsonObject(readJsonFile(path.join(folder, 'plan.json'), projectOfScope(plan) ? { tasks: [] } : null));
		if (!manifest) return null;
		return new Set(listField(manifest.tasks).flatMap((task) => {
			const fields = jsonObject(task);
			return fields && typeof fields.id === 'string' && fields.status !== 'done' ? [fields.id] : [];
		}));
	};
}

/**
 * Does the peer still count: toward the cap, and as the owner of its tasks? A peer whose plan no longer exists never does, whatever its state.
 * Otherwise a launch in progress or of unknown outcome always does. An opened task peer counts while one of its tasks is not done; a plan
 * session while any task of its plan is not done. A plan that cannot be read counts, so nothing is opened twice by mistake.
 */
export function peerCounts(peer: PeerEntry, unfinished: UnfinishedTasks, now: number = Date.now()): boolean {
	const open = unfinished(peer.role === 'plan-session' ? peer.plan : peer.taskPlan);
	if (open === 'gone') return false;
	if (effectivePeerState(peer, now) !== 'opened') return true;
	if (!open) return true;
	return peer.role === 'plan-session' ? open.size > 0 : peer.tasks.some((task) => open.has(task));
}

/** The Orca task title (`<plan>: <tasks>`, `project:<id>: <tasks>` for a project's own tasks, or `<plan>: plan session`): an unknown reservation is found in `task-list --run` by it. */
export function peerTaskTitle(peer: Pick<PeerEntry, 'role' | 'taskPlan' | 'tasks'>): string {
	return `${peer.taskPlan}: ${peer.role === 'plan-session' ? 'plan session' : peer.tasks.join(', ')}`;
}

/** How a peer's task scope reads in a line: `plan <id>`, or `project <id>'s own tasks` for a `project:<id>` scope. */
export function peerTasksLabel(taskPlan: string): string {
	const project = projectOfScope(taskPlan);
	return project ? `project ${project}'s own tasks` : `plan ${taskPlan}`;
}
