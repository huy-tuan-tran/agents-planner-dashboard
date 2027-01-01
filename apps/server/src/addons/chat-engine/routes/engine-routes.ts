// The chat engine's own routes that start, steer and feed a chat session (the add-on `chat-engine`, specs/addons/chat-engine.md): the answer to a
// card (POST /api/chat/prompt), Start and Resume (/api/chat/start), the controls (/api/chat/control) and an attached image (/api/chat/attach).
// Each is guarded and rate limited as before and refuses while the engine is off (chatEngineOn: the add-on on and DASHBOARD_HEADLESS=on); the
// shared plumbing (the host pool, the main session lookup, the traces) stays in routes/terminal.ts.

import { randomBytes, randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { appendTraceEvent } from '@agent-planner/core/domain/trace.ts';
import { chatHostKey, legacyChatHostRefusal } from '@agent-planner/core/integrations/daemon.ts';
import { withOwnTmux } from '@agent-planner/core/integrations/transports.ts';
import { mainSessionLiveness, readRegistry } from '@agent-planner/core/storage/sessions.ts';
import { rootPlanOf } from '@agent-planner/core/storage/subplans.ts';
import { gap } from '../../../config.ts';
import type { DashboardContext } from '../../../context.ts';
import { guardedImageBody, guardedJsonBody, sendJson } from '../../../http.ts';
import { pageFromQuery, pageFromRequest, unknownPage } from '../../../page-ref.ts';
import { unfinishedPeersOf } from '../../installed.ts';
import { pushPlansSummary } from '../../../payload.ts';
import { pushActivity } from '../../../state.ts';
import { chatEngineOn, engineOffError, sessionStartEnabled } from '../../../switches.ts';
import {
	ATTACH_KEEP_MS, ATTACH_MAX_BYTES, ATTACH_PER_PLAN, ATTACH_TYPES, CHAT_ATTACH_MIN_GAP_MS, CHAT_CONTROL_MIN_GAP_MS, CHAT_START_MIN_GAP_MS, CONFIRM_MS,
	chatHostsOf, engineAvailability, handlerOf, imageTypeOf, isImageIdList, keepOnlyImages, liveMainSession, ownOwnerOf, refreshEngineAvailability, registeredEntry, scopeTarget,
	sessionPrompt, stopChatSession, transportsOf, userTrace, waitingImages,
} from '../../../routes/terminal.ts';
import { PROMPT_DECISIONS, PROMPT_ID_RE, FEEDBACK_CAP, SETTLED_ERROR, isPromptDecision, parseAnswers } from '../chat-host/prompts.ts';
import { isPermissionMode } from '../chat-host/protocol.ts';

const CHAT_START_OFF = 'starting chat sessions from the dashboard is disabled (DASHBOARD_SESSION_START=off)';

// POST /api/chat/prompt: the user's answer to a chat engine card. The body names the plan, the card and a decision (with a question's picked
// options or a plan's Keep planning feedback); the host checks it against the input it captured and builds what `claude` gets, so no request
// supplies an input or a rule. The first answer wins: a second one, a closed card or one of an earlier host run answers 409. Same guards as
// every POST, rate limited per root plan (short: two cards may need answers in a row), traced with the chat session id.
export const CHAT_PROMPT_MIN_GAP_MS = gap(250);

export async function handleChatPrompt(ctx: DashboardContext, req: IncomingMessage, res: ServerResponse): Promise<void> {
	const body = await guardedJsonBody(req, res);
	if (!body) return;
	if (!chatEngineOn(ctx)) return sendJson(res, 404, { error: engineOffError(ctx) });
	const plan = pageFromRequest(ctx, body);
	if (!plan) return sendJson(res, 400, { error: unknownPage(body) });
	const { promptId, decision } = body;
	if (typeof promptId !== 'string' || !PROMPT_ID_RE.test(promptId)) return sendJson(res, 400, { error: 'promptId must be the id of a prompt card' });
	if (!isPromptDecision(decision)) return sendJson(res, 400, { error: `decision must be one of ${PROMPT_DECISIONS.join(', ')}` });
	const answers = body.answers === undefined ? undefined : parseAnswers(body.answers);
	if (answers === null) return sendJson(res, 400, { error: 'answers must map each question to its picked labels and Other text' });
	const { feedback } = body;
	if (feedback !== undefined && (typeof feedback !== 'string' || feedback.length > FEEDBACK_CAP)) return sendJson(res, 400, { error: `feedback must be text of at most ${FEEDBACK_CAP} characters` });
	// The cards are those of the session the page's chat shows (its handler).
	const handler = handlerOf(plan);
	const host = handler ? await chatHostsOf(ctx).ensure(handler.owner) : undefined;
	if (!handler || !host) return sendJson(res, 409, { error: `no chat session runs for this ${plan.project ? 'project' : 'plan'}` });
	const hostKey = chatHostKey(handler.owner);
	if (Date.now() - (ctx.limits.chatPrompt.get(hostKey) ?? 0) < CHAT_PROMPT_MIN_GAP_MS) return sendJson(res, 429, { error: 'answering too fast: wait a moment' });
	ctx.limits.chatPrompt.set(hostKey, Date.now());
	const card = host.prompts.find((open) => open.id === promptId);
	const reply = await host.answerPrompt({ promptId, decision, ...(answers && { answers }), ...(typeof feedback === 'string' && { feedback }) });
	if (!reply.ok) {
		if (reply.code === 'settled') return sendJson(res, 409, { error: SETTLED_ERROR });
		return sendJson(res, reply.code === 'invalid' ? 400 : 502, { error: reply.error });
	}
	appendTraceEvent(plan.traceRoot, { trace: 'tr_chat', plan: plan.id, actor: 'user', session: host.status?.sessionId ?? null, action: `chat.prompt.${decision}`, target: scopeTarget(plan), detail: `${card?.toolName ?? 'a'} card ${promptId.slice(0, 8)}` });
	plan.refreshTraces();
	return sendJson(res, 200, { answered: true, decision });
}

// POST /api/chat/start {plan | project, mode}: new makes a fresh session id here and starts it with the main-session prompt, on a root plan or a
// project with no live session of its own; resume continues its registered session in chat, only once nothing else holds it (the host refuses a
// process that holds the id; here a terminal the transports still find refuses it). A sub plan uses its root plan's chat; the cap of running chat
// sessions (plans' and projects' together) is the host's to refuse. A project's chat session registers as the project's main session.
export async function handleChatStart(ctx: DashboardContext, req: IncomingMessage, res: ServerResponse): Promise<void> {
	const body = await guardedJsonBody(req, res);
	if (!body) return;
	if (!chatEngineOn(ctx)) return sendJson(res, 404, { error: engineOffError(ctx) });
	if (!sessionStartEnabled(ctx)) return sendJson(res, 403, { error: CHAT_START_OFF });
	const plan = pageFromRequest(ctx, body);
	if (!plan) return sendJson(res, 400, { error: unknownPage(body) });
	const rootPlan = plan.project ? plan.id : rootPlanOf(ctx.dataDir, plan.id);
	if (rootPlan !== plan.id) return sendJson(res, 409, { error: `"${plan.id}" is a sub plan: it uses the chat session of "${rootPlan}"` });
	const mode = body.mode;
	if (mode !== 'new' && mode !== 'resume') return sendJson(res, 400, { error: 'mode must be new or resume' });
	if (Date.now() - (ctx.limits.chatStart.get(plan.id) ?? 0) < CHAT_START_MIN_GAP_MS) return sendJson(res, 429, { error: 'wait a few seconds' });
	ctx.limits.chatStart.set(plan.id, Date.now());
	const owner = ownOwnerOf(plan);
	if (await chatHostsOf(ctx).ensure(owner)) return sendJson(res, 409, { error: `a chat session already runs for this ${owner.kind}` });
	// A chat host from before projects would drop the project's entry with its next registry write.
	const legacyHost = owner.kind === 'project' ? await legacyChatHostRefusal(ctx.stateDir) : null;
	if (legacyHost) return sendJson(res, 409, { error: legacyHost });
	const entry = registeredEntry(ctx, owner);
	let sessionId: string;
	if (mode === 'new') {
		if (entry && mainSessionLiveness(entry) === 'alive') return sendJson(res, 409, { error: `${owner.kind} "${owner.id}" has a live main session (${entry.sessionId.slice(0, 8)}...): stop it first`, code: 'alive' });
		sessionId = randomUUID();
	} else {
		if (!entry) return sendJson(res, 409, { error: 'there is no session to resume: start a new chat session' });
		if (entry.engine !== 'chat') {
			// Orca wakes the peers' coordinator in its Orca terminal (worker_done, ask): a chat session has none, so it waits for them to finish.
			const peers = unfinishedPeersOf(ctx, owner);
			if (peers.length) return sendJson(res, 409, { error: `the Orca run of ${owner.kind} "${owner.id}" has ${peers.length} peer${peers.length === 1 ? '' : 's'} with unfinished tasks (${peers.map((peer) => `peer ${peer.key.slice(0, 8)}`).join(', ')}): their main session coordinates them from its Orca terminal, so Continue in chat waits until they finish`, code: 'peers' });
			if (mainSessionLiveness(entry) === 'alive') return sendJson(res, 409, { error: 'the terminal session is still active: stop it first (Continue in chat needs the terminal gone)', code: 'alive' });
			if (!('error' in (await transportsOf(ctx).resolve(withOwnTmux(readRegistry(ctx.stateDir), entry))))) return sendJson(res, 409, { error: 'the terminal of this session is still open: close it first (Continue in chat needs the terminal gone)' });
		}
		sessionId = entry.sessionId;
	}
	await refreshEngineAvailability(ctx);
	if (!engineAvailability(ctx).available) return sendJson(res, 409, { error: engineAvailability(ctx).reason ?? engineOffError(ctx) });
	const started = await chatHostsOf(ctx).start({ owner, sessionId, mode });
	if (!started.ok) return sendJson(res, 409, { error: started.error });
	if (mode === 'new') await started.connection.deliver(sessionPrompt(owner), CONFIRM_MS);
	userTrace(plan, mode === 'new' ? 'chat.start' : 'chat.resume', sessionId, `chat session ${sessionId.slice(0, 8)}`);
	userTrace(plan, 'session.start', sessionId, `engine: chat${mode === 'resume' ? ', resume' : ''}`);
	pushActivity(ctx, { kind: 'plan', plan: plan.id, text: `You ${mode === 'new' ? 'started' : 'resumed'} the chat session of ${plan.title}` });
	pushPlansSummary(ctx, true);
	return sendJson(res, 200, { started: true, session: sessionId.slice(0, 8), status: started.status });
}

// POST /api/chat/control {plan | project, action, value}: interrupt the turn, stop the session, or switch its permission mode (never
// bypassPermissions) or its model (one the session offers; the host checks both, auto only on a model that supports it). It acts on the session
// the page's chat shows (its handler).
export async function handleChatControl(ctx: DashboardContext, req: IncomingMessage, res: ServerResponse): Promise<void> {
	const body = await guardedJsonBody(req, res);
	if (!body) return;
	if (!chatEngineOn(ctx)) return sendJson(res, 404, { error: engineOffError(ctx) });
	const plan = pageFromRequest(ctx, body);
	if (!plan) return sendJson(res, 400, { error: unknownPage(body) });
	const { action, value } = body;
	if (action !== 'interrupt' && action !== 'stop' && action !== 'permission-mode' && action !== 'model') return sendJson(res, 400, { error: 'action must be interrupt, stop, permission-mode or model' });
	if (action === 'permission-mode' && !isPermissionMode(value)) return sendJson(res, 400, { error: 'value must be default, plan, acceptEdits or auto' });
	if (action === 'model' && (typeof value !== 'string' || !/^[A-Za-z0-9._:[\]-]{1,80}$/.test(value))) return sendJson(res, 400, { error: 'value must be one of the models the session offers' });
	const handler = handlerOf(plan);
	const owner = handler?.owner ?? ownOwnerOf(plan);
	const hostKey = chatHostKey(owner);
	if (Date.now() - (ctx.limits.chatControl.get(hostKey) ?? 0) < CHAT_CONTROL_MIN_GAP_MS) return sendJson(res, 429, { error: 'wait a moment' });
	ctx.limits.chatControl.set(hostKey, Date.now());
	if (action === 'stop') {
		const stopped = await stopChatSession(plan, owner);
		return sendJson(res, stopped.status, stopped.body);
	}
	const host = await chatHostsOf(ctx).ensure(owner);
	if (!host) return sendJson(res, 409, { error: `no chat session runs for this ${plan.project ? 'project' : 'plan'}` });
	const reply = action === 'interrupt' ? await host.interrupt() : action === 'permission-mode' && isPermissionMode(value) ? await host.setMode(value) : await host.setModel(String(value));
	if (!reply.ok) return sendJson(res, 409, { error: reply.error });
	userTrace(plan, action === 'interrupt' ? 'chat.control.interrupt' : action === 'model' ? 'chat.control.model' : 'chat.control.mode', host.status?.sessionId ?? null, action === 'interrupt' ? 'interrupt' : String(value));
	return sendJson(res, 200, { done: true, action });
}

// POST /api/chat/attach?plan=<id>|project=<id>[&keep=<id>,<id>]: one image (its raw bytes) for the next message to a running chat session, like a
// picture pasted into the terminal prompt. Up to ATTACH_PER_PLAN wait per chat session (its host), each for ATTACH_KEEP_MS; /api/chat/send names them and delivers them with its text
// as image blocks. The composer names the images it still holds in `keep` and in each send, and the server forgets every other one, so an
// image removed from the composer frees its place. The bytes must be the image type the request says. Same guards as the comment screenshot
// upload; traced as chat.attach.

export async function handleChatAttach(ctx: DashboardContext, req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
	const body = await guardedImageBody(req, res, { maxBytes: ATTACH_MAX_BYTES, types: ATTACH_TYPES });
	if (!body) return;
	if (!chatEngineOn(ctx)) return sendJson(res, 404, { error: engineOffError(ctx) });
	const plan = pageFromQuery(ctx, url.searchParams);
	if (!plan) return sendJson(res, 400, { error: unknownPage({ project: url.searchParams.get('project') }) });
	const keepParam = url.searchParams.get('keep');
	const keep = keepParam === null ? null : keepParam.split(',').filter(Boolean);
	if (keep !== null && !isImageIdList(keep)) return sendJson(res, 400, { error: `keep must list at most ${ATTACH_PER_PLAN} ids from /api/chat/attach` });
	if (imageTypeOf(body.buffer) !== body.type) return sendJson(res, 400, { error: `the bytes are not of type ${body.type}` });
	const handler = handlerOf(plan);
	const hostKey = handler ? chatHostKey(handler.owner) : plan.id;
	if (Date.now() - (ctx.limits.chatAttach.get(hostKey) ?? 0) < CHAT_ATTACH_MIN_GAP_MS) return sendJson(res, 429, { error: 'attaching too fast: wait a moment' });
	ctx.limits.chatAttach.set(hostKey, Date.now());
	const session = await liveMainSession(plan);
	if ('error' in session) return sendJson(res, session.status, { error: session.error });
	if (session.engine !== 'chat') return sendJson(res, 409, { error: 'images go only to a running chat session' });
	const held = waitingImages(ctx, chatHostKey(session.owner));
	if (keep !== null) keepOnlyImages(held, keep);
	if (held.size >= ATTACH_PER_PLAN) return sendJson(res, 409, { error: `at most ${ATTACH_PER_PLAN} images wait for the next message: send it first` });
	const id = randomBytes(8).toString('hex');
	const expiresAt = Date.now() + ATTACH_KEEP_MS;
	held.set(id, { image: { mediaType: body.type, data: body.buffer.toString('base64') }, expiresAt });
	userTrace(plan, 'chat.attach', session.entry.sessionId, `${body.type}, ${body.buffer.length} bytes, for the next message`);
	return sendJson(res, 201, { id, expiresAt: new Date(expiresAt).toISOString() });
}
