// A running chat session's own session commands, typed in its chat box: /clear (POST /api/chat/clear) stops the chat host and starts a fresh
// chat session for the same owner, and /resume lists the earlier conversations of the owner's repo folder (GET /api/chat/conversations) and
// continues the one picked (POST /api/chat/resume-conversation). Each POST is the user's own send or click: it acts only on a chat session that
// runs, is guarded, rate limited with Start and traced under tr_chat; nothing here runs on its own. The start and stop themselves are
// terminal.ts's (the chat host pool, the main-session prompt), read from here only.

import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { chatHostKey } from '@agent-planner/core/integrations/daemon.ts';
import { resumeFolder } from '@agent-planner/core/storage/resume-folder.ts';
import { SESSION_ID_RE, defaultProjectsDir, mainSessionLiveness, peerOfSession, readRegistry, resolveMainSession, rolesOf } from '@agent-planner/core/storage/sessions.ts';
import type { MainSessionEntry, MainSessionOwner } from '@agent-planner/core/types/sessions.ts';
import type { DashboardContext } from '../../../context.ts';
import { guardedJsonBody, sendJson } from '../../../http.ts';
import { pageFromQuery, pageFromRequest, unknownPage } from '../../../page-ref.ts';
import { pushPlansSummary } from '../../../payload.ts';
import { pushActivity } from '../../../state.ts';
import { chatEngineOn, engineOffError, sessionStartEnabled } from '../../../switches.ts';
import type { PlanRuntime } from '../../../types.ts';
import type { ChatDelivery } from '../chat-host/client.ts';
import { listConversations, type ChatConversation } from '../chat-host/conversations.ts';
import { CHAT_START_MIN_GAP_MS, CONFIRM_MS, chatHostsOf, sessionPrompt, stopChatSession, userTrace } from '../../../routes/terminal.ts';

const CHAT_START_OFF = 'starting chat sessions from the dashboard is disabled (DASHBOARD_SESSION_START=off)';

/** GET /api/chat/conversations: the picker's list; `current` is the running chat session's id, so the page marks it. */
export interface ChatConversationsReply {
	conversations: ChatConversation[];
	current: string | null;
}

/** POST /api/chat/clear and /api/chat/resume-conversation: the session that now runs (its first 8 characters, as Start answers). */
export interface ChatSessionSwitchReply {
	started: true;
	session: string;
	/** Set when the new session started but its first prompt was not delivered: the user sends it again. */
	promptError?: string;
}

/** The session the page's chat shows (its handler: a plan's own session, else its project's), as the chat routes act on it. */
function handlerOwner(ctx: DashboardContext, page: PlanRuntime): { owner: MainSessionOwner; entry: MainSessionEntry | undefined } {
	if (page.project) return { owner: { kind: 'project', id: page.project }, entry: readRegistry(ctx.stateDir).projects[page.project] };
	const handler = resolveMainSession(ctx.dataDir, ctx.stateDir, page.id);
	return handler ? { owner: handler.owner, entry: handler.entry } : { owner: { kind: 'plan', id: page.id }, entry: undefined };
}

/** The folder the owner's chat host resumes in, so the list holds only conversations a resume there can continue. */
const conversationFolder = (ctx: DashboardContext, owner: MainSessionOwner, entry: MainSessionEntry | undefined): string => resumeFolder(ctx.dataDir, owner, entry?.cwd, ctx.repoRoot).folder;

/**
 * The switch that runs for an owner is held on ctx.limits.chatStart under `switching:<owner key>` for the whole of switchSession, so a second
 * /clear or /resume from any page of that owner is refused instead of stopping the host the first one just started.
 */
const switchingKey = (owner: MainSessionOwner): string => `switching:${chatHostKey(owner)}`;
const switchRunning = (ctx: DashboardContext, owner: MainSessionOwner): boolean => ctx.limits.chatStart.has(switchingKey(owner));
const SWITCH_RUNNING = 'a /clear or /resume is still running for this chat session: wait for it';

type Checked = { page: PlanRuntime; owner: MainSessionOwner; entry: MainSessionEntry | undefined; running: string; body: Record<string, unknown> };

