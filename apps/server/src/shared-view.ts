// What a plan page shows that is not stored in the plan: the global docs meant for it, the review items and comments of those docs, the task docs
// of a sub plan (stored on its root plan), and, for a plan in a project, the project's docs about it and the project-wide docs with their items and
// comments. Global docs, their comments and the review item those comments become live once, in the global runtime (<data folder>/global/); every
// plan that can see a doc sees the same item, so whichever plan's user (or main session) moves it, it moves for all. A project's folder works the
// same way for the plans in the project (apps/server/src/projects.ts): it stores the docs of all of them, and a comment on a project-wide doc
// lives there, while a comment on a plan's or task's doc stays with that plan.

import { groupOf } from '@agent-planner/core/domain/comment-groups.ts';
import { PLAN_VIEW_NAME } from '@agent-planner/core/storage/doc-store.ts';
import { visibleToPlan } from '@agent-planner/core/storage/docs-core.ts';
import { projectScope } from '@agent-planner/core/storage/locations.ts';
import { projectOf } from '@agent-planner/core/storage/projects.ts';
import { parseTaskRef, plansOwnedBy, rootPlanOf } from '@agent-planner/core/storage/subplans.ts';
import type { DashboardContext } from './context.ts';
import type { ListedDoc, PayloadComment, PlanRuntime, SharedView } from './types.ts';

export const globalDocTarget = (name: string): string => `global:${name}`;

const EMPTY: SharedView = { docs: [], pending: [], comments: [] };

/** A plan's own runtime, not the global folder's or a project's. */
const isPlanRuntime = (runtime: PlanRuntime): boolean => !runtime.global && !runtime.project;

/** The global docs, review items and comments plan `plan` can see. An item whose doc is gone (or archived) stays visible to every plan, so it can still be handled. */
export function visibleGlobal(plan: PlanRuntime): SharedView {
	const { ctx } = plan;
	const shared = ctx.live.global;
	if (!shared || !isPlanRuntime(plan)) return EMPTY;
	const rootId = rootPlanOf(ctx.dataDir, plan.id);
	const docs = shared.docs.filter((doc) => visibleToPlan(doc.related, plan.id, rootId));
	const docVisibleByGroup = new Map(shared.docs.map((doc) => [groupOf(globalDocTarget(doc.name))?.key, visibleToPlan(doc.related, plan.id, rootId)]));
	const pending = shared.pending.filter((item) => !docVisibleByGroup.has(item.group) || docVisibleByGroup.get(item.group)).map((item) => ({ ...item, shared: true as const }));
	const itemTargets = new Set(pending.map((item) => `pending:${item.id}`));
	const docTargets = new Set(docs.map((doc) => globalDocTarget(doc.name)));
	const comments = shared.comments.filter((comment) => docTargets.has(comment.doc) || itemTargets.has(comment.doc)).map((comment) => ({ ...comment, shared: true as const }));
	return { docs, pending, comments };
}

/** The global docs a project page lists: those any plan of the project (its root plans and their sub plans) can see. */
export function globalDocsForProject(ctx: DashboardContext, planIds: readonly string[]): ListedDoc[] {
	const shared = ctx.live.global;
	if (!shared) return [];
	return shared.docs.filter((doc) => planIds.some((planId) => visibleToPlan(doc.related, planId, rootPlanOf(ctx.dataDir, planId))));
}

/** The project a plan is in (its root plan's), by id, whether or not this server holds its runtime yet; '' for a plan in no project. */
const projectIdOf = (plan: PlanRuntime): string => (isPlanRuntime(plan) ? projectOf(plan.ctx.dataDir, plan.id) : '');

/** The runtime of the project a plan is in (its root plan's), or undefined for a plan in no project. */
export function projectRuntimeOf(plan: PlanRuntime): PlanRuntime | undefined {
	const project = projectIdOf(plan);
	return project ? plan.ctx.live.projects.get(projectScope(project)) : undefined;
}

/**
 * The runtime whose docs folder holds a page's docs: a plan's project's while it is in one, else its own (a project or the global folder:
 * itself). null while the plan names a project this server holds no runtime for (before syncProjects reads it, or a project.json that does not
 * parse): the plan's old docs/ is not its docs folder any more, so nothing is served from it in the meantime.
 */
export function docsRuntimeOf(runtime: PlanRuntime): PlanRuntime | null {
	if (!projectIdOf(runtime)) return runtime;
	return projectRuntimeOf(runtime) ?? null;
}

/** The project's docs about this plan: its plan docs and task docs, and those of its sub plans. */
function projectDocsAbout(project: PlanRuntime, planId: string): ListedDoc[] {
	const family = new Set(plansOwnedBy(project.ctx.dataDir, planId));
	return project.docs.filter((doc) => (doc.target === 'plan' && family.has(doc.plan)) || (doc.target === 'task' && family.has(parseTaskRef(doc.task)?.plan ?? '')));
}

