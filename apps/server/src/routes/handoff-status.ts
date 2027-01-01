// GET /api/handoff?project=<id>|plan=<id>: whether the project's main session and its Brainstorm session can be handed over to a fresh one, who
// would have to save and stop, how full each one's context is and the handoff under way (specs/core/overview.md, "Refresh and handoff").
// Read only toward the user's data: nothing is typed or started and no terminal command runs; the one write is the size learned from a compaction
// (context-size.ts).

import { withOwnTmux } from '@agent-planner/core/integrations/transports.ts';
import { liveHandoffCard } from '@agent-planner/core/integrations/handoff-write.ts';
import { delegatedSessions, delegatedTaskRefs, projectTasks } from '@agent-planner/core/integrations/handoff-facts.ts';
import { mainSessionLiveness, readRegistry, transcriptPath } from '@agent-planner/core/storage/sessions.ts';
import type { HandoffSessionKind } from '@agent-planner/core/types/handoff.ts';
import type { HandoffStatus, HandoffStatusReply, HandoffWorker } from '@agent-planner/core/types/handoff-status.ts';
import type { MainSessionEntry } from '@agent-planner/core/types/sessions.ts';
import { contextSize } from '../context-size.ts';
import type { DashboardContext } from '../context.ts';
import { pageFromRequest } from '../page-ref.ts';
import { projectRuntimeOf } from '../shared-view.ts';
import { chatEnabled, chatEngineOn, sessionStartEnabled } from '../switches.ts';
import { chatHostsOf, handlerOf } from './terminal.ts';
import type { PlanRuntime } from '../types.ts';

/** The running tasks another agent than the main session works on (a task with no agent, or agent `main`, is the main session's own). A delegated session runs on through a handoff, so its tasks are not among them. */
export function handoffWorkers(base: string, stateDir: string, project: string): HandoffWorker[] {
	const delegated = delegatedTaskRefs(delegatedSessions(base, stateDir, project));
	return [...projectTasks(base, project)].flatMap(([ref, task]) => (task.status === 'running' && !delegated.has(ref) && task.agentKind !== 'main' && task.agent && task.agent !== 'main' ? [{ ref, title: task.title, agent: task.agent }] : []));
}

const size = (ctx: DashboardContext, sessionId: string) => {
	const file = transcriptPath(sessionId);
	return file ? contextSize(ctx.contextSizes, ctx.stateDir, file) : null;
};

const UNDER_WAY = 'A handoff is under way.';
const FAILED = 'The last handoff failed: on its card in Review, press Complete to run it again or Discard to drop it.';

/** The handoff under way and why it keeps the button off. */
function underWay(ctx: DashboardContext, project: string, kind: HandoffSessionKind): { live: HandoffStatus['live']; why: string } {
	const card = liveHandoffCard(ctx.dataDir, project, kind);
	if (!card) return { live: null, why: '' };
	const { state } = card.handoff;
	return { live: { id: card.id, state }, why: state.step === 'failed' ? FAILED : UNDER_WAY };
}

/** Why the registered main session cannot be handed over now, or ''. The start route checks the terminal itself again, and may still refuse. */
async function mainRefusal(project: PlanRuntime, entry: MainSessionEntry): Promise<string> {
	const { ctx } = project;
	if (!chatEnabled(ctx)) return 'The dashboard is set not to send anything to a session (DASHBOARD_CHAT=off).';
	if (entry.engine === 'chat') {
		if (!chatEngineOn(ctx)) return 'The main session is a chat session and the chat engine is off.';
		const host = await chatHostsOf(ctx).ensure({ kind: 'project', id: project.project });
		return host && host.status?.sessionId === entry.sessionId ? '' : 'The chat session is not running: start it again with Resume in chat.';
	}
	if (entry.displacedBy) return 'Another session started in the main session\'s terminal: resume the main session or take it over first.';
	if (mainSessionLiveness(entry) !== 'alive') return 'The main session is not alive (no recent activity): start or restore it first.';
	const at = withOwnTmux(readRegistry(ctx.stateDir), entry);
	return at.terminal || at.pane || at.tmux || at.herdr ? '' : 'The main session registered no terminal the dashboard can type into.';
}

/** The main session's part, or null: no session is registered for the project, or the page's chat is another session (a plan's own). */
async function mainStatus(page: PlanRuntime, project: PlanRuntime): Promise<HandoffStatus | null> {
	const { ctx } = project;
	const handler = handlerOf(page);
	if (handler && handler.owner.kind !== 'project') return null;
	const { live, why } = underWay(ctx, project.project, 'main');
	const entry = handler?.entry;
	// With a card, the registration may be moving from the old session to the new one: the card is still shown.
	if (!entry) return live ? { available: false, why, workers: [], context: null, live } : null;
	const refusal = why || (await mainRefusal(project, entry));
	return { available: !refusal, why: refusal, workers: handoffWorkers(ctx.dataDir, ctx.stateDir, project.project), context: entry.displacedBy ? null : size(ctx, entry.sessionId), live };
}

/** The Brainstorm session's part, or null: the chat engine is off, or none runs and no handoff of one is under way. */
async function brainstormStatus(project: PlanRuntime): Promise<HandoffStatus | null> {
	const { ctx } = project;
	if (!chatEngineOn(ctx)) return null;
	const host = await chatHostsOf(ctx).ask(project.project);
	const sessionId = host?.status?.sessionId;
	const { live, why } = underWay(ctx, project.project, 'brainstorm');
	if (!sessionId && !live) return null;
	const refusal = why || (sessionStartEnabled(ctx) ? '' : 'Starting sessions from the dashboard is disabled (DASHBOARD_SESSION_START=off).');
	return { available: !refusal, why: refusal, workers: [], context: sessionId ? size(ctx, sessionId) : null, live };
}

export async function handoffStatusReply(ctx: DashboardContext, search: URLSearchParams): Promise<{ status: number; body: HandoffStatusReply | { error: string } }> {
	const page = pageFromRequest(ctx, { plan: search.get('plan'), project: search.get('project') });
	if (!page) return { status: 400, body: { error: 'unknown plan or project' } };
	const project = page.project ? page : projectRuntimeOf(page);
	if (!project?.project) return { status: 200, body: { main: null, brainstorm: null } };
	const [main, brainstorm] = await Promise.all([mainStatus(page, project), brainstormStatus(project)]);
	return { status: 200, body: { main, brainstorm } };
}
