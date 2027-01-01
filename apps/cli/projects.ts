#!/usr/bin/env bun
// Projects: a group of related root plans with one main session. This CLI is the one writer of a plan's `project` field (plan-meta.json).
//   bun $AGENT_PLANNER_HOME/apps/cli/projects.ts list | show <id>
//   bun $AGENT_PLANNER_HOME/apps/cli/projects.ts create <id> "<title>" --trace new
//   bun $AGENT_PLANNER_HOME/apps/cli/projects.ts add <project> <plan>... --trace new        (root plans only; a plan in another project needs move)
//   bun $AGENT_PLANNER_HOME/apps/cli/projects.ts move <plan> <project> --trace new
//   bun $AGENT_PLANNER_HOME/apps/cli/projects.ts move <project id> --to <data folder>                (a dry run: what would move and what refuses it; writes nothing)
//   bun $AGENT_PLANNER_HOME/apps/cli/projects.ts move <project id> --to <data folder> --copy --trace new      (copies the project and its plans, then verifies the
//                                                          file count and the sha256 of every file)
//   bun $AGENT_PLANNER_HOME/apps/cli/projects.ts move <project id> --to <data folder> --confirm --trace new   (verifies the copy again, then REMOVES the project and
//                                                          its plans from this data folder and leaves one trace line)
//   bun $AGENT_PLANNER_HOME/apps/cli/projects.ts remove <project> <plan>... --trace new     (the plans then have no project)
//   bun $AGENT_PLANNER_HOME/apps/cli/projects.ts status <id> active|done --trace new
//   bun $AGENT_PLANNER_HOME/apps/cli/projects.ts improvements <id> --trace new   (marks the one project of this data folder that takes improvement proposals from any
//                                                          session, improve.ts propose; unsets any other)
//   bun $AGENT_PLANNER_HOME/apps/cli/projects.ts delete <id> --yes --trace new   (MOVES projects/<id>/ to projects/_deleted/<id>-<timestamp>/ and takes its
//                                                          plans out, deleting none; refused while its main session is alive, items are in pickup
//                                                          or comments are open)
//   bun $AGENT_PLANNER_HOME/apps/cli/projects.ts deleted | restore <folder name from `deleted`> --trace new   (restore puts its plans back)
//   bun $AGENT_PLANNER_HOME/apps/cli/projects.ts adopt <umbrella plan> [--id <project id>] [--dry-run] --trace new   (turns an umbrella plan and its
//                                                          sub plans into a project: packages/core/src/storage/project-adopt.ts; --dry-run writes nothing)
// Where a project lives, its id space and what each change records: specs/core/projects.md, "Where a project lives" and "Membership".

import { readdirSync } from 'node:fs';
import path from 'node:path';
import { cliCommand } from '@agent-planner/core/domain/commands.ts';
import { appendTraceEvent } from '@agent-planner/core/domain/trace.ts';
import { errorMessage } from '@agent-planner/core/storage/fs-safe.ts';
import { projectDir } from '@agent-planner/core/storage/locations.ts';
import { extraPlanDir, listPlanIds, readPlanMeta } from '@agent-planner/core/storage/plans.ts';
import { PROJECT_ID_RE, PROJECT_STATUSES, addPlans, createProject, isProjectStatus, listDeletedProjects, listProjectIds, movePlan, plansOfProject, projectOf, readProject, removePlans, restoreProject, setImprovementsProject, setProjectStatus } from '@agent-planner/core/storage/projects.ts';
import { confirmMove, copyMove, describeMove, inspectMove, sizeLabel } from '@agent-planner/core/integrations/project-transfer.ts';
import { adoptionSteps, applyAdoption, planAdoption } from '@agent-planner/core/storage/project-adopt.ts';
import { legacyChatHostRefusal } from '@agent-planner/core/integrations/daemon.ts';
import { readRegistry } from '@agent-planner/core/storage/sessions.ts';
import { removeBlockers, removeProject, renameProject, traceDocMoves } from '@agent-planner/core/integrations/project-manage.ts';
import { handlerLabel, sessionLabel } from './src/session-label.ts';
import { plansOwnedBy, progressOf } from '@agent-planner/core/storage/subplans.ts';
import { requireCaller, startCli } from './src/cli-caller.ts';
import type { TraceEventInput } from '@agent-planner/core/types/trace.ts';
import type { DocMovePlan } from '@agent-planner/core/types/projects.ts';

