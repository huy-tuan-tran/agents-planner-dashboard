// `improve.ts approve|reject`: the project's main session records the user's decision on a ticket. The ticket item is the source of truth
// (packages/core/src/domain/improvement-state.ts); this file only makes the tasks agree with it, and archives a ticket that is still waiting
// only on a message of the user's the dashboard recorded, cited by its id (packages/core/src/storage/user-messages.ts, the gate in domain/user-words.ts).

import { CHAT_APPROVED_OUTCOME, CHAT_REJECTED_OUTCOME, improvementState } from '@agent-planner/core/domain/improvement-state.ts';
import { recordedWordsProblem, userWordsAllow } from '@agent-planner/core/domain/user-words.ts';
import type { ImprovementDecision, ManifestTask } from '@agent-planner/core/types/plans.ts';
import { cliCommand } from '@agent-planner/core/domain/commands.ts';
import { handedOverLine } from '@agent-planner/core/domain/autopilot-wait.ts';
import { projectScope } from '@agent-planner/core/storage/locations.ts';
import { type ProjectTarget, openStore, readTasks, recordHistory, recordTrace, withProjectLock, writeTasks } from './store.ts';
import { syncStateTask } from '../../plan-store.ts';
import type { AutopilotGateResult } from '../installed.ts';

export type Verb = 'approve' | 'reject';

export interface DecisionInput {
	verb: Verb;
	target: ProjectTarget;
	/** A task id or a ticket id. */
	ref: string;
	caller: { session: string; trace: string };
	/** The ids of the user's recorded messages (`--user-msg`): the decision is then made in chat and checked against the ledger. */
	userMsg: readonly string[] | undefined;
	/** The dashboard's `.runtime/` folder, where the ledger is. */
	runtime: string;
	/**
	 * While the user's autopilot switch is on for the project: decides a ticket still waiting and, for a take, archives it as approved by autopilot
	 * (apps/cli/src/addons/autopilot/gate.ts, runAutopilotTicketGate). Called under the project's lock, only for approve without --user-msg.
	 */
	autopilot?: (ticket: { id: string; title: string; body: string; tasks: readonly string[] }) => AutopilotGateResult;
}

export type DecisionResult = { ok: true; lines: string[] } | { ok: false; reason: string };

const refuse = (reason: string): DecisionResult => ({ ok: false, reason });
const DECIDE_BY_CLICK = 'ask the user to click Approve or Reject on the ticket in the dashboard, or to tell you in chat and then pass the id of their message with --user-msg <id>';

