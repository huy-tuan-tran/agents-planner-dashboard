// The review inbox writes: comment batches (one review item per commented document) and POST /api/pending/move
// (pending -> pickup, back to review, discard, or close: the user marks an item complete, which also tells the main session once).

import { isAddonOnCached } from '@agent-planner/core/domain/addon-switch.ts';
import { buildBatch, commentsOfItem, groupOf, inBatch } from '@agent-planner/core/domain/comment-groups.ts';
import { describeTarget } from '@agent-planner/core/storage/comments-core.ts';
import { appendTraceEvent } from '@agent-planner/core/domain/trace.ts';
import { guardedJsonBody, sendJson } from '../http.ts';
import { projectRuntimeOf, sharedOwner } from '../shared-view.ts';
import { markTakeReopened } from '../addons/installed.ts';
import { pageFromRequest } from '../page-ref.ts';
import { approvalDigest, checkClick, clickKey, releaseClick, spendClick } from '@agent-planner/core/storage/approval-click.ts';
import { projectScope } from '@agent-planner/core/storage/locations.ts';
import { readRegistry, rolesOf } from '@agent-planner/core/storage/sessions.ts';
import { appendFile } from 'node:fs/promises';
import path from 'node:path';
import { pushActivity } from '../state.ts';
import type { DashboardContext } from '../context.ts';
import { retryHandoff } from './handoff.ts';
import { endRun } from '../handoff/runner.ts';
import type { Listener } from '../listener.ts';
import { COMPLETE_MIN_GAP_MS, performApproveNotice, performCompleteNotice, performCompleteSessionNotice } from './terminal.ts';
import { errorMessage } from '@agent-planner/core/storage/fs-safe.ts';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Comment, CommentGroup } from '@agent-planner/core/types/comments.ts';
import type { LocatedItem, MoveResult, ReviewMoveResult } from '@agent-planner/core/types/review-items.ts';
import type { JsonBody } from '../http.ts';
import type { PlanRuntime } from '../types.ts';

/**
 * Rewrites the waiting review item of `comment`'s document batch after the comment was added or edited, or files a new one. The item is the
 * waiting batch the comment is already in (by trace, or as a member the start-up backfill filed), or with `join` (a new comment) the
 * document's waiting batch whatever its trace, which then lists the comment as a member. -> the item id
 */
export function fileCommentBatch(plan: PlanRuntime, group: CommentGroup, comment: Pick<Comment, 'id' | 'doc' | 'trace'>, { join = false } = {}): string | undefined {
	const waiting = plan.pendingStore.scan().filter((item) => item.status === 'pending' && item.group === group.key);
	const existing = waiting.find((item) => inBatch(comment, item)) ?? (join ? waiting[0] : undefined);
	const members = existing ? (inBatch(comment, existing) ? existing.members : [...existing.members, comment.id]) : [];
	const trace = existing ? existing.trace : comment.trace;
	const comments = plan.comments.filter((entry) => inBatch(entry, { group: group.key, trace: trace ?? '', members }));
	const planLines = plan.planDoc ? plan.planDoc.content.split('\n') : null;
	const { title, body } = buildBatch({ label: group.label, planId: plan.id, comments, describe: (doc) => describeTarget(doc, plan.state, planLines), imagePath: (entry, name) => path.relative(plan.ctx.repoRoot, path.join(plan.commentImagesDir, entry.id, name)) });
	let id = existing?.id;
	if (existing) {
		plan.pendingStore.updatePendingItem(existing.id, { title, body, members });
	} else {
		id = plan.pendingStore.addItem({ kind: 'comments', title, body, trace, session: 'dashboard-server', group: group.key });
		// A comment made before traces existed gives the item no trace to record it under (a line without one is dropped by every reader).
		if (trace) appendTraceEvent(plan.traceRoot, { trace, plan: plan.id, actor: 'daemon', session: null, action: 'item.add', target: `pending:${id}`, detail: `comment batch: ${title}` });
		plan.refreshTraces();
	}
	plan.refreshPending();
	return id;
}

