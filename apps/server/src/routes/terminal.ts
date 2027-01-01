// The features that reach the registered main session, at the user's request: the pick-up button (POST /api/pickup/nudge), Complete and Send
// to agent now (their notices are built here), and the Main session chat (/api/chat*). A terminal session is typed into through a transport
// (Orca, tmux or herdr: packages/core/src/integrations/transports.ts) and confirmed from its transcript (apps/server/src/main-session-io.ts).
// A chat session (the chat engine, apps/server/src/addons/chat-engine/chat-host/) is not a transport: it is reached through its host, whatever
// DASHBOARD_TRANSPORT says, and only while that host runs; nothing here ever starts one by itself.

import { KEY_NAMES, createHerdrTransport, createOrcaTransport, createTransports, createTmuxTransport, isKeyName, withOwnTmux } from '@agent-planner/core/integrations/transports.ts';
import { agentSdkInstallCommand, agentSdkPin, chatHostKey, installedAgentSdk } from '@agent-planner/core/integrations/daemon.ts';
import { isAddonOnCached } from '@agent-planner/core/domain/addon-switch.ts';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { HttpError } from '@agent-planner/core/types/results.ts';
import type { KeyName, MainSessionEntry, MainSessionOwner, ResolvedMainSession } from '@agent-planner/core/types/sessions.ts';
import type { ChatEngineInfo, ChatHostStatus, ChatReply, DeliveryBody, MainSessionTarget, NoticeReply, PlanRuntime, SendOutcome } from '../types.ts';
import { execFileAsync, hasPlanClients, pushActivity, pushChat } from '../state.ts';
import type { DashboardContext } from '../context.ts';
import { chatEnabled, chatEngineOn, dashboardEnv, nudgeEnabled, sessionStartEnabled, switchEnv, transportModeOf } from '../switches.ts';
import { resumeFolder } from '@agent-planner/core/storage/resume-folder.ts';
import { mainSessionLiveness, readRegistry, resolveMainSession, transcriptPath } from '@agent-planner/core/storage/sessions.ts';
import { COMMENTS_FILE_MAX_BYTES, COMMENT_QUOTE_MAX, COMMENT_TEXT_MAX, gap } from '../config.ts';
import { plansOwnedBy, rootPlanOf } from '@agent-planner/core/storage/subplans.ts';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { cleanChatMessage, cleanChatText, messageNeedle, noticeBlocker, screenId, sendAndConfirm, userBlocker } from '../main-session-io.ts';
import { directNoteComment, isKnownTarget } from '@agent-planner/core/storage/comments-core.ts';
import { appendFile, stat } from 'node:fs/promises';
import { directNoteMessage } from '../direct-note.ts';
import { ITEM_ID_RE } from '@agent-planner/core/storage/pending-core.ts';
import { TRACE_ID_RE, appendTraceEvent, newTraceId } from '@agent-planner/core/domain/trace.ts';
import { cliCommand } from '@agent-planner/core/domain/commands.ts';
import { HOME_DIR, projectScope } from '@agent-planner/core/storage/locations.ts';
import { plansOfProject } from '@agent-planner/core/storage/projects.ts';
import { isMenuCommandText } from '@agent-planner/core/domain/slash-commands.ts';
import { ledgerRuntimeFor, ledgerScopeOf, recordUserMessage, registerSend } from '@agent-planner/core/storage/user-messages.ts';
import { recordComment } from './comments.ts';
import { isStuck } from '@agent-planner/core/domain/working.ts';
import { guardedImageBody, guardedJsonBody, sendJson } from '../http.ts';
import { CHAT_PASTE_MAX_BYTES, CHAT_PASTE_PER_MESSAGE, CHAT_PASTE_TYPES, chatPastePath, saveChatPaste, sniffChatImage, withImageTokens } from '@agent-planner/core/storage/chat-paste.ts';
import { pageFromQuery, pageFromRequest, unknownPage } from '../page-ref.ts';
import { isPeerSession } from '../addons/installed.ts';
import { pushPlansSummary } from '../payload.ts';
import { docsOf, sharedOwner } from '../shared-view.ts';
import { ownerOnProjectPage } from '../doc-owner.ts';
import { readTranscriptLines } from '../transcript.ts';
import { ChatRowLog, withImageDataCap } from '../chat-rows.ts';
import { withMessageIds } from '../user-message-rows.ts';
import { sniffImage } from '../comment-images.ts';
import { ChatHostPool, ENDED_STATES, FALLBACK_MIN_CLAUDE, IMAGE_MAX_BYTES, checkClaude, chatSendAction, chatSendDetail, chatSendPreview, engineSwitch, readChatHostRecord, slashCommandOf, terminalOnlyCommand, terminalOnlyError, type ChatHostConnection, type ChatHostUpdate, type ChatImageBlock } from '../addons/installed.ts';

// POST /api/pickup/nudge: a request that makes this server type into a terminal, at the user's
// explicit request ("a button that tells the main session to pick up"). It is deliberately narrow:
// the body only names a plan; the text typed is a fixed sentence built here from a count, the plan
// id and a random nonce (never an item title or anything from the request); the target is the
// terminal the plan's main session registered for itself, and only while that session is alive;
// the commands are fixed `orca terminal` argvs; and it is rate limited. DASHBOARD_NUDGE=off removes it (a dashboard's switch, ../switches.ts).
// Whether it landed is read from the main session's transcript (see apps/server/src/main-session-io.ts).
export const ORCA_BIN = process.env.DASHBOARD_ORCA_BIN || 'orca';
export const NUDGE_MIN_GAP_MS = gap(15000);
export const CONFIRM_MS = Number(process.env.DASHBOARD_CONFIRM_MS || 6000);
export const TMUX_BIN = process.env.DASHBOARD_TMUX_BIN || 'tmux';
export const HERDR_BIN = process.env.DASHBOARD_HERDR_BIN || 'herdr';
/**
 * A dashboard's terminal transports, made on first use. auto: Orca when the session was registered from Orca, then tmux, then herdr; its
 * DASHBOARD_TRANSPORT switch (orca|tmux|herdr) forces one. Read once, as a server read it at start.
 */
export const transportsOf = (ctx: DashboardContext): ReturnType<typeof createTransports> =>
	(ctx.transports ??= createTransports({
		orca: createOrcaTransport((args) => execFileAsync(ORCA_BIN, args, { timeout: 15000 })),
		tmux: createTmuxTransport((args) => execFileAsync(TMUX_BIN, args, { timeout: 15000 })),
		herdr: createHerdrTransport((args) => execFileAsync(HERDR_BIN, args, { timeout: 15000 })),
		mode: transportModeOf(ctx),
	}));

// The Main session chat (sending, keys, the screen) and the chat engine's routes: a dashboard's DASHBOARD_CHAT=off removes them (reading stays).
// The chat engine also needs DASHBOARD_HEADLESS=on (../switches.ts).

// A sub plan's items are archived with --plan <sub plan>: the main session's own default plan is the root's. A project's main session has no plan
// of its own, so a message to it always names the plan; a project's own items are archived with --project <id>.
const isSubplan = (scope: PlanRuntime) => rootPlanOf(scope.ctx.dataDir, scope.id) !== scope.id;
const scopeFlag = (scope: PlanRuntime, owner: MainSessionOwner) => (scope.project ? ` --project ${scope.project}` : owner.kind === 'project' || isSubplan(scope) ? ` --plan ${scope.id}` : '');
/** How messages and the activity feed name a page: `plan <id>` or `project <id>`. */
const scopeLabel = (scope: PlanRuntime): string => (scope.project ? `project ${scope.project}` : `plan ${scope.id}`);
/** A trace event's target for the page as a whole: `plan:<id>`, or a project's runtime id `project:<id>`. */
export const scopeTarget = (scope: PlanRuntime): string => (scope.project ? scope.id : `plan:${scope.id}`);

/**
 * Who handles a page's nudges, Complete notices, direct notes and chat. A plan: mainSessionFor (its live plan session, else its project's main
 * session). A project: its own main session.
 */
export const handlerOf = (scope: PlanRuntime): ResolvedMainSession | null => {
	const { ctx } = scope;
	if (!scope.project) return resolveMainSession(ctx.dataDir, ctx.stateDir, scope.id);
	const entry = readRegistry(ctx.stateDir).projects[scope.project];
	return entry?.sessionId ? { owner: { kind: 'project', id: scope.project }, entry } : null;
};
/** The owner whose own session a page's session buttons start and stop: a root plan (a sub plan is refused before), or the project. */
export const ownOwnerOf = (scope: PlanRuntime): MainSessionOwner => (scope.project ? { kind: 'project', id: scope.project } : { kind: 'plan', id: scope.id });
export const registeredEntry = (ctx: DashboardContext, owner: MainSessionOwner): MainSessionEntry | undefined => {
	const registry = readRegistry(ctx.stateDir);
	return (owner.kind === 'plan' ? registry.plans : registry.projects)[owner.id];
};
const shellQuote = (text: string) => `'${text.replace(/'/g, `'\\''`)}'`;

/** The command that continues a chat session in a terminal: in the folder the session ran in, where Claude Code keeps the session. */
export const resumeCommand = (sessionId: string, folder: string): string => `cd ${shellQuote(folder)} && claude --resume ${sessionId}`;

/** The first message of a new main session, the same for a terminal session (session.ts start) and a chat session. */
export const sessionPrompt = (owner: MainSessionOwner): string =>
	owner.kind === 'project'
		? `You are the main (coordinator) session for dashboard project "${owner.id}". Read "${path.join(HOME_DIR, 'specs', 'core', 'workflow.md')}" (who is who, the channels and the rules), run: ${cliCommand('projects')} show ${owner.id}, then wait for the user's instructions in this terminal or the dashboard chat.`
		: `You are the main (coordinator) session for dashboard plan "${owner.id}". Read "${path.join(HOME_DIR, 'specs', 'core', 'workflow.md')}" (who is who, the channels and the rules), run: ${cliCommand('plan', owner.id)} status, then wait for the user's instructions in this terminal or the dashboard chat.`;

