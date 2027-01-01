// Turning an umbrella plan into a project (`projects.ts adopt`; its steps and refusals: specs/core/projects.md, "Adopting an umbrella plan").
// planAdoption checks everything and writes nothing (the dry run prints its steps); applyAdoption then writes. Every check is made before the
// first write, so an adoption does all its steps or none. A chat host from before projects is refused because its registry writes would drop
// the new project's main session (the caller checks its socket: integrations/daemon.ts legacyChatHostRefusal).

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import type { Result } from '../types/results.ts';
import type { DocMovePlan, PlansAdded } from '../types/projects.ts';
import type { MainSessionEntry, MainSessionOwner } from '../types/sessions.ts';
import { foldComments } from './comments-core.ts';
import { projectExists } from './membership.ts';
import { applyDocMoves, planAdoptionDocMoves, planDocMoves } from './project-docs.ts';
import { PLAN_ID_RE, deletePlan, extraPlanDir, planPaths, readPlanMeta } from './plans.ts';
import { type ProjectCaller, addPlans, createProject } from './projects.ts';
import { processRunning, readRegistry, updateRegistry } from './sessions.ts';
import { parentOf, plansOwnedBy, unlinkSubplan } from './subplans.ts';

/** What adopting an umbrella will do, checked: the project, the sub plans and their links, the docs and the registration that move. */
export interface AdoptionPlan {
	umbrella: string;
	id: string;
	title: string;
	subplans: { id: string; parent: string; parentTask: string }[];
	/** The umbrella's own docs, into the project. */
	docs: DocMovePlan;
	/** Each sub plan's own docs/, into the project (usually none: a sub plan's docs live with its root plan). */
	subDocs: DocMovePlan[];
	/** The umbrella's main session, moving to the project; null when it has none. */
	registration: MainSessionEntry | null;
}

const markdownIn = (folder: string): string[] => {
	try {
		return readdirSync(folder).filter((name) => name.endsWith('.md')).map((name) => name.slice(0, -3));
	} catch {
		return [];
	}
};

/** Why a plan cannot be adopted yet: items to review or in pickup, open comments. [] when it is quiet. */
function busyLines(base: string, plan: string): string[] {
	const dir = planPaths(base, plan).root;
	const waiting = ['pending', 'pickup'].flatMap((folder) => markdownIn(path.join(dir, folder)).map((item) => `${item} (${folder === 'pending' ? 'to review' : 'in pickup'})`));
	let open = 0;
	try {
		open = foldComments(readFileSync(planPaths(base, plan).commentsPath, 'utf8')).filter((comment) => comment.status === 'open').length;
	} catch {
		// no comments file
	}
	return [...(waiting.length ? [`plan ${plan} has review items waiting: ${waiting.join(', ')}: handle or archive them first`] : []), ...(open ? [`plan ${plan} has ${open} open comment${open === 1 ? '' : 's'}: answer them first`] : [])];
}

/**
 * Checks an adoption and plans every move. Writes nothing. `stateDir` holds the session registry; `legacyHostRefusal` is why a project's main
 * session may not be registered now (legacyChatHostRefusal), or null.
 */
