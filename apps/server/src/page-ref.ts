// How a request names the page it is for, in one place: a plan (`plan: <id>`, a plan page) or a project (`project: <id>`, the project page), in a
// JSON body or the query, `project` winning when both are given; or, where one path segment takes the id (/api/assets/<page>/...,
// /api/chat-images/<page>/..., /chat-visual/<page>/...), a plan id or a project's `project:<id>`, as a doc's storedOn names it. Each id is matched
// against its pattern and looked up among the runtimes this server holds, never used as a path. The browser's side is apps/web/ui/lib/page-ref.ts.

import { projectOfScope, projectScope } from '@agent-planner/core/storage/locations.ts';
import { PROJECT_ID_RE } from '@agent-planner/core/storage/projects.ts';
import { planFromRequest } from './plans.ts';
import type { DashboardContext } from './context.ts';
import type { PlanRuntime } from './types.ts';

/** What a request names: a body's or a query's `plan` and `project` (absent: undefined, or null from URLSearchParams.get). */
export interface PageRef {
	plan?: unknown;
	project?: unknown;
}

const named = (value: unknown): boolean => value !== undefined && value !== null;

/** The runtime of the project a request names by its id, or undefined (an id that does not match the pattern, or no such project). */
export const projectFromRequest = (ctx: DashboardContext, value: unknown): PlanRuntime | undefined => (typeof value === 'string' && PROJECT_ID_RE.test(value) ? ctx.live.projects.get(projectScope(value)) : undefined);

/** The page a body or a query names: its project when it names one, else its plan (planFromRequest). */
export const pageFromRequest = (ctx: DashboardContext, { plan, project }: PageRef): PlanRuntime | undefined => (named(project) ? projectFromRequest(ctx, project) : planFromRequest(ctx, plan));

/** The page of a query: ?plan=<id> or ?project=<id>. */
export const pageFromQuery = (ctx: DashboardContext, query: URLSearchParams): PlanRuntime | undefined => pageFromRequest(ctx, { plan: query.get('plan'), project: query.get('project') });

/** What a route answers when the page a request names is not found. */
export const unknownPage = ({ project }: PageRef): string => (named(project) ? 'unknown project' : 'unknown plan');

/** The page one path segment names: a plan id, or a project's `project:<id>`; undefined for anything else. */
export const pageFromSegment = (ctx: DashboardContext, value: unknown): PlanRuntime | undefined => (projectOfScope(value) ? ctx.live.projects.get(String(value)) : planFromRequest(ctx, value));