// ---------------------------------------------------------------------------
// The chat engine's hosts: this server keeps one connection per running host. It reconnects to the live hosts when it starts (a host outlives
// a dashboard restart), and to one started while it was down as soon as a page or a route needs it.
// ---------------------------------------------------------------------------

/** A dashboard's chat hosts: the pool is made on first use. */
export const chatHostsOf = (ctx: DashboardContext): ChatHostPool => (ctx.chat.hosts ??= new ChatHostPool(ctx.stateDir, (owner, update) => onChatHostUpdate(ctx, owner, update), () => dashboardEnv(ctx)));

/** When a dashboard starts: reconnects to the chat hosts that outlived the last server run. */
export function reconnectChatHosts(ctx: DashboardContext): void {
	if (chatEngineOn(ctx)) chatHostsOf(ctx).reconnect().catch((err: unknown) => console.error('[dashboard] chat host reconnect failed:', err));
}

/**
 * The live session that handles the plan (mainSessionFor), and whose it is: a terminal reached through a transport, or a running chat session
 * reached through its host.
 */
export type LiveMainSession = ({ engine: 'terminal'; target: MainSessionTarget } | { engine: 'chat'; entry: MainSessionEntry; host: ChatHostConnection }) & { owner: MainSessionOwner; stateDir: string };

export async function liveMainSession(plan: PlanRuntime): Promise<LiveMainSession | HttpError> {
	const { ctx } = plan;
	const handler = handlerOf(plan);
	if (!handler) return { status: 409, error: plan.project ? 'no main session is registered for this project' : 'no main session is registered for this plan' };
	const { owner, entry } = handler;
	if (entry.engine === 'chat') {
		if (!chatEngineOn(ctx)) return { status: 409, error: 'the main session is a chat session and the chat engine is off (DASHBOARD_HEADLESS is not on)' };
		const host = await chatHostsOf(ctx).ensure(owner);
		if (!host || host.status?.sessionId !== entry.sessionId) return { status: 409, error: 'the chat session is not running: start it again with Resume in chat' };
		return { engine: 'chat', entry, host, owner, stateDir: ctx.stateDir };
	}
	// Another session started in the registered terminal (the SessionStart hook marked it): typing there would reach that session instead.
	if (entry.displacedBy) return { status: 409, error: `the registered session no longer runs in that terminal (session ${entry.displacedBy.slice(0, 8)}... started there): nothing was typed. Resume the main session or take it over first` };
	if (mainSessionLiveness(entry) !== 'alive') return { status: 409, error: 'the main session is not alive (no recent activity): start or restore it first' };
	// A dashboard tmux session another owner registered later (the old project name) is not this session's terminal.
	const terminal = await transportsOf(ctx).resolve(withOwnTmux(readRegistry(ctx.stateDir), entry));
	if ('error' in terminal) return { status: 409, error: terminal.error };
	return { engine: 'terminal', target: { entry, transport: terminal.transport, target: terminal.target, transcriptFile: transcriptPath(entry.sessionId) }, owner, stateDir: ctx.stateDir };
}

const sessionIdOf = (session: LiveMainSession): string => (session.engine === 'chat' ? session.entry.sessionId : session.target.entry.sessionId);

/** What a text typed into a terminal is: the user's own page message (its recorded id, or null when it could not be recorded), or a dashboard notice of one kind (the clicking user's trace when there is one). */
// `byUser`: a notice kind the user's own click sends (the pick-up button, Send to agent now).
type SendSource = { userMessageId: string | null } | { notice: string; trace?: string; byUser?: boolean };

/** A send's outcome, why it failed when it did, and whether the chat host already traced it (chat.send). */
type SendResult = SendOutcome & { error?: string; traced?: true };

/**
 * Sends text to the live main session. A terminal gets it typed and confirmed from the transcript; a chat session gets it as one message
 * (newlines kept, images as image blocks), delivered once `claude` replays it, queued while it is busy. There is no Enter fallback for a chat.
 * `tracePlan` (a chat session only) has the host write the message's chat.send line.
 * `userMessageId`: the id of the user's own page message this text is (storage/user-messages.ts). Every text typed into a terminal is registered first, so the
 * UserPromptSubmit hook that sees it a moment later records the user's message once under that id; any other text (a nudge, a notice, a note) is registered with no
 * id, and the hook never records it as the user's words.
 */
async function sendToMainSession(session: LiveMainSession, text: string, needle: string, images: readonly ChatImageBlock[] = [], tracePlan?: string, menu = false, source: SendSource = { notice: 'dashboard' }): Promise<SendResult> {
	// Registered only once the screen let the text through: a refused send must leave nothing for the hook to match.
	const beforeSend = (): void => registerSend(session.stateDir, session.engine === 'terminal' ? session.target.entry.sessionId : '', text, 'userMessageId' in source ? source.userMessageId : null, 'notice' in source ? { kind: source.notice, ...(source.trace && { trace: source.trace }) } : null);
	if (session.engine === 'terminal') return sendAndConfirm({ transport: session.target.transport, target: session.target.target, text, needle, transcriptFile: session.target.transcriptFile, confirmMs: CONFIRM_MS, menu, beforeSend, blocker: 'userMessageId' in source || source.byUser ? userBlocker : noticeBlocker });
	const delivery = await session.host.deliver(text, CONFIRM_MS, images, tracePlan);
	const traced = delivery.traced ? { traced: true as const } : {};
	if (delivery.state === 'failed') return { state: 'failed', verifiedBy: null, enterRepeated: false, error: delivery.error, ...traced };
	return { state: delivery.state, verifiedBy: delivery.state === 'delivered' ? 'replay' : null, enterRepeated: false, ...traced };
}

const viaOf = (session: LiveMainSession | null | undefined): string | null => (session ? (session.engine === 'chat' ? 'chat' : session.target.transport.name) : null);

// What the page shows for a send result.
export function deliveryBody(result: SendOutcome, session: LiveMainSession | null | undefined): DeliveryBody {
	return { via: viaOf(session), submitted: result.state === 'submitted' || result.state === 'delivered', state: result.state, verifiedBy: result.verifiedBy, enterRepeated: result.enterRepeated, ...(result.screenTail ? { screenTail: result.screenTail } : {}) };
}

function outcomeText(result: SendOutcome): string {
	if (result.state === 'submitted') return 'submitted (seen in the session transcript)';
	if (result.state === 'delivered') return 'delivered (the chat session took it)';
	if (result.state === 'queued') return 'queued (the session takes it after its current step)';
	if (result.state === 'failed') return 'failed';
	return `typed, not confirmed: ${result.state}${result.enterRepeated ? ', Enter pressed again' : ''}`;
}

const unreachable = (session: LiveMainSession, result: SendResult) => (session.engine === 'chat' ? `could not reach the chat session: ${result.error ?? 'it did not answer'}` : 'could not reach the main session terminal (is Orca running?)');

/** A send that typed nothing: the screen's reason, else the transport could not be reached. */
const sendFailure = (session: LiveMainSession, result: SendResult) => ({ status: result.blocked ? 409 : 502, body: { error: result.blocked ?? unreachable(session, result) } });