/**
 * The project items and comments a plan of the project sees: the project's review items (filed from comments on its project-wide docs) and the
 * comments on those docs and items. Its docs come through docsOf. Empty for a plan in no project.
 */
export function visibleProject(plan: PlanRuntime): SharedView {
	const project = projectRuntimeOf(plan);
	if (!project) return EMPTY;
	const pending = project.pending.map((item) => ({ ...item, shared: true as const }));
	const targets = new Set([...project.docs.filter((doc) => doc.target === 'project').map((doc) => doc.name), ...pending.map((item) => `pending:${item.id}`)]);
	const comments = project.comments.filter((comment) => targets.has(comment.doc)).map((comment) => ({ ...comment, shared: true as const }));
	return { docs: [], pending, comments };
}

/**
 * The docs of a plan as its page lists them. A plan in a project: its own plan view (plan-status.md) and, from the project's folder, the docs about
 * it, its tasks and its sub plans, then the project-wide docs. A plan in no project: its own, plus the task docs of this (sub) plan that are stored
 * on its root plan. The global folder and a project list their own. A plan in a project this server holds no runtime for lists only its plan
 * view (docsRuntimeOf).
 */
export function docsOf(plan: PlanRuntime): ListedDoc[] {
	if (!isPlanRuntime(plan)) return plan.docs;
	const planView = () => plan.docs.filter((doc) => doc.name === PLAN_VIEW_NAME);
	const home = docsRuntimeOf(plan);
	// In a project this server holds no runtime for yet: only its own plan view, never the old docs/.
	if (!home) return planView();
	if (home !== plan) return [...planView(), ...projectDocsAbout(home, plan.id), ...home.docs.filter((doc) => doc.target === 'project')];
	const rootId = rootPlanOf(plan.ctx.dataDir, plan.id);
	if (rootId === plan.id) return plan.docs;
	const root = plan.ctx.plans.get(rootId);
	return [...plan.docs, ...(root?.docs ?? []).filter((doc) => doc.target === 'task' && doc.task.startsWith(`${plan.id}:`))];
}

/**
 * The runtime that owns what a request on a plan page names, when it is not the plan itself:
 *   - the global one: a `global:<doc>` target, a `pending:<id>` or an item id that is a visible global item and not one of the plan's own, a
 *     comment id that is a visible global comment;
 *   - the plan's project: a project-wide doc's name, an item id or `pending:<id>` of a project item, a comment id of a project comment.
 * null when it belongs to the plan itself (a plan or task doc stored in the project's folder included: its comments stay with the plan).
 */
export function sharedOwner(plan: PlanRuntime, { doc = '', itemId = '', commentId = '' }: { doc?: string; itemId?: string; commentId?: string }): PlanRuntime | null {
	if (!isPlanRuntime(plan)) return null;
	const id = itemId || (doc.startsWith('pending:') ? doc.slice('pending:'.length) : '');
	const ownItem = (candidate: string) => plan.pending.some((item) => item.id === candidate);
	const ownComment = (candidate: string) => plan.comments.some((comment) => comment.id === candidate);
	const shared = plan.ctx.live.global;
	if (shared) {
		const view = visibleGlobal(plan);
		if (doc.startsWith('global:')) return view.docs.some((entry) => entry.name === doc.slice('global:'.length)) ? shared : null;
		if (id && !ownItem(id) && view.pending.some((item) => item.id === id)) return shared;
		if (commentId && !ownComment(commentId) && view.comments.some((comment) => comment.id === commentId)) return shared;
	}
	const project = projectRuntimeOf(plan);
	if (project) {
		if (doc && !doc.startsWith('pending:') && project.docs.some((entry) => entry.target === 'project' && entry.name === doc)) return project;
		if (id && !ownItem(id) && project.pending.some((item) => item.id === id)) return project;
		if (commentId && !ownComment(commentId) && project.comments.some((comment) => comment.id === commentId)) return project;
	}
	return null;
}

/** A comment made on a report before reports became docs names it `report:<id>`; the page shows it on the doc, which it knows by its file name. */
export function withDocTargets(comments: readonly PayloadComment[], docs: readonly ListedDoc[]): PayloadComment[] {
	const byAlias = new Map(docs.map((doc) => [`report:${doc.id}`, doc.target === 'global' ? globalDocTarget(doc.name) : doc.name]));
	return comments.map((comment) => {
		const docName = byAlias.get(comment.doc);
		return docName !== undefined ? { ...comment, doc: docName } : comment;
	});
}
