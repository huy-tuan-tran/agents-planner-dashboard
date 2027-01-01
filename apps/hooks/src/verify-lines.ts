// The verify task lines of the reminder hook and the Stop hook, read from a plan's folder: one per failure a card sent back, per card waiting on
// the user, and one when the user asked for a card. Their rules are in packages/core/src/domain/verify-board.ts.

import path from 'node:path';
import { cliCommand } from '@agent-planner/core/domain/commands.ts';
import { repeatedGateLine, verifyFailures, verifyRequested, verifyWaiting } from '@agent-planner/core/domain/verify-board.ts';
import { readJsonFile } from '@agent-planner/core/storage/fs-safe.ts';
import { jsonObject } from '@agent-planner/core/storage/json-fields.ts';
import { readVerifyChoice } from '@agent-planner/core/storage/verify-choice.ts';
import type { PlanManifest } from '@agent-planner/core/types/plans.ts';

export interface VerifyLine {
	key: string;
	kind: 'failed' | 'waiting' | 'requested';
	text: string;
}

/** The lines for a plan; none when its plan.json cannot be read. */
export function verifyLines(planId: string, planDir: string): VerifyLine[] {
	// plan.json is written by plan.ts; the board functions still skip a task that is not an object.
	const plan = jsonObject(readJsonFile(path.join(planDir, 'plan.json'), null)) as PlanManifest | null;
	if (!plan) return [];
	const planCommand = cliCommand('plan', planId);
	const lines: VerifyLine[] = [];
	if (verifyRequested(plan, readVerifyChoice(planDir)?.choice)) {
		lines.push({ key: `verify-requested:${planId}`, kind: 'requested', text: `[verify] the user asked to verify the result of plan ${planId}: add a verify task with ${planCommand} task add --id <id> --phase "<phase>" --title "<title>" --verify <task ids> --gate '\`<command>\`'` });
	}
	for (const failure of verifyFailures(plan)) {
		lines.push({ key: `verify-failed:${failure.card}:${failure.round}:${failure.task}`, kind: 'failed', text: `VERIFICATION FAILED (verify task ${failure.card}, round ${failure.round} of ${failure.max}): task ${failure.task} needs a rerun: ${failure.reason}. Fix it, finish it again, then run the verify task again with a fresh subagent: ${planCommand} start ${failure.card} --agent <name>${failure.repeated.map((entry) => ` ${repeatedGateLine(entry)}`).join('')}` });
	}
	for (const waiting of verifyWaiting(plan)) {
		lines.push({ key: `verify-waiting:${waiting.card}`, kind: 'waiting', text: `[verify] verify task ${waiting.card} is waiting on the user (question ${waiting.question} in Pending review). Do not rerun it; when their answer reaches you as a pickup item, carry it out with ${planCommand} verify ${waiting.card} ... --item ${waiting.question}` });
	}
	return lines;
}
