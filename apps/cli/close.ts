// Cleaning up the dashboard after the work on a picked-up item. The flow:
//   1. the user moves an item with comments to pickup, the main session does the work with their feedback;
//   2. ANSWER EACH COMMENT inside the item, the way it deserves (several comments in one call share the note/target):
//        close.ts resolve  <comment id>... ["<what was done>"] [--evidence "<proof>"]...    RESOLVED, with evidence
//        close.ts reject   <comment id>... --reason "<why this will not be done>"            REJECTED, with a reason
//        close.ts followup <comment id>... --to <inbox item id> ["<note>"]                   FOLLOW-UP, linked to the item that continues
//                                                                                              the work (one new review can serve many comments)
//   3. CLOSE THE ITEM once none of its comments is open; it is archived with a report of how they ended ("3 resolved, 1 rejected, 2 follow-up"):
//        close.ts done <item id> ["<note>"]          (the same as `pending.ts done <item id>`)
// Shortcut when every comment of the item gets the same answer: resolve|reject|followup <item id> ... closes all of them AND archives the item
// (outcome resolved / rejected / superseded); add `--comment <comment id>` (repeatable) to it to close only those comments and keep the item.
// Evidence: a commit, a file or report id, a screenshot path, a command and its result, within EVIDENCE_MAX_LINES lines of EVIDENCE_LINE_MAX
// characters (packages/core/src/storage/comments-core.ts). Each command needs a session id and inherits the comment's or item's trace.
// What a close records: specs/core/data-and-inbox.md, "Comments". Reading comments: comments.ts list [--item <id>]. Add `--plan <id>` naming the plan.

import { activeCommentsPath, activePlanDir, activePlanId } from './src/plan-arg.ts';
import { outcomeOf } from '@agent-planner/core/storage/comments-core.ts';
import { COMMENT_ID_RE, CliError, appendCloses, closeEntry, closeItem, finishItem, isCloseKind, loadComments, takeCloseFlags, takeFlags } from './src/comment-close.ts';
import { createPendingStore } from '@agent-planner/core/storage/pending-store.ts';
import { requireCaller } from './src/cli-caller.ts';
import { waitingTaskLine } from './src/task-link.ts';
import { parseCaller } from '@agent-planner/core/domain/trace.ts';

const planDir = activePlanDir;
const commentsPath = activeCommentsPath;
const planId = activePlanId;
const USAGE = `usage: close.ts resolve <comment id>... ["<note>"] [--evidence "<proof>"]... | reject <comment id>... --reason "<why>" | followup <comment id>... --to <inbox item id> ["<note>"] | done <item id> ["<note>"]
       (resolve|reject|followup <item id> ... answers every comment of the item and archives it; add --comment <comment id> to answer only some)   [--trace <id>] [--session <id>]`;

