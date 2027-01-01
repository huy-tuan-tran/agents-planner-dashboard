// The autopilot lines of the reminder hook and the Stop hook: one while the user's switch is on for the session's project, one per choice (or
// merge) the user reopened. They only print; a hook never turns the switch on or off and never writes it (specs/core/workflow.md, "Rules").

import { existsSync } from 'node:fs';
import path from 'node:path';
import { cliCommand } from '@agent-planner/core/domain/commands.ts';
import type { AutopilotReading, AutopilotTake } from './source.ts';

export interface AutopilotLine {
	key: string;
	text: string;
}

// The kinds autopilot never takes (apps/cli/src/addons/autopilot/decision.ts, STOP_KINDS, holds the list; this only tells the session why to be honest
// about --kind). A loop waits too, whatever the kind.
const STOP_KINDS = 'security, destructive, outward, direction, merge';

/** The last hour of the 24 hours: the session is told the switch is about to end, so it can tell the user (only the user's Extend click renews it). */
const HEADS_UP_MS = 60 * 60 * 1000;

const clockOf = (ms: number): string => new Date(ms).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hour12: false });

/** "autopilot ends in 42 min (at 14:05)" in the last hour of an on switch; '' otherwise. */
export function autopilotEndsLine(reading: AutopilotReading, now = Date.now()): string {
	if (!reading.on || reading.endsAt === undefined || reading.endsAt - now > HEADS_UP_MS || reading.endsAt <= now) return '';
	return `autopilot ends in ${Math.max(1, Math.ceil((reading.endsAt - now) / 60_000))} min (at ${clockOf(reading.endsAt)}): tell the user once; only the user's Extend click on the project page renews it, never you.`;
}

/** "autopilot expired at 06:56; merges wait for the user" once the 24 hours ran out; '' otherwise (the caller shows it once per session). */
export function autopilotExpiredLine(reading: AutopilotReading): string {
	if (reading.on || reading.cause !== 'expired' || reading.endedAt === undefined) return '';
	return `autopilot expired at ${clockOf(reading.endedAt)}; merges wait for the user.`;
}

/** '' unless the switch is on and valid for the project; in the last hour the heads-up line follows. */
export function autopilotOnLine(project: string, reading: AutopilotReading, now = Date.now()): string {
	if (!reading.on || !reading.file) return '';
	const main = [
		`AUTOPILOT IS ON for project ${project} since ${reading.file.since} (the user's switch). The user takes part only for direction, a loop and what cannot be undone.`,
		`A step you cannot undo (deleting files, overwriting work, a force push, a sent message, spent money) is a question card with --kind destructive, and you do not run it until the user answers, even while autopilot is on: a goal in the task or the prompt ("make room", "clean up") is not that answer.`,
		`Still write every question card, with --kind set honestly, and pending.ts takes the recommended option of a design, implementation, naming, scope, testing, docs, process, cap, verify, ticket or review card by itself, printing "taken by autopilot: option X" (act on it and carry on) or "waits for the user: <reason>" (wait as always).`,
		`The stop list wins (${STOP_KINDS}, and a loop): an irreversible option is --kind destructive, a card that would change a plan's goal or scope as the user set it is --kind direction, and when in doubt use a stop kind. A loop waits by itself: the same question twice, or the same failing check twice.`,
		`Cap: a question about going past a plan's cap is --kind cap with --task cap:eval or --task cap:verify and --failing "<the check still failing>" (or --failing none); when taken, raise the cap with plans.ts cap <plan> --item <card>. Verify: add a verify task when the work needs one, and unlock a stopped one with plan.ts verify <card> --rounds +1 --item <its question>. Ticket: improve.ts approve <task> takes a waiting ticket; its eval before and after joins the next Complete session wrap-up's single eval. Review: a review card is kept as a record by itself.`,
		`A merge into main gates what acts outside this computer (the user's decision, 2026-12-07) and what goes beyond the user's request (2026-12-22): whatever the task's kind (security, destructive, direction and improvement tasks included; a security task still gets its fresh security review first), a merge whose checks pass and that does nothing beyond the user's request (amended 2026-12-22, imp-59) is kept; only work that runs a command acting outside this machine waits for the user (--stop-kinds outward, or a task of kind outward, is refused before git: ask with a review card; words in the title or summary are never scanned), and pushing to a remote is always the user's. Before every merge, list what the change does beyond the user's request, comparing the worker's report (its "Beyond the request" line) and the diff with the task's quoted request: if anything is beyond, do not merge it as kept, either pass --beyond "<list>" (the merge then waits for the user) or ask the user with a question card of a stop kind; only a change with nothing beyond passes --beyond none. A merge into main is one command, run in the checkout of main: merge.ts <task> --branch <branch> --project <id>|--plan <id> --title "<title>" --summary "<what it brings>" --eval "<compare line>"|"not needed" --stop-kinds none|<security,destructive,direction> --beyond "<list>"|none, with the record's trace as pending.ts add review takes it (--trace new; while a pickup item waits --trace new --from <trace>, --trace new --root or --follows <item>). It checks first: that the record would be accepted, then it merges without committing and runs typecheck, the tests, the build and the eval line on that tree, and only then makes the signed merge commit; a failure before the commit aborts the merge, main unchanged: fix it on the branch and run merge.ts again. It records the merge and restarts only when the record says "autopilot kept the merge"; any other answer reverts it and the card waits for the user. Do what its message says when it stops; never merge, record or restart by hand around it. When it says it restarted with --force, tell the user in chat.`,
		'Never turn it on or off, never write autopilot/*.json or the project\'s trace.jsonl, never press the page\'s toggle or Extend.',
	].join(' ');
	return [main, autopilotEndsLine(reading, now)].filter(Boolean).join('\n');
}

