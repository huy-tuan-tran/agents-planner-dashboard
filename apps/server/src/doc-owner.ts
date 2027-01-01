// Which runtime a docs or review request reaches, once page-ref.ts has read the page it names (a plan, or a project). A plan in a project
// keeps its docs (and their images) in the project's folder, so a doc request on such a plan never reaches the plan's own docs/.

import { parseTaskRef } from '@agent-planner/core/storage/subplans.ts';
import { projectRuntimeOf } from './shared-view.ts';
import type { PlanRuntime } from './types.ts';

/**
 * What the project page names that belongs to one of its plans: a plan doc or a task doc in the project's folder (its comments and its review
 * item are that plan's, as on the plan's own page), or a comment of one of its plans. null when it is the project's own: a project-wide doc,
 * a project item, a project comment. A doc that names a plan outside this project (a hand-edited `plan:` field, a plan moved away) is the
 * project's own too: nothing on this page may reach another project's plan.
 */
export function ownerOnProjectPage(project: PlanRuntime, { doc = '', commentId = '' }: { doc?: string; commentId?: string }): PlanRuntime | null {
	if (!project.project) return null;
	const listed = doc ? project.docs.find((entry) => entry.name === doc) : undefined;
	const planOfDoc = listed?.target === 'plan' ? listed.plan : listed?.target === 'task' ? (parseTaskRef(listed.task)?.plan ?? '') : '';
	const planOfThisProject = planOfDoc ? project.ctx.plans.get(planOfDoc) : undefined;
	if (planOfThisProject && projectRuntimeOf(planOfThisProject) === project) return planOfThisProject;
	if (commentId && !project.comments.some((comment) => comment.id === commentId)) {
		for (const plan of project.ctx.plans.values()) if (projectRuntimeOf(plan) === project && plan.comments.some((comment) => comment.id === commentId)) return plan;
	}
	return null;
}
