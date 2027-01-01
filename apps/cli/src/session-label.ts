// How plans.ts and projects.ts name the session that handles a plan (mainSessionFor) and a project's main session.
import { mainSessionLiveness, resolveMainSession } from '@agent-planner/core/storage/sessions.ts';
import type { MainSessionEntry, SessionRegistry } from '@agent-planner/core/types/sessions.ts';

/** `main <8 chars> (<alive|stale|unknown>)`, or the absence. */
export const sessionLabel = (entry: MainSessionEntry | undefined, none = 'no main session registered'): string => (entry?.sessionId ? `main ${entry.sessionId.slice(0, 8)} (${mainSessionLiveness(entry)})` : none);

/** Who handles a plan: its own plan session, or its project's main session when it has no live plan session. */
export function handlerLabel(base: string, stateDir: string, plan: string, registry: SessionRegistry): string {
	const handler = resolveMainSession(base, stateDir, plan, {}, registry);
	if (!handler) return 'no main session registered';
	return handler.owner.kind === 'project' ? `project ${handler.owner.id}'s ${sessionLabel(handler.entry)}` : sessionLabel(handler.entry);
}
