// POST /api/comments: one comment on a doc, task, finding, plan line or inbox item, appended to the plan's comments.jsonl. Comments on a document
// are also filed as one review item per document (see pending.ts). A comment on a global doc (or on its shared review item) goes to the global
// runtime instead (apps/server/src/shared-view.ts): one comments file and one review item for every plan that can see the doc. In a project, a
// comment on a project-wide doc goes to the project's runtime (its comments file and its inbox), and one on a plan's or a task's doc to that plan:
// the body names the page, `plan: <id>` or `project: <id>` (the project page), and the server finds the owner (apps/server/src/doc-owner.ts).

import type { DashboardContext } from '../context.ts';
import { guardedJsonBody, sendJson } from '../http.ts';
import { docsOf, sharedOwner } from '../shared-view.ts';
import { ownerOnProjectPage } from '../doc-owner.ts';
import { pageFromRequest } from '../page-ref.ts';
import { COMMENTS_FILE_MAX_BYTES, COMMENT_QUOTE_MAX, COMMENT_TEXT_MAX } from '../config.ts';
import { isKnownTarget } from '@agent-planner/core/storage/comments-core.ts';
import { appendFile, stat } from 'node:fs/promises';
import { groupOf } from '@agent-planner/core/domain/comment-groups.ts';
import { COMMENT_IMAGES_MAX, claimUploads, nextImageNumber, removeCommentImages } from '../comment-images.ts';
import { appendTraceEvent, newTraceId } from '@agent-planner/core/domain/trace.ts';
import { ledgerRuntimeFor, ledgerScopeOf, recordUserMessage } from '@agent-planner/core/storage/user-messages.ts';
import { fileCommentBatch } from './pending.ts';
import { errorMessage } from '@agent-planner/core/storage/fs-safe.ts';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { CommentRecord } from '@agent-planner/core/types/comments.ts';
import type { PlanRuntime } from '../types.ts';

/**
 * The comment is the user's own words, so it is recorded in the ledger under its c_ id (storage/user-messages.ts): an edit adds a revision of the same id (the latest
 * one counts, from its edit time), and a bare `ready`, `delete` or `task` on an ask card is an order the gate accepts for that card. Never fails the comment: one that
 * could not be recorded has no ledger line, so nothing can be ordered by it.
 */
export function recordComment(plan: PlanRuntime, record: { id: string; doc: string; text: string }, edit = false): void {
	// A brand-new comment with no text says nothing; an edit to no text is the user taking the words back: a tombstone revision, so the earlier text unlocks nothing.
	if (!record.text && !edit) return;
	const scope = ledgerScopeOf(plan.ctx.dataDir, plan.global ? { kind: 'plan', id: '_global' } : plan.project ? { kind: 'project', id: plan.project } : { kind: 'plan', id: plan.id });
	const result = recordUserMessage(ledgerRuntimeFor(plan.ctx.dataDir), { scope, channel: 'comment', text: record.text, doc: record.doc, id: record.id, ...(edit && !record.text && { deleted: true }) });
	if (!result.ok) console.error('[dashboard] could not record the user\'s comment:', result.error);
}