const { base, hookDir, command, caller, args } = startCli();
const USAGE = `usage: projects.ts list | show <id> | create <id> "<title>" | title <id> "<title>" | add <project> <plan>... | move <plan> <project> | move <id> --to <data folder> [--copy|--confirm] | remove <project> <plan>... | status <id> ${PROJECT_STATUSES.join('|')} | improvements <id> | delete <id> --yes | deleted | restore <name> | adopt <umbrella plan> [--id <project id>] [--dry-run]   (changes need --trace <id|new>; session: $CLAUDE_CODE_SESSION_ID or --session <id>)`;

function usage(line: string): never {
	console.error(`usage: ${line}`);
	process.exit(2);
}

/** A project id from the command line that names a project that exists, or exit 2 with the reason. */
function knownProject(id: string | undefined, line: string): string {
	if (!id || !PROJECT_ID_RE.test(id)) usage(line);
	if (!readProject(base, id)) {
		console.error(`unknown project "${id}" (projects.ts list shows them)`);
		process.exit(2);
	}
	return id;
}

type ProjectEvent = Omit<TraceEventInput, 'actor' | 'session' | 'trace'>;

/** One project.* event, in the project's trace.jsonl and in each of `alsoIn` (a plan's or another project's folder). */
function trace(ids: { session: string; trace: string }, dir: string, event: ProjectEvent, alsoIn: readonly string[] = []): void {
	for (const target of [dir, ...alsoIn]) appendTraceEvent(target, { ...event, trace: ids.trace, session: ids.session, actor: 'agent' });
}


/** Prints and traces every doc a membership change moved (project.docs-move, in the plan's trace and in each project's involved). */
function reportDocMoves(ids: { session: string; trace: string }, moved: readonly DocMovePlan[]): void {
	for (const detail of traceDocMoves(base, { ...ids, actor: 'agent' }, moved)) console.log(`  moved doc ${detail}`);
}

const itemCount = (dir: string, folder: string): number => {
	try {
		return readdirSync(path.join(dir, folder)).filter((name) => name.endsWith('.md')).length;
	} catch {
		return 0;
	}
};

const waiting = (dir: string): string => `${itemCount(dir, 'pending')} pending, ${itemCount(dir, 'pickup')} in pickup`;

function planLine(planId: string, indent: string): string {
	const meta = readPlanMeta(extraPlanDir(base, planId));
	const progress = progressOf(base, planId);
	const sub = meta.parent ? `  [sub plan of ${meta.parent}:${meta.parentTask}]` : '';
	const main = meta.parent ? `main session: that of ${meta.parent}` : handlerLabel(base, hookDir, planId, readRegistry(hookDir));
	return `${indent}${planId}  ${meta.title || planId}${meta.status !== 'active' ? ` (${meta.status})` : ''}${sub}  ${progress.done}/${progress.total} done, ${progress.running} running  | ${waiting(extraPlanDir(base, planId))}  | ${main}`;
}