// One nudge, whether the user pressed the button or the daemon's auto-nudge fired (which reaches a running chat session and skips a stopped
// one, like any session that is not alive). -> { status, body }
export async function performNudge(plan: PlanRuntime, { auto = false }: { auto?: boolean } = {}): Promise<NoticeReply> {
	const { ctx } = plan;
	// Items the main session already said it is working on are not nudged again, unless nothing has happened on them for a while (stuck).
	const waiting = plan.pending.filter((item) => item.status === 'pickup' && (!item.working || isStuck(item.working)));
	if (waiting.length === 0) return { status: 409, body: { error: 'nothing is waiting in pickup' } };
	const session = await liveMainSession(plan);
	if ('error' in session) return { status: session.status, body: { error: session.error } };
	const blocked = await inputBlocker(session, auto ? noticeBlocker : userBlocker);
	if (blocked) return { status: 409, body: { error: blocked } };
	const recipient = chatHostKey(session.owner);
	if (Date.now() - (ctx.limits.nudge.get(recipient) ?? 0) < NUDGE_MIN_GAP_MS) return { status: 429, body: { error: 'just nudged: wait a few seconds' } };
	ctx.limits.nudge.set(recipient, Date.now());

	const nonce = `[nudge:${randomBytes(3).toString('hex')}]`;
	const message = `Dashboard: ${waiting.length} item${waiting.length === 1 ? ' is' : 's are'} waiting in Ready for pickup (${scopeLabel(plan)}). Pick ${waiting.length === 1 ? 'it' : 'them'} up now: follow the dashboard sync reminder, act on each, then run pending.ts${scopeFlag(plan, session.owner)} done.${!plan.project && isSubplan(plan) ? ` (${plan.id} is a sub plan: every command takes --plan ${plan.id}.)` : ''} ${nonce}`;
	const result = await sendToMainSession(session, message, nonce, [], undefined, false, { notice: 'nudge', byUser: !auto });
	for (const trace of new Set(waiting.map((item) => item.trace || 'tr_legacy'))) {
		appendTraceEvent(plan.traceRoot, { trace, plan: plan.id, actor: auto ? 'daemon' : 'user', session: session.engine === 'chat' ? session.entry.sessionId : null, action: result.state === 'failed' ? 'pickup.nudge.failed' : 'pickup.nudge', target: scopeTarget(plan), detail: `${auto ? 'auto: ' : ''}${waiting.length} item(s) -> main session ${sessionIdOf(session).slice(0, 8)}: ${outcomeText(result)}` });
	}
	plan.refreshTraces();
	if (result.state === 'failed') return sendFailure(session, result);
	return { status: 200, body: { sent: true, items: waiting.length, mainSession: sessionIdOf(session).slice(0, 8), ...deliveryBody(result, session) } };
}

// The message the user's Complete sends (POST /api/pending/move { to: 'close' }): its own fixed sentence, not the pick-up one. It names the plan and
// the item ids (they match ITEM_ID_RE: lowercase letters, digits and hyphens) so the main session can archive without looking anything up; never a
// title or the user's note. Same target rule (the plan's registered, alive main session) and confirmation as the nudge, with its own, shorter rate limit.
export const COMPLETE_MIN_GAP_MS = gap(5000);

/** One of the four notices below: what differs between them. */
interface Notice {
	/** Names the nonce, `[<kind>:...]`, and the trace action, `<kind>.notice` or `<kind>.notice.failed`. */
	kind: 'complete' | 'approve' | 'transform' | 'complete-session';
	/** The one fixed sentence, built from ids only and ending in the nonce. */
	message: (owner: MainSessionOwner, nonce: string) => string;
	/** How the send is registered when it is typed into a terminal; left out, it is registered as `dashboard`. */
	source?: SendSource;
	/** The trace the event goes under, read after the send. */
	trace: () => string | undefined;
	/** The trace line's words, before how it was sent and how it ended. */
	announced: string;
	items: number;
	/** The one session that may be told: when another handles the plan now, nobody is messaged. */
	onlySession?: string | undefined;
}

/** Why nothing may be typed into the session's terminal now, or null: asked before a send takes its rate limit or records anything. A chat session has no screen. */
const inputBlocker = async (session: LiveMainSession, blocker = noticeBlocker): Promise<string | null> => (session.engine === 'terminal' ? blocker(await session.target.transport.screen(session.target.target, SCREEN_LINES)) : null);

/**
 * Sends one notice to the live main session: the addressee, a look at its screen, the rate limit the four notices share per receiving session, the send, the trace line and
 * the reply. A failed send is traced and answered 502.
 */
async function sendNotice(plan: PlanRuntime, notice: Notice): Promise<NoticeReply> {
	const { ctx } = plan;
	const session = await liveMainSession(plan);
	if ('error' in session) return { status: session.status, body: { error: session.error } };
	if (notice.onlySession && sessionIdOf(session) !== notice.onlySession) return { status: 409, body: { error: 'the session that picked it up is not the one that handles its plan now: it will see the item in its next reminder' } };
	// Read before the rate limit, so its check and its claim stay one step.
	const blocked = await inputBlocker(session);
	if (blocked) return { status: 409, body: { error: blocked } };
	const recipient = chatHostKey(session.owner);
	if (Date.now() - (ctx.limits.completeNotice.get(recipient) ?? 0) < COMPLETE_MIN_GAP_MS) return { status: 429, body: { error: 'just messaged: wait a few seconds' } };
	ctx.limits.completeNotice.set(recipient, Date.now());
	const nonce = `[${notice.kind}:${randomBytes(3).toString('hex')}]`;
	const result = await sendToMainSession(session, notice.message(session.owner, nonce), nonce, [], undefined, false, notice.source);
	appendTraceEvent(plan.traceRoot, { trace: notice.trace() || 'tr_legacy', plan: plan.id, actor: 'user', session: session.engine === 'chat' ? session.entry.sessionId : null, action: result.state === 'failed' ? `${notice.kind}.notice.failed` : `${notice.kind}.notice`, target: scopeTarget(plan), detail: `${notice.announced} via ${viaOf(session)}: ${outcomeText(result)}`.slice(0, 190) });
	plan.refreshTraces();
	if (result.state === 'failed') return sendFailure(session, result);
	return { status: 200, body: { sent: true, items: notice.items, mainSession: sessionIdOf(session).slice(0, 8), ...deliveryBody(result, session) } };
}

/**
 * The Complete notice. `onlySession` (a global item: the session that picked it up) is the one session that may be told: when another session
 * handles the plan now (the one that picked it up went stale, and its project's main session stands in), nobody is messaged.
 */
export async function performCompleteNotice(plan: PlanRuntime, itemIds: readonly string[], { global = false, onlySession }: { global?: boolean; onlySession?: string } = {}): Promise<NoticeReply> {
	const ids = itemIds.filter((id) => ITEM_ID_RE.test(id));
	return sendNotice(plan, {
		kind: 'complete',
		message: (owner, nonce) => `Dashboard: the user marked ${ids.length === 1 ? '1 item' : `${ids.length} items`} complete in ${global ? 'the global docs' : scopeLabel(plan)}: nothing to review or answer. Archive ${ids.length === 1 ? 'it' : 'each'}: ${ids.map((id) => `pending.ts${global ? ' --global' : scopeFlag(plan, owner)} done ${id}`).join(' ; ')}. ${nonce}`,
		source: { notice: 'complete' },
		trace: () => plan.pending.find((item) => item.id === ids[0])?.trace,
		announced: `${ids.length} completed item(s) announced to the main session`,
		items: ids.length,
		onlySession,
	});
}

/** A ticket's task ids are plan task ids: lowercase letters, digits and hyphens. Anything else is dropped so no free text reaches the terminal. */
const TASK_ID_RE = /^[a-z0-9][a-z0-9-]{0,79}$/;

/**
 * The Approve notice (the third approved exception, root AGENTS.md): when the user's Approve moves an improvement ticket from pending to pickup, the
 * addressee of Complete is told one fixed sentence built from ids only (the ticket id, its task ids, the scope id and the ticket's trace id), never
 * a title or body. Same addressee rule, confirmation and rate limit as the Complete notice (the two share the receiving session's gap).
 */
export async function performApproveNotice(plan: PlanRuntime, ticket: { id: string; improves: readonly string[]; trace: string }): Promise<NoticeReply> {
	const taskIds = ticket.improves.filter((id) => TASK_ID_RE.test(id));
	const traceFlag = TRACE_ID_RE.test(ticket.trace) ? ` --trace ${ticket.trace}` : '';
	return sendNotice(plan, {
		kind: 'approve',
		message: (owner, nonce) => `[dashboard] The user approved improvement ticket ${ticket.id} (task${taskIds.length === 1 ? '' : 's'} ${taskIds.join(', ')}) on ${scopeLabel(plan)}: start them with plan.ts${scopeFlag(plan, owner)} start <task>${traceFlag}. ${nonce}`,
		source: { notice: 'approve' },
		trace: () => ticket.trace,
		announced: `ticket ${ticket.id} approval announced to the main session`,
		items: 1,
	});
}

/**
 * The Turn into a task notice (the fourth approved exception, root AGENTS.md): after the user's click stamped the ask and moved it to pickup, the
 * addressee of Complete is told one fixed sentence built from ids only (the ask id, the scope and the ask's trace id), never its title or body, as
 * the Approve notice does. Same addressee rule, confirmation and rate limit as the Complete notice; a failure never undoes the move.
 */
export async function performTransformNotice(plan: PlanRuntime, ask: { id: string; trace: string }): Promise<NoticeReply> {
	if (!ITEM_ID_RE.test(ask.id)) return { status: 400, body: { error: 'not an item id' } };
	const traceFlag = TRACE_ID_RE.test(ask.trace) ? ` --trace ${ask.trace}` : '';
	return sendNotice(plan, {
		kind: 'transform',
		message: (owner, nonce) => `[dashboard] The user pressed Turn into a task on ask ${ask.id} on ${scopeLabel(plan)}. It waits in Ready for pickup: pick it up (pending.ts${scopeFlag(plan, owner)} pickup ${ask.id}), then make the task with ask.ts${scopeFlag(plan, owner)} transform ${ask.id} --task <new id> --phase <phase> --title "<title>"${traceFlag}. ${nonce}`,
		source: { notice: 'transform' },
		trace: () => ask.trace,
		announced: `ask ${ask.id} Turn into a task announced to the main session`,
		items: 1,
	});
}

