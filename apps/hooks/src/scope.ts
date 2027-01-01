// What a session handles, for the reminder (remind.ts) and the Stop check (finish-check.ts): the role it holds in the registry and every
// plan whose mainSessionFor is it, each root plan followed by its sub plans. The session running the hook is alive by definition (it is
// running), so its own liveness is never read from a transcript that may not be found yet.

import path from 'node:path';
import { listPlanIds } from '@agent-planner/core/storage/plans.ts';
import { projectOf } from '@agent-planner/core/storage/projects.ts';
import { plansHandledBy, rolesOf, transcriptMtime } from '@agent-planner/core/storage/sessions.ts';
import { plansOwnedBy, rootPlanOf } from '@agent-planner/core/storage/subplans.ts';
import type { LivenessProbe, MainSessionOwner, OwnerLookup, SessionRegistry } from '@agent-planner/core/types/sessions.ts';

export interface SessionScope {
	/** The plan or project this session is registered for, or null. */
	role: MainSessionOwner | null;
	/** The plans it handles: each root plan (sorted) followed by its own sub plans. */
	plans: string[];
}

/** How the hooks find roots, projects and liveness. `hintDir` is the folder of the hook's own transcript (where its siblings are). */
export function hookProbe(base: string, sessionId: string, hintDir?: string): OwnerLookup & LivenessProbe {
	return {
		rootOf: (id) => rootPlanOf(base, id),
		projectOf: (id) => projectOf(base, id),
		lastActivityOf: (id) => (id === sessionId ? Date.now() : transcriptMtime(id, { hintDir })),
	};
}

export const hintDirOf = (transcriptPath: string | undefined): string | undefined => (transcriptPath === undefined ? undefined : path.dirname(transcriptPath));

export function sessionScope(base: string, registry: SessionRegistry, sessionId: string, probe: OwnerLookup & LivenessProbe): SessionScope {
	const [role = null] = rolesOf(registry, sessionId);
	if (!sessionId || !role) return { role: null, plans: [] };
	const handled = new Set(plansHandledBy(registry, sessionId, listPlanIds(base), probe));
	const roots = [...handled].filter((id) => probe.rootOf(id) === id).sort();
	return { role, plans: roots.flatMap((root) => plansOwnedBy(base, root).filter((id) => handled.has(id))) };
}
