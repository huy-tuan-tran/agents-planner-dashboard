// Comments on a document become ONE review item per document, so the user can send them to the main
// session in one move (pending -> pickup). Groups: the Plan document, each doc, the Task board,
// the Key findings. A comment on a global doc is filed in the global inbox (one item for every plan that can see the doc). Pure functions; the server does the filing.

import type { Comment, CommentGroup } from '../types/comments.ts';
import type { ReviewItem } from '../types/review-items.ts';
import { cliCommand } from './commands.ts';
import { slugify } from '../storage/pending-core.ts';

/** The comment fields batching reads. */
type BatchedComment = Pick<Comment, 'id' | 'doc' | 'trace' | 'kind'>;

/** The item fields batching reads; `members` may be missing on an item built by hand. */
type BatchItem = Pick<ReviewItem, 'id' | 'kind' | 'group' | 'trace'> & { members?: readonly string[] };

export const DOC_GROUP_PREFIX = 'doc-';

/** Which review item a comment on `doc` belongs to, or null for comments on inbox items themselves. */
export function groupOf(doc: unknown): CommentGroup | null {
	if (typeof doc !== 'string' || doc.startsWith('pending:')) return null;
	if (doc.startsWith('report:')) return { key: `report-${slugify(doc.slice('report:'.length))}`.slice(0, 79), label: `the report ${doc.slice('report:'.length)}` };
	if (doc.startsWith('global:')) return { key: `global-doc-${slugify(doc.slice('global:'.length).replace(/\.(md|html)$/i, ''))}`.slice(0, 79), label: `the global doc ${doc.slice('global:'.length)}` };
	if (doc.startsWith('plan:')) return { key: 'plan-document', label: 'the Plan document' };
	if (doc.startsWith('state:tasks:')) return { key: 'task-board', label: 'the Task board' };
	if (doc.startsWith('state:findings:')) return { key: 'key-findings', label: 'Key findings' };
	return { key: `${DOC_GROUP_PREFIX}${slugify(doc.replace(/\.(md|html)$/i, ''))}`, label: `the doc ${doc}` };
}

/** Same trace, where a comment made before traces existed (no trace) and a saved item without one (`''`) both have none. */
const sameTrace = (a: string | undefined, b: string | undefined): boolean => (a ?? '') === (b ?? '');

/** Is `comment` part of the comment batch `item` (same document group, its trace or an explicit member)? */
export const inBatch = (comment: BatchedComment, item: Pick<BatchItem, 'group' | 'trace' | 'members'>): boolean => item.group === groupOf(comment.doc)?.key && (sameTrace(comment.trace, item.trace) || (item.members ?? []).includes(comment.id));

/** Every comment that belongs to an inbox item: made on the item itself, or filed into it as a comment batch. A changelog comment is a record of an edit, not a comment to answer: never counted. */
export const commentsOfItem = <C extends BatchedComment>(comments: readonly C[], item: BatchItem): C[] => comments.filter((comment) => comment.kind !== 'changelog' && comment.doc === `pending:${item.id}` || (item.kind === 'comments' && inBatch(comment, item)));

const oneLine = (text: unknown) => String(text ?? '').replace(/\s+/g, ' ').trim();
const asQuote = (text: unknown) => String(text ?? '').split('\n').map((line) => `> ${line}`).join('\n');

/** Title and markdown body of a comment batch. `describe(doc)` names what a comment is on. */
export function buildBatch({ label, planId, comments, describe, imagePath = (_comment, name) => name }: { label: string; planId: string; comments: readonly Comment[]; describe: (doc: string) => string; imagePath?: (comment: Comment, name: string) => string }): { title: string; body: string } {
	const open = comments.filter((comment) => comment.status === 'open');
	const close = cliCommand('close', planId);
	const lines = [
		`## Comments on ${label}`,
		'',
		`${open.length} comment${open.length === 1 ? '' : 's'} from the user. Do the work, then clean up: answer each comment below with \`${close} resolve <comment id> "<what you did>" --evidence "<proof>"\`, \`close.ts reject <comment id> --reason "<why>"\` or \`close.ts followup <comment id> --to <new review item id>\` (several comment ids can share one call; one new review can serve many comments), then close this item with its report: \`close.ts done <this item's id>\`.`,
		'',
	];
	comments.forEach((comment, index) => {
		lines.push(`### ${index + 1}. ${oneLine(describe(comment.doc)).slice(0, 140)}  (${comment.id}${comment.status === 'open' ? '' : `, ${comment.status}`})`, '');
		if (comment.whole) lines.push('On: the whole document', '');
		else if (comment.quote) lines.push(`On: \`${oneLine(comment.quote).replace(/`/g, "'").slice(0, 120)}\``, '');
		if (comment.text) lines.push(asQuote(comment.text), '');
		// Screenshots the user attached: files the main session can read (view them with the Read tool).
		for (const name of comment.images ?? []) lines.push(`Screenshot: \`${imagePath(comment, name)}\``, '');
	});
	return { title: `Comments on ${label} (${open.length} open)`, body: lines.join('\n').trimEnd() };
}