export function planAdoption(base: string, stateDir: string, umbrella: string, requestedId = '', legacyHostRefusal: string | null = null): Result<AdoptionPlan> {
	if (!PLAN_ID_RE.test(umbrella) || !existsSync(extraPlanDir(base, umbrella))) return { ok: false, error: `unknown plan "${umbrella}"` };
	const meta = readPlanMeta(extraPlanDir(base, umbrella));
	if (meta.parent) return { ok: false, error: `plan "${umbrella}" is a sub plan of ${meta.parent}:${meta.parentTask}: adopt its root plan instead` };
	if (meta.project) return { ok: false, error: `plan "${umbrella}" is in project "${meta.project}" already: take it out first (projects.ts remove ${meta.project} ${umbrella})` };
	const id = requestedId || umbrella;
	if (!PLAN_ID_RE.test(id)) return { ok: false, error: 'project id must be 2-40 chars: lowercase letters, digits, dashes' };
	if (projectExists(base, id)) return { ok: false, error: `project "${id}" already exists: pick another --id` };
	if (id !== umbrella && existsSync(extraPlanDir(base, id))) return { ok: false, error: `"${id}" is a plan id: plans and projects share one id space, pick another --id` };
	const subs = plansOwnedBy(base, umbrella).slice(1);
	// Everything addPlans would refuse is refused here, before the first write: a sub plan that carries a project field (it never should, and
	// once unlinked it would read as in that project) is cleared first.
	const stray = subs.flatMap((sub) => {
		const field = readPlanMeta(extraPlanDir(base, sub)).project;
		return field ? [`sub plan ${sub} carries a project field ("${field}"), which a sub plan never should: clear it first with  projects.ts remove ${field} ${sub}`] : [];
	});
	const busy = [...[umbrella, ...subs].flatMap((plan) => busyLines(base, plan)), ...stray];
	if (busy.length) return { ok: false, error: busy.join('\n') };
	const registration = readRegistry(stateDir).plans[umbrella] ?? null;
	if (registration?.engine === 'chat' && registration.hostPid != null && processRunning(registration.hostPid)) return { ok: false, error: `the main session of "${umbrella}" runs in a dashboard chat session: stop it first (the chat host is keyed by the plan)` };
	if (legacyHostRefusal) return { ok: false, error: legacyHostRefusal };
	const docs = planAdoptionDocMoves(base, umbrella, id, subs);
	if (!docs.ok) return docs;
	const reserved = new Set(docs.moves.map((move) => move.toName.replace(/\.(md|html)$/, '')));
	const subDocs: DocMovePlan[] = [];
	for (const sub of subs) {
		const planned = planDocMoves(base, sub, '', id, reserved);
		if (!planned.ok) return planned;
		subDocs.push(planned);
	}
	const subplans = subs.map((sub) => ({ id: sub, parent: parentOf(base, sub)?.plan ?? umbrella, parentTask: parentOf(base, sub)?.task ?? '' }));
	return { ok: true, umbrella, id, title: meta.title || umbrella, subplans, docs, subDocs, registration };
}

/** The steps an adoption takes, as the CLI prints them (the dry run too). */
export function adoptionSteps(plan: AdoptionPlan): string[] {
	const docLine = (docs: DocMovePlan, as: string) => docs.moves.map((move) => `     - ${move.archived ? 'archive/' : ''}${move.name}${move.toName !== move.name ? ` as ${move.toName}` : ''} (${as})`);
	return [
		`1. unlink the sub plans into plans of their own: ${plan.subplans.map((sub) => `${sub.id} (was under ${sub.parent}:${sub.parentTask})`).join(', ') || 'none'}`,
		`2. move plan ${plan.umbrella} to plans/_deleted/ (plans.ts restore brings it back)`,
		`3. create project ${plan.id} "${plan.title}"`,
		`4. move ${plan.docs.moves.length} doc${plan.docs.moves.length === 1 ? '' : 's'} of ${plan.umbrella} into projects/${plan.id}/docs/ (each records movedFrom ${plan.umbrella}/<name>)`,
		...docLine(plan.docs, 'project doc, or the task doc of a sub plan it was'),
		`5. add the plans to project ${plan.id}: ${plan.subplans.map((sub) => sub.id).join(', ') || 'none'}${plan.subDocs.some((docs) => docs.moves.length) ? ', with their own docs' : ''}`,
		...plan.subDocs.flatMap((docs) => docLine(docs, `doc of ${docs.plan}`)),
		`6. move the main session registration of ${plan.umbrella} to project ${plan.id}: ${plan.registration?.sessionId ? plan.registration.sessionId.slice(0, 8) : 'none registered'}`,
	];
}

/** The umbrella's registration as the project's: no plan's project field, and each peer it opened now owned by the project. */
export function projectEntryFrom(entry: MainSessionEntry, projectId: string): MainSessionEntry {
	const { project: _planProject, peers, ...lead } = entry;
	if (!peers) return lead;
	const owner: MainSessionOwner = { kind: 'project', id: projectId };
	return { ...lead, peers: Object.fromEntries(Object.entries(peers).map(([key, peer]) => [key, { ...peer, owner }])) };
}

/** Applies a checked adoption. -> where the umbrella plan went, and what adding the plans did. */
export function applyAdoption(base: string, stateDir: string, plan: AdoptionPlan, caller: ProjectCaller): { movedTo: string; added: PlansAdded } {
	for (const sub of plan.subplans) unlinkSubplan(base, sub.id);
	const movedTo = deletePlan(base, plan.umbrella);
	createProject(base, { id: plan.id, title: plan.title, ...caller });
	applyDocMoves({ ...plan.docs, fromDir: path.join(movedTo, 'docs') });
	const added = addPlans(base, plan.id, plan.subplans.map((sub) => sub.id), caller);
	updateRegistry(stateDir, (registry) => {
		const entry = registry.plans[plan.umbrella];
		if (!entry) return null;
		delete registry.plans[plan.umbrella];
		registry.projects[plan.id] = projectEntryFrom(entry, plan.id);
		return registry;
	});
	return { movedTo, added };
}