const [command, ...rawArgs] = process.argv.slice(2);
const caller = parseCaller(rawArgs);
const args = caller.args;
const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? '' : 's'}`;
const store = () => createPendingStore({ root: planDir, useDb: false });

function run(): void {
	if (command === 'done') {
		const result = finishItem({ itemId: args[0], note: args[1] ?? '', commentsPath, planDir, planId, caller, requireCaller });
		console.log(`done ${result.item.id}: ${result.report}  (trace ${result.trace})`);
		const waiting = waitingTaskLine({ item: result.item, planDir, planId, trace: result.trace });
		if (waiting) console.log(waiting);
		return;
	}
	if (!isCloseKind(command)) throw new CliError(USAGE, 2);
	const { evidence, reason } = takeCloseFlags(args);
	const commentFlags = takeFlags(args, '--comment').filter(Boolean);
	const toFlag = takeFlags(args, '--to')[0];
	const itemFlag = takeFlags(args, '--item')[0]; // older spellings: `--item` for the target of followup / the item of `resolve --item <id>`
	const toItem = toFlag ?? (command === 'followup' ? itemFlag : undefined) ?? '';
	const need = (cond: unknown, usage: string): void => {
		if (!cond) throw new CliError(usage, 2);
	};

	// Comment ids first: answer those comments one by one (or several at once).
	const leadingIds = args.findIndex((arg) => !COMMENT_ID_RE.test(arg));
	const commentIds = args.splice(0, leadingIds === -1 ? args.length : leadingIds);
	if (commentIds.length > 0) {
		const text = args[0] ?? '';
		need(command !== 'resolve' || text, 'usage: close.ts resolve <comment id>... "<what was done>" [--evidence "<proof>"]... [--trace <id>] [--session <id>]');
		need(command !== 'reject' || (reason ?? text), 'usage: close.ts reject <comment id>... --reason "<why this will not be done>" [--trace <id>] [--session <id>]');
		need(command !== 'followup' || toItem, 'usage: close.ts followup <comment id>... --to <inbox item id> ["<note>"] [--trace <id>] [--session <id>]');
		if (command === 'followup' && !store().readItem(toItem)) throw new CliError(`no inbox item "${toItem}" to link`);
		const all = loadComments(commentsPath);
		const comments = commentIds.map((id) => {
			const comment = all.find((entry) => entry.id === id);
			if (!comment) throw new CliError(`unknown comment id: ${id} (comments.ts list)`);
			if (command !== 'resolve' && comment.status !== 'open') throw new CliError(`${id} is already closed (${outcomeOf(comment)}): ${command} applies to an open comment`);
			return comment;
		});
		const entries = comments.map((comment) => ({ ...closeEntry(command, { comment, note: text, reason: reason ?? text, evidence, item: toItem }), ...requireCaller(caller, comment.trace || undefined, comment.id) }));
		appendCloses({ commentsPath, traceRoot: planDir, planId, entries });
		const verb = { resolve: 'resolved', reject: 'rejected', followup: `closed as follow-up -> ${toItem}` }[command];
		return console.log(`${verb} ${plural(comments.length, 'comment')} (${comments.map((comment) => comment.id).join(', ')})  (trace ${[...new Set(entries.map((entry) => entry.trace))].join(', ')})`);
	}

	// An item id: every comment of it, and the item itself (or only --comment ones, keeping the item).
	const id = itemFlag !== undefined && command === 'resolve' ? itemFlag : args[0];
	const text = (command === 'resolve' && itemFlag !== undefined ? args[0] : args[1]) ?? '';
	need(id, USAGE);
	need(command !== 'resolve' || text, 'usage: close.ts resolve <item id> "<what was done>" [--evidence "<proof>"]... [--comment <comment id>]... [--trace <id>] [--session <id>]');
	need(command !== 'reject' || (reason ?? text), 'usage: close.ts reject <item id> --reason "<why this will not be done>" [--comment <comment id>]... [--trace <id>] [--session <id>]');
	need(command !== 'followup' || toItem, 'usage: close.ts followup <item id> --to <inbox item id> ["<note>"] [--comment <comment id>]... [--trace <id>] [--session <id>]');
	if (!store().readItem(id)) throw new CliError(`unknown item or comment id: ${id} (items: pending.ts list, comments: comments.ts list)`);
	const done = closeItem({ kind: command, itemId: id, commentIds: commentFlags, note: text, reason: reason ?? text, evidence, toItem, commentsPath, planDir, planId, caller, requireCaller });
	const verb = { resolve: 'resolved', reject: 'rejected', followup: `closed as follow-up -> ${toItem}` }[command];
	const ids = done.closed.length ? ` (${done.closed.map((comment) => comment.id).join(', ')})` : '';
	if (done.partial) return console.log(`${verb} ${plural(done.closed.length, 'comment')}${ids} of item ${id}; the item stays in pickup with ${plural(done.left, 'open comment')} left${done.left ? '' : ` (close it: close.ts done ${id})`}  (trace ${done.trace})`);
	console.log(`${verb} item ${id}: archived, ${plural(done.closed.length, 'open comment')} closed${ids}  (trace ${done.trace})`);
}

try {
	run();
} catch (err) {
	if (!(err instanceof CliError)) throw err;
	console.error(err.message);
	process.exit(err.code);
}
