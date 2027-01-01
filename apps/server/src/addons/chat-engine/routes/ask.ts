// The project's one Brainstorm session, and the Brainstorm panel that uses it (the user's choice, 2026-12-08, over the 2026-12-03 Ask panel: "just move the
// Brainstorm session to the Brainstorm ask, only 1 session, merge all function"). A read-only chat-engine session, one per project, that answers the asks
// of the Brainstorm panel. Only the user's click on the page starts it or sends it anything; it is never a main session, so no pickup, nudge, Send to
// agent now or notice ever reaches it, and none of these routes reaches any other session.
//
//   GET  /api/ask?project=<id>|plan=<id>[&rows=1&since=<rev>&epoch=<epoch>]  its status and the asks it is answering; with rows=1 also the running session's
//                                                              chat rows (its own host's mirror only, the Sessions tab's Brainstorm session log); read only
//   POST /api/ask/start   {project|plan}                      the user's Start: a new session each time
//   POST /api/ask/answer  {project|plan, id[, comment]}       the user's Ask (or a follow-up comment): the card's own text goes to the session
//                                                              (it is started first when it does not run), and its reply is appended to the card as its next answer
//   POST /api/ask/chat   {project|plan, text}                 the user's plain discussion in the Sessions tab's Brainstorm session chat: the text goes to the session as
//                                                              a chat message (no card), the reply shows in the chat; same queue and turn limits as /api/ask/answer
//   POST /api/ask/save   {project|plan[, title]}              "Save as card": ONE ask card built here from the ask host's own rows since the last save
//   POST /api/ask/control {project|plan, action: interrupt|stop|clear|compact|settings[, model][, effort]}   (compact: the fixed `/compact` is sent, idle session only;
//                                                              settings: the project's saved model and effort, each from a fixed list, applied live when idle)
//   POST /api/ask/main   {project, session, trace, action: status|start|send|last|compact|clear|stop[, text][, waitMs]}   the project's registered main session's own way in
//                                                              (apps/cli/brainstorm.ts, the user's choice of 2026-12-09), never the user's: `session` must be the registry's main session of the
//                                                              project; `send` goes to a RUNNING, idle session only, as a message marked "from the project's main session (not the user)"
//                                                              (never recorded as the user's words, so it cannot unlock a delete), and the request waits for the reply and returns it
//
// The server writes one thing, the answer append (`appendAskAnswer`: earlier text is never edited). What reaches the session is the text of a live
// ask card or of an open comment on it, read from the store here, never text the request carries. Every POST is guarded (guardedJsonBody), rate
// limited and traced in the project's folder with the Brainstorm session's id; the network view refuses all of them (listener.ts, NETWORK_LOCAL_ONLY).
// It needs the chat engine on, like the Main session chat, and DASHBOARD_SESSION_START not off.

import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { ASK_ANSWER_MAX, ASK_LIVE_MAX, answerBlock, clipToBytes, frameReply, questionOf } from '@agent-planner/core/domain/ask.ts';
import { ITEM_MAX_BYTES } from '@agent-planner/core/storage/pending-core.ts';
import { appendTraceEvent, newTraceId } from '@agent-planner/core/domain/trace.ts';
import { askRepoFolder, recordedBaseline } from '@agent-planner/core/integrations/ask-baseline.ts';
import { ASK_EFFORTS, ASK_MODELS, isAskEffort, isAskModel, type AskSettings } from '@agent-planner/core/domain/ask-settings.ts';
import { readAskSettings, writeAskSettings } from '../ask-settings-store.ts';
import { expandSkill, listAskSkills, type ListedSkill, type SkillSources } from '../ask-skills.ts';
import { ASK_CHAT_MAX, cardOfMessages, chatPrompt, chatTraceDetail, mainPrompt, messagesSince, withoutOrientation } from '../ask-chat.ts';
import { ledgerReadable, ledgerRuntimeFor, recordUserMessage, userMessagesSince } from '@agent-planner/core/storage/user-messages.ts';
import { SESSION_RE, TRACE_ID_RE } from '@agent-planner/core/domain/trace.ts';
import { sleepAsync } from '@agent-planner/core/storage/fs-safe.ts';
import { mainSessionLiveness, readRegistry } from '@agent-planner/core/storage/sessions.ts';
import { ORIENT_START, orientationBlock } from '../chat-host/ask-orient.ts';
import { ASK_ANSWER_STYLE } from '../chat-host/ask-policy.ts';
import { askHostKey } from '../chat-host/protocol.ts';
import { HOME_DIR } from '@agent-planner/core/storage/locations.ts';
import os from 'node:os';
import path from 'node:path';
import { projectRepos } from '@agent-planner/core/storage/project-repos.ts';
import { appendFileSync } from 'node:fs';
import { brainstormHandingOver } from '../../../handoff/run-store.ts';
import { replyRecord } from '@agent-planner/core/storage/comments-core.ts';
import { gap } from '../../../config.ts';
import type { DashboardContext } from '../../../context.ts';
import { guardedJsonBody, sendJson } from '../../../http.ts';
import { pageFromRequest } from '../../../page-ref.ts';
import { withImageDataCap } from '../../../chat-rows.ts';
import { projectRuntimeOf, sharedOwner } from '../../../shared-view.ts';
import { chatEngineOn, engineOffError, dashboardEnv, sessionStartEnabled } from '../../../switches.ts';
import type { PlanRuntime } from '../../../types.ts';
import { CHAT_CONTROL_MIN_GAP_MS, CHAT_SEND_MIN_GAP_MS, CHAT_START_MIN_GAP_MS, CONFIRM_MS, chatEngineAvailable, chatHostsOf, refreshEngineAvailability } from '../../../routes/terminal.ts';

/**
 * A prompt for the Brainstorm session, with a fresh orientation block in front of it when the session was just compacted (its system prompt still holds the cards
 * of its start). The flag is cleared when such a prompt has been delivered (runJob), a stop, a /clear or a start, never at the build: a refused request or a failed start keeps it.
 * Only ever in a prompt this route builds for that session.
 */
export function oriented(ctx: DashboardContext, project: PlanRuntime, projectId: string, prompt: string): string {
	if (!ctx.chat.askOrient.has(projectId)) return prompt;
	return `${orientationBlock({ cliDir: path.join(HOME_DIR, 'apps', 'cli') }, project.pendingStore.scan())}\n\n${prompt}`;
}

