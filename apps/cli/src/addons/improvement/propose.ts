// `improve.ts propose`: the checks and the writes of one proposal, under one lock on the target project. The pure rules (headings, the same
// cause, the per-repo cap, the ids) are in packages/core/src/domain/improvement-propose.ts; this file reads and writes the project.

import { rmSync } from 'node:fs';
import path from 'node:path';
import { cliCommand } from '@agent-planner/core/domain/commands.ts';
import { IMPROVEMENT_PHASE, MAX_WAITING_PER_REPO, holdingLines, improvementRows, nextTaskIds, sameCause, ticketBody, ticketTitle, waitingTicketsOfRepo } from '@agent-planner/core/domain/improvement-propose.ts';
import { errorMessage } from '@agent-planner/core/storage/fs-safe.ts';
import { projectScope } from '@agent-planner/core/storage/locations.ts';
import type { ImprovementTask } from '@agent-planner/core/types/plans.ts';
import { type PlanOp, applyOps, jsonCopy, mirrorState, validatePlan } from '../../plan-edit.ts';
import { type ProjectTarget, openStore, readTasks, recordHistory, recordTrace, withProjectLock, writeTasks } from './store.ts';

export interface ProposalInput {
	target: ProjectTarget;
	caller: { session: string; trace: string };
	/** The proposer's repo (its project root). */
	repo: string;
	/** The ticket file's text, already checked (checkTicketText). */
	ticketText: string;
	cause: string;
	source: string;
	rule: string | undefined;
	taskTitles: readonly string[];
	newEvidence: string | undefined;
	/** Where the listing and the notes go (the command prints them). */
	print: (line: string) => void;
}

export type ProposalResult = { ok: true; ticket: string; taskIds: string[] } | { ok: false; reason: string };

const refuse = (reason: string): ProposalResult => ({ ok: false, reason });

export function propose(input: ProposalInput): ProposalResult {
	const { target, caller, repo, cause, source, rule, taskTitles, newEvidence, print } = input;
	return withProjectLock(target, () => {
		const read = readTasks(target);
		if (!read.ok) return refuse(read.reason);
		const { plan, state } = read;
		const store = openStore(target);
		const rows = improvementRows(plan.tasks, (id) => store.readItem(id));
		for (const line of holdingLines(rows)) print(line);

		const same = sameCause(cause, rows);
		if (same && !newEvidence) {
			return refuse(`this cause is already ${same.state === 'rejected' ? 'rejected' : 'open'} as ${same.task} (ticket ${same.ticket}): "${same.cause}". Do not propose it again; if something new has come up since, add --new-evidence "<what is new>" and the ticket will say so.`);
		}
		const waiting = waitingTicketsOfRepo(repo, rows);
		if (waiting.length >= MAX_WAITING_PER_REPO) return refuse(`${waiting.length} tickets from ${repo} are still waiting on the user (${waiting.join(', ')}): wait for the user to decide some before proposing more`);

		const taskIds = nextTaskIds(plan.tasks.map((task) => task.id), taskTitles.length);
		const body = ticketBody({ text: input.ticketText, taskIds, newEvidence, session: caller.session, repo, source });
		let ticket: string;
		try {
			ticket = store.addItem({ kind: 'ticket', title: ticketTitle(cause), body, trace: caller.trace, session: caller.session, improves: taskIds });
		} catch (error) {
			return refuse(errorMessage(error));
		}
		try {
			const now = new Date().toISOString();
			const ops = taskIds.map((id, index): PlanOp => ({ op: 'add', id, phase: IMPROVEMENT_PHASE, title: taskTitles[index] ?? id, owner: 'project main session', status: 'waiting-user' }));
			const edit = applyOps(plan, ops, now);
			const block = (): ImprovementTask => ({ ticket, cause, source, ...(rule ? { rule } : {}), proposedBy: { session: caller.session, trace: caller.trace, repo } });
			// applyOps takes no kind or block (an apply file must never write one), so they are put on the new tasks here, after it, and the plan is checked again.
			for (const task of edit.plan.tasks) {
				if (!taskIds.includes(task.id)) continue;
				task.kind = 'improvement';
				task.improvement = block();
			}
			const problems = validatePlan(edit.plan);
			if (problems.length) throw new Error(problems.join('\n'));
			const nextState = mirrorState(jsonCopy(state), edit.plan, edit);
			writeTasks(target, edit.plan, nextState);
			for (const record of edit.history) recordHistory(target, record, caller, now);
			recordHistory(target, { op: 'improvement.propose', ids: taskIds, ticket, cause, source, repo }, caller, now);
			recordTrace(target, caller, { action: 'item.add', target: `pending:${ticket}`, detail: `ticket for ${taskIds.join(', ')}: ${cause}` });
			recordTrace(target, caller, { action: 'improve.propose', target: projectScope(target.id), detail: `${taskIds.join(', ')} from ${source} (ticket ${ticket}): ${cause}` });
			return { ok: true, ticket, taskIds };
		} catch (error) {
			// The ticket was written first (its id is in the tasks): without the tasks it must not stay.
			rmSync(path.join(store.pendingDir, `${ticket}.md`), { force: true });
			return refuse(errorMessage(error));
		}
	});
}

/** The lines `propose` prints after it wrote, ending with how the user decides. */
export function proposedLines(result: { ticket: string; taskIds: readonly string[] }, target: ProjectTarget, trace: string): string[] {
	return [
		`proposed ${result.taskIds.join(', ')} on project ${target.id} (${target.base}); ticket ${result.ticket}  (trace ${trace})`,
		`nothing starts until the user approves the ticket in the dashboard (Approve or Reject), or tells the project's main session in chat; ${cliCommand('improve')} list shows where it stands`,
	];
}
