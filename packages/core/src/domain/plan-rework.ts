// `plan.ts rework`: the look back before a plan is done (playbook section 11). It lists what the plan had to redo, read from what the plan
// already records, so a session can tell which cause repeated and turn it into one improvement instead of fixing it again next time:
// tasks sent back (to needs-rerun, or reopened after done), verify task rounds that failed or stayed unsure, review items that needed a
// follow-up or were withdrawn, and the comments the user left on review items. What the session knows beyond the record (a refused command, a
// wrong check) it adds itself. The look back happens once per plan: a run records a `plan.rework` history line, and a later run lists only what
// the record gained after it (`--all` lists everything again).

import { cliCommand } from './commands.ts';
import type { Comment } from '../types/comments.ts';
import { textField } from '../storage/json-fields.ts';

export type HistoryRecord = Record<string, unknown>;

/** The history record a look back leaves (`op`), so the next run lists only what came after it. */
export const REWORK_OP = 'plan.rework';

export interface ReworkItem {
	id: string;
	/** When the item was created: with a `since`, only items created after it are listed. */
	created?: string;
	title: string;
	follows: string;
	outcome: string;
	reason: string;
}

export interface Rework {
	sentBack: { task: string; from: string; to: string; why: string; finishedWith: string }[];
	/** Tasks a failed command gate sent back whose finishing evidence never names that gate's command. */
	withoutGateCommand: { task: string; commands: string[] }[];
	failedRounds: { card: string; round: number; verdict: string; gates: string[] }[];
	followUps: { item: string; title: string; follows: string }[];
	withdrawn: { item: string; title: string; reason: string }[];
	userComments: { item: string; count: number }[];
}