// Open comments made before comment batches existed (or any that ended up in no batch) are filed once
// when the server starts: into the waiting batch of their document, or a new one that takes the first
// comment's own trace (so that comment's trace now leads to the batch). Returns the number filed.
export function backfillCommentBatches(plan: PlanRuntime): number {
	// Every card, archived ones too: a comment whose batch was archived is not an orphan (runs once at the server's start).
	const items = plan.pendingStore.scanWithArchive();
	const orphans = plan.comments.filter((comment) => comment.status === 'open' && groupOf(comment.doc) && !items.some((item) => inBatch(comment, item)));
	const byGroup = new Map<string, { group: CommentGroup; comments: Comment[] }>();
	for (const comment of orphans) {
		const group = groupOf(comment.doc);
		if (!group) continue;
		const batch = byGroup.get(group.key);
		if (batch) batch.comments.push(comment);
		else byGroup.set(group.key, { group, comments: [comment] });
	}
	for (const { group, comments } of byGroup.values()) {
		const waiting = items.find((item) => item.status === 'pending' && item.group === group.key);
		// Every batch holds at least the comment that created it.
		const trace = waiting?.trace ?? comments[0]?.trace;
		const members = [...new Set([...(waiting?.members ?? []), ...comments.filter((comment) => comment.trace !== trace).map((comment) => comment.id)])];
		const planLines = plan.planDoc ? plan.planDoc.content.split('\n') : null;
		const all = plan.comments.filter((comment) => groupOf(comment.doc)?.key === group.key && (comment.trace === trace || members.includes(comment.id)));
		const { title, body } = buildBatch({ label: group.label, planId: plan.id, comments: all, describe: (doc) => describeTarget(doc, plan.state, planLines), imagePath: (comment, name) => path.relative(plan.ctx.repoRoot, path.join(plan.commentImagesDir, comment.id, name)) });
		if (waiting) plan.pendingStore.updatePendingItem(waiting.id, { title, body, members });
		else {
			const id = plan.pendingStore.addItem({ kind: 'comments', title, body, trace, session: 'dashboard-server', group: group.key, members });
			// As in fileCommentBatch: no trace line for a batch of comments made before traces existed.
			if (trace !== undefined) appendTraceEvent(plan.traceRoot, { trace, plan: plan.id, actor: 'daemon', session: null, action: 'item.add', target: `pending:${id}`, detail: `comment batch (earlier comments): ${title}` });
		}
	}
	if (byGroup.size) {
		plan.refreshPending();
		plan.refreshTraces();
	}
	return orphans.length;
}

// The user marks an item complete ("approved, nothing to change"), from Pending review or Picked up. The item goes to (or stays in) Ready for
// pickup marked `user-complete` with the optional note, its open comments are resolved with it (without `closeComments: true` the call is refused
// with 409 and the count, so nothing is dropped silently), and the main session is sent its own one fixed sentence (performCompleteNotice; the user
// asked for this: the dashboard types it right away). The main session checks the item and archives it with `pending.ts done`. If it cannot be
// reached (no live registered session, rate limit) the item simply waits in Ready for pickup and the reminder/Stop hooks show it as before.
// Who picked a global item up: the plan or the project whose registered main session said so (`pending.ts pickup <id> --global`), or null while
// nobody has. A project's runtime is told like a plan's: performCompleteNotice reaches the project's main session for it.
const claimingPlan = (shared: PlanRuntime, itemId: string): PlanRuntime | null => {
	const session = shared.pending.find((item) => item.id === itemId)?.working?.session;
	if (!session) return null;
	const { ctx } = shared;
	const [role] = rolesOf(readRegistry(ctx.stateDir), session);
	if (role?.kind === 'plan') return ctx.plans.get(role.id) ?? null;
	if (role?.kind === 'project') return ctx.live.projects.get(projectScope(role.id)) ?? null;
	return null;
};

async function completeByUser(plan: PlanRuntime, item: LocatedItem | null, body: JsonBody, res: ServerResponse, listener: Listener): Promise<void> {
	if (!item) return sendJson(res, 404, { error: 'no such item' });
	// Complete on a failed handoff card runs it again: it asks nothing of open comments, and it is the only Complete an unfinished one takes.
	if (item.kind === 'handoff' && item.status !== 'done') return retryHandoff(plan, item, res, listener);
	if (item.status === 'done') return sendJson(res, 409, { error: `already archived${item.outcome ? ` (${item.outcome})` : ''}` });
	if (item.outcome === 'user-complete') return sendJson(res, 409, { error: 'already marked complete: waiting for the main session to archive it' });
	// Single flight per item: the checks above and the write below are not atomic (a refresh is awaited between), so a request that arrives while
	// another one for the same item runs is answered as the item already marked complete, and the main session is told at most once.
	const key = `${plan.id}:${item.id}`;
	const { completing } = plan.ctx;
	if (completing.has(key)) return sendJson(res, 409, { error: 'already marked complete: waiting for the main session to archive it' });
	completing.add(key);
	try {
		return await completeByUserOnce(plan, item, body, res);
	} finally {
		completing.delete(key);
	}
}

