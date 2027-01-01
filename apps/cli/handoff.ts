// The session side of a handoff card (specs/core/data-and-inbox.md, "Handoff cards"): the dashboard files the card, these commands move it.
//   bun $AGENT_PLANNER_HOME/apps/cli/handoff.ts write <card> --body-file <path>      (the session being handed over: its text; the dashboard adds
//                                                            the facts under it. Running it again with the same text changes nothing; another
//                                                            text replaces it until the old conversation is ended)
//   bun $AGENT_PLANNER_HOME/apps/cli/handoff.ts fail <card> --step <requested|writing|written> --why "<one line>"   (the session being handed over
//                                                            could not finish: the card says so and stays in Pending review)
//   bun $AGENT_PLANNER_HOME/apps/cli/handoff.ts take <card> --note "<what you took over, what you restart, what you do next>"   (the fresh session:
//                                                            the project's registered main session, never the replaced one)
//   bun $AGENT_PLANNER_HOME/apps/cli/handoff.ts done <card>                          (the same session, once everything is picked up: the card is
//                                                            archived; it refuses, naming what is left, while a handed-over task is still pending)
//   bun $AGENT_PLANNER_HOME/apps/cli/handoff.ts show <card>                          (read only)
// `--project <id>` names the card's project when two dashboards' projects could hold the same id. write, fail, take and done need a session id
// ($CLAUDE_CODE_SESSION_ID or --session) and inherit the card's trace. Exit codes: 0 done, 1 refused, 2 bad usage.

import { readFileSync } from 'node:fs';
import { flagValue } from '@agent-planner/core/domain/cli-args.ts';
import { handoffCallerRefusal, handoffStateText, isHandoffLiveStep, type HandoffCommand } from '@agent-planner/core/domain/handoff.ts';
import { advanceHandoffCard, findHandoffCards, finishHandoff, readHandoffCard, takeHandoff, writeHandoff, type HandoffCard, type HandoffResult } from '@agent-planner/core/integrations/handoff-write.ts';
import { errorMessage } from '@agent-planner/core/storage/fs-safe.ts';
import { projectExists } from '@agent-planner/core/storage/membership.ts';
import { PLAN_ID_RE } from '@agent-planner/core/storage/plans.ts';
import { readRegistry } from '@agent-planner/core/storage/sessions.ts';
import { requireCaller, startCli } from './src/cli-caller.ts';

const USAGE = 'usage: handoff.ts write <card> --body-file <path> | fail <card> --step <requested|writing|written> --why "<one line>" | take <card> --note "<text>" | done <card> | show <card>   [--project <id>]';
const FAIL_STEPS = ['requested', 'writing', 'written'];

const { base, hookDir, command, caller, args } = startCli();

function exit(message: string, code: 1 | 2): never {
	console.error(message);
	process.exit(code);
}

function findCard(id: string): HandoffCard {
	const project = flagValue(args, '--project');
	if (project !== undefined && !(PLAN_ID_RE.test(project) && projectExists(base, project))) exit(`--project: no project "${project}" (projects.ts list)`, 2);
	const found = project === undefined ? findHandoffCards(base, id) : [readHandoffCard({ base, project, id })].flatMap((card) => card ?? []);
	const [card] = found;
	if (!card) exit(`no handoff card "${id}": take the id from the dashboard's message (pending.ts list --project <id> shows the live cards)`, 1);
	if (found.length > 1) exit(`${id} is in more than one project (${found.map((entry) => entry.project).join(', ')}): pass --project <id>`, 2);
	return card;
}

function show(card: HandoffCard): void {
	const { handoff } = card;
	const lines = [
		`${card.id}  ${card.title}  [${card.status}]`,
		`session: ${handoff.kind}, project ${card.project}, trace ${card.trace}`,
		`step: ${handoffStateText(handoff.state)}${handoff.state.step === 'failed' ? ` (${handoff.state.why})` : ''} since ${handoff.stepAt}`,
		`old session: ${handoff.oldSession}`,
		`new session: ${handoff.newSession || 'none yet'}`,
		...(handoff.textSource === 'facts' ? ['text: the old session wrote nothing; the card holds the facts and the last note only'] : []),
		...(handoff.tasks.length ? [`handed over: ${handoff.tasks.join(', ')}`] : []),
		...(handoff.note ? [`note of the new session: ${handoff.note}`] : []),
		'',
		card.body,
	];
	console.log(lines.join('\n'));
}

