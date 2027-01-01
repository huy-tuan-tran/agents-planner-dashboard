// The shared logic of closing comments: the record each way of closing writes (resolved with evidence, rejected with a
// reason, follow-up linked to an item), the one place those records are appended with their trace events, and the
// `--item <id>` scope. Used by apps/cli/close.ts, apps/cli/comments.ts (list --item) and apps/cli/pending.ts (--follows).
// comments.jsonl is append-only: a close is a new line that is folded onto the comment (packages/core/src/storage/comments-core.ts).

import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import type { CloseRecord, Comment, CommentOutcome } from '@agent-planner/core/types/comments.ts';
import type { LocatedItem } from '@agent-planner/core/types/review-items.ts';
import { EVIDENCE_LINE_MAX, EVIDENCE_MAX_LINES, NOTE_TEXT_MAX, foldComments, outcomeOf } from '@agent-planner/core/storage/comments-core.ts';
import { commentsOfItem } from '@agent-planner/core/domain/comment-groups.ts';
import { ITEM_ID_RE } from '@agent-planner/core/storage/pending-core.ts';
import { createPendingStore } from '@agent-planner/core/storage/pending-store.ts';
import { appendTraceEvent } from '@agent-planner/core/domain/trace.ts';
import { deleteAskCard } from '@agent-planner/core/storage/ask-delete.ts';
import { ASK_CLOSED_REASON } from '@agent-planner/core/domain/ask.ts';
import { cliCommand } from '@agent-planner/core/domain/commands.ts';
import { delegateRefusal } from '@agent-planner/core/domain/delegate-guard.ts';
import type { CallerFlags, CallerIds, requireCaller } from './cli-caller.ts';

/** A failure a CLI prints and exits with `code` (2 = bad usage, 1 = refused). */
export class CliError extends Error {
	readonly code: number;

	constructor(message: string, code = 1) {
		super(message);
		this.code = code;
	}
}

export const loadComments = (commentsPath: string): Comment[] => (existsSync(commentsPath) ? foldComments(readFileSync(commentsPath, 'utf8')) : []);

/** Removes every `--name <value>` from args (in place) and returns the values. */
export function takeFlags(args: string[], name: string): string[] {
	const values: string[] = [];
	for (let i = 0; i < args.length; i += 1) {
		if (args[i] !== name) continue;
		values.push(args[i + 1] ?? '');
		args.splice(i, 2);
		i -= 1;
	}
	return values;
}

/** Takes --evidence (repeatable) and --reason out of args and validates the evidence. -> { evidence, reason } */
export function takeCloseFlags(args: string[]): { evidence: string[]; reason: string | undefined } {
	const evidence = takeFlags(args, '--evidence').map((line) => line.replace(/\s+/g, ' ').trim()).filter(Boolean);
	const reason = takeFlags(args, '--reason')[0];
	if (evidence.length > EVIDENCE_MAX_LINES || evidence.some((line) => line.length > EVIDENCE_LINE_MAX)) throw new CliError(`evidence: at most ${EVIDENCE_MAX_LINES} lines of ${EVIDENCE_LINE_MAX} characters each`, 2);
	return { evidence, reason };
}

const clean = (text: unknown): string => String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, NOTE_TEXT_MAX);

/** The three ways of closing: resolved with evidence, rejected with a reason, follow-up linked to an item. */
export type CloseKind = 'resolve' | 'reject' | 'followup';
export const CLOSE_KINDS: readonly CloseKind[] = ['resolve', 'reject', 'followup'];
export const isCloseKind = (value: unknown): value is CloseKind => CLOSE_KINDS.some((kind) => kind === value);

/** One comment's close: the record appended to comments.jsonl and the trace action and detail it is logged with. */
export interface CloseEntry {
	comment: Comment;
	action: string;
	record: CloseRecord;
	detail: string;
}

/** What a close says: the note of a resolve or follow-up, the reason of a reject, the evidence lines of a resolve. */
interface CloseText {
	note?: string;
	reason?: string;
	evidence?: string[];
}

/** The record + trace action for each way of closing. -> { record, action, detail } */
export function closeEntry(kind: CloseKind, { comment, note = '', reason = '', evidence = [], item = '' }: CloseText & { comment: Comment; item?: string }): CloseEntry {
	if (kind === 'resolve') return { comment, action: 'comment.resolve', record: { type: 'resolve', id: comment.id, note, ...(evidence.length ? { evidence } : {}) }, detail: `${note}${evidence.length ? ` (evidence: ${evidence.length})` : ''}` };
	if (kind === 'reject') return { comment, action: 'comment.reject', record: { type: 'reject', id: comment.id, reason: clean(reason) }, detail: clean(reason) };
	return { comment, action: 'comment.followup', record: { type: 'followup', id: comment.id, item, note: clean(note) }, detail: `${item}${clean(note) ? `: ${clean(note)}` : ''}` };
}