/**
 * POST /api/pending/click-proof {plan|project, id, root, digest[, action: check|consume|release, token]}: whether THIS server process took the user's Complete click on that review item
 * of the owner whose folder is `root`, with the card's words as they were at the click (`digest`, approvalDigest of the card merge.ts read), and no merge used it yet
 * (loopback only). A check that says `clicked` also leases the click and returns a token (checkClick); `consume` with the token spends it, `release` gives it back. `merge.ts --approved` asks it instead of trusting a trace line, which any session with a shell can append.
 * The answer comes from memory that only the click route writes.
 */
export async function handleClickProof(ctx: DashboardContext, req: IncomingMessage, res: ServerResponse): Promise<void> {
	const body = await guardedJsonBody(req, res);
	if (!body) return;
	const page = pageFromRequest(ctx, body);
	if (!page) return sendJson(res, 400, { error: 'unknown plan or project' });
	if (typeof body.id !== 'string' || typeof body.root !== 'string' || typeof body.digest !== 'string') return sendJson(res, 400, { error: 'id, root and digest are needed' });
	const click = ctx.userClicks.get(clickKey(body.root, body.id));
	const now = Date.now();
	const token = typeof body.token === 'string' ? body.token : '';
	if (body.action === 'consume') return sendJson(res, 200, { clicked: click !== undefined && click.digest === body.digest && spendClick(click, token, now) });
	if (body.action === 'release') return sendJson(res, 200, { released: releaseClick(click, token, now) });
	return sendJson(res, 200, checkClick(click, body.digest, now));
}

async function completeByUserOnce(plan: PlanRuntime, item: LocatedItem, body: JsonBody, res: ServerResponse): Promise<void> {
	const note = String(body.note ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);
	await plan.refreshComments({ force: true }); // the cached list is up to 2 s old: a comment just written must count
	const open = commentsOfItem(plan.comments, item).filter((comment) => comment.status === 'open');
	if (open.length && body.closeComments !== true) return sendJson(res, 409, { error: `${open.length} open comment${open.length === 1 ? '' : 's'} on this item would be completed with it`, openComments: open.length });
	// A session summary is read, not acted on: Complete archives it as read and tells no session.
	const readOnly = item.kind === 'summary';
	const result = readOnly ? plan.pendingStore.markRead(item.id, { note }) : plan.pendingStore.completeByUser(item.id, { note });
	if (!result.ok) return sendJson(res, result.status, { error: result.error });
	plan.ctx.userClicks.set(clickKey(plan.traceRoot, item.id), { at: new Date().toISOString(), digest: approvalDigest(item, plan.traceRoot), consumed: false });
	if (open.length) {
		const at = new Date().toISOString();
		await appendFile(plan.commentsPath, `${open.map((comment) => JSON.stringify({ type: 'resolve', id: comment.id, note: 'completed by the user together with its review item', at, session: 'user', trace: item.trace })).join('\n')}\n`, 'utf8');
		await plan.refreshComments({ force: true });
	}
	appendTraceEvent(plan.traceRoot, { trace: item.trace || 'tr_legacy', plan: plan.id, actor: 'user', session: null, action: 'item.complete', target: `pending:${item.id}`, detail: `${item.title}${note ? `: ${note}` : ''}${open.length ? ` (${open.length} open comment(s) completed)` : ''}`.slice(0, 190) });
	pushActivity(plan.ctx, { kind: 'complete', plan: plan.id, text: `${plan.ctx.plans.size > 1 ? `[${plan.id}] ` : ''}You marked complete: ${item.title}` });
	plan.refreshTraces();
	plan.refreshPending();
	if (readOnly) return sendJson(res, 200, { id: item.id, completed: true, closedComments: open.length, notified: false, read: true });
	// A global item has no main session of its own: only the session that picked it up is told (the item.picked-up mark's session), never the
	// one that handles its plan meanwhile. Nobody has: the reminders show it to every main session.
	const pickedBy = plan.global ? plan.pending.find((entry) => entry.id === item.id)?.working?.session : undefined;
	const claimant = plan.global ? claimingPlan(plan, item.id) : plan;
	const notice = claimant ? await performCompleteNotice(claimant, [item.id], { global: plan.global, ...(pickedBy && { onlySession: pickedBy }) }) : { status: 409, body: { error: 'no main session has picked it up yet: it will see it in its next reminder' } };
	const notified = notice.status === 200;
	return sendJson(res, 200, { id: item.id, completed: true, closedComments: open.length, notified, ...(notified ? {} : { notifyError: 'error' in notice.body ? notice.body.error : undefined }) });
}

