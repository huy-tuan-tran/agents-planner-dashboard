// Changing a project that exists (plan j-one-port, j-17): rename it, detach one of its repos, or remove it. Each change is planned first, like a
// project setup (project-setup.ts): every refusal before any write, then steps that a dry run only describes, so the page shows the exact preview
// and its Confirm applies the same steps. These touch only the data folder: a detached repo's own settings are left as they are and said so.
// projects.ts title and delete call renameProject and removeProject, so the page and the CLI change a project the same way.

import { existsSync } from 'node:fs';
import { deleteBlockers } from '../domain/plan-delete.ts';
import { appendTraceEvent } from '../domain/trace.ts';
import { projectDir } from '../storage/locations.ts';
import { extraPlanDir } from '../storage/plans.ts';
import { checkContext, deleteDocRefusals, deleteProject, PROJECT_ID_RE, plansOfProject, readProject, setProjectRepos, setProjectTitle } from '../storage/projects.ts';
import { readRegistry, updateRegistry } from '../storage/sessions.ts';
import type { DocMovePlan } from '../types/projects.ts';
import type { TraceActor } from '../types/trace.ts';
import { SETTINGS_FILE, type SetupPlan, type Step } from './project-setup.ts';

export type ProjectChange = { action: 'rename'; project: string; title: string } | { action: 'detach'; project: string; repo: string } | { action: 'remove'; project: string };

/** Who makes a change: the session and trace its history and trace events carry, and whether the user (the page) or an agent (a CLI) did. */
export interface ChangeCaller {
	session: string;
	trace: string;
	actor: TraceActor;
}

const cleanTitle = (title: string): string => title.replace(/\s+/g, ' ').trim().slice(0, 80);

/** Renames a project (its id stays) and traces it. -> the old title. */
export function renameProject(dataDir: string, id: string, title: string, caller: ChangeCaller): string {
	const was = setProjectTitle(dataDir, id, title, caller);
	const now = readProject(dataDir, id)?.title ?? cleanTitle(title);
	appendTraceEvent(projectDir(dataDir, id), { trace: caller.trace, session: caller.session, actor: caller.actor, plan: null, action: 'project.title', target: `project:${id}`, detail: `"${was}" -> "${now}"` });
	return was;
}

/** What blocks removing a project: its live main session, items in pickup, open comments, and plan docs that could not move back. */
export const removeBlockers = (dataDir: string, stateDir: string, id: string): string[] => [...deleteBlockers({ dir: projectDir(dataDir, id), mainSession: readRegistry(stateDir).projects[id] }), ...deleteDocRefusals(dataDir, id)];

/** Each doc a membership change moved, traced (project.docs-move, in the plan's folder and each project's involved). -> one line per doc. */
export function traceDocMoves(dataDir: string, caller: ChangeCaller, moved: readonly DocMovePlan[]): string[] {
	const details: string[] = [];
	for (const docs of moved) {
		const where = (project: string) => (project ? `project ${project}` : `plan ${docs.plan}'s own docs`);
		// A plan folder that is gone (an adopted umbrella, deleted before its docs are reported) is not recreated by a trace line: appendTraceEvent makes its folder.
		const planFolder = extraPlanDir(dataDir, docs.plan);
		const folders = [...(existsSync(planFolder) ? [planFolder] : []), ...[docs.fromProject, docs.toProject].filter((project) => project && readProject(dataDir, project)).map((project) => projectDir(dataDir, project))];
		for (const move of docs.moves) {
			const detail = `${move.archived ? 'archive/' : ''}${move.name} of plan ${docs.plan}: ${where(docs.fromProject)} -> ${where(docs.toProject)}${move.toName !== move.name ? ` as ${move.toName}${move.movedFrom ? ` (movedFrom ${move.movedFrom})` : ' (its old name)'}` : ''}`;
			for (const folder of folders) appendTraceEvent(folder, { trace: caller.trace, session: caller.session, actor: caller.actor, plan: docs.plan, action: 'project.docs-move', target: `doc:${move.toName}`, detail });
			details.push(detail);
		}
	}
	return details;
}

/**
 * Moves a project to projects/_deleted/ (nothing is erased; projects.ts restore brings it back), takes its plans out, drops its main session
 * entry and traces each part. The caller checked removeBlockers first. -> where it went, its plans and the doc lines.
 */