/**
 * The Complete session notice (the fifth approved exception, root AGENTS.md): after the user's click stamped a session summary card, the addressee of
 * Complete is told one fixed sentence built from ids only (the summary card id, the scope and the card's trace id), never its title or body. It names the
 * skill and the one CLI that closes the card. Same addressee rule, confirmation and rate limit as the Complete notice; a failure never undoes the stamp.
 */
export async function performCompleteSessionNotice(plan: PlanRuntime, summary: { id: string; trace: string }): Promise<NoticeReply> {
	if (!ITEM_ID_RE.test(summary.id)) return { status: 400, body: { error: 'not an item id' } };
	const traceFlag = TRACE_ID_RE.test(summary.trace) ? ` --trace ${summary.trace}` : '';
	return sendNotice(plan, {
		kind: 'complete-session',
		message: (_owner, nonce) => `[dashboard] The user pressed Complete session on summary card ${summary.id} on ${scopeLabel(plan)}: run the complete-session wrap-up (skill complete-session) for it, then close the card with its result: remind.ts --complete-summary ${summary.id} --result-file <path>${traceFlag}. ${nonce}`,
		trace: () => summary.trace,
		announced: `summary ${summary.id} Complete session announced to the main session`,
		items: 1,
	});
}

export async function handlePickupNudge(ctx: DashboardContext, req: IncomingMessage, res: ServerResponse): Promise<void> {
	const body = await guardedJsonBody(req, res);
	if (!body) return;
	if (!nudgeEnabled(ctx)) return sendJson(res, 404, { error: 'nudge is disabled' });
	const plan = pageFromRequest(ctx, body);
	if (!plan) return sendJson(res, 400, { error: unknownPage(body) });
	const { status, body: payload } = await performNudge(plan);
	return sendJson(res, status, payload);
}

// ---------------------------------------------------------------------------
// Main session chat: the conversation of the plan's main session and a message box. A terminal session's rows are read from its transcript; a
// running chat session's come from its host (drafts included) under the host's epoch. The user asked for an always-on chat window, so sending
// has no extra toggle, but it keeps every guard of the other POSTs (same-origin, x-dashboard header, JSON, size cap), reaches only the plan's
// registered, live main session, rate limits, and traces each message.
// ---------------------------------------------------------------------------

// Sessions whose chat this server keeps in memory: the least recently used goes first.
export const CHAT_SOURCES_KEPT = 20;
export const CHAT_SEND_MIN_GAP_MS = gap(2000);

/** What this server has read of one main session's transcript: its rows and where to read on from. */
export interface ChatState {
	sessionId: string;
	file: string | null;
	offset: number;
	/** Names the chat source: new for every session and every server run, so a page knows its copy is from another one. */
	epoch: string;
	log: ChatRowLog;
}


function mainSessionOf(plan: PlanRuntime): MainSessionEntry | undefined {
	return handlerOf(plan)?.entry;
}

function chatOfSession(ctx: DashboardContext, sessionId: string): ChatState {
	const kept = ctx.chat.sources.get(sessionId);
	ctx.chat.sources.delete(sessionId);
	const chat = kept ?? { sessionId, file: null, offset: 0, epoch: randomBytes(4).toString('hex'), log: new ChatRowLog() };
	ctx.chat.sources.set(sessionId, chat);
	for (const oldest of ctx.chat.sources.keys()) {
		if (ctx.chat.sources.size <= CHAT_SOURCES_KEPT) break;
		ctx.chat.sources.delete(oldest);
	}
	return chat;
}

/** Reads what the transcript gained since the last read. -> whether the source's rev moved. */
export function syncChat(chat: ChatState): boolean {
	if (!chat.sessionId) return false;
	chat.file ??= transcriptPath(chat.sessionId);
	if (!chat.file) return false;
	const revBefore = chat.log.rev;
	const { lines, nextOffset } = readTranscriptLines(chat.file, chat.offset);
	chat.offset = nextOffset;
	for (const line of lines) chat.log.ingestLine(line);
	return chat.log.rev > revBefore;
}

/** The running host of an owner's chat session, when this server holds a connection to it. */
function runningHost(ctx: DashboardContext, owner: MainSessionOwner | undefined, entry: MainSessionEntry | undefined): ChatHostConnection | undefined {
	if (!chatEngineOn(ctx) || entry?.engine !== 'chat' || !owner) return undefined;
	const host = chatHostsOf(ctx).get(owner);
	return host && host.status?.sessionId === entry.sessionId && host.mirror.epoch ? host : undefined;
}

// Whether a chat session can start here: the switches and the pinned SDK are checked at once, `claude --version` in the background, and the
// answer is kept for a few minutes so a page poll never waits on it.
const ENGINE_CHECK_MS = 5 * 60 * 1000;
/** Why no chat session can start while the `chat-engine` add-on is off (the engine is then absent, whatever DASHBOARD_HEADLESS says). */
const ADDON_OFF_REASON = 'the chat engine add-on is off';

/** How long the quick check (the headless switch, the SDK on disk) is trusted: a flip of daemon-settings.json or an install shows within this. */
export const ENGINE_QUICK_REFRESH_MS = 1000;

function quickEngineCheck(env: NodeJS.ProcessEnv, needsVariable: boolean, dashboardDir?: string): { available: boolean; reason: string | null } {
	const switched = engineSwitch(env);
	if (!switched.ok) return { available: false, reason: switched.reason };
	const pin = agentSdkPin(dashboardDir);
	const installed = installedAgentSdk(dashboardDir);
	if (!pin) return { available: false, reason: 'apps/server/package.json pins no Agent SDK version' };
	if (installed?.version !== pin) return { available: false, reason: `the Agent SDK ${pin} is not installed: run ${agentSdkInstallCommand(dashboardDir, { needsVariable })}` };
	return { available: true, reason: null };
}

/**
 * A dashboard's engine check as last made: the quick one (switches and SDK, never `claude`) until the first full one lands. The quick one is
 * made again at most every ENGINE_QUICK_REFRESH_MS (never a file read per call): turned on, or the SDK installed, the engine reads as available
 * again at once (its full check follows); turned off or the SDK gone (an unreadable settings file reads as off), it reads as unavailable.
 */
export function engineAvailability(ctx: DashboardContext, now: number = Date.now(), dashboardDir?: string): { available: boolean; reason: string | null; checkedAt: number } {
	if (!isAddonOnCached('chat-engine', ctx.dataDir)) return { available: false, reason: ADDON_OFF_REASON, checkedAt: now };
	const held = ctx.engine.availability;
	if (held && now >= ctx.engine.quickAt && now - ctx.engine.quickAt < ENGINE_QUICK_REFRESH_MS) return held;
	const quick = quickEngineCheck(switchEnv(ctx), ctx.switchesFromEnv, dashboardDir);
	const before = ctx.engine.quick;
	ctx.engine.quickAt = now;
	ctx.engine.quick = quick;
	// A full check's own answer (`claude` too old) stands while the quick one is unchanged; a change of the quick one replaces it.
	if (!held || !before || before.available !== quick.available || before.reason !== quick.reason) ctx.engine.availability = { ...quick, checkedAt: quick.available || !held ? 0 : now };
	return ctx.engine.availability as NonNullable<typeof ctx.engine.availability>;
}

/** Whether a chat session can start now (the last full check), and why not; read by the Brainstorm session's start too (routes/ask.ts). */
export const chatEngineAvailable = (ctx: DashboardContext): { available: boolean; reason: string | null } => {
	const { available, reason } = engineAvailability(ctx);
	return { available, reason };
};

export function refreshEngineAvailability(ctx: DashboardContext): Promise<void> {
	if (!isAddonOnCached('chat-engine', ctx.dataDir)) return Promise.resolve();
	ctx.engine.checking ??= (async () => {
		const env = switchEnv(ctx);
		const quick = quickEngineCheck(env, ctx.switchesFromEnv);
		ctx.engine.quick = quick;
		ctx.engine.quickAt = Date.now();
		if (!quick.available) {
			ctx.engine.availability = { ...quick, checkedAt: Date.now() };
			return;
		}
		const claude = await checkClaude(env, installedAgentSdk()?.claudeCodeVersion ?? FALLBACK_MIN_CLAUDE);
		ctx.engine.availability = { available: claude.ok, reason: claude.ok ? null : claude.reason, checkedAt: Date.now() };
	})().finally(() => {
		ctx.engine.checking = null;
	});
	return ctx.engine.checking;
}