/**
 * The user's Complete session on a session summary card (POST /api/pending/complete-session, loopback only: it types a notice into the main session).
 * It stamps `completeSessionRequested` on the card (the card stays in Pending review, shown as "Completing session"), writes a user trace line, then tells the
 * registered main session one fixed sentence (performCompleteSessionNotice; a failed delivery never undoes the stamp). `resend: true` tells it again for a
 * card already stamped (after a failed delivery), under the same rate gap. Only a summary; the main session closes the card with `remind.ts --complete-summary`.
 */
export async function handleCompleteSession(ctx: DashboardContext, req: IncomingMessage, res: ServerResponse): Promise<void> {
	const body = await guardedJsonBody(req, res);
	if (!body) return;
	const page = pageFromRequest(ctx, body);
	if (!page) return sendJson(res, 400, { error: 'unknown plan or project' });
	const plan = sharedOwner(page, { itemId: typeof body.id === 'string' ? body.id : '' }) ?? page;
	const limitKey = `complete-session:${plan.id}`;
	if (Date.now() - (ctx.limits.askAdd.get(limitKey) ?? 0) < COMPLETE_MIN_GAP_MS) return sendJson(res, 429, { error: 'asking too fast: wait a moment' });
	try {
		const before = plan.pendingStore.readItem(body.id);
		let result: { ok: true; status: number; id: string; title: string; trace: string; at: string } | { ok: false; status: number; error: string };
		if (body.resend === true && before?.kind === 'summary' && before.completeSessionRequested && before.status !== 'done') result = { ok: true, status: 200, id: before.id, title: before.title, trace: before.trace, at: before.completeSessionRequested };
		else result = plan.pendingStore.requestCompleteSession(body.id);
		if (!result.ok) return sendJson(res, result.status, { error: result.error });
		ctx.limits.askAdd.set(limitKey, Date.now());
		if (body.resend !== true) appendTraceEvent(plan.traceRoot, { trace: result.trace || 'tr_legacy', plan: plan.id, actor: 'user', session: null, action: 'complete-session.request', target: `pending:${result.id}`, detail: `${result.at} ${result.title}`.slice(0, 190) });
		plan.refreshTraces();
		const notice = await performCompleteSessionNotice(plan, { id: result.id, trace: result.trace || '' }).catch((err) => ({ status: 500, body: { error: errorMessage(err) } }));
		const notified = notice.status === 200;
		return sendJson(res, 200, { id: result.id, requestedAt: result.at, notified, ...(notified ? {} : { notifyError: 'error' in notice.body ? notice.body.error : undefined }) });
	} catch (err) {
		console.error('[dashboard] complete session request failed:', errorMessage(err));
		return sendJson(res, 500, { error: 'could not record the request' });
	} finally {
		plan.refreshPending();
	}
}

