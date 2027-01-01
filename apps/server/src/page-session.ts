// The chat session of a page, shared by the chat engine's subagent route and the git viewer's chat diff (both read it from here).

import { readRegistry, resolveMainSession } from '@agent-planner/core/storage/sessions.ts';
import type { DashboardContext } from './context.ts';

/** The chat session of a page: a plan's handler, or a project's own main session. */
export function sessionIdOf(ctx: DashboardContext, pageId: string, project: string): string {
	if (project) return readRegistry(ctx.stateDir).projects[project]?.sessionId ?? '';
	return resolveMainSession(ctx.dataDir, ctx.stateDir, pageId)?.entry.sessionId ?? '';
}