export async function handleCommentPost(ctx: DashboardContext, req: IncomingMessage, res: ServerResponse): Promise<void> {
	const body = await guardedJsonBody(req, res);
	if (!body) return;
	const page = pageFromRequest(ctx, body);
	if (!page) return sendJson(res, 400, { error: 'unknown plan or project' });

	const doc = typeof body.doc === 'string' ? body.doc : '';
	const plan = (page.project ? ownerOnProjectPage(page, { doc }) : sharedOwner(page, { doc })) ?? page;
	// Archived items take no comments: to say something about one, move it back to review first.
	if (doc.startsWith('pending:') && plan.pendingStore.readItem(doc.slice('pending:'.length))?.status === 'done') {
		return sendJson(res, 409, { error: 'this item is archived: move it back to review before commenting' });
	}
	const text = typeof body.text === 'string' ? body.text.trim() : '';
	const quote = typeof body.quote === 'string' ? body.quote.trim().slice(0, COMMENT_QUOTE_MAX) : '';
	const block = typeof body.block === 'number' && Number.isInteger(body.block) && body.block >= 0 && body.block < 10000 ? body.block : 0;
	// `whole`: a comment on a whole report or Decision doc, not on one block of it.
	const whole = body.whole === true && !/^(state|plan):/.test(doc);
	// `row`: which table row or list item of the block the comment is on (0-based).
	const row = !whole && typeof body.row === 'number' && Number.isInteger(body.row) && body.row >= 0 && body.row < 1000 && !/^(state|plan):/.test(doc) ? body.row : null;
	const known = {
		docNames: plan.global ? plan.docs.map((entry) => `global:${entry.name}`) : docsOf(plan).map((entry) => entry.name),
		docIds: (plan.global ? plan.docs : docsOf(plan)).map((entry) => entry.id),
		taskIds: plan.state.tasks.map((task) => String(task.id)),
		findingCount: plan.state.findings.length,
		pendingIds: plan.pending.map((item) => item.id),
		planLineCount: plan.planDoc?.lineCount ?? 0,
	};
	if (!isKnownTarget(doc, known)) return sendJson(res, 400, { error: 'unknown doc' });
	const imageIds: unknown[] = Array.isArray(body.images) ? body.images : [];
	if (body.images !== undefined && !Array.isArray(body.images)) return sendJson(res, 400, { error: 'images must be a list of upload ids' });
	if (plan !== page && imageIds.length) return sendJson(res, 400, { error: 'screenshots are not supported on this doc here yet: comment from its own page' });
	if ((!text && imageIds.length === 0) || text.length > COMMENT_TEXT_MAX) return sendJson(res, 400, { error: `write 1-${COMMENT_TEXT_MAX} characters or attach a screenshot` });

	try {
		const existing = await stat(plan.commentsPath).catch(() => null);
		if (existing && existing.size > COMMENTS_FILE_MAX_BYTES) return sendJson(res, 507, { error: 'comments file is full' });
		// A comment on an inbox item continues that item's trace. A comment on a document joins that document's waiting comment batch
		// (see fileCommentBatch) under the batch's trace, or a new trace when the batch has none (comments made before traces existed).
		const group = groupOf(doc);
		const waitingBatch = group ? plan.pendingStore.scan().find((item) => item.status === 'pending' && item.group === group.key) : null;
		const trace = (doc.startsWith('pending:') && plan.pendingStore.readItem(doc.slice('pending:'.length))?.trace) || waitingBatch?.trace || newTraceId();
		const record: CommentRecord = {
			type: 'comment',
			id: `c_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
			trace,
			doc,
			block: whole ? 0 : block,
			quote: whole ? '' : quote,
			...(whole ? { whole: true } : {}),
			...(row !== null ? { row } : {}),
			text,
			at: new Date().toISOString(),
		};
		// Screenshots: claim the uploads the comment names (all or nothing), then record their generated names.
		if (imageIds.length) {
			const claimed = claimUploads(plan.commentImagesDir, imageIds, record.id);
			if ('error' in claimed) return sendJson(res, claimed.status, { error: claimed.error });
			record.images = claimed.names;
		}
		await appendFile(plan.commentsPath, `${JSON.stringify(record)}\n`, 'utf8');
		recordComment(plan, record);
		appendTraceEvent(plan.traceRoot, { trace, plan: plan.id, actor: 'user', session: null, action: 'comment.add', target: doc, detail: `${text}${record.images ? ` [+${record.images.length} screenshot${record.images.length === 1 ? '' : 's'}]` : ''}` });
		plan.refreshTraces();
	plan.refreshAttachments();
		await plan.refreshComments({ force: true });
		const filed = group ? fileCommentBatch(plan, group, record, { join: true }) : null;
		return sendJson(res, 201, { id: record.id, ...(filed ? { reviewItem: filed } : {}) });
	} catch (err) {
		return sendJson(res, 500, { error: `could not save comment: ${errorMessage(err)}` });
	}
}


// POST /api/comments/edit: the user changes the text and screenshots of a comment of theirs. The log stays
// append-only: an `edit` record is folded onto the comment (see packages/core/src/storage/comments-core.ts). Only open comments on live
// items can change (a resolved one is answered; an archived item takes no comments).
export async function handleCommentEdit(ctx: DashboardContext, req: IncomingMessage, res: ServerResponse): Promise<void> {
	const body = await guardedJsonBody(req, res);
	if (!body) return;
	const page = pageFromRequest(ctx, body);
	if (!page) return sendJson(res, 400, { error: 'unknown plan or project' });
	const commentId = typeof body.id === 'string' ? body.id : '';
	const plan = (page.project ? ownerOnProjectPage(page, { commentId }) : sharedOwner(page, { commentId })) ?? page;
	const comment = typeof body.id === 'string' ? plan.comments.find((entry) => entry.id === body.id) : null;
	if (!comment) return sendJson(res, 404, { error: 'no such comment' });
	if (comment.status !== 'open') return sendJson(res, 409, { error: 'this comment is already resolved: write a new comment instead' });
	if (comment.doc.startsWith('pending:') && plan.pendingStore.readItem(comment.doc.slice('pending:'.length))?.status === 'done') {
		return sendJson(res, 409, { error: 'this item is archived: move it back to review before editing comments' });
	}
	const text = typeof body.text === 'string' ? body.text.trim() : comment.text;
	if (text.length > COMMENT_TEXT_MAX) return sendJson(res, 400, { error: `text must be at most ${COMMENT_TEXT_MAX} characters` });
	// Screenshots: keep a subset of the current ones, add claimed uploads, in all at most the per-comment limit.
	const current = comment.images ?? [];
	const keep: unknown[] = Array.isArray(body.keep) ? body.keep : current;
	const add: unknown[] = Array.isArray(body.images) ? body.images : [];
	if (plan !== page && add.length) return sendJson(res, 400, { error: 'screenshots are not supported on this doc here yet: comment from its own page' });
	if (!keep.every((name): name is string => typeof name === 'string' && current.includes(name))) return sendJson(res, 400, { error: 'keep can only name screenshots the comment already has' });
	if (keep.length + add.length > COMMENT_IMAGES_MAX) return sendJson(res, 400, { error: `at most ${COMMENT_IMAGES_MAX} screenshots per comment` });
	if (!text && keep.length + add.length === 0) return sendJson(res, 400, { error: 'a comment needs text or a screenshot' });
	try {
		const claimed = add.length ? claimUploads(plan.commentImagesDir, add, comment.id, { startAt: nextImageNumber(plan.commentImagesDir, comment.id) }) : { names: [] };
		if ('error' in claimed) return sendJson(res, claimed.status, { error: claimed.error });
		const images = [...keep, ...claimed.names];
		removeCommentImages(plan.commentImagesDir, comment.id, current.filter((name) => !keep.includes(name)));
		const at = new Date().toISOString();
		await appendFile(plan.commentsPath, `${JSON.stringify({ type: 'edit', id: comment.id, text, images, at })}\n`, 'utf8');
		recordComment(plan, { id: comment.id, doc: comment.doc, text }, true);
		appendTraceEvent(plan.traceRoot, { trace: comment.trace || newTraceId(), plan: plan.id, actor: 'user', session: null, action: 'comment.edit', target: comment.doc, detail: text || '(screenshots only)' });
		plan.refreshTraces();
		await plan.refreshComments({ force: true });
		// A comment batch still waiting for review shows the current text and screenshots.
		const group = groupOf(comment.doc);
		const filed = group ? fileCommentBatch(plan, group, comment) : null;
		return sendJson(res, 200, { id: comment.id, edited: at, ...(filed ? { reviewItem: filed } : {}) });
	} catch (err) {
		return sendJson(res, 500, { error: `could not save the edit: ${errorMessage(err)}` });
	}
}
