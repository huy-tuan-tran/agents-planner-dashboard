// The end-of-autopilot summary card for one plan (the o-1 design doc, section 6): one row per take, built as plain Markdown.
// Pure: what followed each take comes in through `context.followed`, so the git read and the plan.json read stay in storage.

import type { AutopilotTake } from '../storage/autopilot-switch.ts';
import { handedLines } from './autopilot-wait.ts';
import type { HandedEntry } from './autopilot-wait.ts';

/** What happened after one take: the task's status now, and the commits since the take's HEAD (null when they could not be read). */
export interface TakeAftermath {
	/** null when the take has no task or the task is not in the plan any more. */
	taskStatus: string | null;
	commits: readonly string[] | null;
}

export interface SummaryContext {
	plan: string;
	/** Why the summary is written now: 'switch turned off', 'plan done'. */
	reason: string;
	followed: (take: AutopilotTake) => TakeAftermath;
	/** The cards of the plan autopilot handed to the user, with the rule and verdict each carries. */
	handed?: readonly HandedEntry[];
}

const CELL_MAX = 80;
const COMMITS_SHOWN = 5;

/** Text from a session or the user, made safe for one table cell: one line, no pipe, no character that starts a tag, code, link or emphasis. */
export function tableCell(text: string): string {
	const oneLine = text.replace(/\s+/g, ' ').trim();
	const cut = oneLine.length > CELL_MAX ? `${oneLine.slice(0, CELL_MAX - 1)}…` : oneLine;
	return cut.replace(/[\\|<>`[\]!*_]/g, (char) => `\\${char}`);
}

function followedCell(after: TakeAftermath): string {
	const status = after.taskStatus === null ? 'no task' : `task ${after.taskStatus}`;
	if (after.commits === null) return `${status}; commits unknown`;
	if (after.commits.length === 0) return `${status}; no commits since`;
	const shown = after.commits.slice(0, COMMITS_SHOWN).map((line) => tableCell(line)).join('; ');
	const more = after.commits.length > COMMITS_SHOWN ? `; and ${after.commits.length - COMMITS_SHOWN} more` : '';
	return `${status}; ${after.commits.length} commit${after.commits.length === 1 ? '' : 's'} since: ${shown}${more}`;
}

/** The card of the takes not yet summarized, or null when there are none. */
export function buildAutopilotSummary(takes: readonly AutopilotTake[], context: SummaryContext): { title: string; body: string } | null {
	const open = takes.filter((take) => !take.summarized);
	if (open.length === 0) return null;
	const aftermaths = open.map((take) => context.followed(take));
	const kinds = new Map<string, number>();
	for (const take of open) kinds.set(take.kind, (kinds.get(take.kind) ?? 0) + 1);
	const tasksOpen = aftermaths.filter((after) => after.taskStatus !== null && after.taskStatus !== 'done').length;
	const reopened = open.filter((take) => take.reopened).length;
	const summary = [
		`Autopilot answered ${open.length} question${open.length === 1 ? '' : 's'} in plan ${tableCell(context.plan)} on its own (${tableCell(context.reason)}), taking each one's recommended option.`,
		`By kind: ${[...kinds].map(([kind, count]) => `${tableCell(kind)} ${count}`).join(', ')}.`,
		`${tasksOpen} of the tasks they belong to are not done yet; ${reopened} choice${reopened === 1 ? ' was' : 's were'} already reopened by you.`,
	];
	const rows = open.map((take, at) => {
		const reopenedMark = take.reopened ? ' (reopened)' : '';
		const after = aftermaths[at] ?? { taskStatus: null, commits: null };
		return `| \`${take.item}\` | ${tableCell(take.kind)} | ${tableCell(take.option)}${reopenedMark} | ${tableCell(take.at)} | ${tableCell(take.task || '-')} | ${followedCell(after)} |`;
	});
	const merges = open.filter((take) => take.kind === 'merge' && take.commit);
	if (merges.length) summary.push(`${merges.length} merge${merges.length === 1 ? '' : 's'} kept into main without your Complete: listed under Merges.`);
	const mergeLines = merges.length
		? [
				'## Merges',
				'',
				...merges.map((take) => `- \`${take.item}\`: merge commit ${tableCell(take.commit ?? '')} (task ${tableCell(take.task || '-')})${take.reopened ? ', reopened by you: to be reverted' : ''}`),
				'',
				'Move a merge card back to review to undo it: the session reverts the merge commit with a signed revert and says so on the card.',
				'',
			]
		: [];
	const body = [
		'## Summary',
		'',
		...summary,
		'',
		...mergeLines,
		'| Card | Kind | Option taken | Time | Task | What followed |',
		'| --- | --- | --- | --- | --- | --- |',
		...rows,
		'',
		...(context.handed?.length ? ['## Cards handed to you', '', ...handedLines(context.handed, tableCell), ''] : []),
		'## Needs from you',
		'',
		'Read the table. To undo any choice, open its card in Done and use **Move back to review**: the session sees it on its next prompt, sets the task back and undoes what followed. A reopened card is never taken again by autopilot.',
		...(open.some((take) => ['cap', 'verify', 'ticket', 'review', 'ask-transform'].includes(take.kind))
			? ['', 'What Move back to review undoes for each kind: a cap is lowered back to the rounds it had; a verify task is locked again until you answer; a ticket withdraws its approval and its tasks stop; a review goes back to Pending review for you to read; an ask turned into a task goes back to Brainstorm and its task is taken off the board.']
			: []),
		'',
	].join('\n');
	return { title: `Autopilot summary: ${open.length} choice${open.length === 1 ? '' : 's'} in ${context.plan}`, body };
}
