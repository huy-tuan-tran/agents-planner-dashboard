#!/usr/bin/env bun
// Plans: list, create, change status, delete (a move) and restore. An agent session creates plans; the page never does.
//   bun $AGENT_PLANNER_HOME/apps/cli/plans.ts list   (each plan with its project, its sub plan link and its main session)
//   bun $AGENT_PLANNER_HOME/apps/cli/plans.ts list --all   (every repo on the machine's list of dashboards, read only, each line starting with [<repo name>])
//   (list) --dashboard <name>: read another dashboard on the machine's list instead (src/dashboard-flag.ts; refused on a command that changes something)
//   bun $AGENT_PLANNER_HOME/apps/cli/plans.ts create <id> "<title>" [--draft] [--plan-file .agents/plans/<name>.md] --trace new
//   bun $AGENT_PLANNER_HOME/apps/cli/plans.ts create <id> "<title>" --subplan-of <parent plan>:<task id> --trace new   (a sub plan: its own plan under one task of another)
//   bun $AGENT_PLANNER_HOME/apps/cli/plans.ts subplan <id> --of <parent plan>:<task id> | --unlink --trace new   (link or unlink a plan that exists)
//   bun $AGENT_PLANNER_HOME/apps/cli/plans.ts status <id> draft|active|done --trace new
//   bun $AGENT_PLANNER_HOME/apps/cli/plans.ts delete <id> --yes --trace new   (MOVES plans/<id>/ to plans/_deleted/<id>-<timestamp>/, erases nothing; refused while the
//                                                       plan's main session is alive or items are in pickup / comments are open)
//   bun $AGENT_PLANNER_HOME/apps/cli/plans.ts cap <id>   (the plan's cap and what is used)
//   bun $AGENT_PLANNER_HOME/apps/cli/plans.ts cap <id> [--eval-rounds N] [--verify-rounds M] [--item <answered question>] --trace <id|new>
//                                                       (--item alone: a Complete with no note gives the round count the card recommends;
//                                                       what the plan may run on its own, in rounds; only the session that handles the plan sets it;
//                                                       raising a cap already reached needs the user's answered question: specs/core/workflow.md, "9. Run a plan on its own with `/loop`")
//   bun $AGENT_PLANNER_HOME/apps/cli/plans.ts deleted | restore <folder name from `deleted`>
// A plan's folder and the data folder's layout: specs/core/overview.md, "Locations". Use the other CLIs with `--plan <id>`.

import './src/dashboard-flag.ts';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { cliCommand, hookCommand } from '@agent-planner/core/domain/commands.ts';
import { deleteBlockers, peersOfPlan, withoutDeletedPlan } from '@agent-planner/core/domain/plan-delete.ts';
import { peerCounts, unfinishedTasksOnDisk } from '@agent-planner/core/domain/peer-state.ts';
import { PLAN_ID_RE, PLAN_STATUSES, createPlan, isPlanStatus, deletePlan, extraPlanDir, listDeletedPlans, listPlanIds, planFootprint, readPlanMeta, restorePlan, setPlanStatus, updatePlanMeta } from '@agent-planner/core/storage/plans.ts';
import { checkLink, parseTaskRef, plansOwnedBy, rootPlanOf } from '@agent-planner/core/storage/subplans.ts';
import { projectOf } from '@agent-planner/core/storage/projects.ts';
import { projectRoot } from '@agent-planner/core/storage/locations.ts';
import { openPeers } from '@agent-planner/core/domain/peer-close.ts';
import { openPeersDoneLine, writeAutopilotSummaries, writeSessionSummary } from './src/addons/installed.ts';
import { requireCaller, startCli } from './src/cli-caller.ts';
import { appendTraceEvent } from '@agent-planner/core/domain/trace.ts';
import { readRegistry, resolveMainSession, updateRegistry, withoutPlanRegistration } from '@agent-planner/core/storage/sessions.ts';
import { handlerLabel } from './src/session-label.ts';
import { printEveryRepoPlans } from './src/every-repo.ts';
import { errorMessage } from '@agent-planner/core/storage/fs-safe.ts';
import { openCards, verifyRequested } from '@agent-planner/core/domain/verify-board.ts';
import { readVerifyChoice } from '@agent-planner/core/storage/verify-choice.ts';
import { loadPlan } from './src/plan-store.ts';
import { capAnswer, planVerifyRoundsUsed, recordCap, withCapLock } from './src/plan-cap-io.ts';
import { capQuestionMarker, capSummary, changeCap, type CapAnswer } from '@agent-planner/core/domain/plan-cap.ts';
import type { PlanManifest, PlanMeta, TaskRef } from '@agent-planner/core/types/plans.ts';