/** The caller's ids, once the card's rules allow this session to run `name` (the main session is read from the registry). */
function allowed(name: HandoffCommand, card: HandoffCard): { session: string; trace: string } {
	const ids = requireCaller(caller, card.trace || undefined, card.id);
	const mainSession = readRegistry(hookDir).projects[card.project]?.sessionId ?? '';
	const refusal = handoffCallerRefusal(name, card.handoff, { session: ids.session, mainSession, project: card.project });
	if (refusal) exit(refusal, 1);
	return ids;
}

const FIX: Record<HandoffCommand, string> = {
	write: 'handoff.ts show <card> says where it is; if it failed, tell the user, and write again only after the handoff is run again',
	fail: 'handoff.ts show <card> says where it is; if the text is on the card and the swap is under way, stop there',
	take: 'wait for the dashboard\'s first message to the fresh session, then run take; handoff.ts show <card> says where it is',
	done: 'confirm with handoff.ts take first, then restart or park each task named above and run done again',
};

function report(name: HandoffCommand, result: HandoffResult, said: (card: HandoffCard) => string): void {
	if (!result.ok) exit(`${result.error}\nFix: ${FIX[name]}`, result.status === 400 || result.status === 413 ? 2 : 1);
	console.log(result.changed ? said(result.card) : `already done, nothing changed: ${result.card.id} is ${handoffStateText(result.card.handoff.state)}`);
}

function run(): void {
	const id = args[0];
	if (command !== 'write' && command !== 'fail' && command !== 'take' && command !== 'done' && command !== 'show') exit(USAGE, 2);
	if (!id) exit(USAGE, 2);
	const card = findCard(id);
	const ref = { base, project: card.project, id: card.id };
	if (command === 'show') return show(card);
	if (command === 'write') {
		const file = flagValue(args, '--body-file');
		if (!file) exit('write needs the text in a file: handoff.ts write <card> --body-file <path>', 2);
		let text: string;
		try {
			text = readFileSync(file, 'utf8');
		} catch (err) {
			exit(`--body-file ${file}: ${errorMessage(err)}`, 2);
		}
		const { session } = allowed('write', card);
		return report('write', writeHandoff({ ref, stateDir: hookDir, text }, { actor: 'agent', session }), () => `written on ${card.id}. The dashboard does the swap now: do nothing more, your turn ends here.`);
	}
	if (command === 'fail') {
		const step = flagValue(args, '--step');
		const why = (flagValue(args, '--why') ?? '').replace(/\s+/g, ' ').trim();
		if (!step || !isHandoffLiveStep(step) || !FAIL_STEPS.includes(step)) exit(`fail needs --step ${FAIL_STEPS.join('|')} (writing for anything that stopped you before the text was filed)`, 2);
		if (!why) exit('fail needs --why "<one line>": the user reads it on the card', 2);
		const { session } = allowed('fail', card);
		return report('fail', advanceHandoffCard(ref, { type: 'fail', step, why }, { actor: 'agent', session }), () => `${card.id} is marked failed at ${step}: ${why}. Stop here and tell the user.`);
	}
	if (command === 'take') {
		const note = flagValue(args, '--note');
		if (!note?.trim()) exit('take needs --note "<what you took over, what you restart, what you do next>"', 2);
		const { session } = allowed('take', card);
		return report('take', takeHandoff(ref, { session, note }, { actor: 'agent', session }), () => `took over ${card.id}. Restart what was under way, then: handoff.ts done ${card.id}`);
	}
	const { session } = allowed('done', card);
	return report('done', finishHandoff(ref, { actor: 'agent', session }), () => `done ${card.id}: everything is picked up, the card is archived.`);
}

try {
	run();
} catch (err) {
	console.error(errorMessage(err));
	process.exit(1);
}