/** Where a skill is looked for: the user's Claude config folder first, then the project's repos (home first). */
export function askSkillSources(ctx: DashboardContext, projectId: string): SkillSources {
	const repos = [...projectRepos(projectId, ctx.dataDir, dashboardEnv(ctx))].sort((a, b) => Number(b.home ?? false) - Number(a.home ?? false)).map((repo) => ({ name: repo.name, path: repo.path }));
	return { repos: repos.length ? repos : [{ name: path.basename(ctx.repoRoot), path: ctx.repoRoot }], claudeDir: process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude') };
}

/** The saved model and effort of a project as the host's start takes them: `default` sends nothing. */
export function askChoice(ctx: DashboardContext, projectId: string): { model?: string; effort?: string } {
	const saved = readAskSettings(ctx.stateDir, projectId);
	return { ...(saved.model !== 'default' && { model: saved.model }), ...(saved.effort !== 'default' && { effort: saved.effort }) };
}

/** The one command the compact action sends. */
const ASK_COMPACT_COMMAND = '/compact';
/** How many asks wait for the session at once, per project: the page adds one a second, the session answers one at a time. */
export const ASK_QUEUE_MAX = 8;
/** How long a turn may take before the answer is given up. */
export const ASK_TURN_MS = gap(10 * 60 * 1000);
/** What a card's front matter and an answer's heading may take on top of its body, kept free when a reply is cut to the item's byte limit. */
const ITEM_OVERHEAD_BYTES = 4096;
const NOTE = '\n\n(the answer was cut to fit the card)';
/** How long a failed answer stays listed for the card to show it. */
const FAILED_KEEP_MS = 5 * 60 * 1000;
const POLL_MS = gap(250);

/** Who a request is on behalf of: the user's own click or words (the page's routes), or the project's registered main session (`/api/ask/main`, with its trace id and its session id). */
type Who = { actor: 'user' } | { actor: 'main-session'; trace: string; session: string };
const USER: Who = { actor: 'user' };

const trace = (project: PlanRuntime, action: string, session: string, detail: string, who: Who = USER): void => {
	appendTraceEvent(project.traceRoot, { trace: who.actor === 'main-session' ? who.trace : 'tr_ask', plan: project.id, actor: who.actor, session: who.actor === 'main-session' ? who.session : session, action, target: project.id, detail: detail.slice(0, 190) });
	void project.refreshTraces();
};

/** The rate limit of one route and project: true (and noted) when the last request was long enough ago. */
function passes(limits: Map<string, number>, key: string, minGapMs: number): boolean {
	if (Date.now() - (limits.get(key) ?? 0) < minGapMs) return false;
	limits.set(key, Date.now());
	return true;
}

/** The project runtime a page names (`project`, or a `plan`'s own project), or undefined for a page in no project. */
function projectOfPage(ctx: DashboardContext, ref: { plan?: unknown; project?: unknown }): PlanRuntime | undefined {
	const page = pageFromRequest(ctx, ref);
	if (!page) return undefined;
	const project = page.project ? page : projectRuntimeOf(page);
	return project?.project ? project : undefined;
}

/** Why the session takes nothing new while it hands over: a message answered now would be lost with it. */
const HANDING_OVER = 'the Brainstorm session is handing over to a fresh one: send again once it has';

/** The project a POST names, after the guard and the engine switch; the reply is sent and null returned otherwise. */
async function guardedProject(ctx: DashboardContext, req: IncomingMessage, res: ServerResponse): Promise<{ project: PlanRuntime; projectId: string; body: Record<string, unknown> } | null> {
	const body = await guardedJsonBody(req, res);
	if (!body) return null;
	if (!chatEngineOn(ctx)) {
		sendJson(res, 404, { error: engineOffError(ctx) });
		return null;
	}
	const project = projectOfPage(ctx, body);
	if (!project) {
		sendJson(res, 400, { error: 'unknown project' });
		return null;
	}
	return { project, projectId: project.project, body };
}

/**
 * One ask (or one follow-up comment) the session is to answer. They run one at a time per project, and live in memory only: a restart loses the
 * list, and an ask with no answer then shows as open, as it does with the add-on off.
 */
export interface AskJob {
	key: string;
	projectId: string;
	plan: PlanRuntime;
	itemId: string;
	comment: string;
	prompt: string;
	/** A plain chat message of the Brainstorm session chat (`comment` holds its text, for the trace only): no card, so no answer is appended. */
	chat?: true;
	/** A message of the project's main session (`/api/ask/main`), not the user's: `comment` holds its text, `reply` gets the session's reply, and it is traced as the main session. */
	main?: { session: string; trace: string };
	reply?: string;
	/** The id the dashboard recorded for the user's chat message (`m_...`): the page finds its message in `chats` by it. */
	messageId?: string;
	/** The user's message ran a skill: the prompt carries its SKILL.md after the typed words (ask-skills.ts); traced `ask.skill` once delivered. */
	skill?: { name: string; file: string };
	/** The prompt carries a fresh orientation block: the project's compact flag is cleared once it is delivered. */
	oriented?: true;
	state: 'queued' | 'answering' | 'failed';
	error: string;
	at: number;
}

/** What a main session's last `send` came to (`/api/ask/main` action `last`): in memory only, one per project. */
export interface AskMainResult {
	key: string;
	state: 'working' | 'done' | 'failed';
	reply: string;
	error: string;
	at: number;
}

/** The asks of a project the session is answering, or failed to (a failure stays listed for a few minutes). */
function answeringOf(ctx: DashboardContext, projectId: string): { id: string; plan: string; comment: string; state: AskJob['state']; error: string }[] {
	const list = ctx.chat.askJobs;
	for (const [key, job] of list) if (job.state === 'failed' && Date.now() - job.at > FAILED_KEEP_MS) list.delete(key);
	return [...list.values()].filter((job) => job.projectId === projectId && !job.chat).map((job) => ({ id: job.itemId, plan: job.plan.id, comment: job.comment, state: job.state, error: job.error }));
}

/**
 * The user's chat messages of a project that are not in the session's rows yet, by the id POST /api/ask/chat returned: `queued` waits behind an earlier job of the
 * project (the session is busy), `answering` was delivered (its row is in the rows) and the turn runs, `failed` could not be delivered. The page shows the truth from it.
 */
function chatsOf(ctx: DashboardContext, projectId: string): { id: string; state: AskJob['state']; error: string }[] {
	return [...ctx.chat.askJobs.values()].filter((job) => job.projectId === projectId && job.chat && !job.main && job.messageId).map((job) => ({ id: job.messageId ?? '', state: job.state, error: job.error }));
}

/** The skills the chat's `/` menu lists (read from disk each time, never a path). */
function askSkillsOf(ctx: DashboardContext, projectId: string): ListedSkill[] {
	return listAskSkills(askSkillSources(ctx, projectId));
}

// GET /api/ask?project=<id>|plan=<id>: whether it can start, its status, and the asks it is answering.
export async function handleAskRead(ctx: DashboardContext, res: ServerResponse, url: URL): Promise<void> {
	const project = projectOfPage(ctx, { plan: url.searchParams.get('plan'), project: url.searchParams.get('project') });
	if (!project) return sendJson(res, 400, { error: 'unknown project' });
	const engine = chatEngineOn(ctx) ? chatEngineAvailable(ctx) : { available: false, reason: engineOffError(ctx) };
	const startable = sessionStartEnabled(ctx) ? engine : { available: false, reason: 'starting sessions from the dashboard is disabled (DASHBOARD_SESSION_START=off)' };
	const host = chatEngineOn(ctx) ? await chatHostsOf(ctx).ask(project.project) : undefined;
	const reply = { project: project.project, startable, status: host?.status ?? null, settings: readAskSettings(ctx.stateDir, project.project), choices: { models: ASK_MODELS, efforts: ASK_EFFORTS }, ...(url.searchParams.get('skills') === '1' && { skills: askSkillsOf(ctx, project.project) }), answering: answeringOf(ctx, project.project), chats: chatsOf(ctx, project.project) };
	if (url.searchParams.get('rows') !== '1') return sendJson(res, 200, reply);
	// The rows of the Brainstorm session's own host, never another session's: the same row pipeline as the Main session chat (host.mirror, image data capped).
	const since = Number(url.searchParams.get('since'));
	const reset = !host || String(url.searchParams.get('epoch') ?? '') !== host.mirror.epoch;
	const rows = !host ? [] : withImageDataCap(reset ? host.mirror.rows() : host.mirror.since(Number.isInteger(since) && since > 0 ? since : 0));
	return sendJson(res, 200, { ...reply, epoch: host?.mirror.epoch ?? '', reset, rows });
}

/** A new Brainstorm session for the project (one per project: its socket and start lock): the reply to send, or the refusal as a status and a message. */
export async function startFresh(ctx: DashboardContext, project: PlanRuntime, who: Who): Promise<{ ok: true; sessionId: string; status: unknown } | { ok: false; status: number; error: string }> {
	const projectId = project.project;
	if (!sessionStartEnabled(ctx)) return { ok: false, status: 403, error: 'starting sessions from the dashboard is disabled (DASHBOARD_SESSION_START=off)' };
	if (!passes(ctx.limits.chatStart, askHostKey(projectId), CHAT_START_MIN_GAP_MS)) return { ok: false, status: 429, error: 'wait a few seconds' };
	if (await chatHostsOf(ctx).ask(projectId)) return { ok: false, status: 409, error: 'the Brainstorm session of this project already runs' };
	await refreshEngineAvailability(ctx);
	const engine = chatEngineAvailable(ctx);
	if (!engine.available) return { ok: false, status: 409, error: engine.reason ?? engineOffError(ctx) };
	const sessionId = randomUUID();
	ctx.chat.askOrient.delete(projectId);
	const started = await chatHostsOf(ctx).startAsk(projectId, sessionId, askChoice(ctx, projectId));
	if (!started.ok) return { ok: false, status: 409, error: started.error };
	trace(project, 'ask.start', sessionId, `Brainstorm session ${sessionId.slice(0, 8)}${who.actor === 'main-session' ? ' (started by the main session)' : ''}`, who);
	return { ok: true, sessionId, status: started.status };
}

// POST /api/ask/start {project|plan}: the user's Start. A fresh session id each time; one Brainstorm session per project (its socket and start lock).
export async function handleAskStart(ctx: DashboardContext, req: IncomingMessage, res: ServerResponse): Promise<void> {
	const page = await guardedProject(ctx, req, res);
	if (!page) return;
	if (brainstormHandingOver(ctx.stateDir, page.projectId)) return sendJson(res, 409, { error: HANDING_OVER });
	const started = await startFresh(ctx, page.project, USER);
	if (!started.ok) return sendJson(res, started.status, { error: started.error });
	return sendJson(res, 200, { started: true, session: started.sessionId.slice(0, 8), status: started.status });
}

/** What the session is asked: the ask's own question, or the user's follow-up comment with the question it follows. */
export function promptOf(itemId: string, question: string, comment: string): string {
	const how = ASK_ANSWER_STYLE;
	return comment ? `Follow-up from the user on the Brainstorm ask ${itemId}.\n\nThe question was:\n${question}\n\nTheir comment:\n${comment}\n\n${how}` : `A question from the user's Brainstorm (ask ${itemId}):\n\n${question}\n\n${how}`;
}

/** Runs one job against the project's session: deliver, wait for the turn to end, append its reply to the card. */
async function runJob(ctx: DashboardContext, job: AskJob): Promise<void> {
	const fail = (error: string): void => {
		job.state = 'failed';
		job.error = error;
		job.at = Date.now();
	};
	job.state = 'answering';
	const host = await chatHostsOf(ctx).ask(job.projectId);
	if (!host?.status) return fail('the Brainstorm session is not running');
	const project = ctx.live.projects.get(`project:${job.projectId}`);
	const sessionId = host.status.sessionId;
	const beforeRev = host.mirror.rev;
	let worked = false;
	const stopWatching = host.onUpdate((update) => {
		if (update.type === 'status' && update.status.state === 'working') worked = true;
	});
	try {
		const delivery = await host.deliver(job.prompt, CONFIRM_MS);
		const failed = delivery.state === 'failed';
		if (job.oriented && !failed) ctx.chat.askOrient.delete(job.projectId);
		// A chat message is traced by its length and hash, never its text.
		if (project) {
			if (job.main) trace(project, failed ? 'ask.main-send-failed' : 'ask.main-send', sessionId, `${chatTraceDetail(job.comment)}${failed ? `: ${delivery.error}` : ''}`, { actor: 'main-session', ...job.main });
			else if (job.chat) {
				trace(project, failed ? 'ask.chat-failed' : 'ask.chat', sessionId, `${chatTraceDetail(job.comment)}${failed ? `: ${delivery.error}` : ''}`);
				if (job.skill && !failed) trace(project, 'ask.skill', sessionId, `/${job.skill.name} from ${job.skill.file}`);
			}
			else trace(project, failed ? 'ask.send-failed' : 'ask.send', sessionId, `${job.itemId}: ${withoutOrientation(job.prompt).replace(/\s+/g, ' ').slice(0, 80)}${failed ? `: ${delivery.error}` : ''}`);
		}
		if (delivery.state === 'failed') return fail(delivery.error);
		const replyOf = (): string =>
			host.mirror
				.rows()
				.flatMap((row) => (row.rev > beforeRev && row.kind === 'text' && row.role === 'assistant' ? [row.text] : []))
				.join('\n\n')
				.trim();
		const deadline = Date.now() + ASK_TURN_MS;
		let ended = false;
		while (Date.now() < deadline) {
			const state = host.status?.state;
			if (host.isClosed || state === 'stopped' || state === 'crashed' || state === 'taken-over') return fail('the Brainstorm session stopped before it answered');
			if (state === 'idle' && (worked || replyOf())) {
				await sleepAsync(POLL_MS);
				if (host.status?.state === 'idle') {
					ended = true;
					break;
				}
			}
			await sleepAsync(POLL_MS);
		}
		if (!ended) {
			// Timed out: cut the turn and wait for it to end, and take none of its text, so the old turn's output never lands on the next card.
			await host.interrupt();
			await host.waitForStatus((status) => status.state !== 'working' && status.state !== 'starting', 5000);
			return fail('the Brainstorm session took too long and was interrupted');
		}
		// A chat message ends here: its reply is in the chat's rows, and no card is written.
		if (job.chat) {
			if (job.main) job.reply = replyOf().slice(0, MAIN_REPLY_MAX + 1);
			ctx.chat.askJobs.delete(job.key);
			return;
		}
		const text = replyOf();
		if (!text) return fail('the Brainstorm session gave no answer');
		const plan = job.plan;
		const item = plan.pendingStore.readItem(job.itemId);
		if (!item || item.kind !== 'ask' || item.status === 'done') return fail('the ask is no longer live');
		// Cut by characters (ASK_ANSWER_MAX), then by bytes so the card stays under the item limit whatever the characters (a multi-byte reply never 413s).
		const room = ITEM_MAX_BYTES - Buffer.byteLength(item.body) - ITEM_OVERHEAD_BYTES - Buffer.byteLength(NOTE);
		if (room < 200) return fail('the ask is full: no room for another answer');
		const framed = frameReply(text.length > ASK_ANSWER_MAX ? text.slice(0, ASK_ANSWER_MAX) : text);
		const clipped = Buffer.byteLength(framed) > room || text.length > ASK_ANSWER_MAX ? `${clipToBytes(framed, room)}${NOTE}` : framed;
		const appended = plan.pendingStore.appendAskAnswer(job.itemId, answerBlock({ number: (item.answers ?? 0) + 1, at: new Date().toISOString(), session: sessionId, text: clipped }));
		if (!appended.ok) return fail(appended.error);
		// An answer to a comment (Send to Brainstorm, or a follow-up comment) is also a reply threaded under that comment (the user, 2026-12-10).
		if (job.comment) {
			appendFileSync(plan.commentsPath, `${JSON.stringify(replyRecord({ comment: job.comment, text, by: 'brainstorm', at: new Date().toISOString(), trace: item.trace || undefined }))}\n`);
			await plan.refreshComments({ force: true });
		}
		appendTraceEvent(plan.traceRoot, { trace: item.trace || 'tr_legacy', plan: plan.id, actor: 'agent', session: sessionId, action: 'ask.answer', target: `pending:${job.itemId}`, detail: text.replace(/\s+/g, ' ').slice(0, 190) });
		plan.refreshTraces();
		plan.refreshPending();
		ctx.chat.askJobs.delete(job.key);
	} finally {
		stopWatching();
	}
}

// POST /api/ask/answer {project|plan, id[, comment]}: the user's Ask on a Brainstorm card (right after /api/brainstorm/add), or their comment on it. The
// session gets the card's question (or that open comment of the card) read from the store, and its reply becomes the card's next answer. It starts
// the session first when none runs: this click is the user's own, as Start is.
export async function handleAskAnswer(ctx: DashboardContext, req: IncomingMessage, res: ServerResponse): Promise<void> {
	const page = await guardedProject(ctx, req, res);
	if (!page) return;
	const { project, projectId, body } = page;
	if (brainstormHandingOver(ctx.stateDir, projectId)) return sendJson(res, 409, { error: HANDING_OVER });
	const owner = pageFromRequest(ctx, body);
	const itemId = typeof body.id === 'string' ? body.id : '';
	const plan = (owner && sharedOwner(owner, { itemId })) || owner;
	const item = plan?.pendingStore.readItem(itemId);
	if (!plan || !item || item.kind !== 'ask') return sendJson(res, 404, { error: 'no such ask' });
	if (item.status === 'done') return sendJson(res, 409, { error: 'this ask is archived' });
	let comment = '';
	let commentId = '';
	if (typeof body.comment === 'string' && body.comment) {
		const found = plan.comments.find((entry) => entry.id === body.comment && entry.doc === `pending:${itemId}`);
		if (!found) return sendJson(res, 404, { error: 'no such comment on this ask' });
		if (found.status !== 'open') return sendJson(res, 409, { error: 'this comment is already resolved' });
		comment = found.text.trim();
		commentId = found.id;
		if (!comment) return sendJson(res, 400, { error: 'the comment has no text for the Brainstorm session (a screenshot alone is not sent)' });
	} else if ((item.answers ?? 0) > 0) return sendJson(res, 409, { error: 'this ask is answered: comment on it to ask more' });
	const key = `${plan.id}|${itemId}|${commentId}`;
	const held = ctx.chat.askJobs.get(key);
	if (held && held.state !== 'failed') return sendJson(res, 409, { error: 'the Brainstorm session is already on this' });
	if ([...ctx.chat.askJobs.values()].filter((job) => job.projectId === projectId && job.state !== 'failed').length >= ASK_QUEUE_MAX) return sendJson(res, 429, { error: 'the Brainstorm session has too many asks waiting: wait for one to be answered' });
	// Reserve the entry now, before the first await below, so two identical POSTs make one job and the cap holds; every early return releases it.
	const prompt = oriented(ctx, project, projectId, promptOf(itemId, questionOf(item.body), comment));
	const job: AskJob = { key, projectId, plan, itemId, comment: commentId, prompt, ...(prompt.startsWith(ORIENT_START) && { oriented: true as const }), state: 'queued', error: '', at: Date.now() };
	ctx.chat.askJobs.set(key, job);
	return enqueue(ctx, res, project, job);
}

/** Starts the session when none runs (the user's own click, as Start is) and queues the job behind the project's earlier ones; replies 202 or the refusal. */
async function enqueue(ctx: DashboardContext, res: ServerResponse, project: PlanRuntime, job: AskJob, messageId?: string): Promise<void> {
	const { projectId, key } = job;
	const refuse = (status: number, error: string): void => {
		if (ctx.chat.askJobs.get(key) === job) ctx.chat.askJobs.delete(key);
		sendJson(res, status, { error });
	};
	if (!(await chatHostsOf(ctx).ask(projectId))) {
		if (!sessionStartEnabled(ctx)) return refuse(403, 'starting sessions from the dashboard is disabled (DASHBOARD_SESSION_START=off)');
		if (!passes(ctx.limits.chatStart, askHostKey(projectId), CHAT_START_MIN_GAP_MS)) return refuse(429, 'wait a few seconds');
		await refreshEngineAvailability(ctx);
		const engine = chatEngineAvailable(ctx);
		if (!engine.available) return refuse(409, engine.reason ?? engineOffError(ctx));
		const sessionId = randomUUID();
		const started = await chatHostsOf(ctx).startAsk(projectId, sessionId, askChoice(ctx, projectId));
		if (!started.ok) return refuse(409, started.error);
		trace(project, 'ask.start', sessionId, `Brainstorm session ${sessionId.slice(0, 8)} (started by an ask)`);
	}
	queueJob(ctx, job);
	return sendJson(res, 202, { state: 'queued', ...(messageId && { id: messageId }) });
}

/** Puts the job behind the project's earlier ones; a main session's job leaves its result for `/api/ask/main` once it ends. */
function queueJob(ctx: DashboardContext, job: AskJob): void {
	const queue = ctx.chat.askChains;
	queue.set(
		job.projectId,
		(queue.get(job.projectId) ?? Promise.resolve())
			.then(() => runJob(ctx, job))
			.catch((err: unknown) => {
				job.state = 'failed';
				job.error = err instanceof Error ? err.message : 'the answer failed';
				job.at = Date.now();
			})
			.then(() => {
				const last = ctx.chat.askMainLast.get(job.projectId);
				if (!job.main || last?.key !== job.key) return;
				ctx.chat.askMainLast.set(job.projectId, job.state === 'failed' ? { ...last, state: 'failed', error: job.error } : { ...last, state: 'done', reply: job.reply ?? '' });
			}),
	);
}

// POST /api/ask/chat {project|plan, text}: the user's plain discussion in the Brainstorm session chat. The text goes to the session as a chat message and nothing
// is saved: its reply shows in the chat's rows. Guarded like every ask POST, loopback only, rate limited, and one job per project at a time in the same queue
// (and under the same cap and turn limit) as an ask card's. It starts the session first when none runs: this send is the user's own, as Start is.
export async function handleAskChat(ctx: DashboardContext, req: IncomingMessage, res: ServerResponse): Promise<void> {
	const page = await guardedProject(ctx, req, res);
	if (!page) return;
	const { project, projectId, body } = page;
	if (brainstormHandingOver(ctx.stateDir, projectId)) return sendJson(res, 409, { error: HANDING_OVER });
	const text = typeof body.text === 'string' ? body.text.trim() : '';
	if (!text || text.length > ASK_CHAT_MAX) return sendJson(res, 400, { error: `write a message of 1-${ASK_CHAT_MAX} characters` });
	if (!passes(ctx.limits.chatSend, `ask-chat:${projectId}`, CHAT_SEND_MIN_GAP_MS)) return sendJson(res, 429, { error: 'sending too fast: wait a moment' });
	if ([...ctx.chat.askJobs.values()].filter((job) => job.projectId === projectId && job.state !== 'failed').length >= ASK_QUEUE_MAX) return sendJson(res, 429, { error: 'the Brainstorm session has too many messages waiting: wait for one to be answered' });
	// The user's own typed words, recorded here and nowhere else (storage/user-messages.ts): the message gets an id the user's gated actions cite (`--user-msg <id>`),
	// and the session is told it with the message. A repeat of the page's idempotency key returns the same id and sends nothing again. When the record cannot be
	// written the message still goes to the session, with no id: nothing can then be ordered by it (fail closed).
	const expanded = expandSkill(text, askSkillSources(ctx, projectId));
	if (expanded.kind === 'error') return sendJson(res, 400, { error: expanded.error });
	const clientKey = typeof body.clientKey === 'string' ? body.clientKey : undefined;
	const recorded = recordUserMessage(ledgerRuntimeFor(ctx.dataDir), { scope: projectId, channel: 'web-chat', text, ...(clientKey !== undefined && { key: clientKey }) });
	if (!recorded.ok && clientKey !== undefined && !/^[A-Za-z0-9_.:-]{8,64}$/.test(clientKey)) return sendJson(res, 400, { error: recorded.error });
	if (recorded.ok && recorded.duplicate) return sendJson(res, 200, { state: 'queued', id: recorded.message.id, duplicate: true });
	if (!recorded.ok) console.error('[dashboard] could not record the user\'s words:', recorded.error);
	const messageId = recorded.ok ? recorded.message.id : undefined;
	const key = `${project.id}|chat|${randomUUID()}`;
	const prompt = oriented(ctx, project, projectId, chatPrompt(text, messageId, expanded.kind === 'expanded' ? expanded.expansion : ''));
	const job: AskJob = { key, projectId, plan: project, itemId: '', comment: text, prompt, chat: true, ...(messageId && { messageId }), ...(expanded.kind === 'expanded' && { skill: { name: expanded.name, file: expanded.file } }), ...(prompt.startsWith(ORIENT_START) && { oriented: true as const }), state: 'queued', error: '', at: Date.now() };
	ctx.chat.askJobs.set(key, job);
	return enqueue(ctx, res, project, job, messageId);
}

// POST /api/ask/save {project|plan[, title]}: "Save as card". ONE ask card from the discussion since the last save, built here from the ask host's own rows (the
// user's chat messages and the session's replies), never from text the request carries: the page's only input is an optional title. Its last reply is the card's
// first answer. Nothing is sent to any session.
export async function handleAskSave(ctx: DashboardContext, req: IncomingMessage, res: ServerResponse): Promise<void> {
	const page = await guardedProject(ctx, req, res);
	if (!page) return;
	const { project, projectId, body } = page;
	if (!passes(ctx.limits.askAdd, `ask-save:${projectId}`, CHAT_CONTROL_MIN_GAP_MS)) return sendJson(res, 429, { error: 'saving too fast: wait a moment' });
	const host = await chatHostsOf(ctx).ask(projectId);
	if (!host?.status) return sendJson(res, 409, { error: 'no Brainstorm session runs for this project' });
	const rows = host.mirror.rows();
	const savedRev = ctx.chat.askSavedRev.get(projectId) ?? 0;
	const card = cardOfMessages(messagesSince(rows, savedRev), typeof body.title === 'string' ? body.title : '');
	if (!card || !card.title) return sendJson(res, 409, { error: 'nothing to save: no message since the last save' });
	if (project.pendingStore.scan().filter((item) => item.kind === 'ask' && item.status !== 'done').length >= ASK_LIVE_MAX) return sendJson(res, 409, { error: `too many open asks (${ASK_LIVE_MAX}): close or discard some first` });
	const sessionId = host.status.sessionId;
	const trace_ = newTraceId();
	const id = project.pendingStore.addItem({ kind: 'ask', title: card.title, body: card.body, trace: trace_, session: 'dashboard-server' });
	project.pendingStore.recordAsk(id, { baseline: await recordedBaseline(askRepoFolder({ base: ctx.dataDir, scope: project.id, fallback: ctx.repoRoot, env: dashboardEnv(ctx) }), ctx.dataDir) });
	if (card.answer) {
		const room = ITEM_MAX_BYTES - Buffer.byteLength(card.body) - ITEM_OVERHEAD_BYTES - Buffer.byteLength(NOTE);
		const framed = frameReply(card.answer.length > ASK_ANSWER_MAX ? card.answer.slice(0, ASK_ANSWER_MAX) : card.answer);
		if (room >= 200) project.pendingStore.appendAskAnswer(id, answerBlock({ number: 1, at: new Date().toISOString(), session: sessionId, text: Buffer.byteLength(framed) > room ? `${clipToBytes(framed, room)}${NOTE}` : framed }));
	}
	ctx.chat.askSavedRev.set(projectId, rows.reduce((highest, row) => Math.max(highest, row.rev), savedRev));
	appendTraceEvent(project.traceRoot, { trace: trace_, plan: project.id, actor: 'user', session: null, action: 'item.add', target: `pending:${id}`, detail: `ask: ${card.title}` });
	trace(project, 'ask.save', sessionId, `${id}: saved from the chat, ${card.body.length} characters`);
	project.refreshPending();
	return sendJson(res, 201, { id, title: card.title });
}

/**
 * {action: settings, model?, effort?}: the user's click on the picker or typed /model or /effort. Each value must be on its fixed list (ask-settings.ts; anything else is 400 and
 * nothing is saved); the choice is saved for the project and used by every Start, Restart and ask-started session. A running, idle session with nothing queued takes it live
 * (the host's set-model and set-effort); otherwise, or when the host refuses, it is saved and applies at the next start, and the reply says so. Never starts a process.
 */
async function setSettings(ctx: DashboardContext, res: ServerResponse, project: PlanRuntime, projectId: string, body: Record<string, unknown>): Promise<void> {
	if (body.model === undefined && body.effort === undefined) return sendJson(res, 400, { error: 'name a model or an effort' });
	if (body.model !== undefined && !isAskModel(body.model)) return sendJson(res, 400, { error: `model must be one of: ${ASK_MODELS.join(', ')}` });
	if (body.effort !== undefined && !isAskEffort(body.effort)) return sendJson(res, 400, { error: `effort must be one of: ${ASK_EFFORTS.join(', ')}` });
	if (!passes(ctx.limits.chatControl, `ask-settings:${projectId}:${body.model !== undefined ? 'model' : ''}${body.effort !== undefined ? 'effort' : ''}`, CHAT_CONTROL_MIN_GAP_MS)) return sendJson(res, 429, { error: 'wait a moment' });
	const before = readAskSettings(ctx.stateDir, projectId);
	const next: AskSettings = { model: body.model ?? before.model, effort: body.effort ?? before.effort };
	try {
		writeAskSettings(ctx.stateDir, projectId, next);
	} catch {
		return sendJson(res, 500, { error: 'could not save the choice' });
	}
	const host = await chatHostsOf(ctx).ask(projectId);
	const status = host?.status;
	const changed: string[] = [];
	if (next.model !== before.model) changed.push('model');
	if (next.effort !== before.effort) changed.push('effort');
	let applied: 'live' | 'next start' | 'none' = !host || !status ? 'next start' : 'none';
	let note = '';
	if (host && status && changed.length) {
		const busy = status.state !== 'idle' || [...ctx.chat.askJobs.values()].some((job) => job.projectId === projectId && job.state !== 'failed');
		if (busy) {
			applied = 'next start';
			note = 'the Brainstorm session is busy: the choice applies on the next start (Restart)';
		} else {
			const refusals: string[] = [];
			if (changed.includes('model')) {
				const reply = await host.setModel(next.model);
				if (!reply.ok) refusals.push(`model: ${reply.error}`);
			}
			if (changed.includes('effort')) {
				const reply = await host.setEffort(next.effort);
				if (!reply.ok) refusals.push(`effort: ${reply.error}`);
			}
			applied = refusals.length ? 'next start' : 'live';
			if (refusals.length) note = `saved, and applies on the next start (the running session did not take it: ${refusals.join('; ')})`;
		}
	}
	trace(project, 'ask.settings', status?.sessionId ?? 'none', `model ${next.model}, effort ${next.effort} (${applied})`);
	return sendJson(res, 200, { done: true, action: 'settings', settings: next, applied, ...(note && { note }) });
}

// POST /api/ask/control {project|plan, action}: interrupt its turn, stop it (the next Start is a new session), or clear it (stop, then a new session at once).
export async function handleAskControl(ctx: DashboardContext, req: IncomingMessage, res: ServerResponse): Promise<void> {
	const page = await guardedProject(ctx, req, res);
	if (!page) return;
	const { project, projectId, body } = page;
	const action = body.action;
	if (action !== 'interrupt' && action !== 'stop' && action !== 'clear' && action !== 'compact' && action !== 'settings') return sendJson(res, 400, { error: 'action must be interrupt, stop, clear, compact or settings' });
	if (action === 'settings') return setSettings(ctx, res, project, projectId, body);
	if (!passes(ctx.limits.chatControl, askHostKey(projectId), CHAT_CONTROL_MIN_GAP_MS)) return sendJson(res, 429, { error: 'wait a moment' });
	return runControl(ctx, res, project, action, USER);
}

/**
 * interrupt, compact, stop or clear on the project's running session, for the user (their click or typed command) or for its main session (`/api/ask/main`, which allows
 * only compact, stop and clear, and only while nothing of the project is in flight: it never cuts the user's question short).
 */
async function runControl(ctx: DashboardContext, res: ServerResponse, project: PlanRuntime, action: 'interrupt' | 'stop' | 'clear' | 'compact', who: Who): Promise<void> {
	const projectId = project.project;
	// Stop stays the user's way to end it: the handoff then fails and says so.
	if ((action === 'compact' || action === 'clear') && brainstormHandingOver(ctx.stateDir, projectId)) return sendJson(res, 409, { error: HANDING_OVER });
	const host = await chatHostsOf(ctx).ask(projectId);
	const status = host?.status;
	if (!host || !status) return sendJson(res, 409, { error: 'no Brainstorm session runs for this project' });
	const inFlight = [...ctx.chat.askJobs.values()].some((job) => job.projectId === projectId && job.state !== 'failed');
	if (who.actor === 'main-session' && (status.state !== 'idle' || inFlight)) return sendJson(res, 409, { error: `the Brainstorm session is busy (a question or message is in flight): ${action} it when it is idle`, busy: true });
	// A stop or clear throws away the user's discussion (and what Save as card would keep): never while the user typed in it lately.
	// A main session's stop or clear waits for the user's quiet: when the log cannot be read, it is refused (fail closed).
	if (who.actor === 'main-session' && (action === 'stop' || action === 'clear') && !ledgerReadable(ledgerRuntimeFor(ctx.dataDir), projectId)) return sendJson(res, 409, { error: 'the log of the user\'s messages cannot be read, so it is not known whether they used the chat lately: ask the user to stop or clear the session' });
	const lastUser = userMessagesSince(ledgerRuntimeFor(ctx.dataDir), projectId, new Date(Date.now() - MAIN_QUIET_MS).toISOString()).filter((one) => one.channel === 'web-chat').at(-1);
	if (who.actor === 'main-session' && (action === 'stop' || action === 'clear') && lastUser && Date.now() - Date.parse(lastUser.at) < MAIN_QUIET_MS) return sendJson(res, 409, { error: `the user used the Brainstorm session chat in the last ${MAIN_QUIET_MS / 60000} minutes: ${action} would end their discussion, so it is left to them (compact is allowed)` });
	if (action === 'interrupt') {
		const reply = await host.interrupt();
		return reply.ok ? sendJson(res, 200, { done: true, action }) : sendJson(res, 409, { error: reply.error });
	}
	if (action === 'compact') {
		// The fixed command `/compact` is the whole text sent, never any text of the request. Only while the session is idle and no
		// ask or chat message of the project is queued, so it never cuts a turn.
		if (status.state !== 'idle' || inFlight) return sendJson(res, 409, { error: 'the Brainstorm session is busy: compact it when it is idle' });
		const delivery = await host.deliver(ASK_COMPACT_COMMAND, CONFIRM_MS);
		if (delivery.state !== 'failed') ctx.chat.askOrient.add(projectId);
		trace(project, delivery.state === 'failed' ? 'ask.compact-failed' : 'ask.compact', status.sessionId, `${ASK_COMPACT_COMMAND}${delivery.state === 'failed' ? `: ${delivery.error}` : ''}`, who);
		return delivery.state === 'failed' ? sendJson(res, 409, { error: delivery.error }) : sendJson(res, 200, { done: true, action });
	}
	if (action === 'clear' && !sessionStartEnabled(ctx)) return sendJson(res, 403, { error: 'starting sessions from the dashboard is disabled (DASHBOARD_SESSION_START=off)' });
	const gone = await host.stop();
	if (!gone) return sendJson(res, 504, { error: 'the Brainstorm session did not stop in time' });
	ctx.chat.askOrient.delete(projectId);
	trace(project, 'ask.stop', status.sessionId, `Brainstorm session ${status.sessionId.slice(0, 8)} ${action === 'clear' ? 'stopped by /clear' : 'stopped'}`, who);
	if (action === 'stop') return sendJson(res, 200, { done: true, action });
	const sessionId = randomUUID();
	const started = await chatHostsOf(ctx).startAsk(projectId, sessionId, askChoice(ctx, projectId));
	if (!started.ok) return sendJson(res, 409, { error: `${started.error} (the earlier Brainstorm session is stopped: Start opens a new one)` });
	trace(project, 'ask.clear', sessionId, `Brainstorm session ${sessionId.slice(0, 8)} (/clear)`, who);
	return sendJson(res, 200, { done: true, action, session: sessionId.slice(0, 8), status: started.status });
}

/** How long after the user's last chat message the main session may not stop or clear the session. */
const MAIN_QUIET_MS = 10 * 60 * 1000;
/** The longest reply `/api/ask/main` returns (the rest stays in the chat). */
const MAIN_REPLY_MAX = 60000;
/** The wait a `send` may ask for: from a second to a turn's limit and a little over. */
const MAIN_WAIT_MIN_MS = 1000;
const MAIN_WAIT_MAX_MS = ASK_TURN_MS + 30000;

/** The reply as the main session gets it, cut to MAIN_REPLY_MAX characters. */
const mainReply = (reply: string): { reply: string; cut?: true } => (reply.length > MAIN_REPLY_MAX ? { reply: `${reply.slice(0, MAIN_REPLY_MAX)}\n\n(cut: the rest is in the Brainstorm session chat)`, cut: true } : { reply });

// POST /api/ask/main {project, session, trace, action[, text][, waitMs]}: the project's registered main session drives its Brainstorm session (the user, 2026-12-09:
// "yes Main session can control the Brainstorm session for faster integrate"), through apps/cli/brainstorm.ts. It is NOT the user: nothing here is recorded as the user's words
// (so it can never unlock a delete, ask-delete-gate.ts), the message the session gets says it comes from the main session, every call is a trace line with actor
// `main-session`, and the page shows it labeled. Only the session the registry holds as the project's main session is served, the project must be named (no plan), and a
// send goes only to a session that is already running and idle (it starts none: `start` does, and never queues behind or cuts the user's questions).
export async function handleAskMain(ctx: DashboardContext, req: IncomingMessage, res: ServerResponse): Promise<void> {
	const page = await guardedProject(ctx, req, res);
	if (!page) return;
	const { project, projectId, body } = page;
	if (typeof body.project !== 'string' || body.plan !== undefined) return sendJson(res, 400, { error: 'name the project (project), not a plan' });
	const caller = typeof body.session === 'string' ? body.session : '';
	const registered = SESSION_RE.test(caller) ? readRegistry(ctx.stateDir).projects[projectId]?.sessionId : undefined;
	const entry = SESSION_RE.test(caller) ? readRegistry(ctx.stateDir).projects[projectId] : undefined;
	if (!registered || registered !== caller || !entry || mainSessionLiveness(entry) === 'stale') return sendJson(res, 403, { error: `only project ${projectId}'s registered main session may drive its Brainstorm session` });
	const traceId = typeof body.trace === 'string' ? body.trace : '';
	if (!TRACE_ID_RE.test(traceId)) return sendJson(res, 400, { error: 'trace must be a trace id (tr_...)' });
	const who: Who = { actor: 'main-session', trace: traceId, session: caller };
	const action = body.action;
	if ((action === 'send' || action === 'start' || action === 'stop') && brainstormHandingOver(ctx.stateDir, projectId)) return sendJson(res, 409, { error: HANDING_OVER, busy: true });
	if (action === 'status') {
		if (!passes(ctx.limits.chatControl, `ask-main-status:${projectId}`, CHAT_CONTROL_MIN_GAP_MS)) return sendJson(res, 429, { error: 'wait a moment' });
		const host = await chatHostsOf(ctx).ask(projectId);
		const status = host?.status ?? null;
		const inFlight = [...ctx.chat.askJobs.values()].filter((job) => job.projectId === projectId && job.state !== 'failed').length;
		const saved = readAskSettings(ctx.stateDir, projectId);
		const running = status !== null && ['starting', 'working', 'waiting', 'idle'].includes(status.state);
		trace(project, 'ask.main-status', status?.sessionId ?? 'none', running ? `${status?.state}` : 'not running', who);
		return sendJson(res, 200, { running, state: status?.state ?? 'stopped', busy: running && (status?.state !== 'idle' || inFlight > 0), inFlight, session: status?.sessionId.slice(0, 8) ?? null, model: status?.model ?? null, settings: saved });
	}
	if (action === 'last') {
		const last = ctx.chat.askMainLast.get(projectId);
		if (!last) return sendJson(res, 200, { state: 'none' });
		return sendJson(res, 200, last.state === 'done' ? { state: 'done', ...mainReply(last.reply) } : { state: last.state, ...(last.error && { error: last.error }) });
	}
	if (action === 'start') {
		if (!passes(ctx.limits.chatControl, `ask-main:${projectId}`, CHAT_CONTROL_MIN_GAP_MS)) return sendJson(res, 429, { error: 'wait a moment' });
		const started = await startFresh(ctx, project, who);
		if (!started.ok) return sendJson(res, started.status, { error: started.error });
		return sendJson(res, 200, { started: true, session: started.sessionId.slice(0, 8), status: started.status });
	}
	if (action === 'compact' || action === 'clear' || action === 'stop') {
		if (!passes(ctx.limits.chatControl, `ask-main:${projectId}`, CHAT_CONTROL_MIN_GAP_MS)) return sendJson(res, 429, { error: 'wait a moment' });
		return runControl(ctx, res, project, action, who);
	}
	if (action !== 'send') return sendJson(res, 400, { error: 'action must be status, start, send, last, compact, clear or stop' });
	const text = typeof body.text === 'string' ? body.text.trim() : '';
	if (!text || text.length > ASK_CHAT_MAX) return sendJson(res, 400, { error: `write a message of 1-${ASK_CHAT_MAX} characters` });
	if (!passes(ctx.limits.chatSend, `ask-main-send:${projectId}`, CHAT_SEND_MIN_GAP_MS)) return sendJson(res, 429, { error: 'sending too fast: wait a moment' });
	const host = await chatHostsOf(ctx).ask(projectId);
	if (!host?.status || !['idle', 'working', 'waiting'].includes(host.status.state)) return sendJson(res, 409, { error: 'the Brainstorm session is not running: start it first (brainstorm.ts start)' });
	// Busy is refused, not queued: the user's questions come first, and a held request would wait behind them for minutes.
	if (host.status.state !== 'idle' || [...ctx.chat.askJobs.values()].some((job) => job.projectId === projectId && job.state !== 'failed')) return sendJson(res, 409, { error: 'the Brainstorm session is busy answering: send again when it is idle (brainstorm.ts status)', busy: true });
	const waitMs = Math.min(MAIN_WAIT_MAX_MS, Math.max(MAIN_WAIT_MIN_MS, typeof body.waitMs === 'number' && Number.isFinite(body.waitMs) ? body.waitMs : gap(5 * 60 * 1000)));
	const key = `${project.id}|main|${randomUUID()}`;
	const prompt = oriented(ctx, project, projectId, mainPrompt(text));
	const job: AskJob = { key, projectId, plan: project, itemId: '', comment: text, prompt, chat: true, main: { session: caller, trace: traceId }, ...(prompt.startsWith(ORIENT_START) && { oriented: true as const }), state: 'queued', error: '', at: Date.now() };
	ctx.chat.askJobs.set(key, job);
	ctx.chat.askMainLast.set(projectId, { key, state: 'working', reply: '', error: '', at: Date.now() });
	queueJob(ctx, job);
	const deadline = Date.now() + waitMs;
	while (Date.now() < deadline && !res.destroyed) {
		const last = ctx.chat.askMainLast.get(projectId);
		if (last?.key === key && last.state !== 'working') break;
		await sleepAsync(POLL_MS);
	}
	const last = ctx.chat.askMainLast.get(projectId);
	if (last?.key !== key || last.state === 'working') return sendJson(res, 202, { state: 'working', note: 'the Brainstorm session is still answering: read the reply later with brainstorm.ts last' });
	return last.state === 'failed' ? sendJson(res, 409, { error: last.error || 'the Brainstorm session did not answer' }) : sendJson(res, 200, { state: 'done', ...mainReply(last.reply) });
}