function engineInfo(ctx: DashboardContext, owner: MainSessionOwner | undefined, entry: MainSessionEntry | undefined, host: ChatHostConnection | undefined): ChatEngineInfo {
	if (Date.now() - engineAvailability(ctx).checkedAt > ENGINE_CHECK_MS) void refreshEngineAvailability(ctx);
	const chatEngine = entry?.engine === 'chat';
	const record = chatEngine && !host && owner ? readChatHostRecord(ctx.stateDir, owner) : null;
	const ended = record && record.sessionId === entry?.sessionId && ENDED_STATES.includes(record.state) ? { state: record.state, reason: record.reason ?? null } : null;
	const hostGone = chatEngine && !host && !(record?.pid != null && mainSessionLiveness(entry) === 'alive');
	// DASHBOARD_SESSION_START=off makes the chat engine unavailable to the page too, so the header offers no chat start button.
	const available = sessionStartEnabled(ctx) && engineAvailability(ctx).available;
	const reason = sessionStartEnabled(ctx) ? engineAvailability(ctx).reason : CHAT_START_OFF;
	return { engine: chatEngine ? 'chat' : 'terminal', available, reason, host: host?.status ?? null, ended, resumeCommand: hostGone && entry ? resumeCommand(entry.sessionId, owner ? resumeFolder(ctx.dataDir, owner, entry.cwd, ctx.repoRoot).folder : ctx.repoRoot) : null };
}

/** The ledger scope of a page: its project, or the project of its plan, or the plan itself. */
const pageLedgerScope = (plan: PlanRuntime): string => ledgerScopeOf(plan.ctx.dataDir, plan.project ? { kind: 'project', id: plan.project } : { kind: 'plan', id: plan.id });

export function chatPayload(plan: PlanRuntime, { since = 0, epoch = '' }: { since?: number; epoch?: string } = {}): ChatReply {
	const { ctx } = plan;
	const handler = handlerOf(plan);
	const entry = handler?.entry;
	const host = runningHost(ctx, handler?.owner, entry);
	const common = { enabled: chatEnabled(ctx), transport: transportModeOf(ctx), session: entry?.sessionId ? entry.sessionId.slice(0, 8) : null, state: entry?.sessionId ? mainSessionLiveness(entry) : ('none' as const), prompts: host?.prompts ?? [], engine: engineInfo(ctx, handler?.owner, entry, host) };
	if (host) {
		const reset = epoch !== host.mirror.epoch;
		return { ...common, epoch: host.mirror.epoch, reset, rows: withMessageIds(ledgerRuntimeFor(ctx.dataDir), pageLedgerScope(plan), withImageDataCap(reset ? host.mirror.rows() : host.mirror.since(since))) };
	}
	const chat = chatOfSession(ctx, entry?.sessionId ?? '');
	syncChat(chat);
	const reset = epoch !== chat.epoch;
	return { ...common, epoch: chat.epoch, reset, rows: withMessageIds(ledgerRuntimeFor(ctx.dataDir), pageLedgerScope(plan), withImageDataCap(reset ? chat.log.rows() : chat.log.since(since))) };
}

// Tell connected pages a plan's (or project's) chat has something new (they then fetch /api/chat). Each session is read once, then every page it
// handles is told. A running chat session pushes its own rows (onChatHostUpdate), so its transcript is not watched here.
/** Starts a dashboard's chat watch, every second. -> its timer. */
export const watchChats = (ctx: DashboardContext): ReturnType<typeof setInterval> => setInterval(() => {
	const watchers = new Map<string, string[]>();
	for (const plan of [...ctx.plans.values(), ...ctx.live.projects.values()]) {
		if (!hasPlanClients(ctx, plan.id)) continue;
		const handler = handlerOf(plan);
		const entry = handler?.entry;
		// A host started while this server was down is found here, as soon as a page it handles is open.
		if (chatEngineOn(ctx) && entry?.engine === 'chat' && handler) void chatHostsOf(ctx).ensure(handler.owner);
		if (runningHost(ctx, handler?.owner, entry)) continue;
		const sessionId = entry?.sessionId;
		if (sessionId) watchers.set(sessionId, [...(watchers.get(sessionId) ?? []), plan.id]);
	}
	for (const [sessionId, planIds] of watchers) {
		const chat = chatOfSession(ctx, sessionId);
		if (!syncChat(chat)) continue;
		for (const planId of planIds) pushChat(ctx, { type: 'chat', plan: planId, session: sessionId.slice(0, 8), epoch: chat.epoch });
	}
}, 1000).unref();

// ---------------------------------------------------------------------------
// The chat engine's updates: rows and cards go to every page the host's session handles (an answered card drops out everywhere): a plan session's
// root plan and its sub plans; a project's main session's project page and each plan of the project it handles meanwhile (one with no live
// plan session of its own). A state change refreshes the pages and the lists, and a host that ends is traced once (stop, crash, takeover).
// ---------------------------------------------------------------------------

const END_ACTIONS: Readonly<Record<string, string>> = { stopped: 'chat.stop', crashed: 'chat.crash', 'taken-over': 'chat.takeover' };

/** The pages whose chat is this owner's session: their ids (plan ids, or the project page's `project:<id>`). */
function pagesOf(ctx: DashboardContext, owner: MainSessionOwner): string[] {
	if (owner.kind === 'plan') return plansOwnedBy(ctx.dataDir, owner.id);
	const handledPlans = plansOfProject(ctx.dataDir, owner.id)
		.flatMap((root) => plansOwnedBy(ctx.dataDir, root))
		.filter((planId) => {
			const plan = ctx.plans.get(planId);
			const handler = plan ? handlerOf(plan) : null;
			return handler?.owner.kind === 'project' && handler.owner.id === owner.id;
		});
	return [projectScope(owner.id), ...handledPlans];
}

/** The runtime an owner's own events are traced in: a root plan's, or the project's. */
const runtimeOfOwner = (ctx: DashboardContext, owner: MainSessionOwner): PlanRuntime | undefined => (owner.kind === 'plan' ? ctx.plans.get(owner.id) : ctx.live.projects.get(projectScope(owner.id)));

function onChatHostUpdate(ctx: DashboardContext, owner: MainSessionOwner, update: ChatHostUpdate): void {
	const host = chatHostsOf(ctx).get(owner);
	const sessionId = host?.status?.sessionId ?? registeredEntry(ctx, owner)?.sessionId;
	if (!sessionId) return;
	const session = sessionId.slice(0, 8);
	const pages = pagesOf(ctx, owner);
	if (update.type === 'rows') {
		const rows = withMessageIds(ledgerRuntimeFor(ctx.dataDir), ledgerScopeOf(ctx.dataDir, owner), withImageDataCap(update.rows));
		for (const page of pages) pushChat(ctx, { type: 'chat', plan: page, session, epoch: update.epoch, rows });
	} else if (update.type === 'prompts') {
		for (const page of pages) pushChat(ctx, { type: 'chat', plan: page, session, epoch: update.epoch, prompts: update.prompts });
	} else {
		if (update.type === 'status') traceHostEnd(ctx, owner, update.status);
		// No rows: each page fetches again, with the engine's new state (or, after a stop, the transcript's rows).
		for (const page of pages) pushChat(ctx, { type: 'chat', plan: page, session, epoch: host?.mirror.epoch ?? '', ...(update.type === 'closed' && { prompts: [] }) });
		pushPlansSummary(ctx);
	}
}

function traceHostEnd(ctx: DashboardContext, owner: MainSessionOwner, status: ChatHostStatus): void {
	const action = END_ACTIONS[status.state];
	if (!action || ctx.chat.tracedEnds.has(status.epoch)) return;
	ctx.chat.tracedEnds.add(status.epoch);
	const runtime = runtimeOfOwner(ctx, owner);
	if (!runtime) return;
	appendTraceEvent(runtime.traceRoot, { trace: 'tr_chat', plan: runtime.id, actor: 'daemon', session: status.sessionId, action, target: scopeTarget(runtime), detail: (status.reason ?? status.state).slice(0, 190) });
	runtime.refreshTraces();
	pushActivity(ctx, { kind: 'main', plan: runtime.id, text: `Chat session ${status.sessionId.slice(0, 8)}: ${status.state}${status.reason ? ` (${status.reason})` : ''}` });
}

// ---------------------------------------------------------------------------
// Starting, stopping and steering a chat session. Every route here takes a plan (its root plan's session) or a project (its main session), is
// rate limited and traced with the chat session id, and is off with DASHBOARD_CHAT=off or without DASHBOARD_HEADLESS=on; start is also off with
// DASHBOARD_SESSION_START=off. Nothing starts a chat session but the user's Start or Resume click.
// ---------------------------------------------------------------------------

export const CHAT_START_MIN_GAP_MS = gap(3000);
export const CHAT_CONTROL_MIN_GAP_MS = gap(500);
const CHAT_START_OFF = 'starting chat sessions from the dashboard is disabled (DASHBOARD_SESSION_START=off)';

export const userTrace = (plan: PlanRuntime, action: string, session: string | null, detail: string) => {
	appendTraceEvent(plan.traceRoot, { trace: 'tr_chat', plan: plan.id, actor: 'user', session, action, target: scopeTarget(plan), detail: detail.slice(0, 190) });
	plan.refreshTraces();
};

/**
 * Stops the owner's running chat session and waits until its `claude` has exited (Continue in terminal, the Stop control, the header's Stop),
 * traced on the page it was stopped from. -> the reply, with the command that continues the session in a terminal.
 */