try {
	if (command === 'list') {
		const ids = listProjectIds(base);
		if (ids.length === 0) console.log('No projects yet: create one with  projects.ts create <id> "<title>" --trace new');
		for (const id of ids) {
			const project = readProject(base, id);
			const plans = plansOfProject(base, id);
			console.log(`${id}  ${project?.title ?? id}${project?.status === 'done' ? ' (done)' : ''}  | ${plans.length} plan${plans.length === 1 ? '' : 's'}${plans.length ? `: ${plans.join(', ')}` : ''}  | ${sessionLabel(readRegistry(hookDir).projects[id])}`);
		}
		const loose = listPlanIds(base).filter((plan) => !projectOf(base, plan));
		if (ids.length) console.log(`${loose.length} plan${loose.length === 1 ? '' : 's'} without a project${loose.length ? ` (plans.ts list)` : ''}`);
	} else if (command === 'show') {
		const id = knownProject(args[0], 'show <project id>');
		const project = readProject(base, id);
		const dir = projectDir(base, id);
		console.log(`project ${id}  ${project?.title ?? id}  (${project?.status ?? 'active'}, created ${project?.created.slice(0, 10) || '?'})  | ${waiting(dir)}  | ${sessionLabel(readRegistry(hookDir).projects[id])}`);
		if (project?.takesImprovements) console.log(`takes improvement proposals from any session (${cliCommand('improve')} propose)`);
		const plans = plansOfProject(base, id);
		if (plans.length === 0) console.log(`no plans yet: add one with  projects.ts add ${id} <plan> --trace new`);
		for (const plan of plans) {
			console.log(planLine(plan, '  '));
			for (const sub of plansOwnedBy(base, plan).slice(1)) console.log(planLine(sub, '    '));
		}
	} else if (command === 'create') {
		const [id, title] = args;
		if (!id || !title) usage('create <id> "<title>" --trace new');
		const ids = requireCaller(caller);
		const dir = createProject(base, { id, title, ...ids });
		trace(ids, dir, { plan: null, action: 'project.create', target: `project:${id}`, detail: title });
		console.log(`created project ${id}  (trace ${ids.trace}) in ${path.resolve(dir)}`);
		console.log(`next: put plans in it with  ${cliCommand('projects')} add ${id} <plan>... --trace ${ids.trace}`);
	} else if (command === 'add') {
		const [projectArg, ...plans] = args;
		const line = 'add <project> <plan>... --trace <id|new>';
		if (plans.length === 0) usage(line);
		const id = knownProject(projectArg, line);
		const ids = requireCaller(caller);
		const { added, already, docMoves } = addPlans(base, id, plans, ids);
		for (const plan of added) trace(ids, projectDir(base, id), { plan, action: 'project.add', target: `project:${id}`, detail: `plan ${plan} joined project ${id}` }, [extraPlanDir(base, plan)]);
		console.log(`project ${id}: ${added.length ? `added ${added.join(', ')}` : 'nothing added'}${already.length ? `; already in it: ${already.join(', ')}` : ''}  (trace ${ids.trace})`);
		reportDocMoves(ids, docMoves);
	} else if (command === 'move' && args.includes('--to')) {
		const toAt = args.indexOf('--to');
		const target = args[toAt + 1] ?? '';
		const [id] = args.filter((arg, index) => !arg.startsWith('--') && index !== toAt + 1);
		const line = 'move <project id> --to <data folder> [--copy | --confirm] --trace <id|new>   (no flag: a dry run)';
		if (!id || !target || target.startsWith('--') || (args.includes('--copy') && args.includes('--confirm'))) usage(line);
		const step = args.includes('--confirm') ? 'confirm' : args.includes('--copy') ? 'copy' : 'dry run';
		const request = { source: base, stateDir: hookDir, target, project: id };
		const plan = inspectMove(request, step === 'confirm' ? 'confirm' : 'plan');
		for (const text of describeMove(plan)) console.log(text);
		if (plan.refusals.length) {
			console.error(`cannot move project ${id} (${step}):\n${plan.refusals.map((reason) => `  - ${reason}`).join('\n')}`);
			process.exit(1);
		}
		const toArg = `--to ${JSON.stringify(path.resolve(target))}`;
		if (step === 'dry run') {
			console.log(`dry run: nothing was written. next: ${cliCommand('projects')} move ${id} ${toArg} --copy --trace new`);
		} else {
			const ids = requireCaller(caller);
			if (step === 'copy') {
				const done = copyMove(plan, ids);
				console.log(`copied and verified: ${done.files} files (${sizeLabel(done.bytes)}) match by sha256, ${done.lines} log lines appended; the source is untouched  (trace ${ids.trace})`);
				console.log(`next: ${cliCommand('projects')} move ${id} ${toArg} --confirm --trace ${ids.trace}   (verifies again, then removes the source)`);
			} else {
				const done = confirmMove(plan, ids);
				console.log(`verified again and removed from this data folder: ${done.files} files, ${done.lines} trace lines; one trace line stays in global/trace.jsonl${done.keptExtra ? `; ${done.keptExtra} file${done.keptExtra === 1 ? '' : 's'} added to the target after the copy ${done.keptExtra === 1 ? 'was' : 'were'} kept and accepted` : ''}  (trace ${ids.trace})`);
				console.log(`the target's server fills its own dashboard.db at its next load (a running server picks the folders up on its next poll)`);
			}
		}
	} else if (command === 'move') {
		const [plan, projectArg] = args;
		const line = 'move <plan> <project> --trace <id|new>';
		if (!plan) usage(line);
		const id = knownProject(projectArg, line);
		const ids = requireCaller(caller);
		const { from, docMoves } = movePlan(base, plan, id, ids);
		trace(ids, projectDir(base, id), { plan, action: 'project.move', target: `project:${id}`, detail: `plan ${plan} moved from project ${from} to ${id}` }, [projectDir(base, from), extraPlanDir(base, plan)]);
		console.log(`plan ${plan} moved from project ${from} to ${id}  (trace ${ids.trace})`);
		reportDocMoves(ids, [docMoves]);
	} else if (command === 'remove') {
		const [id, ...plans] = args;
		if (!id || !PROJECT_ID_RE.test(id) || plans.length === 0) usage('remove <project> <plan>... --trace <id|new>');
		const ids = requireCaller(caller);
		const { removed, docMoves } = removePlans(base, id, plans, ids);
		// A field that named a project that no longer exists is cleared too (the drift fix): that one is traced in the plan alone.
		const projectFolder = readProject(base, id) ? [projectDir(base, id)] : [];
		for (const plan of removed) {
			const [first, ...rest] = [...projectFolder, extraPlanDir(base, plan)];
			if (first) trace(ids, first, { plan, action: 'project.remove', target: `project:${id}`, detail: `plan ${plan} left project ${id}` }, rest);
		}
		console.log(`project ${id}: removed ${removed.join(', ')}; ${removed.length === 1 ? 'it has' : 'they have'} no project now  (trace ${ids.trace})`);
		reportDocMoves(ids, docMoves);
	} else if (command === 'status') {
		const [projectArg, status] = args;
		const line = `status <project id> ${PROJECT_STATUSES.join('|')} --trace <id|new>`;
		if (!isProjectStatus(status)) usage(line);
		const id = knownProject(projectArg, line);
		const ids = requireCaller(caller);
		const was = setProjectStatus(base, id, status, ids);
		trace(ids, projectDir(base, id), { plan: null, action: 'project.status', target: `project:${id}`, detail: `${was} -> ${status}` });
		console.log(`project ${id} is now ${status}  (trace ${ids.trace})`);
	} else if (command === 'improvements') {
		const line = 'improvements <project id> --trace <id|new>   (this project takes improvement proposals from any session; any other stops taking them)';
		const id = knownProject(args[0], line);
		const ids = requireCaller(caller);
		const unset = setImprovementsProject(base, id, ids);
		trace(ids, projectDir(base, id), { plan: null, action: 'project.improvements', target: `project:${id}`, detail: `takes improvement proposals${unset.length ? `; no longer: ${unset.join(', ')}` : ''}` }, unset.map((other) => projectDir(base, other)));
		console.log(`project ${id} takes improvement proposals now${unset.length ? ` (${unset.join(', ')} no longer does)` : ''}  (trace ${ids.trace})`);
	} else if (command === 'title') {
		const [projectArg, title] = args;
		const line = 'title <project id> "<new title>" --trace <id|new>   (renames the project; its id stays)';
		if (!title || title.startsWith('--')) usage(line);
		const id = knownProject(projectArg, line);
		const ids = requireCaller(caller);
		renameProject(base, id, title, { ...ids, actor: 'agent' });
		const now = readProject(base, id)?.title ?? title;
		console.log(`project ${id} is now titled "${now}"  (trace ${ids.trace})`);
	} else if (command === 'delete') {
		const line = 'delete <project id> --yes --trace <id|new>   (moves the project to projects/_deleted/ and takes its plans out; projects.ts restore brings it back)';
		if (!args.includes('--yes')) usage(line);
		const id = knownProject(args.find((arg) => arg !== '--yes'), line);
		// What blocks it is all said before anything is written: the project's own (its main session, its items and comments), and its plans' docs
		// that could not move back (a doc with an open comment in its plan's comments file).
		const blockers = removeBlockers(base, hookDir, id);
		if (blockers.length) {
			console.error(`cannot delete project ${id}:\n${blockers.map((blocker) => `  - ${blocker}`).join('\n')}`);
			process.exit(1);
		}
		const ids = requireCaller(caller);
		const { movedTo, plans, docs } = removeProject(base, hookDir, id, { ...ids, actor: 'agent' });
		console.log(`moved project ${id} to ${path.relative(base, movedTo)}; ${plans.length ? `plans taken out (not deleted): ${plans.join(', ')}` : 'it held no plans'}  (undo: projects.ts restore ${path.basename(movedTo)})`);
		for (const detail of docs) console.log(`  moved doc ${detail}`);
	} else if (command === 'deleted') {
		const rows = listDeletedProjects(base);
		if (rows.length === 0) console.log('No deleted projects.');
		for (const row of rows) console.log(`${row.name}   (project ${row.id}, deleted ${row.at.replace(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/, '$1-$2-$3 $4:$5:$6')})`);
	} else if (command === 'restore') {
		const [name] = args;
		if (!name) usage('restore <folder name from `projects.ts deleted`> --trace <id|new>');
		const ids = requireCaller(caller);
		const restored = restoreProject(base, name, ids);
		trace(ids, projectDir(base, restored.id), { plan: null, action: 'project.restore', target: `project:${restored.id}`, detail: `plans put back: ${restored.plans.join(', ') || 'none'}` });
		for (const plan of restored.plans) appendTraceEvent(extraPlanDir(base, plan), { trace: ids.trace, session: ids.session, actor: 'agent', plan, action: 'project.add', target: `project:${restored.id}`, detail: `project ${restored.id} was restored: plan ${plan} is in it again` });
		console.log(`restored project ${restored.id}${restored.plans.length ? `; plans back in it: ${restored.plans.join(', ')}` : ''}  (trace ${ids.trace})`);
		reportDocMoves(ids, restored.docMoves);
		for (const { plan, reason } of restored.skipped) console.log(`  not put back: ${plan} (${reason})`);
	} else if (command === 'adopt') {
		const idAt = args.indexOf('--id');
		const requested = idAt === -1 ? '' : (args[idAt + 1] ?? '');
		const [umbrella] = args.filter((arg, index) => !arg.startsWith('--') && (idAt === -1 || index !== idAt + 1));
		if (!umbrella || (idAt !== -1 && (!requested || requested.startsWith('--')))) usage('adopt <umbrella plan> [--id <project id>] [--dry-run] --trace <id|new>');
		// A chat host from before projects would drop the new project's main session with its next registry write (adopt moves the registration).
		const planned = planAdoption(base, hookDir, umbrella, requested, await legacyChatHostRefusal(hookDir));
		if (!planned.ok) {
			console.error(`cannot adopt ${umbrella}:\n${planned.error.split('\n').map((line) => `  - ${line}`).join('\n')}`);
			process.exit(1);
		}
		const steps = adoptionSteps(planned);
		if (args.includes('--dry-run')) {
			console.log(`adopt ${umbrella} -> project ${planned.id} "${planned.title}"  (dry run: nothing written)\n${steps.join('\n')}`);
		} else {
			const ids = requireCaller(caller);
			console.log(`adopt ${umbrella} -> project ${planned.id} "${planned.title}"\n${steps.join('\n')}`);
			const { movedTo, added } = applyAdoption(base, hookDir, planned, ids);
			const folder = projectDir(base, planned.id);
			const subFolders = planned.subplans.map((sub) => extraPlanDir(base, sub.id));
			trace(ids, folder, { plan: null, action: 'project.create', target: `project:${planned.id}`, detail: planned.title });
			for (const sub of planned.subplans) appendTraceEvent(extraPlanDir(base, sub.id), { trace: ids.trace, session: ids.session, actor: 'agent', plan: sub.id, action: 'plan.unlink', target: `plan:${sub.id}`, detail: `no longer a sub plan of ${sub.parent}:${sub.parentTask} (adopted into project ${planned.id})` });
			trace(ids, folder, { plan: null, action: 'project.adopt', target: `project:${planned.id}`, detail: `from umbrella plan ${umbrella} (moved to ${path.relative(base, movedTo)}); plans: ${added.added.join(', ') || 'none'}` }, subFolders);
			for (const plan of added.added) trace(ids, folder, { plan, action: 'project.add', target: `project:${planned.id}`, detail: `plan ${plan} joined project ${planned.id} (adopted from ${umbrella})` }, [extraPlanDir(base, plan)]);
			reportDocMoves(ids, [planned.docs, ...added.docMoves]);
			console.log(`adopted ${umbrella} as project ${planned.id}  (trace ${ids.trace}; the umbrella plan can come back with: plans.ts restore ${path.basename(movedTo)})`);
		}
	} else {
		console.error(USAGE);
		process.exit(2);
	}
} catch (err) {
	console.error(errorMessage(err));
	process.exit(1);
}