/** Appends the records (one write) and one trace event per comment. entries: closeEntry() results + { session, trace } */
export function appendCloses({ commentsPath, traceRoot, planId, entries }: { commentsPath: string; traceRoot: string; planId: string; entries: readonly (CloseEntry & CallerIds)[] }): void {
	if (entries.length === 0) return;
	const at = new Date().toISOString();
	appendFileSync(commentsPath, `${entries.map((entry) => JSON.stringify({ ...entry.record, at, session: entry.session, trace: entry.trace })).join('\n')}\n`);
	for (const entry of entries) appendTraceEvent(traceRoot, { trace: entry.trace, plan: planId, actor: 'agent', session: entry.session, action: entry.action, target: entry.comment.doc, detail: entry.detail });
}

/** `--item <id>` in args: the comments of that inbox item (it must exist in any folder). -> { rest, belongs, item } */
export function itemScope(args: string[], { planDir, comments }: { planDir: string; comments: readonly Comment[] }): { rest: string[]; belongs: (comment: Pick<Comment, 'id'>) => boolean; item: LocatedItem | null } {
	const at = args.indexOf('--item');
	if (at === -1) return { rest: args, belongs: () => true, item: null };
	const itemId = args[at + 1];
	const item = createPendingStore({ root: planDir, useDb: false }).readItem(itemId);
	if (!item) throw new CliError(`no inbox item "${itemId ?? ''}"`, itemId ? 1 : 2);
	const mine = new Set(commentsOfItem(comments, item).map((comment) => comment.id));
	return { rest: [...args.slice(0, at), ...args.slice(at + 2)], belongs: (comment) => mine.has(comment.id), item };
}

/** Where an item's comments and folder are, and who closes it (requireCaller is passed in so the caller's own exit rules apply). */
interface ItemCloseContext {
	commentsPath: string;
	planDir: string;
	planId: string;
	caller: CallerFlags;
	requireCaller: typeof requireCaller;
}

/** closeItem(): the item, the comments it closed and how many are still open on it. */
export interface ClosedItem extends CallerIds {
	item: LocatedItem;
	closed: Comment[];
	left: number;
	partial: boolean;
}

/** finishItem(): the archived item and the report of how its comments ended. */
export interface FinishedItem extends CallerIds {
	item: LocatedItem;
	counts: Record<CommentOutcome, number>;
	report: string;
}

const ITEM_OUTCOME: Record<CloseKind, string> = { resolve: 'resolved', reject: 'rejected', followup: 'superseded' };
const ITEM_ACTION: Record<CloseKind, string> = { resolve: 'item.resolve', reject: 'item.reject', followup: 'item.supersede' };

const handoffClosedElsewhere = (id: string): string => `${id} is a handoff card: it is not closed like a review item. The fresh session closes it with handoff.ts done ${id} once everything is picked up (answer a comment on it with its comment id: close.ts resolve <comment id> ...)`;

/** Why a delegated session may not `what` this card, or null: a card the user answered (it is in pickup) is the main session's to carry out and close. */
export const delegatedAnswerRefusal = (item: LocatedItem, what = 'archives a card the user answered'): string | null => (item.status === 'pickup' ? delegateRefusal(what) : null);

function refuseDelegatedArchive(item: LocatedItem): void {
	const refusal = delegatedAnswerRefusal(item);
	if (refusal) throw new CliError(refusal);
}

/**
 * Closes an inbox ITEM that sits in pickup, and every open comment nested in it, in one step (the three ways of ending:
 * resolve with evidence, reject with a reason, follow-up linked to another item). The item is archived with its outcome
 * (resolved | rejected | superseded) and why; the comments get the matching close record.
 * With `commentIds` only those comments are closed (each of an item's comments may need its own answer) and the item STAYS in pickup:
 * the call without commentIds then closes what is left and archives the item.
 * -> { item, closed: [comment...], left: number of open comments still on the item, partial, session, trace }
 */