export async function stopChatSession(plan: PlanRuntime, owner: MainSessionOwner): Promise<{ status: number; body: Record<string, unknown> }> {
	const { ctx } = plan;
	const host = await chatHostsOf(ctx).ensure(owner);
	const status = host?.status;
	if (!host || !status) return { status: 409, body: { error: `no chat session runs for this ${owner.kind}` } };
	ctx.chat.tracedEnds.add(status.epoch);
	const gone = await host.stop();
	if (!gone) return { status: 504, body: { error: 'the chat session did not stop in time' } };
	userTrace(plan, 'chat.stop', status.sessionId, `chat session ${status.sessionId.slice(0, 8)} stopped`);
	pushActivity(ctx, { kind: 'plan', plan: plan.id, text: `You stopped the chat session of ${plan.title}` });
	pushPlansSummary(ctx, true);
	return { status: 200, body: { done: true, action: 'stop', resumeCommand: resumeCommand(status.sessionId, resumeFolder(ctx.dataDir, owner, registeredEntry(ctx, owner)?.cwd, ctx.repoRoot).folder) } };
}

export const ATTACH_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
export const ATTACH_MAX_BYTES = IMAGE_MAX_BYTES;
export const ATTACH_KEEP_MS = 10 * 60 * 1000;
export const ATTACH_PER_PLAN = 4;
// The page uploads one image at a time and waits this long between two (apps/web/ui/chat/engine-view.ts ATTACH_MIN_GAP_MS).
export const CHAT_ATTACH_MIN_GAP_MS = gap(250);
const ATTACH_ID_RE = /^[0-9a-f]{16}$/;

/** The images waiting for the next message to one host's session, keyed by its owner key. */
export function waitingImages(ctx: DashboardContext, hostKey: string): Map<string, { image: ChatImageBlock; expiresAt: number }> {
	const held = ctx.chat.attachments.get(hostKey) ?? new Map<string, { image: ChatImageBlock; expiresAt: number }>();
	ctx.chat.attachments.set(hostKey, held);
	for (const [id, entry] of held) if (entry.expiresAt <= Date.now()) held.delete(id);
	return held;
}

/** Forgets the waiting images the composer no longer names. */
export function keepOnlyImages(held: Map<string, unknown>, named: readonly string[]): void {
	for (const id of held.keys()) if (!named.includes(id)) held.delete(id);
}

export const isImageIdList = (value: unknown): value is string[] => Array.isArray(value) && value.length <= ATTACH_PER_PLAN && value.every((id) => typeof id === 'string' && ATTACH_ID_RE.test(id));

export const imageTypeOf = (buffer: Buffer): string | null => sniffImage(buffer) ?? (buffer.subarray(0, 4).toString('latin1') === 'GIF8' ? 'image/gif' : null);

// A chat message keeps its lines: only control characters (but newline and tab) go.
const ENGINE_TEXT_MAX = 20000;
const cleanEngineText = (text: unknown): string => (typeof text === 'string' ? text.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim().slice(0, ENGINE_TEXT_MAX) : '');

/**
 * Peers are watch-only: send, key and screen reach only the main session. A request that names a session (`session`) is refused unless it names
 * the main session that handles the page: a peer's with its reason. -> the refusal, or null.
 */
function sessionRefusal(plan: PlanRuntime, sessionId: unknown): { status: number; error: string } | null {
	if (sessionId === undefined || sessionId === null) return null;
	if (isPeerSession(plan.ctx, sessionId)) return { status: 403, error: 'a peer session is watch-only: answer it in Orca' };
	return sessionId === mainSessionOf(plan)?.sessionId ? null : { status: 400, error: 'the chat reaches only the main session' };
}

/** The line after a chat session's message that carries its recorded id (cut from the row by the page, see chat-rows.ts). */
export const ENGINE_ID_PREFIX = '[your message id ';

/** Records the user's page message in the ledger under the page's scope. -> its id (none when it could not be recorded: nothing is then ordered by it), a repeat, or a refusal of the key. */
function recordChatMessage(plan: PlanRuntime, text: string, clientKey: unknown): { id: string | undefined; duplicate: boolean; refusal?: string } {
	const key = typeof clientKey === 'string' ? clientKey : undefined;
	if (key !== undefined && !/^[A-Za-z0-9_.:-]{8,64}$/.test(key)) return { id: undefined, duplicate: false, refusal: 'clientKey is 8-64 letters, digits or . _ : -' };
	if (!text || text.startsWith('/')) return { id: undefined, duplicate: false };
	const scope = pageLedgerScope(plan);
	const recorded = recordUserMessage(ledgerRuntimeFor(plan.ctx.dataDir), { scope, channel: 'web-chat', text, ...(key !== undefined && { key }) });
	if (!recorded.ok) {
		console.error('[dashboard] could not record the user\'s words:', recorded.error);
		return { id: undefined, duplicate: false };
	}
	return { id: recorded.message.id, duplicate: recorded.duplicate };
}

/** The absolute paths of the stored pasted images a send names (`pasted`: file names from /api/chat/image), or why not. */
function pastedFiles(plan: PlanRuntime, named: unknown): string[] | string {
	if (named === undefined) return [];
	if (!Array.isArray(named) || named.length > CHAT_PASTE_PER_MESSAGE) return `pasted lists at most ${CHAT_PASTE_PER_MESSAGE} image names from /api/chat/image`;
	const files: string[] = [];
	for (const name of named) {
		const file = chatPastePath(plan.attachRoot, name);
		if (!file) return 'a pasted image is unknown: attach it again';
		files.push(file);
	}
	return files;
}

// POST /api/chat/image?plan=<id>|project=<id>: one image the user pasted or dropped into the Main session chat (raw bytes), stored in the data folder
// by content hash (packages/core/src/storage/chat-paste.ts) for the send to name. Checked by magic bytes (png, jpeg, webp, gif), 5 MB, same guards as the
// comment screenshot upload, its own gap per page; traced as chat.image. DASHBOARD_CHAT=off removes it.
export const CHAT_IMAGE_MIN_GAP_MS = gap(150);

export async function handleChatImageUpload(ctx: DashboardContext, req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
	const body = await guardedImageBody(req, res, { maxBytes: CHAT_PASTE_MAX_BYTES, types: Object.keys(CHAT_PASTE_TYPES) });
	if (!body) return;
	if (!chatEnabled(ctx)) return sendJson(res, 404, { error: 'chat is disabled' });
	const plan = pageFromQuery(ctx, url.searchParams);
	if (!plan) return sendJson(res, 400, { error: unknownPage({ project: url.searchParams.get('project') }) });
	const key = `image:${plan.id}`;
	if (Date.now() - (ctx.limits.chatAttach.get(key) ?? 0) < CHAT_IMAGE_MIN_GAP_MS) return sendJson(res, 429, { error: 'attaching too fast: wait a moment' });
	ctx.limits.chatAttach.set(key, Date.now());
	if (sniffChatImage(body.buffer) !== body.type) return sendJson(res, 415, { error: `the bytes are not of type ${body.type}` });
	const saved = saveChatPaste(plan.attachRoot, body.buffer);
	if ('error' in saved) return sendJson(res, saved.status, { error: saved.error });
	userTrace(plan, 'chat.image', null, `${saved.type}, ${body.buffer.length} bytes, stored as ${saved.name}`);
	return sendJson(res, 201, { name: saved.name, type: saved.type });
}

export async function handleChatSend(ctx: DashboardContext, req: IncomingMessage, res: ServerResponse): Promise<void> {
	const body = await guardedJsonBody(req, res);
	if (!body) return;
	if (!chatEnabled(ctx)) return sendJson(res, 404, { error: 'chat is disabled' });
	const plan = pageFromRequest(ctx, body);
	if (!plan) return sendJson(res, 400, { error: unknownPage(body) });
	const refused = sessionRefusal(plan, body.session);
	if (refused) return sendJson(res, refused.status, { error: refused.error });
	const session = await liveMainSession(plan);
	if (!('error' in session) && session.engine === 'chat') return sendToChatSession(res, plan, session, body);
	const typed = cleanChatMessage(body.text);
	// Pasted images (names from POST /api/chat/image) go after the text as `[image: <absolute path>]` tokens on the same line.
	const pasted = pastedFiles(plan, body.pasted);
	if (typeof pasted === 'string') return sendJson(res, 400, { error: pasted });
	if (!typed && pasted.length === 0) return sendJson(res, 400, { error: 'message is empty' });
	if (pasted.length > 0 && typed.startsWith('/')) return sendJson(res, 400, { error: 'a / command takes no images' });
	const text = withImageTokens(typed, pasted);
	if ('error' in session) return sendJson(res, session.status, { error: session.error });
	const blocked = await inputBlocker(session, userBlocker);
	if (blocked) return sendJson(res, 409, { error: blocked });
	if (Date.now() - (ctx.limits.chatSend.get(plan.id) ?? 0) < CHAT_SEND_MIN_GAP_MS) return sendJson(res, 429, { error: 'sending too fast: wait a moment' });
	// The user's own words get an id (a slash command is no words). A repeat of the page's idempotency key sends nothing again.
	const recorded = recordChatMessage(plan, typed, body.clientKey);
	if (recorded.refusal) return sendJson(res, 400, { error: recorded.refusal });
	if (recorded.duplicate) return sendJson(res, 200, { sent: true, id: recorded.id, duplicate: true });
	ctx.limits.chatSend.set(plan.id, Date.now());
	// A command that opens a menu is decided here from core's list, never from the page: it gets no confirming Enter.
	const result = await sendToMainSession(session, text, messageNeedle(text), [], undefined, isMenuCommandText(text), { userMessageId: recorded.id ?? null });
	const shown = pasted.length ? `${typed}${typed ? ' ' : ''}(${pasted.length} image${pasted.length === 1 ? '' : 's'})` : typed;
	const preview = shown.length > 60 ? `${shown.slice(0, 60)}...` : shown;
	appendTraceEvent(plan.traceRoot, { trace: 'tr_chat', plan: plan.id, actor: 'user', session: null, action: result.state === 'failed' ? 'chat.send.failed' : 'chat.send', target: scopeTarget(plan), detail: `-> main session ${sessionIdOf(session).slice(0, 8)}: "${preview}" (${result.state})` });
	plan.refreshTraces();
	if (result.state === 'failed') return sendJson(res, result.blocked ? 409 : 502, { error: result.blocked ?? 'could not reach the main session terminal (is its terminal running?)' });
	pushActivity(ctx, { kind: 'chat', plan: plan.id, text: `You -> main session: ${preview}` });
	return sendJson(res, 200, { sent: true, ...(recorded.id && { id: recorded.id }), ...deliveryBody(result, session) });
}