export async function handlePendingMove(ctx: DashboardContext, req: IncomingMessage, res: ServerResponse, listener: Listener): Promise<void> {
	const body = await guardedJsonBody(req, res);
	if (!body) return;
	// A plan page moves its own items and those it shares (a global or a project item); the project page moves the project's own.
	const page = pageFromRequest(ctx, body);
	if (!page) return sendJson(res, 400, { error: 'unknown plan or project' });
	const plan = sharedOwner(page, { itemId: typeof body.id === 'string' ? body.id : '' }) ?? page;
	try {
		const before = plan.pendingStore.readItem(body.id);
		if (body.to === 'close') return await completeByUser(plan, before, body, res, listener);
		// An ask is deleted, never archived as discarded, and only by POST /api/brainstorm/delete (loopback only: the network view cannot hard delete).
		if (body.to === 'discard' && before?.kind === 'ask') return sendJson(res, 400, { error: 'an ask is removed with Delete (POST /api/brainstorm/delete), not discarded' });
		if (body.to === 'discard') {
			const result = plan.pendingStore.discard(body.id);
			// Discard cancels a handoff: nothing more is typed, stopped or started for it.
			if (result.ok && before?.kind === 'handoff') endRun(ctx, result.id);
			if (!result.ok) return sendJson(res, result.status, { error: result.error });
			// A discarded comment batch takes its comments with it: they are closed (resolve records, same file).
			let closed = 0;
			if (result.kind === 'comments') {
				const lines = plan.comments
					.filter((comment) => comment.status === 'open' && inBatch(comment, result))
					.map((comment) => JSON.stringify({ type: 'resolve', id: comment.id, note: 'discarded by the user together with its review item', at: new Date().toISOString(), session: 'user', trace: result.trace }));
				if (lines.length) await appendFile(plan.commentsPath, `${lines.join('\n')}\n`, 'utf8');
				closed = lines.length;
				await plan.refreshComments({ force: true });
			}
			appendTraceEvent(plan.traceRoot, { trace: result.trace || 'tr_legacy', plan: plan.id, actor: 'user', session: null, action: 'item.discard', target: `pending:${result.id}`, detail: `${result.title}${closed ? ` (${closed} comment${closed === 1 ? '' : 's'} closed)` : ''}` });
			pushActivity(ctx, { kind: 'discard', plan: plan.id, text: `${ctx.plans.size > 1 ? `[${plan.id}] ` : ''}You discarded: ${result.title}` });
			plan.refreshTraces();
			return sendJson(res, 200, { id: result.id, movedAt: result.at, discarded: true });
		}
		const result: MoveResult | ReviewMoveResult = body.to === 'review' ? plan.pendingStore.moveToReview(body.id) : body.to === undefined || body.to === 'pickup' ? plan.pendingStore.moveToPickup(body.id) : { ok: false, status: 400, error: 'to must be "pickup", "review" or "discard"' };
		if (!result.ok) return sendJson(res, result.status, { error: result.error });
		const restored = 'from' in result && result.from === 'done';
		// A card autopilot took, moved back by the user: its take in the switch file is marked reopened (nothing is sent to a session: the task going
		// back to waiting-user is the session's own step, told by a hook line).
		const reopenedFromAutopilot = body.to === 'review' && restored && before?.outcome === 'autopilot';
		const projectId = plan.project || projectRuntimeOf(plan)?.project || '';
		if (reopenedFromAutopilot && projectId) markTakeReopened(ctx, projectId, result.id);
		appendTraceEvent(plan.traceRoot, { trace: before?.trace || 'tr_legacy', plan: plan.id, actor: 'user', session: null, action: body.to === 'review' ? 'item.review' : 'item.pickup', target: `pending:${result.id}`, detail: `${before?.title ?? ''}${body.to === 'review' && restored ? ' (restored from the archive)' : ''}${reopenedFromAutopilot ? ' (reopened from autopilot)' : ''}` });
		plan.refreshTraces();
		// Approve: the user's move of an improvement ticket to pickup also tells the main session (the third approved exception). Moving back to
		// review, or any other kind of item, sends nothing; so does a ticket while the improvement add-on is off (specs/addons/improvement.md).
		if (body.to !== 'review' && before?.kind === 'ticket' && before.status === 'pending' && isAddonOnCached('improvement', plan.ctx.dataDir)) {
			const notice = await performApproveNotice(plan, { id: result.id, improves: before.improves, trace: before.trace });
			const notified = notice.status === 200;
			return sendJson(res, 200, { id: result.id, movedAt: result.at, notified, ...(notified ? {} : { notifyError: 'error' in notice.body ? notice.body.error : undefined }) });
		}
		return sendJson(res, 200, { id: result.id, movedAt: result.at });
	} catch (err) {
		console.error('[dashboard] pending move failed:', errorMessage(err));
		return sendJson(res, 500, { error: 'could not move item' });
	} finally {
		plan.refreshPending();
	}
}

// A version string for the UI files: when the files change (a rebuild, an edit) or the server is
// restarted, open pages notice and offer a reload instead of running old scripts against new data.
