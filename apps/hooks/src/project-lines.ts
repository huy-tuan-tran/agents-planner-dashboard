// The lines the hooks add for the two session levels of a project: the project's main session sees each plan with its plan session and what
// waits there (session-start.ts, and the per-plan lines of remind.ts); a plan session in a project is told who directs it. Plan sessions and
// the project's main session talk through the direct peer connection (ListAgents, then SendMessage), never through the dashboard.

import { readdirSync } from 'node:fs';
import path from 'node:path';
import { improvementsLine } from './addons/installed.ts';
import { hookCommand } from '@agent-planner/core/domain/commands.ts';
import { extraPlanDir, readPlanMeta } from '@agent-planner/core/storage/plans.ts';
import { sessionRepo } from '@agent-planner/core/storage/project-repos.ts';
import { plansOfProject, projectOf, readProject } from '@agent-planner/core/storage/projects.ts';
import { mainSessionLiveness } from '@agent-planner/core/storage/sessions.ts';
import { planTasks, progressOf } from '@agent-planner/core/storage/subplans.ts';
import { readyTasks } from '@agent-planner/core/domain/ready-task.ts';
import type { ProjectRepo } from '@agent-planner/core/types/projects.ts';
import type { LivenessProbe, MainSessionEntry, SessionRegistry } from '@agent-planner/core/types/sessions.ts';

/** The registry, the data folder and how liveness is read, as one hook run sees them. */
export interface HookView {
	base: string;
	registry: SessionRegistry;
	probe: LivenessProbe;
}

/** The .md files in a folder, 0 when it cannot be read. */
export const countMd = (folder: string): number => {
	try {
		return readdirSync(folder).filter((name) => name.endsWith('.md')).length;
	} catch {
		return 0;
	}
};

/** Review items of a plan: to review (pending/) and ready for pickup (pickup/). */
export const waitingItems = (base: string, plan: string): { review: number; pickup: number } => ({ review: countMd(path.join(extraPlanDir(base, plan), 'pending')), pickup: countMd(path.join(extraPlanDir(base, plan), 'pickup')) });

/** What a project's main session directs a plan by: its tasks running, ready to start, and waiting on the user's review. */
export function taskCounts(base: string, plan: string): { running: number; ready: number; waiting: number } {
	const tasks = planTasks(base, plan);
	return { running: tasks.filter((task) => task.status === 'running').length, ready: readyTasks(tasks).length, waiting: tasks.filter((task) => task.status === 'waiting-user').length };
}

const sessionText = (entry: MainSessionEntry, probe: LivenessProbe) => `${entry.sessionId.slice(0, 8)} (${mainSessionLiveness(entry, probe)})`;

/** A plan's plan session as its project's main session needs to know it: alive, stale (then you handle the plan), or none. */
function planSessionText(view: HookView, plan: string, registered = true): string {
	const entry = view.registry.plans[plan];
	if (!entry?.sessionId) return registered ? 'no plan session: you handle it' : 'no plan session';
	const state = mainSessionLiveness(entry, view.probe);
	if (!registered) return `plan session ${sessionText(entry, view.probe)}`;
	return state === 'alive' ? `plan session ${sessionText(entry, view.probe)}` : `plan session ${sessionText(entry, view.probe)}: you handle it until it is back`;
}

const tasksText = (counts: ReturnType<typeof taskCounts>) => `tasks: ${counts.running} running, ${counts.ready} ready, ${counts.waiting} waiting on review`;

/** remind.ts: one short line per plan of the project. */
export function planSessionLines(view: HookView, project: string): string[] {
	return plansOfProject(view.base, project).map((plan) => `- ${plan}: ${planSessionText(view, plan)} | ${tasksText(taskCounts(view.base, plan))}`);
}

/**
 * session-start.ts: the project, each plan with its plan session and state, and what waits across them. `registered: false` is a fresh session
 * that coordinates nothing: the same facts, read-only, with no instruction only a main session follows.
 */
export function projectOverview(view: HookView, project: string, { registered = true }: { registered?: boolean } = {}): string[] {
	const title = readProject(view.base, project)?.title ?? project;
	const plans = plansOfProject(view.base, project);
	const totals = { review: 0, pickup: 0 };
	const lines = plans.map((plan) => {
		const meta = readPlanMeta(extraPlanDir(view.base, plan));
		const progress = progressOf(view.base, plan);
		const items = waitingItems(view.base, plan);
		totals.review += items.review;
		totals.pickup += items.pickup;
		return `- ${plan} "${meta.title || plan}" (${meta.status}, ${progress.done}/${progress.total} done): ${planSessionText(view, plan, registered)} | ${tasksText(taskCounts(view.base, plan))} | ${items.review} to review, ${items.pickup} in pickup`;
	});
	const noPlans = registered ? `- no plans yet: add them with projects.ts add ${project} <plan>...` : '- no plans yet';
	return [
		registered
			? `[dashboard] You are the main session of project "${project}" (${title}). You coordinate its plans: each plan session reports to you with SendMessage, the user talks to you, and you handle every plan that has no live plan session.`
			: `[dashboard] Project "${project}" (${title}), read-only: this session is not registered (${hookCommand('remind')} --status says who is).`,
		...(lines.length ? lines : [noPlans]),
		`Waiting across them: ${totals.review} to review, ${totals.pickup} in pickup (pending.ts --plan <id> list).`,
		registered ? improvementsLine(view.base, project) : '',
	].filter(Boolean);
}

/** session-start.ts: the one line a project past the first two gets for a fresh session. */
export function projectSummaryLine(base: string, project: string): string {
	const title = readProject(base, project)?.title ?? project;
	return `[dashboard] Project "${project}" (${title}), ${plansOfProject(base, project).length} plan(s), read-only: this session is not registered (${hookCommand('remind')} --status says who is).`;
}

/** The session's repo among a project's listed repos, for projectContextLines. */
export const hereIn = (project: string, base: string): ProjectRepo | null => {
	const repos = readProject(base, project)?.repos;
	return repos?.length ? sessionRepo(repos) : null;
};

export { improvementsLine };
export { projectContextLines } from '@agent-planner/core/domain/project-context-lines.ts';
export { PROJECT_DOC_LINES, projectDocLines } from '@agent-planner/core/domain/project-doc-lines.ts';

/** The line a plan session in a project gets: who directs it. '' for a plan in no project. */
export function projectLeadLine(view: HookView, plan: string): string {
	const project = projectOf(view.base, plan);
	if (!project) return '';
	const lead = view.registry.projects[project];
	return lead?.sessionId
		? `[dashboard] Plan "${plan}" is in project "${project}": its main session ${sessionText(lead, view.probe)} directs you. Report to it with SendMessage (ListAgents, then SendMessage to it by name); the user talks to it.`
		: `[dashboard] Plan "${plan}" is in project "${project}", which has no main session registered: report to the user.`;
}
