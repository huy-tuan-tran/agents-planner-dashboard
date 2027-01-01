// The two writes of the Brainstorm section (specs/core/routes-and-security.md, "Brainstorm routes"): POST /api/brainstorm/add adds an ask the user typed, and
// POST /api/brainstorm/move turns a question or review card waiting in Pending review into an ask (same id, trace and comments). Both are the user's own
// click and send no message to any session: an ask is answered by a session that finds it (`ask.ts`), never by a notice from here. The third write,
// Turn into a task (/api/brainstorm/transform), is the one that does tell the main session (the fourth notice).

import { ASK_LIVE_MAX, ASK_QUESTION_MAX, ASK_READY_ACTION, ASK_REOPEN_ACTION, ASK_TRANSFORM_REQUEST_ACTION, askTitle } from '@agent-planner/core/domain/ask.ts';
import { changelogRecord } from '@agent-planner/core/storage/comments-core.ts';
import { deleteAskCard } from '@agent-planner/core/storage/ask-delete.ts';
import { appendTraceEvent, newTraceId } from '@agent-planner/core/domain/trace.ts';
import { askRepoFolder, recordedBaseline } from '@agent-planner/core/integrations/ask-baseline.ts';
import { errorMessage } from '@agent-planner/core/storage/fs-safe.ts';
import { appendFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { gap } from '../config.ts';
import type { DashboardContext } from '../context.ts';
import type { PlanRuntime } from '../types.ts';
import { guardedJsonBody, sendJson } from '../http.ts';
import { pageFromRequest } from '../page-ref.ts';
import { dashboardEnv } from '../switches.ts';
import { sharedOwner } from '../shared-view.ts';
import { performTransformNotice } from './terminal.ts';

const ADD_MIN_GAP_MS = gap(1000);
/** Was this key's write made too recently? Each handler records its own, and only after the write succeeded. */
const tooFast = (ctx: DashboardContext, key: string): boolean => Date.now() - (ctx.limits.askAdd.get(key) ?? 0) < ADD_MIN_GAP_MS;

/** How every write here starts: the guarded body and the page it names. null once answered. */
async function pageRequest(ctx: DashboardContext, req: IncomingMessage, res: ServerResponse): Promise<{ body: Record<string, unknown>; page: PlanRuntime } | null> {
	const body = await guardedJsonBody(req, res);
	if (!body) return null;
	const page = pageFromRequest(ctx, body);
	if (!page) return (sendJson(res, 400, { error: 'unknown plan or project' }), null);
	return { body, page };
}

const itemIdOf = (body: Record<string, unknown>): string => (typeof body.id === 'string' ? body.id : '');
/** The runtime that holds the card a page shows: its own, or the global folder's or the project's for a shared one. */
const cardOwner = (page: PlanRuntime, body: Record<string, unknown>): PlanRuntime => sharedOwner(page, { itemId: itemIdOf(body) }) ?? page;

export async function handleBrainstormAdd(ctx: DashboardContext, req: IncomingMessage, res: ServerResponse): Promise<void> {
	const request = await pageRequest(ctx, req, res);
	if (!request) return;
	const { body, page } = request;
	const question = typeof body.question === 'string' ? body.question.trim() : '';
	const title = askTitle(question);
	if (!question || !title || question.length > ASK_QUESTION_MAX) return sendJson(res, 400, { error: `write a question of 1-${ASK_QUESTION_MAX} characters` });
	if (tooFast(ctx, page.id)) return sendJson(res, 429, { error: 'adding too fast: wait a moment' });
	if (page.pendingStore.scan().filter((item) => item.kind === 'ask' && item.status !== 'done').length >= ASK_LIVE_MAX) return sendJson(res, 409, { error: `too many open asks (${ASK_LIVE_MAX}): close or discard some first` });
	ctx.limits.askAdd.set(page.id, Date.now());
	try {
		const trace = newTraceId();
		const id = page.pendingStore.addItem({ kind: 'ask', title, body: question, trace, session: 'dashboard-server' });
		// The read-only baseline is HEAD and a digest of the working tree of the repo as it is when the ask is added (file lists and stats, never `git status` or a diff from the server).
		page.pendingStore.recordAsk(id, { baseline: await recordedBaseline(askRepoFolder({ base: ctx.dataDir, scope: page.id, fallback: ctx.repoRoot, env: dashboardEnv(ctx) }), ctx.dataDir) });
		appendTraceEvent(page.traceRoot, { trace, plan: page.id, actor: 'user', session: null, action: 'item.add', target: `pending:${id}`, detail: `ask: ${title}` });
		page.refreshTraces();
		page.refreshPending();
		return sendJson(res, 201, { id, trace });
	} catch (err) {
		console.error('[dashboard] brainstorm add failed:', errorMessage(err));
		return sendJson(res, 500, { error: 'could not add the ask' });
	}
}

export async function handleBrainstormMove(ctx: DashboardContext, req: IncomingMessage, res: ServerResponse): Promise<void> {
	const request = await pageRequest(ctx, req, res);
	if (!request) return;
	const { body, page } = request;
	const plan = cardOwner(page, body);
	try {
		const moved = plan.pendingStore.convertToAsk(body.id);
		if (!moved.ok) return sendJson(res, moved.status, { error: moved.error });
		const repo = plan.pendingStore.readItem(moved.id)?.repo;
		plan.pendingStore.recordAsk(moved.id, { baseline: await recordedBaseline(askRepoFolder({ base: ctx.dataDir, scope: plan.id, repo, fallback: ctx.repoRoot, env: dashboardEnv(ctx) }), ctx.dataDir) });
		appendTraceEvent(plan.traceRoot, { trace: moved.trace || 'tr_legacy', plan: plan.id, actor: 'user', session: null, action: 'item.brainstorm', target: `pending:${moved.id}`, detail: moved.title });
		plan.refreshTraces();
		return sendJson(res, 200, { id: moved.id, kind: 'ask' });
	} catch (err) {
		console.error('[dashboard] brainstorm move failed:', errorMessage(err));
		return sendJson(res, 500, { error: 'could not move the card' });
	} finally {
		plan.refreshPending();
	}
}

/**
 * The user's Turn into a task on an ask: stamps the request on the card (`askTransformRequested`, written here only) and moves the card to pickup, as Move to
 * pickup does. Then it tells the registered main session one fixed sentence (performTransformNotice; a failed delivery never undoes the move): `ask.ts transform` finds the stamp and the matching user trace line, and the hook line in the session's
 * next reminder says so. The button is the user's words; the typed phrase stays a fallback in the CLI.
 */
export async function handleBrainstormTransform(ctx: DashboardContext, req: IncomingMessage, res: ServerResponse): Promise<void> {
	const request = await pageRequest(ctx, req, res);
	if (!request) return;
	const { body, page } = request;
	const plan = cardOwner(page, body);
	const limitKey = `transform:${plan.id}`;
	if (tooFast(ctx, limitKey)) return sendJson(res, 429, { error: 'asking too fast: wait a moment' });
	try {
		const result = plan.pendingStore.requestAskTransform(body.id);
		if (!result.ok) return sendJson(res, result.status, { error: result.error });
		ctx.limits.askAdd.set(limitKey, Date.now());
		appendTraceEvent(plan.traceRoot, { trace: result.trace || 'tr_legacy', plan: plan.id, actor: 'user', session: null, action: ASK_TRANSFORM_REQUEST_ACTION, target: `pending:${result.id}`, detail: `${result.at} ${result.title}` });
		plan.refreshTraces();
		// The notice comes only after the card is stamped and in pickup; a failed delivery leaves it there (the next-message hook still shows it).
		const notice = await performTransformNotice(plan, { id: result.id, trace: result.trace || '' }).catch((err) => ({ status: 500, body: { error: errorMessage(err) } }));
		const notified = notice.status === 200;
		return sendJson(res, 200, { id: result.id, requestedAt: result.at, notified, ...(notified ? {} : { notifyError: 'error' in notice.body ? notice.body.error : undefined }) });
	} catch (err) {
		console.error('[dashboard] brainstorm transform request failed:', errorMessage(err));
		return sendJson(res, 500, { error: 'could not record the request' });
	} finally {
		plan.refreshPending();
	}
}

/**
 * The user's Delete on an ask (2026-12-09: "ask card delete should remove entirely, only archive ask card transform to task"): the ask and its comments are removed
 * for good, with one user trace line (id, title, reason) as the record. The user's own click, guarded, and loopback only (`NETWORK_LOCAL_ONLY`): a hard delete is
 * never reachable from the network view. An ask in pickup for a Turn into a task request, an archived ask and a card that is not an ask are refused. No message
 * goes to any session.
 */
export async function handleBrainstormDelete(ctx: DashboardContext, req: IncomingMessage, res: ServerResponse): Promise<void> {
	const request = await pageRequest(ctx, req, res);
	if (!request) return;
	const { body, page } = request;
	const plan = cardOwner(page, body);
	const limitKey = `delete:${plan.id}:${itemIdOf(body)}`;
	if (tooFast(ctx, limitKey)) return sendJson(res, 429, { error: 'deleting too fast: wait a moment' });
	try {
		const before = plan.pendingStore.readItem(body.id);
		if (!before || before.kind !== 'ask') return sendJson(res, before ? 400 : 404, { error: before ? `${before.id} is a ${before.kind}, not an ask` : 'no such ask' });
		// Keep: the user's click clears a delete request the Brainstorm session left on the card. Nothing is deleted.
		if (body.keep === true) {
			const cleared = plan.pendingStore.requestAskDelete(before.id, '');
			if (!cleared.ok) return sendJson(res, cleared.status, { error: cleared.error });
			ctx.limits.askAdd.set(limitKey, Date.now());
			appendTraceEvent(plan.traceRoot, { trace: before.trace || 'tr_legacy', plan: plan.id, actor: 'user', session: null, action: 'item.delete-kept', target: `pending:${before.id}`, detail: `"${before.title}": the user kept it${before.askDeleteReason ? ` (request: ${before.askDeleteReason})` : ''}` });
			plan.refreshTraces();
			plan.refreshPending();
			return sendJson(res, 200, { id: before.id, kept: true });
		}
		// A delete request binds to the content it was made about: once the card changed (an edit, an answer, a fold), the click is refused; the user's fresh Confirm delete
		// (restamp) re-binds it to what the card says now, and the click after that deletes.
		if (before.askDeleteRequested && (before.askDeleteStamp ?? '') !== (before.edited || before.created)) {
			if (body.restamp !== true) return sendJson(res, 409, { changed: true, error: 'the card changed since the delete was requested: confirm again to delete what it says now' });
			const restamped = plan.pendingStore.restampAskDelete(before.id);
			if (!restamped.ok) return sendJson(res, restamped.status, { error: restamped.error });
			plan.refreshPending();
			return sendJson(res, 200, { id: before.id, restamped: true });
		}
		const deleted = deleteAskCard({ store: plan.pendingStore, root: plan.traceRoot, commentsPath: plan.commentsPath, id: before.id });
		if (!deleted.ok) return sendJson(res, deleted.status, { error: deleted.error });
		ctx.limits.askAdd.set(limitKey, Date.now());
		appendTraceEvent(plan.traceRoot, { trace: deleted.trace || 'tr_legacy', plan: plan.id, actor: 'user', session: null, action: 'item.delete', target: `pending:${deleted.id}`, detail: `"${deleted.title}": gate: the user's click${before.askDeleteRequested ? ` (confirmed the Brainstorm session's request: ${before.askDeleteReason || 'no reason'})` : ''}` });
		await plan.refreshComments({ force: true });
		plan.refreshTraces();
		plan.refreshPending();
		return sendJson(res, 200, { id: deleted.id, deleted: true, comments: deleted.comments });
	} catch (err) {
		console.error('[dashboard] ask delete failed:', errorMessage(err));
		return sendJson(res, 500, { error: 'could not delete the ask' });
	}
}

/**
 * The user's Mark ready / Reopen on an ask (2026-12-09: "only my click or my words"): `status: 'ready'` or `'open'`. The user's own click, guarded, and loopback only
 * (`NETWORK_LOCAL_ONLY`): the one route that marks a card ready besides the user's words in the Brainstorm chat (`ask.ts ready`, `ask-card.ts ready`). One user trace
 * line and one history note on the card; no message goes to any session. A card that is not a live ask, or waits in pickup for a Turn into a task, is refused.
 */
export async function handleBrainstormReady(ctx: DashboardContext, req: IncomingMessage, res: ServerResponse): Promise<void> {
	const request = await pageRequest(ctx, req, res);
	if (!request) return;
	const { body, page } = request;
	if (body.status !== 'ready' && body.status !== 'open') return sendJson(res, 400, { error: 'status is ready or open' });
	const status = body.status;
	const plan = cardOwner(page, body);
	const limitKey = `ready:${plan.id}:${status}:${itemIdOf(body)}`;
	if (tooFast(ctx, limitKey)) return sendJson(res, 429, { error: 'changing too fast: wait a moment' });
	try {
		const result = plan.pendingStore.setAskStatus(body.id, { status, by: 'user' });
		if (!result.ok) return sendJson(res, result.status, { error: result.error });
		ctx.limits.askAdd.set(limitKey, Date.now());
		if (result.changed) {
			const note = status === 'ready' ? 'Marked ready to task by you: the discussion is settled.' : 'Reopened by you: still being discussed.';
			const at = new Date().toISOString();
			appendFileSync(plan.commentsPath, `${JSON.stringify(changelogRecord({ item: result.id, trace: result.trace, session: 'user', at, parts: [status === 'ready' ? 'ready to task' : 'open'], note }))}\n`);
			appendTraceEvent(plan.traceRoot, { trace: result.trace || 'tr_legacy', plan: plan.id, actor: 'user', session: null, action: status === 'ready' ? ASK_READY_ACTION : ASK_REOPEN_ACTION, target: `pending:${result.id}`, detail: `"${result.title}": ${note}`.slice(0, 190) });
			await plan.refreshComments({ force: true });
			plan.refreshTraces();
		}
		return sendJson(res, 200, { id: result.id, status, changed: result.changed });
	} catch (err) {
		console.error('[dashboard] ask status failed:', errorMessage(err));
		return sendJson(res, 500, { error: 'could not change the ask status' });
	} finally {
		plan.refreshPending();
	}
}