export function removeProject(dataDir: string, stateDir: string, id: string, caller: ChangeCaller): { movedTo: string; plans: string[]; docs: string[] } {
	const plans = plansOfProject(dataDir, id);
	const { movedTo, docMoves } = deleteProject(dataDir, id, caller);
	// Traced once it happened, in the moved folder, so the event stays with the project (a restore brings it back).
	appendTraceEvent(movedTo, { trace: caller.trace, session: caller.session, actor: caller.actor, plan: null, action: 'project.delete', target: `project:${id}`, detail: `moved to projects/_deleted; plans taken out: ${plans.join(', ') || 'none'}` });
	updateRegistry(stateDir, (registry) => {
		if (!registry.projects[id]) return null;
		delete registry.projects[id];
		return registry;
	});
	for (const plan of plans) appendTraceEvent(extraPlanDir(dataDir, plan), { trace: caller.trace, session: caller.session, actor: caller.actor, plan, action: 'project.remove', target: `project:${id}`, detail: `project ${id} was deleted: plan ${plan} has no project now` });
	return { movedTo, plans, docs: traceDocMoves(dataDir, caller, docMoves) };
}

/** Plans a change to a project of this data folder: the refusals, else its steps (run with runSetupSteps). */
export function planProjectChange(dataDir: string, stateDir: string, change: ProjectChange, caller: ChangeCaller): SetupPlan {
	const id = change.project;
	const project = PROJECT_ID_RE.test(id) ? readProject(dataDir, id) : null;
	if (!project) return { refusals: [`refused: project "${id}" is not a project of this dashboard`], steps: [] };
	const label = `project ${id}`;
	if (change.action === 'rename') {
		const title = cleanTitle(change.title);
		if (!title) return { refusals: ['refused: the new title is empty'], steps: [] };
		return { refusals: [], steps: [{ label: `${label} title`, change: title === project.title ? null : { done: `renamed to ${title}`, would: `rename to ${title}` }, apply: () => void renameProject(dataDir, id, title, caller) }] };
	}
	if (change.action === 'remove') {
		const blockers = removeBlockers(dataDir, stateDir, id);
		if (blockers.length) return { refusals: blockers.map((blocker) => `refused: ${blocker}`), steps: [] };
		const plans = plansOfProject(dataDir, id);
		const taken = plans.length ? `take its plans out (not deleted): ${plans.join(', ')}` : 'it holds no plans';
		return {
			refusals: [],
			steps: [{ label, change: { done: `moved to projects/_deleted/; ${taken.replace(/^take/, 'took')}`, would: `move to projects/_deleted/ (projects.ts restore brings it back); ${taken}` }, apply: () => void removeProject(dataDir, stateDir, id, caller) }],
		};
	}
	const repos = project.repos ?? [];
	const leaving = repos.find((repo) => repo.name === change.repo);
	if (!leaving) return { refusals: [`refused: "${change.repo}" is not a repo of project ${id}${repos.length ? ` (repos: ${repos.map((repo) => repo.name).join(', ')})` : ''}`], steps: [] };
	if (leaving.home) return { refusals: [`refused: ${leaving.name} is the home of project ${id}, which holds its data folder: remove the project instead`], steps: [] };
	const kept = repos.filter((repo) => repo !== leaving);
	const { [leaving.name]: _dropped, ...otherContext } = project.context ?? {};
	const context = checkContext(otherContext, kept) ?? {};
	const steps: Step[] = [
		{ label: `${label} repos`, change: { done: `set ${kept.map((repo) => repo.name).join(', ')}`, would: `set ${kept.map((repo) => repo.name).join(', ')}` }, apply: () => {
				if (setProjectRepos(dataDir, id, kept, context, caller)) appendTraceEvent(projectDir(dataDir, id), { trace: caller.trace, session: caller.session, actor: caller.actor, plan: null, action: 'project.repos', target: `project:${id}`, detail: `detached ${leaving.name}; repos: ${kept.map((repo) => repo.name).join(', ')}` });
			},
		},
		{ label: leaving.name, change: null, line: `${leaving.name}: its ${SETTINGS_FILE} still points at this project's data folder; remove that block by hand, or attach it again later`, apply: () => {} },
	];
	return { refusals: [], steps };
}