// A message to a chat session: its lines kept, the images it names (from /api/chat/attach) as image blocks, a command that needs a terminal refused.
async function sendToChatSession(res: ServerResponse, plan: PlanRuntime, session: Extract<LiveMainSession, { engine: 'chat' }>, body: Record<string, unknown>): Promise<void> {
	const { ctx } = plan;
	const text = cleanEngineText(body.text);
	const imageIds = body.images === undefined ? [] : body.images;
	if (!isImageIdList(imageIds)) return sendJson(res, 400, { error: `images must list at most ${ATTACH_PER_PLAN} ids from /api/chat/attach` });
	if (!text && imageIds.length === 0) return sendJson(res, 400, { error: 'message is empty' });
	const command = terminalOnlyCommand(text);
	if (command) return sendJson(res, 400, { error: terminalOnlyError(command) });
	const held = waitingImages(ctx, chatHostKey(session.owner));
	const images: ChatImageBlock[] = [];
	for (const id of imageIds) {
		const entry = held.get(id);
		if (!entry) return sendJson(res, 400, { error: 'an image is unknown or waited too long: attach it again' });
		images.push(entry.image);
	}
	keepOnlyImages(held, imageIds);
	if (Date.now() - (ctx.limits.chatSend.get(plan.id) ?? 0) < CHAT_SEND_MIN_GAP_MS) return sendJson(res, 429, { error: 'sending too fast: wait a moment' });
	const recorded = text && !text.startsWith('/') ? recordChatMessage(plan, text, body.clientKey) : { id: undefined, duplicate: false, refusal: undefined };
	if (recorded.refusal) return sendJson(res, 400, { error: recorded.refusal });
	if (recorded.duplicate) return sendJson(res, 200, { sent: true, id: recorded.id, duplicate: true });
	ctx.limits.chatSend.set(plan.id, Date.now());
	// The session is told the message's id after the words (the page cuts the line from the row and shows the id beside the message).
	const result = await sendToMainSession(session, recorded.id ? `${text}\n\n${ENGINE_ID_PREFIX}${recorded.id}]` : text, '', images, plan.id);
	const preview = chatSendPreview(text, images.length);
	// The host traced it unless it never answered: then the outcome is this route's (failed), and nobody else wrote the line.
	if (!result.traced) {
		const state = result.state === 'delivered' || result.state === 'queued' ? result.state : 'failed';
		const sessionId = session.entry.sessionId;
		appendTraceEvent(plan.traceRoot, { trace: 'tr_chat', plan: plan.id, actor: 'user', session: sessionId, action: chatSendAction(state), target: scopeTarget(plan), detail: chatSendDetail(sessionId, preview, state) });
		const slash = slashCommandOf(text);
		if (slash && state !== 'failed') appendTraceEvent(plan.traceRoot, { trace: 'tr_chat', plan: plan.id, actor: 'user', session: sessionId, action: 'chat.command', target: scopeTarget(plan), detail: slash });
	}
	plan.refreshTraces();
	if (result.state === 'failed') return sendJson(res, 502, { error: unreachable(session, result) });
	for (const id of imageIds) held.delete(id);
	pushActivity(ctx, { kind: 'chat', plan: plan.id, text: `You -> chat session: ${preview.replace(/\n/g, ' ')}` });
	return sendJson(res, 200, { sent: true, ...(recorded.id && { id: recorded.id }), ...deliveryBody(result, session) });
}

// POST /api/comments/direct: the user's "Send to agent now" beside "Add comment". It types the user's own note into the plan's registered, alive main
// session right away, preceded by where it was written and how to look at that place (apps/server/src/direct-note.ts). It saves the note as a comment of kind
// `direct` (born closed: no review item, nothing to close, no hook waits on it) so the main session's answer, `comments.ts reply <id>`, is threaded under it
// (the user, 2026-12-10: "when user select send to agent (main/brainstorm) from a comment, reply by comment below"). The note is the user's own text, cleaned like a chat
// message (one line, no control characters); the place is built here from a target the server recognises (isKnownTarget), never from a request string
// typed as is. Same guards as every POST, same target rule and confirmation as the chat, its own 2 s rate limit. DASHBOARD_CHAT=off removes it.
// A chat session gets it only while it runs.
export const DIRECT_NOTE_MIN_GAP_MS = gap(2000);

export async function handleDirectNote(ctx: DashboardContext, req: IncomingMessage, res: ServerResponse): Promise<void> {
	const body = await guardedJsonBody(req, res);
	if (!body) return;
	if (!chatEnabled(ctx)) return sendJson(res, 404, { error: 'direct notes are disabled' });
	const page = pageFromRequest(ctx, body);
	if (!page) return sendJson(res, 400, { error: unknownPage(body) });
	const doc = typeof body.doc === 'string' ? body.doc : '';
	// Whose the place is, as for a comment (routes/comments.ts): on the project page a plan's or task's doc belongs to that plan of the project,
	// so the note goes to the session that handles the plan (mainSessionFor: its live plan session, else the project's main session); on a plan
	// page a project-wide doc or a project item is the project's, for the project's main session. A global doc's note is refused below (no
	// single main session is the one to tell).
	const shared = page.project ? ownerOnProjectPage(page, { doc }) : sharedOwner(page, { doc });
	const plan = shared && !shared.global ? shared : page;
	// An ask card's note never reaches the main session (the user, 2026-12-10): the page sends it to the Brainstorm session as a comment and POST /api/ask/answer.
	if (doc.startsWith('pending:') && plan.pendingStore.readItem(doc.slice('pending:'.length))?.kind === 'ask') {
		return sendJson(res, 409, { error: 'a note on an ask card goes to the Brainstorm session, not the main session: use Send to Brainstorm (or Add comment)' });
	}
	// An archived item is not in the page's list (the archive is read a page at a time), so it is looked up in the store before the target is checked.
	if (doc.startsWith('pending:') && plan.pendingStore.readItem(doc.slice('pending:'.length))?.status === 'done') {
		return sendJson(res, 409, { error: 'Send to agent now is only for a review item still in Pending review: for one in Ready for pickup add a comment, for an archived one move it back to review first' });
	}
	const known = {
		docNames: docsOf(plan).map((entry) => entry.name),
		docIds: docsOf(plan).map((entry) => entry.id),
		taskIds: plan.state.tasks.map((task) => String(task.id)),
		findingCount: plan.state.findings.length,
		pendingIds: plan.pending.map((item) => item.id),
		planLineCount: plan.planDoc?.lineCount ?? 0,
	};
	if (!isKnownTarget(doc, known)) return sendJson(res, 400, { error: 'unknown doc' });
	// On a review item the note is for one still in Pending review (the main session can then edit it in place); later states have their own paths.
	if (doc.startsWith('pending:') && plan.pending.find((item) => item.id === doc.slice('pending:'.length))?.status !== 'pending') {
		return sendJson(res, 409, { error: 'Send to agent now is only for a review item still in Pending review: for one in Ready for pickup add a comment, for an archived one move it back to review first' });
	}
	const text = cleanChatText(body.text, COMMENT_TEXT_MAX);
	const quote = cleanChatText(body.quote, Math.min(COMMENT_QUOTE_MAX, 160));
	const block = typeof body.block === 'number' && Number.isInteger(body.block) && body.block >= 0 && body.block < 10000 ? body.block : null;
	const row = typeof body.row === 'number' && Number.isInteger(body.row) && body.row >= 0 && body.row < 1000 ? body.row : null;
	const whole = body.whole === true && !/^(state|plan):/.test(doc);
	const session = await liveMainSession(plan);
	if ('error' in session) return sendJson(res, session.status, { error: session.error });
	const blocked = await inputBlocker(session, userBlocker);
	if (blocked) return sendJson(res, 409, { error: blocked });
	const recipient = chatHostKey(session.owner);
	if (Date.now() - (ctx.limits.directNote.get(recipient) ?? 0) < DIRECT_NOTE_MIN_GAP_MS) return sendJson(res, 429, { error: 'sending too fast: wait a moment' });
	ctx.limits.directNote.set(recipient, Date.now());
	const nonce = `[direct:${randomBytes(3).toString('hex')}]`;
	const existing = await stat(plan.commentsPath).catch(() => null);
	if (existing && existing.size > COMMENTS_FILE_MAX_BYTES) return sendJson(res, 507, { error: 'comments file is full' });
	// The comment is on the doc's own trace: an item's, else a new one.
	const trace = (doc.startsWith('pending:') && plan.pendingStore.readItem(doc.slice('pending:'.length))?.trace) || newTraceId();
	const record = directNoteComment({ trace, doc, block: block ?? 0, quote, whole, row, text, at: new Date().toISOString() });
	// The docs it lists (docsOf): a plan in a project keeps them in the project's folder.
	const message = directNoteMessage({ plan: { id: plan.id, project: plan.project, planDoc: plan.planDoc, pending: plan.pending, state: plan.state, docs: docsOf(plan) }, doc, block, row, whole, quote, text, nonce, ...(text && { commentId: record.id }) });
	const result = await sendToMainSession(session, message, nonce, [], undefined, false, { notice: 'send-now', byUser: true });
	// Saved once the session has it (or has it queued); a failed send leaves nothing behind. A note with no text has nothing to thread under.
	if (result.state !== 'failed' && text) {
		await appendFile(plan.commentsPath, `${JSON.stringify(record)}\n`, 'utf8');
		// The note is the user's own words like any comment: recorded in the ledger under its c_ id, so `pending.ts answered <card> --user-msg <c_ id>` can cite it.
		recordComment(plan, record);
		await plan.refreshComments({ force: true });
	}
	const preview = text.length > 60 ? `${text.slice(0, 60)}...` : text;
	appendTraceEvent(plan.traceRoot, { trace: 'tr_chat', plan: plan.id, actor: 'user', session: session.engine === 'chat' ? session.entry.sessionId : null, action: result.state === 'failed' ? 'comment.direct.failed' : 'comment.direct', target: doc, detail: `to the main session via ${viaOf(session)} (${result.state}): ${preview}`.slice(0, 190) });
	plan.refreshTraces();
	if (result.state === 'failed') return sendJson(res, result.blocked ? 409 : 502, { error: result.blocked ?? (session.engine === 'chat' ? unreachable(session, result) : 'could not reach the main session terminal (is its terminal running?)') });
	pushActivity(ctx, { kind: 'chat', plan: plan.id, text: `You -> main session (direct note on ${doc}): ${preview}` });
	return sendJson(res, 200, { sent: true, ...deliveryBody(result, session) });
}