/** What both POSTs check first: the guards, the switches, the page, the rate limit, and a chat session that runs. -> null once answered. */
async function checkedRequest(ctx: DashboardContext, req: IncomingMessage, res: ServerResponse): Promise<Checked | null> {
	const body = await guardedJsonBody(req, res);
	if (!body) return null;
	if (!chatEngineOn(ctx)) return (sendJson(res, 404, { error: engineOffError(ctx) }), null);
	if (!sessionStartEnabled(ctx)) return (sendJson(res, 403, { error: CHAT_START_OFF }), null);
	const page = pageFromRequest(ctx, body);
	if (!page) return (sendJson(res, 400, { error: unknownPage(body) }), null);
	const { owner, entry } = handlerOwner(ctx, page);
	const host = await chatHostsOf(ctx).ensure(owner);
	const running = host?.status?.sessionId;
	if (!running) return (sendJson(res, 409, { error: `no chat session runs for this ${owner.kind}: start one first` }), null);
	if (switchRunning(ctx, owner)) return (sendJson(res, 429, { error: SWITCH_RUNNING }), null);
	const gapKey = chatHostKey(owner);
	if (Date.now() - (ctx.limits.chatStart.get(gapKey) ?? 0) < CHAT_START_MIN_GAP_MS) return (sendJson(res, 429, { error: 'wait a few seconds' }), null);
	ctx.limits.chatStart.set(gapKey, Date.now());
	return { page, owner, entry, running, body };
}

/** Stops the running host, then starts `sessionId` in its place. -> the reply; a start that fails leaves the old session parked (Resume in chat). */
async function switchSession(res: ServerResponse, checked: Checked, sessionId: string, mode: 'new' | 'resume'): Promise<void> {
	const { page, owner } = checked;
	if (switchRunning(page.ctx, owner)) return sendJson(res, 429, { error: SWITCH_RUNNING });
	page.ctx.limits.chatStart.set(switchingKey(owner), Date.now());
	try {
		return await runSwitch(res, checked, sessionId, mode);
	} finally {
		page.ctx.limits.chatStart.delete(switchingKey(owner));
	}
}

type ReplacedSession = { ok: true; prompt: ChatDelivery | undefined } | { ok: false; status: number; body: Record<string, unknown>; error: string };

/**
 * The stop and start of a `/clear` or a `/resume`, under the owner's switch lock: the user's own (the routes below) and a handoff's `/clear`
 * (`replaceChatSession`), which sends no first prompt of Start's, only its own message later.
 */
async function swapSession(page: PlanRuntime, owner: MainSessionOwner, sessionId: string, mode: 'new' | 'resume', { stop, firstPrompt }: { stop: boolean; firstPrompt: string | undefined }): Promise<ReplacedSession> {
	if (stop) {
		const stopped = await stopChatSession(page, owner);
		if (stopped.status !== 200) return { ok: false, ...stopped, error: String(stopped.body.error) };
	}
	const started = await chatHostsOf(page.ctx).start({ owner, sessionId, mode });
	if (!started.ok) {
		const error = `${started.error} (the earlier chat session is stopped: Resume in chat continues it)`;
		return { ok: false, status: 409, body: { error }, error };
	}
	const prompt = firstPrompt === undefined ? undefined : await started.connection.deliver(firstPrompt, CONFIRM_MS);
	userTrace(page, mode === 'new' ? 'chat.clear' : 'chat.resume', sessionId, `chat session ${sessionId.slice(0, 8)}${mode === 'new' ? ' (/clear)' : ' (/resume)'}`);
	userTrace(page, 'session.start', sessionId, `engine: chat${mode === 'resume' ? ', resume' : ''}`);
	pushActivity(page.ctx, { kind: 'plan', plan: page.id, text: mode === 'new' ? `You cleared the chat session of ${page.title}` : `You resumed an earlier conversation in the chat session of ${page.title}` });
	pushPlansSummary(page.ctx, true);
	return { ok: true, prompt };
}