export function closeItem({ kind, itemId, commentIds = [], note = '', reason = '', evidence = [], toItem = '', commentsPath, planDir, planId, caller, requireCaller }: CloseText & ItemCloseContext & { kind: CloseKind; itemId: string | undefined; commentIds?: readonly string[]; toItem?: string }): ClosedItem {
	const store = createPendingStore({ root: planDir, useDb: false });
	const item = store.readItem(itemId);
	if (!item) throw new CliError(`no inbox item "${itemId ?? ''}"`, itemId ? 1 : 2);
	if (item.kind === 'handoff') throw new CliError(handoffClosedElsewhere(item.id));
	// An ask ends only as answered (ask.ts close) or as a task (ask.ts transform): its comments close one by one, never with the item.
	if (item.kind === 'ask' && commentIds.length === 0) throw new CliError(`${item.id} is an ask: close its comments one by one (close.ts resolve|reject|followup <comment id>), then close it with ${cliCommand('ask', planId)} close ${item.id} once it is answered`);
	if (item.status === 'pending') throw new CliError(`${item.id} is still waiting in Pending review: the user has not moved it to pickup yet`);
	if (item.status === 'done') throw new CliError(`${item.id} is already archived${item.outcome ? ` (${item.outcome})` : ''}`);
	if (kind === 'followup') {
		if (!toItem) throw new CliError('followup needs the item that continues the work: --to <inbox item id>', 2);
		if (toItem === item.id) throw new CliError('an item cannot follow itself up', 2);
		if (!store.readItem(toItem)) throw new CliError(`no inbox item "${toItem}" to link`);
	}
	const { session, trace } = requireCaller(caller, item.trace || undefined, item.id);
	const allOpen = commentsOfItem(loadComments(commentsPath), item).filter((comment) => comment.status === 'open');
	const partial = commentIds.length > 0;

	if (partial) {
		const unknown = commentIds.filter((id) => !commentsOfItem(loadComments(commentsPath), item).some((comment) => comment.id === id));
		if (unknown.length) throw new CliError(`not a comment of ${item.id}: ${unknown.join(', ')} (comments.ts list --item ${item.id})`);
		const closedAlready = commentIds.filter((id) => !allOpen.some((comment) => comment.id === id));
		if (closedAlready.length) throw new CliError(`already closed: ${closedAlready.join(', ')}`);
	}
	const open = partial ? allOpen.filter((comment) => commentIds.includes(comment.id)) : allOpen;
	const entries = open.map((comment) => ({ ...closeEntry(kind, { comment, note, reason, evidence, item: toItem }), session, trace: comment.trace || trace }));
	const text = kind === 'reject' ? clean(reason) : clean(note);
	if (partial) {
		appendCloses({ commentsPath, traceRoot: planDir, planId, entries });
		return { item, closed: open, left: allOpen.length - open.length, partial, session, trace };
	}
	refuseDelegatedArchive(item);
	const archived = store.archiveAs(item.id, { outcome: ITEM_OUTCOME[kind], reason: kind === 'followup' ? toItem : text });
	if (!archived.ok) throw new CliError(archived.error, archived.status === 400 ? 2 : 1);
	appendCloses({ commentsPath, traceRoot: planDir, planId, entries });
	appendTraceEvent(planDir, { trace, plan: planId, actor: 'agent', session, action: ITEM_ACTION[kind], target: `pending:${item.id}`, detail: `${kind === 'followup' ? `-> ${toItem}${text ? `: ${text}` : ''}` : text}${evidence.length ? ` (evidence: ${evidence.length})` : ''}`.slice(0, 190) });
	return { item, closed: open, left: 0, partial, session, trace };
}

export const COMMENT_ID_RE = /^c_[A-Za-z0-9_]+$/;

/** { resolved, rejected, followup, open } of a list of comments. */
export function countOutcomes(comments: readonly Comment[]): Record<CommentOutcome, number> {
	const counts: Record<CommentOutcome, number> = { resolved: 0, rejected: 0, followup: 0, open: 0 };
	for (const comment of comments) counts[outcomeOf(comment)] += 1;
	return counts;
}

/** "3 resolved, 1 rejected, 2 follow-up" (only the kinds that occur), or "no comments". */
export function reportLine(counts: Record<CommentOutcome, number>): string {
	const kinds: [string, number][] = [['resolved', counts.resolved], ['rejected', counts.rejected], ['follow-up', counts.followup]];
	const parts = kinds.filter(([, n]) => n > 0).map(([label, n]) => `${n} ${label}`);
	return parts.length ? parts.join(', ') : 'no comments';
}

/**
 * Closes an ask (pending/ or pickup/) without a task: refused while it is not answered (unless the user's Complete marked it), or while a comment on
 * it is open. Archived as `answered-no-task`, "answered, no task". Used by `close.ts done`, `pending.ts done` and `ask.ts close`.
 */
