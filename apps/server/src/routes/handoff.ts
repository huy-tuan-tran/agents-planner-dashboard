// The user's two handoff clicks: Refresh and handoff (POST /api/handoff/start, loopback only) files the card and records the run; Complete on a
// failed handoff card (POST /api/pending/move, routes/pending.ts) runs it again from the step that failed. The runner (handoff/runner.ts) does
// the rest. Nothing else records a run, so no session, peer or card file starts one.

import { existsSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { advanceHandoffCard, createHandoff, liveHandoffCard, readHandoffCard, type HandoffCard } from '@agent-planner/core/integrations/handoff-write.ts';
import type { HandoffSessionKind } from '@agent-planner/core/types/handoff.ts';
import type { LocatedItem } from '@agent-planner/core/types/review-items.ts';
import { readRegistry } from '@agent-planner/core/storage/sessions.ts';
import type { DashboardContext } from '../context.ts';
import { brainstormParts, handoffSkillFile } from '../handoff/messages.ts';
import { readRuns } from '../handoff/run-store.ts';
import { recordRun, tickHandoffs } from '../handoff/runner.ts';
import { terminalSessionOf } from '../handoff/terminal-driver.ts';
import { guardedJsonBody, sendJson } from '../http.ts';
import type { Listener } from '../listener.ts';
import { pageFromRequest, unknownPage } from '../page-ref.ts';
import { pushActivity } from '../state.ts';
import { projectRuntimeOf } from '../shared-view.ts';
import { chatEnabled, chatEngineOn, engineOffError, sessionStartEnabled } from '../switches.ts';
import type { PlanRuntime } from '../types.ts';
import { chatHostsOf } from './terminal.ts';

const BY = { actor: 'user', session: null } as const;

type LiveSession = { sessionId: string; engine: 'terminal' | 'chat' } | { status: number; error: string };

/** The session a handoff of this kind would replace, only while it runs. */
async function liveSessionOf(ctx: DashboardContext, project: string, kind: HandoffSessionKind): Promise<LiveSession> {
	const refuse = (error: string) => ({ status: 409, error });
	if (kind === 'brainstorm') {
		if (!chatEngineOn(ctx)) return refuse(engineOffError(ctx));
		if (!sessionStartEnabled(ctx)) return refuse('starting sessions from the dashboard is disabled (DASHBOARD_SESSION_START=off), so no fresh Brainstorm session could take over');
		const sessionId = (await chatHostsOf(ctx).ask(project))?.status?.sessionId;
		return sessionId ? { sessionId, engine: 'chat' } : refuse('no Brainstorm session runs for this project: there is nothing to hand over');
	}
	const entry = readRegistry(ctx.stateDir).projects[project];
	if (entry?.engine === 'chat') {
		if (!chatEngineOn(ctx)) return refuse(engineOffError(ctx));
		if (!sessionStartEnabled(ctx)) return refuse('starting sessions from the dashboard is disabled (DASHBOARD_SESSION_START=off), so no fresh chat session could take over');
		const host = await chatHostsOf(ctx).ensure({ kind: 'project', id: project });
		return host?.status?.sessionId === entry.sessionId ? { sessionId: entry.sessionId, engine: 'chat' } : refuse('the chat session is not running: start it again with Resume in chat');
	}
	const session = await terminalSessionOf(ctx, project);
	return 'error' in session ? refuse(`${session.error}: there is no live main session to hand over`) : { sessionId: session.entry.sessionId, engine: 'terminal' };
}

/** Why the skill the sessions are to follow is not there, or ''. */
function skillMissing(kind: HandoffSessionKind): string {
	if (kind === 'brainstorm') {
		const parts = brainstormParts();
		return parts.ok ? '' : parts.error;
	}
	return existsSync(handoffSkillFile()) ? '' : 'the apd-session-handoff skill file is missing (skills/apd-session-handoff/SKILL.md)';
}

/** The session the card hands over still holds its place: it can be asked, or asked again. */
async function oldStillThere(ctx: DashboardContext, card: HandoffCard): Promise<boolean> {
	const { kind, oldSession } = card.handoff;
	if (kind === 'brainstorm') return (await chatHostsOf(ctx).ask(card.project))?.status?.sessionId === oldSession;
	return readRegistry(ctx.stateDir).projects[card.project]?.sessionId === oldSession;
}

/**
 * Whether running a failed card again could only fail again: it needs the old session and that one is gone. Past its text, a fresh Brainstorm or chat
 * session can still be started, and so can a terminal one that the SessionStart hook followed.
 */
async function deadEnd(ctx: DashboardContext, card: HandoffCard): Promise<boolean> {
	const { state, kind, oldSession } = card.handoff;
	if (state.step !== 'failed' || state.failedStep === 'starting' || state.failedStep === 'taken') return false;
	if (await oldStillThere(ctx, card)) return false;
	if (state.failedStep === 'requested' || state.failedStep === 'writing') return true;
	const entry = readRegistry(ctx.stateDir).projects[card.project];
	return kind === 'main' && entry?.engine !== 'chat' && entry?.tookOverFrom !== oldSession;
}

const DEAD_END = 'the session this card hands over is gone, so it can never finish: press Discard on the card, then Refresh and handoff again';

// POST /api/handoff/start {project | plan, kind: main | brainstorm}.
export async function handleHandoffStart(ctx: DashboardContext, req: IncomingMessage, res: ServerResponse): Promise<void> {
	const body = await guardedJsonBody(req, res);
	if (!body) return;
	const refuse = (status: number, error: string) => sendJson(res, status, { ok: false, error });
	if (!chatEnabled(ctx)) return refuse(404, 'handing over is off with chat off (the user turns it on: daemon.ts set chat on)');
	const page = pageFromRequest(ctx, body);
	const plan = page && (page.project ? page : projectRuntimeOf(page));
	if (!plan?.project) return refuse(400, page ? 'this plan is in no project: only a project hands a session over' : unknownPage(body));
	const { kind } = body;
	if (kind !== 'main' && kind !== 'brainstorm') return refuse(400, 'kind must be main or brainstorm');
	const project = plan.project;
	const session = await liveSessionOf(ctx, project, kind);
	if ('error' in session) return refuse(session.status, session.error);
	const missing = skillMissing(kind);
	if (missing) return refuse(409, missing);
	const held = liveHandoffCard(ctx.dataDir, project, kind);
	if (held?.handoff.state.step === 'failed') return refuse(409, (await deadEnd(ctx, held)) ? DEAD_END : 'an earlier handoff of this session failed: press Complete on its card to run it again, or Discard it first');
	const created = createHandoff({ base: ctx.dataDir, stateDir: ctx.stateDir, project, kind, oldSession: session.sessionId }, BY);
	if (!created.ok) return refuse(created.status, created.error);
	const card = created.card;
	// An unfinished card of the same session that no run carries (its record was lost) is carried again on this click.
	const resumable = card.handoff.state.step !== 'taken' && card.handoff.oldSession === session.sessionId;
	if (created.changed || (resumable && !readRuns(ctx.stateDir).some((run) => run.card === card.id))) recordRun(ctx, card, session.engine);
	plan.refreshPending();
	plan.refreshTraces();
	if (created.changed) pushActivity(ctx, { kind: 'chat', plan: plan.id, text: `You asked to refresh the ${kind === 'main' ? 'main' : 'Brainstorm'} session of ${project}` });
	void tickHandoffs(ctx);
	return sendJson(res, 200, { ok: true, id: card.id, changed: created.changed });
}

/** The user's Complete on a handoff card: a failed one runs again from its step; any other stays refused. */
export async function retryHandoff(plan: PlanRuntime, item: LocatedItem, res: ServerResponse, listener: Listener): Promise<void> {
	const { ctx } = plan;
	if (listener.kind !== 'loopback') return sendJson(res, 403, { error: 'Only on this Mac: running a handoff again types into a session' });
	const project = plan.project;
	const card = project ? readHandoffCard({ base: ctx.dataDir, project, id: item.id }) : null;
	if (!project || !card) return sendJson(res, 404, { error: 'no such handoff card' });
	if (card.handoff.state.step !== 'failed') return sendJson(res, 409, { error: 'this handoff is under way or done: Complete runs only a failed one again' });
	if (!chatEnabled(ctx)) return sendJson(res, 404, { error: 'handing over is off with chat off (the user turns it on: daemon.ts set chat on)' });
	const other = liveHandoffCard(ctx.dataDir, project, card.handoff.kind);
	if (other && other.id !== card.id) return sendJson(res, 409, { error: `another handoff of this session is under way (${other.id})` });
	if (await deadEnd(ctx, card)) return sendJson(res, 409, { error: DEAD_END });
	// The old session may have gone on since it wrote: while it is still there it is asked again before anything is cleared.
	const result = advanceHandoffCard({ base: ctx.dataDir, project, id: card.id }, { type: 'retry', ask: await oldStillThere(ctx, card) }, BY);
	if (!result.ok) return sendJson(res, result.status, { error: result.error });
	if (result.changed) {
		const engine = card.handoff.kind === 'brainstorm' || readRegistry(ctx.stateDir).projects[project]?.engine === 'chat' ? 'chat' : 'terminal';
		recordRun(ctx, result.card, engine);
		pushActivity(ctx, { kind: 'chat', plan: plan.id, text: `You ran the handoff of ${project} again` });
	}
	plan.refreshPending();
	plan.refreshTraces();
	void tickHandoffs(ctx);
	return sendJson(res, 200, { id: card.id, retried: true, completed: false, changed: result.changed });
}