const { base, hookDir, command, caller, args } = startCli();

function fail(message: string): never {
	console.error(message);
	process.exit(1);
}

// A plan with a verify task still open, or one the user asked to verify and has no card yet, is not done. The user's own Mark plan done click
// on the page is not checked here.
function doneBlockers(id: string, dir: string): string[] {
	let plan: PlanManifest | null = null;
	try {
		plan = loadPlan(path.join(dir, 'plan.json'));
	} catch {
		return [];
	}
	if (!plan) return [];
	const planCommand = cliCommand('plan', id);
	const blockers = openCards(plan).map((card) =>
		card.verify.state === 'waiting-user'
			? `verify task ${card.id} is waiting on the user (question ${card.verify.question ?? '?'} in Pending review): carry out their answer when it reaches you, with ${planCommand} verify ${card.id} ... --item ${card.verify.question ?? '<question>'}`
			: `verify task ${card.id} is still open (${card.verify.state}): run it with ${planCommand} start ${card.id} --agent <name> in a fresh subagent`,
	);
	if (verifyRequested(plan, readVerifyChoice(dir)?.choice)) blockers.push(`the user asked to verify the result and the plan has no verify task: add one with ${planCommand} task add --id <id> --phase "<phase>" --title "<title>" --verify <task ids>`);
	return blockers;
}