/** The first backticked command of each gate line in a "failed verification" outcome (gate lines are joined with "; "). */
const gateCommandsOf = (failure: string): string[] => {
	if (!failure.startsWith('failed verification')) return [];
	const commands = failure.split('; ').flatMap((part) => {
		const command = /`([^`]+)`/.exec(part)?.[1]?.trim();
		return command ? [command] : [];
	});
	return [...new Set(commands)];
};
const squash = (value: string): string => value.replace(/\s+/g, ' ').trim();
/** One line, at most 300 characters: the form a history row keeps a free text in. */
export const historyText = (value: string, max = 300): string => {
	const flat = value.replace(/\s+/g, ' ').trim();
	return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};
const oneLine = (value: string, max = 160): string => historyText(value, max);

/** When the plan was last looked back at, from its history, or undefined when never. */
export function lastReworkAt(history: readonly HistoryRecord[]): string | undefined {
	const times = history.flatMap((record) => (record.op === REWORK_OP && typeof record.at === 'string' && Number.isFinite(Date.parse(record.at)) ? [record.at] : []));
	return times.sort((a, b) => Date.parse(a) - Date.parse(b)).at(-1);
}

/** With `since`, only what the record gained after that time (a record with no valid time is not listed). */
export function reworkOf(history: readonly HistoryRecord[], items: readonly ReworkItem[], comments: readonly Comment[], { since }: { since?: string | undefined } = {}): Rework {
	const after = (at: unknown): boolean => since === undefined || (typeof at === 'string' && Date.parse(at) > Date.parse(since));
	// The evidence each task was last finished with, read in order, so a task sent back shows what it had been finished with just before.
	const finishedWith = new Map<string, string>();
	const fullEvidence = new Map<string, string>();
	const withoutGateCommand: Rework['withoutGateCommand'] = [];
	const sentBack = history.flatMap((record) => {
		const to = textField(record.to);
		const from = textField(record.from);
		if (to === 'done' && textField(record.evidence)) {
			finishedWith.set(textField(record.id), oneLine(textField(record.evidence), 200));
			fullEvidence.set(textField(record.id), squash(textField(record.evidence)));
		}
		if (!to || from === to || !(to === 'needs-rerun' || (from === 'done' && to !== 'done')) || !after(record.at)) return [];
		// Read from the untruncated failure text: `why` is cut at 160 characters, which can cut a gate command.
		const evidence = fullEvidence.get(textField(record.id)) ?? '';
		const commands = gateCommandsOf(textField(record.evidence) || textField(record.note) || textField(record.reason)).filter((command) => !evidence.includes(squash(command)));
		if (commands.length) withoutGateCommand.push({ task: textField(record.id), commands });
		return [{ task: textField(record.id), from, to, why: oneLine(textField(record.evidence) || textField(record.note) || textField(record.reason)), finishedWith: finishedWith.get(textField(record.id)) ?? '' }];
	});
	const failedRounds = history.flatMap((record) => {
		const verdict = textField(record.verdict);
		if (record.op !== 'verify.result' || verdict === 'pass' || !after(record.at)) return [];
		const gates = [...(Array.isArray(record.failing) ? record.failing : []), ...(Array.isArray(record.unsure) ? record.unsure : [])].map(String);
		return [{ card: textField(record.id), round: Number(record.round) || 0, verdict, gates }];
	});
	const listed = items.filter((item) => after(item.created));
	const followUps = listed.filter((item) => item.follows).map((item) => ({ item: item.id, title: item.title, follows: item.follows }));
	const withdrawn = listed.filter((item) => item.outcome === 'withdrawn').map((item) => ({ item: item.id, title: item.title, reason: oneLine(item.reason) }));
	const perItem = new Map<string, number>();
	for (const comment of comments.filter((entry) => after(entry.at))) {
		const item = comment.doc.startsWith('pending:') ? comment.doc.slice('pending:'.length) : '';
		if (item) perItem.set(item, (perItem.get(item) ?? 0) + 1);
	}
	return { sentBack, withoutGateCommand, failedRounds, followUps, withdrawn, userComments: [...perItem].map(([item, count]) => ({ item, count })) };
}

/** The report `plan.ts rework` prints. */
export function reworkLines(plan: string, rework: Rework, { since }: { since?: string | undefined } = {}): string[] {
	const total = rework.sentBack.length + rework.failedRounds.length + rework.followUps.length + rework.withdrawn.length + rework.userComments.length;
	const lines = [`Rework on plan ${plan}: what had to be redone (the look back before the plan is done):`];
	if (since) lines.push(`already looked back at ${since}; listing only what came after (--all for everything)`);
	const section = (title: string, rows: string[]) => {
		lines.push(`${title} (${rows.length}):`);
		for (const row of rows) lines.push(`  ${row}`);
	};
	section('Tasks sent back', rework.sentBack.map((entry) => `${entry.task} ${entry.from || '?'} -> ${entry.to}${entry.why ? `: ${entry.why}` : ''}${entry.finishedWith ? ` (it was finished with: "${entry.finishedWith}")` : ''}`));
	section('Verify rounds that did not pass', rework.failedRounds.map((entry) => `${entry.card} round ${entry.round}: ${entry.verdict}${entry.gates.length ? ` (${entry.gates.join(', ')})` : ''}`));
	section('Review items that needed a follow-up', rework.followUps.map((entry) => `${entry.item} follows ${entry.follows}: ${oneLine(entry.title, 100)}`));
	section('Review items withdrawn', rework.withdrawn.map((entry) => `${entry.item}: ${oneLine(entry.title, 100)}${entry.reason ? ` (${entry.reason})` : ''}`));
	section('Comments the user left on review items', rework.userComments.map((entry) => `${entry.item}: ${entry.count} comment(s)`));
	if (rework.withoutGateCommand.length) {
		const tasks = [...new Set(rework.withoutGateCommand.map((entry) => entry.task))];
		const commands = [...new Set(rework.withoutGateCommand.flatMap((entry) => entry.commands))];
		const names = tasks.length > 1 ? `${tasks.slice(0, -1).join(', ')} and ${tasks.at(-1)}` : (tasks[0] ?? '');
		lines.push(tasks.length > 1 ? `${names} were finished without their gate command in the evidence (${commands.join(', ')}): a likely shared cause` : `${names} was finished without its gate command in the evidence (${commands.join(', ')}): a likely shared cause`);
	}
	if (total === 0) lines.push('Nothing recorded was redone. Add what you know that the record does not (a refused command, a check that was wrong) before you mark the plan done.');
	else lines.push(`Group these by cause, with what you know that the record does not (a refused command, a check that was wrong): a cause behind two or more of them (two tasks sent back for one cause is a repeat, even in one round) gets one improvement item before the plan is done (propose it with ${cliCommand('improve')} propose --ticket-file <md> --cause "<one line>" --source ${plan} --task "<title>" --trace <trace>: the user approves the ticket, then it is a task on the project), so it is fixed where it starts, not again next time.`);
	return lines;
}
