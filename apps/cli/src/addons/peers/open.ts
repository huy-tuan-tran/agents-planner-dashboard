// The decisions of `peers.ts open`, kept pure so they are tested without Orca: the cap, which tasks may be opened, the workspace, and the child
// worktree's name. Which peers still count is core's (domain/peer-state.ts), shared with the server. peers.ts reads the files and runs Orca
// around them.

import { peerTasksLabel } from '@agent-planner/core/domain/peer-state.ts';
import { projectOfScope } from '@agent-planner/core/storage/locations.ts';
import type { ManifestTask, PlanManifest } from '@agent-planner/core/types/plans.ts';
import type { PeerEntry } from '@agent-planner/core/types/sessions.ts';

export const PEERS_PER_PLAN = 4;
export const PEERS_TOTAL = 8;

/**
 * Why the cap refuses one more peer for `plan`, or null. `counting` holds the peers that count, every owner's. A project's own tasks (`plan` is
 * its `project:<id>` scope) have a bucket of their own, as a root plan has.
 */
export function capRefusal(counting: readonly PeerEntry[], plan: string): string | null {
	const forPlan = counting.filter((peer) => peer.plan === plan).length;
	const project = projectOfScope(plan);
	if (forPlan >= PEERS_PER_PLAN && project) return `${peerTasksLabel(plan)} already have ${forPlan} open peers (at most ${PEERS_PER_PLAN}, as per plan): wait for one to finish (peers.ts status --project ${project})`;
	if (forPlan >= PEERS_PER_PLAN) return `plan ${plan} already has ${forPlan} open peers (at most ${PEERS_PER_PLAN} per plan): wait for one to finish (peers.ts status --plan ${plan})`;
	if (counting.length >= PEERS_TOTAL) return `${counting.length} peers are open (at most ${PEERS_TOTAL} in total): wait for one to finish`;
	return null;
}

/** Who holds a task already: a counting peer of this plan, or a live peer session `plan.ts start --peer` recorded. */
export interface TaskHolders {
	/** Task id -> the key of the counting peer that lists it. */
	peers: ReadonlyMap<string, string>;
	/** Is the session recorded on a task (agent_kind peer) alive? */
	liveSession: (sessionId: string) => boolean;
}

/** Why each asked task cannot be opened (empty when all can), with the same readiness rule as `plan.ts ready`. */
export function taskRefusals(plan: PlanManifest, taskIds: readonly string[], holders: TaskHolders): string[] {
	const byId = new Map((plan.tasks ?? []).map((task) => [task.id, task]));
	return taskIds.flatMap((id) => {
		const task = byId.get(id);
		if (!task) return [`unknown task ${id}`];
		if (task.status === 'done') return [`task ${id} is done`];
		if (task.kind === 'verify') return [`task ${id} is a verify task: a fresh subagent of the main session checks it on the main checkout (plan.ts start ${id} --agent <name>), never a peer in another worktree`];
		const peerKey = holders.peers.get(id);
		if (peerKey) return [`task ${id} is held by peer ${peerKey.slice(0, 8)} (peers.ts status shows it)`];
		if (task.agent_kind === 'peer' && task.status === 'running' && typeof task.agent === 'string' && holders.liveSession(task.agent)) return [`task ${id} is running in peer session ${task.agent.slice(0, 8)}`];
		const waiting = (task.depends_on ?? []).filter((dependency) => byId.get(dependency)?.status !== 'done');
		return waiting.length ? [`task ${id} waits on ${waiting.join(', ')} (not done)`] : [];
	});
}

/**
 * The repo a peer works in. A task with no repo is in the home. `repo: null` when every task is in the opener's repo (the peer's worktree is made
 * from the opener's checkout, as ever); the repo's name when they are all in one other repo (the worker starts in that repo's checkout); a refusal
 * when they span repos, since one worker has one checkout.
 */
export function peerRepo(tasks: readonly ManifestTask[], openerRepo: string, homeRepo: string): { repo: string | null } | { refusal: string } {
	const repoOf = (task: ManifestTask): string => task.repo ?? homeRepo;
	const repos = new Set(tasks.map(repoOf));
	if (repos.size > 1) return { refusal: `tasks ${tasks.map((task) => `${task.id} (${repoOf(task)})`).join(', ')} are in different repos: open one peer per repo` };
	const [repo] = repos;
	return { repo: repo === undefined || repo === openerRepo ? null : repo };
}

/** A path as a prefix: `a/b/*`, `a/b/**` and `a/b/` all mean the folder `a/b`. */
const pathPrefix = (owned: string): string => owned.replace(/(\/\*\*?)+$/, '').replace(/\/+$/, '');

/** Do two owned paths overlap: the same path, or one inside the other's folder? */
export function pathsOverlap(first: string, second: string): boolean {
	const [a, b] = [pathPrefix(first), pathPrefix(second)];
	return a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`) || a === '' || b === '';
}

/**
 * `current` (the main session's worktree) when every task lists owned paths and none overlaps a path of a counting peer there; otherwise a child
 * worktree. `--own-worktree` always asks for one.
 */
export function chooseWorkspace(tasks: readonly ManifestTask[], pathsInCurrent: readonly string[], ownWorktree: boolean): 'current' | 'child' {
	if (ownWorktree) return 'child';
	const owned = tasks.map((task) => task.owned_paths ?? []);
	if (owned.some((paths) => paths.length === 0)) return 'child';
	const overlaps = owned.flat().some((mine) => pathsInCurrent.some((theirs) => pathsOverlap(mine, theirs)));
	return overlaps ? 'child' : 'current';
}

/**
 * A child worktree's name: `<plan>-<first task>-<4 hex>`, or `<plan>-session-<4 hex>` for a plan session; a project's own tasks use the project
 * id (`<project>-<first task>-<4 hex>`).
 */
export function childWorktreeName(plan: string, firstTask: string | null, suffix: string): string {
	return `${projectOfScope(plan) || plan}-${firstTask ?? 'session'}-${suffix}`;
}