try {
	if (command === 'list' && args.includes('--all')) {
		printEveryRepoPlans();
	} else if (command === 'list') {
		const registry = readRegistry(hookDir);
		const rows: [string, string, string][] = [];
		for (const id of listPlanIds(base)) {
			// No folder: an active plan with no title and no sub plan link.
			const meta: Pick<PlanMeta, 'title' | 'status'> & Partial<PlanMeta> = existsSync(extraPlanDir(base, id)) ? readPlanMeta(extraPlanDir(base, id)) : { title: '', status: 'active' };
			const tag = meta.parent ? `  [sub plan of ${meta.parent}:${meta.parentTask}${meta.closedBy ? `, closed by ${meta.closedBy.task}` : ''}]` : '';
			const project = projectOf(base, id);
			// A root plan's field that names no project is drift (plan.ts drift prints the fix); a sub plan's own field is ignored.
			const projectTag = project ? `  [project ${project}]` : meta.project && !meta.parent ? `  [names unknown project ${meta.project}: see plan.ts drift]` : '';
			rows.push([id, `${meta.title || id}${meta.status && meta.status !== 'active' ? ` (${meta.status})` : ''}${projectTag}${tag}`, meta.parent ? `main session: that of ${rootPlanOf(base, id)}` : handlerLabel(base, hookDir, id, registry)]);
		}
		if (rows.length === 0) console.log('No plans yet: create one with  plans.ts create <id> "<title>" --trace new');
		for (const [id, title, main] of rows) console.log(`${id}  ${title}  | ${main}`);
	} else if (command === 'create') {
		const [id, title] = args;
		if (!id || !title) {
			console.error('usage: create <id> "<title>" [--draft] [--plan-file <path>] [--subplan-of <parent plan>:<task id>] --trace new');
			process.exit(2);
		}
		const { session, trace } = requireCaller(caller);
		const fileAt = args.indexOf('--plan-file');
		const ofAt = args.indexOf('--subplan-of');
		let subplanOf: TaskRef | null = null;
		if (ofAt !== -1) {
			subplanOf = parseTaskRef(args[ofAt + 1]);
			if (!subplanOf) fail('--subplan-of takes <parent plan>:<task id>, for example tera:5-3');
			checkLink(base, id, subplanOf);
		}
		const dir = createPlan(base, { id, title, planFile: fileAt === -1 ? '' : args[fileAt + 1], status: args.includes('--draft') ? 'draft' : 'active', subplanOf });
		appendTraceEvent(dir, { trace, plan: id, actor: 'agent', session, action: 'plan.create', target: `plan:${id}`, detail: subplanOf ? `${title} (sub plan of ${subplanOf.plan}:${subplanOf.task})` : title });
		console.log(`created plan ${id}  (trace ${trace}) in ${path.resolve(dir)}`);
		if (subplanOf) console.log(`sub plan of ${subplanOf.plan}:${subplanOf.task}: no main session of its own, the root plan "${rootPlanOf(base, id)}" owns it. Work it with --plan ${id}; mark who works a task with plan.ts start <task> --agent <name> | --peer <session id> | --main`);
		else console.log(`next: its main session runs  ${hookCommand('remind')} --register-main --plan ${id}`);
	} else if (command === 'subplan') {
		const [id] = args;
		const ofAt = args.indexOf('--of');
		const unlink = args.includes('--unlink');
		const target = ofAt === -1 ? null : parseTaskRef(args[ofAt + 1]);
		if (!id || !PLAN_ID_RE.test(id) || unlink === Boolean(target) || (ofAt !== -1 && !target)) {
			console.error('usage: subplan <plan id> --of <parent plan>:<task id> | --unlink   --trace <id|new>');
			process.exit(2);
		}
		const dir = extraPlanDir(base, id);
		if (!existsSync(dir)) fail(`unknown plan "${id}"`);
		const { session, trace } = requireCaller(caller);
		// The check above lets exactly one of --of and --unlink through: no target is --unlink.
		if (!target) {
			const was = readPlanMeta(dir);
			if (!was.parent) fail(`plan "${id}" is not a sub plan`);
			updatePlanMeta(dir, { kind: undefined, parent: undefined, parentTask: undefined, closedBy: undefined });
			appendTraceEvent(dir, { trace, plan: id, actor: 'agent', session, action: 'plan.unlink', target: `plan:${id}`, detail: `no longer a sub plan of ${was.parent}:${was.parentTask}` });
			console.log(`plan ${id} is a plan of its own again (was a sub plan of ${was.parent}:${was.parentTask}); it needs its own main session: ${hookCommand('remind')} --register-main --plan ${id}`);
		} else {
			const registered = readRegistry(hookDir).plans[id];
			if (registered?.sessionId) fail(`plan "${id}" has a main session registered: stop it first (a sub plan uses the root plan's main session)`);
			checkLink(base, id, target);
			updatePlanMeta(dir, { kind: 'subplan', parent: target.plan, parentTask: target.task, closedBy: undefined });
			appendTraceEvent(dir, { trace, plan: id, actor: 'agent', session, action: 'plan.link', target: `plan:${id}`, detail: `sub plan of ${target.plan}:${target.task}` });
			console.log(`plan ${id} is now a sub plan of ${target.plan}:${target.task}  (trace ${trace}); its main session is that of "${rootPlanOf(base, id)}"`);
		}
	} else if (command === 'status') {
		const [id, status] = args;
		if (!id || !PLAN_ID_RE.test(id) || !isPlanStatus(status)) {
			console.error(`usage: status <plan id> ${PLAN_STATUSES.join('|')}`);
			process.exit(2);
		}
		const { session, trace } = requireCaller(caller);
		const dir = extraPlanDir(base, id);
		if (!existsSync(dir)) {
			console.error(`unknown plan "${id}"`);
			process.exit(2);
		}
		if (status === 'done') {
			const blockers = doneBlockers(id, dir);
			if (blockers.length) {
				console.error(`cannot mark plan ${id} done:\n${blockers.map((line) => `  - ${line}`).join('\n')}`);
				process.exit(1);
			}
		}
		// Takes autopilot made in this plan, from any switch-on, get their summary card before the plan is done; a failed write stops the command.
		if (status === 'done') {
			const project = projectOf(base, id);
			if (project) {
				try {
					for (const card of writeAutopilotSummaries({ dataDir: base, stateDir: hookDir, projectId: project, plans: [id], reason: 'plan done' })) console.log(`autopilot summary card ${card.item} lists ${card.takes} choice${card.takes === 1 ? '' : 's'} it made in plan ${id}`);
				} catch (err) {
					fail(`cannot mark plan ${id} done: the autopilot summary card could not be written (${errorMessage(err)}); fix that and run the command again`);
				}
			}
		}
		setPlanStatus(dir, status);
		// The session summary of the plan (decisions, what is done, how to resume): a courtesy to the user, so a failure is told and never undoes the status.
		if (status === 'done') {
			const project = projectOf(base, id);
			if (project) {
				try {
					const summary = writeSessionSummary({ dataDir: base, stateDir: hookDir, projectId: project, plans: [id], reason: 'done' });
					if (summary) console.log(`session summary ${summary.item} written to the inbox of ${summary.plan}`);
				} catch (err) {
					console.error(`session summary not written: ${errorMessage(err)}`);
				}
			}
		}
		// A done plan has no plan session: its registration ends, kept only while it still holds peers (specs/core/plans-and-sessions.md, "Plan status").
		if (status === 'done') updateRegistry(hookDir, (registry) => (registry.plans[id] ? withoutPlanRegistration(registry, id) : null));
		appendTraceEvent(dir, { trace, plan: id, actor: 'agent', session, action: 'plan.status', target: `plan:${id}`, detail: status });
		console.log(`plan ${id} is now ${status}  (trace ${trace})`);
		if (status === 'done') {
			// A done plan's peers are finished: each one still open is closed in this turn (specs/core/plans-and-sessions.md, "Plan status").
			const open = openPeers(peersOfPlan(readRegistry(hookDir), id), unfinishedTasksOnDisk(base), projectRoot());
			const stillOpen = openPeersDoneLine(id, open, base);
			if (stillOpen) console.log(stillOpen);
		}
	} else if (command === 'delete') {
		const [id] = args;
		if (!id || !PLAN_ID_RE.test(id) || !args.includes('--yes')) {
			console.error('usage: delete <plan id> --yes --trace <id|new>   (moves the plan to plans/_deleted/; plans.ts restore brings it back)');
			process.exit(2);
		}
		const dir = extraPlanDir(base, id);
		if (!existsSync(dir)) {
			console.error(`unknown plan "${id}"`);
			process.exit(2);
		}
		const registry = readRegistry(hookDir);
		const unfinished = unfinishedTasksOnDisk(base);
		const countingPeers = peersOfPlan(registry, id).filter((peer) => peerCounts(peer, unfinished));
		const blockers = deleteBlockers({ dir, mainSession: registry.plans[rootPlanOf(base, id)], subplans: plansOwnedBy(base, id).slice(1), countingPeers });
		if (blockers.length) {
			console.error(`cannot delete plan ${id}:\n${blockers.map((line) => `  - ${line}`).join('\n')}`);
			process.exit(1);
		}
		const { session, trace } = requireCaller(caller);
		const footprint = planFootprint(base, id);
		appendTraceEvent(dir, { trace, plan: id, actor: 'agent', session, action: 'plan.delete', target: `plan:${id}`, detail: `moved to plans/_deleted (${footprint.archived} archived items, ${footprint.comments} comments)` });
		const moved = deletePlan(base, id);
		// One registry write: the plan's entry, and its peers that no longer count (with the plan gone, none does) with their early links.
		updateRegistry(hookDir, (current) => withoutDeletedPlan(current, id, unfinished));
		console.log(`moved plan ${id} to ${path.relative(base, moved)}  (${footprint.archived} archived items, ${footprint.comments} comments; undo: plans.ts restore ${path.basename(moved)})`);
	} else if (command === 'cap') {
		const [id] = args;
		if (!id || !PLAN_ID_RE.test(id)) {
			console.error('usage: cap <plan id> [--eval-rounds N] [--verify-rounds M] [--item <answered question>] --trace <id|new>   (no flag: print the cap and what is used)');
			process.exit(2);
		}
		const dir = extraPlanDir(base, id);
		if (!existsSync(dir)) fail(`unknown plan "${id}"`);
		const value = (name: string): string | undefined => {
			const at = args.indexOf(name);
			return at === -1 ? undefined : (args[at + 1] ?? fail(`${name} needs a value`));
		};
		const count = (name: string): number | undefined => {
			const text = value(name);
			return text === undefined ? undefined : /^\d+$/.test(text) ? Number(text) : fail(`${name} takes a whole number, not "${text}"`);
		};
		const evalRounds = count('--eval-rounds');
		const verifyRounds = count('--verify-rounds');
		const item = value('--item');
		const verifyUsed = planVerifyRoundsUsed(dir);
		if (evalRounds === undefined && verifyRounds === undefined && item === undefined) {
			for (const line of capSummary(readPlanMeta(dir).cap, verifyUsed)) console.log(line);
			console.log(`set it with: ${cliCommand('plans')} cap ${id} --eval-rounds N --verify-rounds M --trace <id|new> (the session that handles the plan only)`);
		} else {
			const { session, trace } = requireCaller(caller);
			const handler = resolveMainSession(base, hookDir, id, {}, readRegistry(hookDir));
			if (handler?.entry.sessionId !== session) fail(`only the session that handles plan ${id} sets its cap: that is ${handlerLabel(base, hookDir, id, readRegistry(hookDir))} (this session is ${session.slice(0, 8)}...)`);
			// fail() exits the process, which would leave the lock behind: the lock holds only the read-decide-write, and the outcome is reported after it.
			const outcome = withCapLock(dir, (): { error: string } | { lines: string[] } => {
				const cap = readPlanMeta(dir).cap;
				let answer: CapAnswer | null = null;
				let rounds = { evalRounds, verifyRounds };
				if (item !== undefined) {
					const found = capAnswer(base, id, item);
					if (!found.ok) return { error: found.message };
					answer = found;
					// --item alone: a Complete with no note picks the card's recommended option, so the cap takes the round count it names.
					if (evalRounds === undefined && verifyRounds === undefined) {
						const recommended = found.words.trim() || !found.completed ? null : (found.recommended ?? null);
						if (recommended === null || (found.task !== capQuestionMarker('eval') && found.task !== capQuestionMarker('verify'))) return { error: `question ${item} gives no round count by itself (the user's own words, a Move to pickup without Complete, or a card that names none): name it with --eval-rounds N or --verify-rounds M, as their answer says${recommended === null && !found.words.trim() && found.completed && found.recommendedProblem ? `\n  ${found.recommendedProblem}` : ''}` };
						rounds = found.task === capQuestionMarker('eval') ? { evalRounds: recommended, verifyRounds } : { evalRounds, verifyRounds: recommended };
					}
				}
				const change = changeCap(cap, verifyUsed, { ...(rounds.evalRounds === undefined ? {} : { evalRounds: rounds.evalRounds }), ...(rounds.verifyRounds === undefined ? {} : { verifyRounds: rounds.verifyRounds }), answer });
				if (!change.ok) return { error: `cannot change the cap of plan ${id}: ${change.message}` };
				const detail = change.lines.join('; ') || 'no change';
				recordCap(base, id, change.cap, { session, trace }, { action: 'plan.cap', detail });
				return { lines: [`plan ${id} cap: ${detail}  (trace ${trace})`, ...capSummary(change.cap, verifyUsed)] };
			});
			if ('error' in outcome) fail(outcome.error);
			for (const line of outcome.lines) console.log(line);
		}
	} else if (command === 'deleted') {
		const rows = listDeletedPlans(base);
		if (rows.length === 0) console.log('No deleted plans.');
		for (const row of rows) console.log(`${row.name}   (plan ${row.id}, deleted ${row.at.replace(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/, '$1-$2-$3 $4:$5:$6')})`);
	} else if (command === 'restore') {
		const id = restorePlan(base, args[0] ?? '');
		console.log(`restored plan ${id}: it is listed again (the dashboard picks it up within a few seconds)`);
	} else {
		console.error('usage: plans.ts list | create <id> "<title>" [--draft] [--plan-file <path>] [--subplan-of <plan>:<task>] | subplan <id> --of <plan>:<task> | --unlink | status <id> draft|active|done | cap <id> [--eval-rounds N] [--verify-rounds M] [--item <q>] | delete <id> --yes | deleted | restore <name>');
		process.exit(2);
	}
} catch (err) {
	console.error(errorMessage(err));
	process.exit(1);
}