function finishAsk({ item, store, note, commentsPath, planDir, planId, caller, requireCaller }: ItemCloseContext & { item: LocatedItem; store: ReturnType<typeof createPendingStore>; note: string }): FinishedItem {
	if (item.status === 'done') throw new CliError(`${item.id} is already archived${item.outcome ? ` (${item.outcome})` : ''}`);
	const byUser = item.outcome === 'user-complete';
	if ((item.answers ?? 0) === 0 && !byUser) throw new CliError(`${item.id} is not answered yet: answer it read only with ${cliCommand('ask', planId)} answer ${item.id} --body-file <path> (the user's Complete also lets it close), or turn it into a task with ask.ts transform`);
	const mine = commentsOfItem(loadComments(commentsPath), item);
	const open = mine.filter((comment) => comment.status === 'open');
	if (open.length) throw new CliError(`${open.length} comment${open.length === 1 ? ' is' : 's are'} still open on ${item.id}: ${open.map((comment) => comment.id).join(', ')}\nAnswer each: close.ts resolve|reject|followup <comment id> ...`);
	const { session, trace } = requireCaller(caller, item.trace || undefined, item.id);
	const counts = countOutcomes(mine);
	const userNote = byUser ? clean(item.reason) : clean(note);
	// Closing an ask with no task deletes it for good (only `ask.ts transform` archives an ask): its comments go too, and one trace line keeps the record.
	const deleted = deleteAskCard({ store, root: planDir, commentsPath, id: item.id });
	if (!deleted.ok) throw new CliError(deleted.error, deleted.status === 400 ? 2 : 1);
	const report = `${ASK_CLOSED_REASON}, deleted${mine.length ? ` · ${reportLine(counts)}` : ''}`;
	appendTraceEvent(planDir, { trace, plan: planId, actor: 'agent', session, action: 'item.delete', target: `pending:${item.id}`, detail: `"${item.title}": ${report}${userNote ? `: ${userNote}` : ''}`.slice(0, 190) });
	return { item, counts, report, session, trace };
}

/**
 * Closes an inbox item in pickup AFTER every comment nested in it was answered one by one (resolve / reject / followup per comment):
 * the item is archived as `closed` with a report of how its comments ended. Refuses while a comment is still open.
 * -> { item, counts, report, session, trace }
 */
export function finishItem({ itemId, note = '', commentsPath, planDir, planId, caller, requireCaller }: ItemCloseContext & { itemId: string | undefined; note?: string }): FinishedItem {
	if (typeof itemId !== 'string' || !ITEM_ID_RE.test(itemId)) throw new CliError('invalid or missing item id', 2);
	const store = createPendingStore({ root: planDir, useDb: false });
	const item = store.readItem(itemId);
	if (!item) throw new CliError(`no inbox item "${itemId ?? ''}"`, itemId ? 1 : 2);
	if (item.kind === 'handoff') throw new CliError(handoffClosedElsewhere(item.id));
	refuseDelegatedArchive(item);
	if (item.kind === 'ask') return finishAsk({ item, store, note, commentsPath, planDir, planId, caller, requireCaller });
	if (item.status === 'pending') throw new CliError(`${item.id} is still waiting in Pending review: the user has not moved it to pickup yet`);
	if (item.status === 'done') throw new CliError(`${item.id} is already archived${item.outcome ? ` (${item.outcome})` : ''}`);
	const mine = commentsOfItem(loadComments(commentsPath), item);
	const open = mine.filter((comment) => comment.status === 'open');
	if (open.length) throw new CliError(`${open.length} comment${open.length === 1 ? ' is' : 's are'} still open on ${item.id}: ${open.map((comment) => comment.id).join(', ')}\nAnswer each: close.ts resolve|reject|followup <comment id> ... (followup takes --to <item id>), or all at once: close.ts resolve|reject|followup ${item.id} ...`);
	const { session, trace } = requireCaller(caller, item.trace || undefined, item.id);
	const counts = countOutcomes(mine);
	const report = `${reportLine(counts)}${clean(note) ? ` · ${clean(note)}` : ''}`;
	// An item the user marked complete is archived as the user's own completion (their note is the reason), not as the main session's `closed`.
	const byUser = item.outcome === 'user-complete';
	const archived = store.archiveAs(item.id, byUser ? { outcome: 'user-closed', reason: item.reason } : { outcome: 'closed', reason: report });
	if (!archived.ok) throw new CliError(archived.error, archived.status === 400 ? 2 : 1);
	appendTraceEvent(planDir, { trace, plan: planId, actor: 'agent', session, action: 'item.done', target: `pending:${item.id}`, detail: report.slice(0, 190) });
	return { item, counts, report, session, trace };
}