/** A handoff's `/clear` of a chat session: the same stop and start, refused while another switch of this owner runs. */
export async function replaceChatSession(page: PlanRuntime, owner: MainSessionOwner, sessionId: string, { mode, stop }: { mode: 'new'; stop: boolean }): Promise<{ ok: true } | { ok: false; error: string }> {
	if (switchRunning(page.ctx, owner)) return { ok: false, error: SWITCH_RUNNING };
	page.ctx.limits.chatStart.set(switchingKey(owner), Date.now());
	try {
		const swapped = await swapSession(page, owner, sessionId, mode, { stop, firstPrompt: undefined });
		return swapped.ok ? { ok: true } : { ok: false, error: swapped.error };
	} finally {
		page.ctx.limits.chatStart.delete(switchingKey(owner));
	}
}

async function runSwitch(res: ServerResponse, { page, owner }: Checked, sessionId: string, mode: 'new' | 'resume'): Promise<void> {
	const swapped = await swapSession(page, owner, sessionId, mode, { stop: true, firstPrompt: mode === 'new' ? sessionPrompt(owner) : undefined });
	if (!swapped.ok) return sendJson(res, swapped.status, swapped.body);
	const reply: ChatSessionSwitchReply = { started: true, session: sessionId.slice(0, 8), ...(swapped.prompt?.state === 'failed' && { promptError: swapped.prompt.error }) };
	return sendJson(res, 200, reply);
}

// POST /api/chat/clear {plan | project}: /clear in a running chat session. The host stops and a fresh session id starts with the same first
// prompt as Start chat session; the page follows the new id through GET /api/chat (a new epoch).
export async function handleChatClear(ctx: DashboardContext, req: IncomingMessage, res: ServerResponse): Promise<void> {
	const checked = await checkedRequest(ctx, req, res);
	if (checked) await switchSession(res, checked, randomUUID(), 'new');
}

// GET /api/chat/conversations?plan=<id>|project=<id>: /resume's picker. The request names a page, never a folder or a file.
export function handleChatConversations(ctx: DashboardContext, res: ServerResponse, url: URL): void {
	if (!chatEngineOn(ctx)) return sendJson(res, 404, { error: engineOffError(ctx) });
	const page = pageFromQuery(ctx, url.searchParams);
	if (!page) return sendJson(res, 404, { error: unknownPage({ plan: url.searchParams.get('plan'), project: url.searchParams.get('project') }) });
	const { owner, entry } = handlerOwner(ctx, page);
	const reply: ChatConversationsReply = { conversations: listConversations(conversationFolder(ctx, owner, entry), defaultProjectsDir()), current: entry?.engine === 'chat' ? entry.sessionId : null };
	return sendJson(res, 200, reply);
}

// POST /api/chat/resume-conversation {plan | project, session}: the picker's click. The id must be one the list offers now (so no other
// folder's transcript, and nothing from the request becomes a path), and no other main session or peer may hold it.
export async function handleChatResumeConversation(ctx: DashboardContext, req: IncomingMessage, res: ServerResponse): Promise<void> {
	const checked = await checkedRequest(ctx, req, res);
	if (!checked) return;
	const session = checked.body.session;
	if (typeof session !== 'string' || !SESSION_ID_RE.test(session)) return sendJson(res, 400, { error: 'session must be a session id from the list' });
	if (session === checked.running) return sendJson(res, 409, { error: 'that conversation is the one running' });
	if (!listConversations(conversationFolder(ctx, checked.owner, checked.entry), defaultProjectsDir()).some((conversation) => conversation.sessionId === session)) return sendJson(res, 409, { error: 'that conversation is not in the list of this repo' });
	const registry = readRegistry(ctx.stateDir);
	if (peerOfSession(registry, session)) return sendJson(res, 409, { error: 'that conversation is a peer session' });
	const holder = rolesOf(registry, session)[0];
	if (holder) {
		const held = (holder.kind === 'plan' ? registry.plans : registry.projects)[holder.id];
		if (held && mainSessionLiveness(held) === 'alive') return sendJson(res, 409, { error: `that conversation is the live main session of ${holder.kind} "${holder.id}"` });
		if (holder.kind !== checked.owner.kind || holder.id !== checked.owner.id) return sendJson(res, 409, { error: `that conversation is the main session of ${holder.kind} "${holder.id}"` });
	}
	await switchSession(res, checked, session, 'resume');
}