// POST /api/chat/key: one key for the main session. A chat session takes only interrupt (its turn is interrupted through the SDK); the other keys
// belong to a terminal. A terminal takes Stop (Ctrl-C) and Esc at any time, and Up, Down, Left, Right, Space, Tab, Enter and 1 to 9 only against
// the screen the page showed: the request names its id (GET /api/chat/screen), the server reads the screen again and presses nothing when it
// changed (409 with the fresh lines and id). One key per 150 ms and Stop once per 1.5 s per main session, kept on ctx.limits.chatControl under
// their own prefixes. The 150 ms gap is checked first, from the page's owner, before the session lookup (which can start a transport process), and
// holds for a chat session's interrupt too; the 1.5 s Stop gap is for terminal sessions only. The key names map to constants in each transport (transports.ts); no key is made from the request.
export const KEY_MIN_GAP_MS = gap(150);
export const STOP_MIN_GAP_MS = gap(1500);
const SCREEN_ID_RE = /^[0-9a-f]{16}$/;
const SCREEN_LINES = 60;
const needsScreen = (key: KeyName): boolean => key !== 'interrupt' && key !== 'escape';

// The screen as GET /api/chat/screen serves it and POST /api/chat/key compares it: the last lines and their id.
async function readScreen(target: MainSessionTarget): Promise<{ lines: string[]; id: string } | null> {
	const read = await target.transport.screen(target.target, SCREEN_LINES);
	if (!read) return null;
	const lines = read.slice(-SCREEN_LINES);
	return { lines, id: screenId(lines) };
}

export async function handleChatKey(ctx: DashboardContext, req: IncomingMessage, res: ServerResponse): Promise<void> {
	const body = await guardedJsonBody(req, res);
	if (!body) return;
	if (!chatEnabled(ctx)) return sendJson(res, 404, { error: 'chat is disabled' });
	const plan = pageFromRequest(ctx, body);
	if (!plan) return sendJson(res, 400, { error: unknownPage(body) });
	const refused = sessionRefusal(plan, body.session);
	if (refused) return sendJson(res, refused.status, { error: refused.error });
	const key = body.key;
	if (typeof key !== 'string' || !isKeyName(key)) return sendJson(res, 400, { error: `key must be one of ${KEY_NAMES.join(', ')}` });
	const shown = needsScreen(key) ? body.screen : undefined;
	if (needsScreen(key) && (typeof shown !== 'string' || !SCREEN_ID_RE.test(shown))) return sendJson(res, 400, { error: `${key} needs the id of the screen shown (screen)` });
	const recipient = chatHostKey(handlerOf(plan)?.owner ?? ownOwnerOf(plan));
	const now = Date.now();
	if (now - (ctx.limits.chatControl.get(`key:${recipient}`) ?? 0) < KEY_MIN_GAP_MS) return sendJson(res, 429, { error: 'pressing keys too fast: wait a moment' });
	ctx.limits.chatControl.set(`key:${recipient}`, now);
	const session = await liveMainSession(plan);
	if ('error' in session) return sendJson(res, session.status, { error: session.error });
	if (session.engine === 'chat') {
		if (key !== 'interrupt') return sendJson(res, 400, { error: 'a chat session takes only interrupt (the other keys belong to a terminal)' });
		const reply = await session.host.interrupt();
		if (!reply.ok) return sendJson(res, 502, { error: `could not reach the chat session: ${reply.error}` });
		userTrace(plan, 'chat.control.interrupt', session.entry.sessionId, 'interrupt');
		return sendJson(res, 200, { sent: true, key });
	}
	if (key === 'interrupt' && now - (ctx.limits.chatControl.get(`stop:${recipient}`) ?? 0) < STOP_MIN_GAP_MS) return sendJson(res, 429, { error: 'Stop was just pressed: a second Ctrl-C quits an idle session, wait a moment' });
	if (key === 'interrupt') ctx.limits.chatControl.set(`stop:${recipient}`, now);
	const { target } = session;
	if (typeof shown === 'string') {
		const current = await readScreen(target);
		if (!current) return sendJson(res, 502, { error: 'could not read the main session terminal (is its terminal running?)' });
		if (current.id !== shown) return sendJson(res, 409, { error: 'the screen changed: nothing was pressed', ...current });
	}
	const result = await target.transport.key(target.target, key);
	const pressed = typeof shown === 'string' ? `${key} screen ${shown.slice(0, 8)}` : key;
	appendTraceEvent(plan.traceRoot, { trace: 'tr_chat', plan: plan.id, actor: 'user', session: null, action: result.ok ? 'chat.key' : 'chat.key.failed', target: scopeTarget(plan), detail: `${pressed} -> main session ${target.entry.sessionId.slice(0, 8)}` });
	plan.refreshTraces();
	if (!result.ok) return sendJson(res, 502, { error: 'could not reach the main session terminal (is its terminal running?)' });
	return sendJson(res, 200, { sent: true, key });
}

// The rendered terminal screen (read-only), for prompts and menus that never reach the transcript. A chat session has none: its prompts are cards.
export async function handleChatScreen(ctx: DashboardContext, req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
	if (!chatEnabled(ctx)) return sendJson(res, 404, { error: 'chat is disabled' });
	const plan = pageFromQuery(ctx, url.searchParams);
	if (!plan) return sendJson(res, 404, { error: unknownPage({ project: url.searchParams.get('project') }) });
	const refused = sessionRefusal(plan, url.searchParams.get('session'));
	if (refused) return sendJson(res, refused.status, { error: refused.error });
	if (mainSessionOf(plan)?.engine === 'chat') return sendJson(res, 404, { error: 'a chat session has no terminal screen' });
	const session = await liveMainSession(plan);
	if ('error' in session) return sendJson(res, session.status, { error: session.error });
	if (session.engine === 'chat') return sendJson(res, 404, { error: 'a chat session has no terminal screen' });
	const screen = await readScreen(session.target);
	if (!screen) return sendJson(res, 502, { error: 'could not read the main session terminal (is its terminal running?)' });
	return sendJson(res, 200, screen);
}
