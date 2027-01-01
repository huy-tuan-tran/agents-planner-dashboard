// What the plan header keeps between snapshots: the clock the live indicator reads, the session buttons' busy flag and message, the update
// banner, the plan-status buttons' pending request, the comment badge's jump, and the prompt banner's way to the cards.

import { tick } from 'svelte';
import { S, currentPlan, pageId } from '../lib/state.svelte.ts';
import { pageRefOf } from '../lib/page-ref.ts';
import { hook } from '../lib/cli-text.ts';
import { errorMessage } from '../lib/format.ts';
import type { PlanStatus } from '@agent-planner/core/types/plans.ts';
import type { ChatControlReply, ChatStartReply, SessionReply, StatePayload } from '../lib/types.ts';
import { setCommentFilter } from '../comments/comment-state.svelte.ts';
import { live } from '../lib/live.svelte.ts';
import { chat } from '../chat/chat-state.svelte.ts';
import { leaveDetail, openDetail, showTab } from '../tabs/route.svelte.ts';
import { tabForComment } from '../tabs/tab-route.ts';
import { markDoneQuestion } from '../task-board/verify-view.ts';
import { buildCheck, commentJump, sessionReplyText } from './header-view.ts';
import type { SessionButton } from './header-view.ts';
import { url } from '../lib/base.ts';
import { JSON_HEADERS } from '../lib/post.ts';

const postJson = (path: string, body: object): Promise<Response> => fetch(path, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(body) });

// --- live indicator -------------------------------------------------------

class HeaderClock {
	now = $state(Date.now());
	/** False until the first tick: the markup says "connecting" until the connection reports anything. */
	ticked = $state(false);
}

export const headerClock = new HeaderClock();

/** Re-reads the clock, so the indicator's age moves on (every second, on every snapshot and on every connection change). */
export function tickLiveIndicator(): void {
	headerClock.now = Date.now();
	headerClock.ticked = true;
}

// --- update banner --------------------------------------------------------

class UpdateState {
	/** Once the server shows another build the banner stays: a reload is offered, never forced (a half-written draft would be lost). */
	available = $state(false);
}

export const updateState = new UpdateState();

export function checkBuild(payload: StatePayload): void {
	const next = buildCheck(S.loadedBuild, payload.build);
	S.loadedBuild = next.loaded;
	if (next.stale) updateState.available = true;
}

// --- comment badge ----------------------------------------------------------

/** The badge's click: opens what the first open comment is on (its detail page or its tab) and scrolls to the comment. */
export function jumpToFirstOpenComment(): void {
	const first = (live.payload?.comments ?? []).find((comment) => comment.status === 'open');
	if (!first) return;
	if (S.commentFilter === 'resolved') setCommentFilter('open');
	const jump = commentJump(first.doc);
	if (jump.kind === 'detail') openDetail(jump.type, jump.id);
	else showTab(tabForComment(jump.doc, S.activeTab));
	setTimeout(() => document.querySelector(`[data-comment-id="${CSS.escape(first.id)}"]`)?.scrollIntoView({ block: 'center' }), 150);
}

// --- main session buttons -------------------------------------------------

class SessionActions {
	busy = $state(false);
	/** The last answer ("working...", the server's message or its error); it stays until the next action. */
	message = $state('');
}

export const sessionActions = new SessionActions();

export async function runSessionAction(button: SessionButton): Promise<void> {
	sessionActions.busy = true;
	sessionActions.message = 'working...';
	let message: string;
	try {
		const res = await postJson(button.path, { ...pageRefOf(pageId), ...button.body });
		const reply: SessionReply & ChatStartReply & ChatControlReply = await res.json().catch(() => ({}));
		message = sessionReplyText(button, res.ok, res.status, reply);
	} catch (err) {
		message = errorMessage(err);
	}
	sessionActions.busy = false;
	sessionActions.message = message;
	// The chat shows the session that started or stopped without waiting for its next poll.
	if (button.path.startsWith(url('/api/chat/'))) chat.onPush();
}

/** The command that makes a session you already run this plan's main session. */
export const takeoverCommand = (id: string): string => `${hook('remind')} --register-main --plan ${id}`;

// --- plan status buttons ----------------------------------------------------

class StatusRequest {
	/** The button that was clicked, until the plan's status changes (or the request fails). */
	pending = $state<PlanStatus | null>(null);
}

export const statusRequest = new StatusRequest();

export async function changePlanStatus(target: PlanStatus): Promise<void> {
	// An open verify task gets a question first; the user's answer still wins.
	const question = target === 'done' ? markDoneQuestion(live.payload?.tasks ?? []) : null;
	if (question && !window.confirm(question)) return;
	statusRequest.pending = target;
	try {
		const res = await postJson(url('/api/plans/status'), { plan: currentPlan, status: target });
		if (!res.ok) statusRequest.pending = null;
	} catch {
		statusRequest.pending = null;
	}
}

// --- main session cards -------------------------------------------------------

/** The prompt banner's Answer it: opens the Main session tab (leaving a detail page) and brings its open cards into view. */
export async function showMainSessionCards(): Promise<void> {
	leaveDetail();
	showTab('main');
	await tick();
	(document.getElementById('chat-prompts') ?? document.getElementById('chat-section'))?.scrollIntoView({ block: 'start' });
}