/** What undoing a take of each kind takes, beyond setting its task back (`plan` and `planCommand` name the take's plan). */
function undoStep(take: AutopilotTake, plan: string, planCommand = cliCommand('plan', plan)): string {
	if (take.kind === 'cap') {
		const flag = take.task === 'cap:verify' ? '--verify-rounds' : '--eval-rounds';
		return take.capBefore !== undefined ? ` Lower the cap back: ${cliCommand('plans')} cap ${plan} ${flag} ${take.capBefore} --trace new, and run no round past it.` : ` Lower the cap back to what it was before (${cliCommand('plans')} cap ${plan} ${flag} <rounds before>), and run no round past it.`;
	}
	if (take.kind === 'verify') return ` Verify task ${take.task} is locked again: ${cliCommand('plan', plan)} start ${take.task} relocks it and refuses; run no round until the user answers.`;
	if (take.kind === 'ticket') return ` The user withdrew autopilot's approval of ticket ${take.item}: stop work on its tasks and set each one back to waiting-user (improve.ts list names them); plan.ts refuses to start or finish them until the user approves.`;
	if (take.kind === 'ask-transform') return ` Ask ${take.item} is back in Brainstorm: take its task ${take.task} off the board (set it to waiting-user first if it started, then ${planCommand} task remove ${take.task} --trace new) and do not turn the ask into a task again unless the user says so.`;
	if (take.kind === 'review') return ' The user wants to look at it: wait for their answer on the card before building on that work.';
	return '';
}

/** Takes the user moved back to review: reopened, and the card is in pending/ again. `planDir` is the folder of `plan` (a plan's or a project's). */
export function reopenedTakes(takes: readonly AutopilotTake[], plan: string, planDir: string): AutopilotTake[] {
	return takes.filter((take) => take.reopened === true && take.plan === plan && existsSync(path.join(planDir, 'pending', `${take.item}.md`)));
}

export function reopenedLine(take: AutopilotTake, planCommand: string, pendingCommand: string): AutopilotLine {
	if (take.kind === 'merge' && take.commit) {
		const setBackMerge = take.task ? ` Set the task back: ${planCommand} set ${take.task} waiting-user '<why it waits again>'.` : '';
		return {
			key: `autopilot-reopened:${take.item}`,
			text: `AUTOPILOT MERGE REOPENED: ${take.item}${take.task ? ` (task ${take.task})` : ''}: the user undid the merge ${take.commit}. Revert it now with a signed revert: git revert -S -m 1 --no-edit ${take.commit}, run the checks and make it live; then say so on the card: ${pendingCommand} edit ${take.item} --body-file <the body plus the revert commit> --trace new.${setBackMerge} Do not merge it again; wait for the answer.`,
		};
	}
	const where = take.task ? `task ${take.task}, option ${take.option} was taken` : `option ${take.option} was taken`;
	// A cap marker and a verify task are no task to set back: plans.ts and plan.ts verify hold them.
	const settable = take.task && !take.task.startsWith('cap:') && take.kind !== 'verify' && take.kind !== 'ask-transform';
	const setBack = settable ? ` Set the task back: ${planCommand} set ${take.task} waiting-user '<why it waits again>';` : '';
	return { key: `autopilot-reopened:${take.item}`, text: `AUTOPILOT CHOICE REOPENED: ${take.item} (${where}): the user undid it.${setBack}${undoStep(take, take.plan, planCommand)} undo what followed; do not take it again; wait for the answer.` };
}

/** The reopened-choice lines of one plan's folder (or a project's: `plan` is then the id its takes carry). */
export function reopenedLines(reading: AutopilotReading, plan: string, planDir: string, planCommand = cliCommand('plan', plan), pendingCommand = cliCommand('pending', plan)): AutopilotLine[] {
	return reading.file ? reopenedTakes(reading.file.takes, plan, planDir).map((take) => reopenedLine(take, planCommand, pendingCommand)) : [];
}
