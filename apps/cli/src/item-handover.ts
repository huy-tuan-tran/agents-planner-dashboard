// Who may edit or withdraw a review item the caller did not create (`pending.ts edit` and `withdraw`): the CURRENT main session of the item's
// plan or project, once the item's creator is no longer live (specs/core/data-and-inbox.md, "Editing", "Withdrawing"). Nobody else.
import { projectOfScope } from '@agent-planner/core/storage/locations.ts';
import { mainSessionFor, mainSessionLiveness, rolesOf, sessionState, transcriptMtime } from '@agent-planner/core/storage/sessions.ts';
import type { LivenessProbe, OwnerLookup, SessionRegistry } from '@agent-planner/core/types/sessions.ts';

export type HandoverVerdict = { ok: true } | { ok: false; why: string };

/** Is this session still running: a registered main session that is alive, or any session whose transcript changed recently. */
export function sessionIsLive(registry: SessionRegistry, sessionId: string, probe: LivenessProbe = {}): boolean {
	const entries = rolesOf(registry, sessionId).map((owner) => (owner.kind === 'plan' ? registry.plans[owner.id] : registry.projects[owner.id]));
	if (entries.some((entry) => entry && mainSessionLiveness(entry, probe) === 'alive')) return true;
	return sessionState((probe.lastActivityOf ?? ((id: string) => transcriptMtime(id)))(sessionId), probe.now) === 'alive';
}

/**
 * `scope` is the plan id, or `project:<id>` for a project's own item. `caller` is the session running the command, `creator` the item's session.
 * The caller must be the main session of the scope now (a plan's handler: mainSessionFor), and the creator must not be live.
 */
export function handoverVerdict({ registry, scope, caller, creator, lookup, probe = {} }: { registry: SessionRegistry; scope: string; caller: string; creator: string; lookup: OwnerLookup & { isDone?: (rootPlan: string) => boolean }; probe?: LivenessProbe }): HandoverVerdict {
	const project = projectOfScope(scope);
	const main = project ? registry.projects[project] : mainSessionFor(registry, scope, { ...lookup, ...probe })?.entry;
	const label = project ? `project ${project}` : `plan ${scope}`;
	if (main?.sessionId !== caller) return { ok: false, why: `you are not the main session of ${label}${main?.sessionId ? ` (that is ${main.sessionId.slice(0, 8)})` : ''}` };
	if (creator && sessionIsLive(registry, creator, probe)) return { ok: false, why: `its creator ${creator.slice(0, 8)} is still live` };
	return { ok: true };
}