export function decide(input: DecisionInput): DecisionResult {
	const { verb, target, ref, caller, userMsg } = input;
	return withProjectLock(target, () => {
		const read = readTasks(target);
		if (!read.ok) return refuse(read.reason);
		const { plan, state } = read;
		const named = plan.tasks.find((task) => task.id === ref && task.kind === 'improvement');
		const ticketId = named?.improvement?.ticket ?? ref;
		const tasks = plan.tasks.filter((task) => task.kind === 'improvement' && task.improvement?.ticket === ticketId);
		if (tasks.length === 0) return refuse(`no improvement task or ticket "${ref}" on project ${target.id} (${cliCommand('improve')} list shows them)`);
		const store = openStore(target);
		const ticket = store.readItem(ticketId);
		if (!ticket || ticket.kind !== 'ticket') return refuse(`the ticket ${ticketId} of ${tasks.map((task) => task.id).join(', ')} is not in project ${target.id}'s review items`);
		const ids = tasks.map((task) => task.id);
		const stateNow = improvementState(ticket);
		const now = new Date().toISOString();

		let decision: ImprovementDecision;
		let why: string;
		if (userMsg !== undefined) {
			if (stateNow !== 'waiting') return refuse(`ticket ${ticketId} is not waiting for the user (${describe(stateNow, ticket.outcome)}): nothing is left to decide in chat; to record a decision the user already made by click, run ${verb} without --user-msg`);
			let words = '';
			let problem = '';
			for (const msgId of userMsg) {
				const allowed = userWordsAllow({
					runtime: input.runtime,
					scope: target.id,
					action: verb,
					cardId: ticketId,
					msgId,
					after: ticket.created,
					accept: (message) => recordedWordsProblem(message, undefined, ticket.created, { mustName: [ticketId, ...ids] }),
				});
				if (allowed.ok) {
					words = allowed.message.text;
					break;
				}
				problem = allowed.reason;
			}
			if (!words) return refuse(`${problem}\n${DECIDE_BY_CLICK}`);
			const archived = store.archiveTicketInChat(ticketId, { outcome: verb === 'approve' ? CHAT_APPROVED_OUTCOME : CHAT_REJECTED_OUTCOME, reason: words });
			if (!archived.ok) return refuse(`the ticket could not be archived: ${archived.error}`);
			decision = { verdict: verb === 'approve' ? 'approved' : 'rejected', by: 'chat', words: words.replace(/\s+/gu, ' ').trim(), at: now };
			why = `"${decision.words}"`;
		} else if (verb === 'approve' && stateNow === 'waiting' && input.autopilot) {
			// The tasks' own text is what the work follows, so it is read with the ticket.
			const taskText = tasks.map((task) => [task.id, task.title ?? '', ...(task.acceptance_gates ?? []), ...(task.owned_paths ?? [])].join('\n'));
			const gate = input.autopilot({ id: ticketId, title: ticket.title, body: [ticket.body, ...taskText].join('\n'), tasks: ids });
			if (gate.state === 'off') return refuse(`ticket ${ticketId} is still waiting for the user, so it is not approved by a click: ${DECIDE_BY_CLICK}`);
			if (gate.state === 'wait') {
				// The same record a question card gets: the rule and verdict on the ticket, so its page says it is a request for the user.
				store.recordWaited(ticketId, gate.reason, new Date(), { rule: gate.rule, verdict: gate.verdict, matched: gate.matched });
				return refuse(`autopilot is on for project ${gate.project}: ticket ${handedOverLine(ticketId, gate, cliCommand('pending', projectScope(target.id)))}. Carry on with other work.`);
			}
			decision = { verdict: 'approved', by: 'autopilot', at: now };
			why = 'approved by autopilot, while the user\'s switch is on; its eval before and after joins the next Complete session wrap-up\'s single eval, and Reopen on the ticket withdraws it';
		} else if (verb === 'approve') {
			if (stateNow !== 'approved') return refuse(`ticket ${ticketId} is ${describe(stateNow, ticket.outcome)}, so it is not approved by a click: ${DECIDE_BY_CLICK}`);
			const inChat = ticket.outcome === CHAT_APPROVED_OUTCOME;
			decision = { verdict: 'approved', by: inChat ? 'chat' : 'click', ...(inChat && ticket.reason ? { words: ticket.reason } : {}), at: now };
			why = inChat ? 'the user approved it in chat' : "the user's Approve click";
		} else {
			if (stateNow !== 'rejected') return refuse(`ticket ${ticketId} is ${describe(stateNow, ticket.outcome)}, not rejected by the user: ${DECIDE_BY_CLICK}`);
			const inChat = ticket.outcome === CHAT_REJECTED_OUTCOME;
			decision = { verdict: 'rejected', by: inChat ? 'chat' : 'click', ...(inChat && ticket.reason ? { words: ticket.reason } : {}), at: now };
			why = inChat ? 'the user rejected it in chat' : "the user's Reject click";
		}

		const lines: string[] = [];
		const changed: ManifestTask[] = [];
		for (const task of tasks) {
			if (!task.improvement) continue;
			const recorded = task.improvement.decision;
			// Running the same command twice is allowed and changes nothing the second time.
			if (recorded?.verdict === decision.verdict) {
				lines.push(`${task.id}: ${decision.verdict} already recorded (${recorded.by})`);
				continue;
			}
			task.improvement.decision = decision;
			if (decision.verdict === 'rejected' && task.status !== 'done') {
				const from = task.status;
				const outcome = `rejected by the user: ${decision.words ?? 'Reject click'}`;
				task.status = 'draft';
				task.outcome = outcome;
				task.evidence = outcome;
				recordHistory(target, { op: 'task.edit', id: task.id, fields: ['status', 'note'], from, to: 'draft', evidence: outcome }, caller, now);
			}
			task.updatedAt = now;
			syncStateTask(state, task);
			recordHistory(target, { op: 'improvement.decision', id: task.id, ticket: ticketId, verdict: decision.verdict, by: decision.by, ...(decision.words ? { words: decision.words } : {}) }, caller, now);
			recordTrace(target, caller, { action: `improve.${verb}`, target: `state:tasks:${task.id}`, detail: `${decision.verdict} (${decision.by}): ${why}` });
			changed.push(task);
			lines.push(`${task.id}: ${decision.verdict} (${why})${decision.verdict === 'rejected' ? '; it is back to draft' : '; it can start now'}`);
		}
		if (changed.length) writeTasks(target, plan, state);
		return { ok: true, lines };
	});
}

function describe(state: ReturnType<typeof improvementState>, outcome: string): string {
	return state === 'waiting' ? 'still waiting for the user' : `${state}${outcome ? `, outcome ${outcome}` : ''}`;
}
