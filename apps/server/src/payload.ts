// What the pages receive: the per-plan snapshot, the per-project snapshot, the plan and project lists, the UI build id, and pushing them to
// connected clients.

import { HOME_DIR, projectScope } from '@agent-planner/core/storage/locations.ts';
import { mainSessionLiveness, processRunning, readRegistry, resolveMainSession, transcriptMtime } from '@agent-planner/core/storage/sessions.ts';
import { ENDED_STATES, mapOwnOf, mapTimesOf, readChatHostRecord } from './addons/installed.ts';
import { readPlanMeta, extraPlanDir } from '@agent-planner/core/storage/plans.ts';
import { docIsAbout } from '@agent-planner/core/storage/doc-store.ts';
import { textField } from '@agent-planner/core/storage/json-fields.ts';
import { projectOf } from '@agent-planner/core/storage/projects.ts';
import { readVerifyChoice } from '@agent-planner/core/storage/verify-choice.ts';
import { ownedPlansReader, rootPlanOf, subplansOf } from '@agent-planner/core/storage/subplans.ts';
import { sendWs } from './state.ts';
import { processState } from './context.ts';
import type { DashboardContext } from './context.ts';
import { docsOf, globalDocsForProject, projectRuntimeOf, visibleGlobal, visibleProject, withDocTargets } from './shared-view.ts';
import { projectFileOf } from './projects.ts';
import { STATIC_FILES } from './http.ts';
import { peerCountsOf, peerSummaries } from './addons/installed.ts';
import { statSync } from 'node:fs';
import { readSettings as readDaemonSettings } from '@agent-planner/core/integrations/daemon.ts';
import { improvementState } from '@agent-planner/core/domain/improvement-state.ts';
import type { AttachmentListing } from '@agent-planner/core/types/docs.ts';
import type { StateTask, SubplansByTask } from '@agent-planner/core/types/plans.ts';
import type { DaemonSettings, MainSessionOwner, ResolvedMainSession, SessionRegistry } from '@agent-planner/core/types/sessions.ts';
import { autopilotViewOf } from './addons/installed.ts';
import type { GlobalDocSummary, MainSessionInfo, PayloadComment, PayloadTask, PlanRuntime, PlanSummary, ProjectMapOwn, ProjectMapPlan, ProjectMapTask, ProjectPayload, ProjectPlanSummary, ProjectPlanInbox, ProjectSummary, ProjectTaskCounts, StatePayload, TaskCounts, WaitingCounts } from './types.ts';

const NO_SESSION: MainSessionInfo = { state: 'none', sessionShort: '', lastActivityAt: null, owned: false };

/** A registered main session as the pages show it: its liveness, its last activity, and a chat session's state from its host's record. */
function sessionInfo(ctx: DashboardContext, session: ResolvedMainSession | null): MainSessionInfo {
	if (!session) return NO_SESSION;
	const { owner, entry } = session;
	const mtime = transcriptMtime(entry.sessionId);
	// Rounded to the minute so a working session does not change the summary every second.
	const lastActivityAt = mtime == null ? null : new Date(Math.floor(mtime / 60000) * 60000).toISOString();
	const info: MainSessionInfo = { state: mainSessionLiveness(entry, { lastActivityOf: () => mtime }), sessionShort: entry.sessionId.slice(0, 8), lastActivityAt, owned: Boolean(entry.tmux), owner };
	if (entry.engine !== 'chat') return info;
	// The host writes its state to its record on every change, so the lists show "waiting on you" without a socket of their own.
	const record = readChatHostRecord(ctx.stateDir, owner);
	const running = record?.sessionId === entry.sessionId && record.pid != null && processRunning(record.pid);
	return { ...info, chatState: running ? record.state : record?.sessionId === entry.sessionId && ENDED_STATES.includes(record.state) ? record.state : 'stopped' };
}

/** The session that handles the plan (mainSessionFor): its root plan's plan session while alive, else its project's main session. */
export const mainSessionInfo = (ctx: DashboardContext, planId: string): MainSessionInfo => sessionInfo(ctx, resolveMainSession(ctx.dataDir, ctx.stateDir, planId));

/** The owner's own registered session: a root plan's plan session, or a project's main session ('none' when it has none). */
export function ownSessionInfo(ctx: DashboardContext, owner: MainSessionOwner, registry: SessionRegistry = readRegistry(ctx.stateDir)): MainSessionInfo {
	const entry = (owner.kind === 'plan' ? registry.plans : registry.projects)[owner.id];
	return sessionInfo(ctx, entry?.sessionId ? { owner, entry } : null);
}

const taskCounts = (tasks: readonly StateTask[]): TaskCounts => ({ total: tasks.filter((task) => task.status !== 'draft').length, done: tasks.filter((task) => task.status === 'done').length, draft: tasks.filter((task) => task.status === 'draft').length });

/** The counts of the tasks on a project itself, or nothing when it has none (its card then says nothing about tasks). */
const projectTaskCounts = (runtime: PlanRuntime): { tasks?: ProjectTaskCounts } => {
	const tasks = runtime.state.tasks;
	// A task whose ticket the user rejected waits on nobody: the Reject click is the decision.
	const waitingUser = payloadTasks(runtime, new Map()).filter((task) => task.status === 'waiting-user' && task.improvementState !== 'rejected' && task.improvementState !== 'withdrawn' && task.improvementState !== 'approved').length;
	return tasks.length ? { tasks: { ...taskCounts(tasks), waitingUser } } : {};
};

/** A runtime's board rows with the details plan.json holds and, for a plan, the sub plan under each task. */
function payloadTasks(runtime: PlanRuntime, subplans: SubplansByTask): PayloadTask[] {
	return runtime.state.tasks.map((task): PayloadTask => {
		const details = runtime.taskDetails?.[String(task.id)];
		// Read from the ticket on every snapshot, because the ticket changes (the user's Approve or Reject) without plan.json changing.
		const ticket = details?.kind === 'improvement' && details.improvement?.ticket ? runtime.pendingStore.readItem(details.improvement.ticket) : null;
		return { ...task, ...(details ?? {}), ...(details?.kind === 'improvement' ? { improvementState: improvementState(ticket) } : {}), ...subplanOfTask(subplans, task) };
	});
}

const subplanFields = (ctx: DashboardContext, id: string): Pick<PlanSummary, 'parent' | 'parentTask' | 'closedBy'> => {
	const meta = readPlanMeta(extraPlanDir(ctx.dataDir, id));
	return meta.parent ? { parent: meta.parent, parentTask: meta.parentTask, closedBy: meta.closedBy } : {};
};

// The global review item and its comments count for every plan that can see them: it waits for whichever main session picks it up. A project's
// comments count for every plan of the project the same way, but its review items are counted once, on the project (its card and page): counted on
// each plan too, they made every plan of the project read "1 to review" for one project item.
export function planSummaries(ctx: DashboardContext): PlanSummary[] {
	const registry = readRegistry(ctx.stateDir);
	return [...ctx.plans.values()].map((plan) => {
		const peers = peerCountsOf(plan, registry);
		const shared = visibleGlobal(plan);
		const fromProject = visibleProject(plan);
		const project = projectOf(ctx.dataDir, plan.id);
		return {
			id: plan.id,
			title: plan.title,
			status: plan.status,
			tasks: taskCounts(plan.state.tasks),
			toReview: [...plan.pending, ...shared.pending].filter((item) => item.status === 'pending').length,
			openComments: [...plan.comments, ...fromProject.comments, ...shared.comments].filter((comment) => comment.status === 'open').length,
			main: mainSessionInfo(ctx, plan.id),
			...subplanFields(ctx, plan.id),
			...(project && { project }),
			...(peers && { peers }),
		};
	});
}

/** What waits in these runtimes, their own items and comments only. */
function waitingIn(runtimes: readonly PlanRuntime[]): WaitingCounts {
	const items = runtimes.flatMap((runtime) => runtime.pending);
	const pending = items.filter((item) => item.status === 'pending');
	return { toReview: pending.length, needsYou: pending.filter((item) => item.kind !== 'ask' && item.kind !== 'summary' && (item.kind !== 'handoff' || item.handoff?.state.step === 'failed')).length, pickup: items.filter((item) => item.status === 'pickup').length, openComments: runtimes.flatMap((runtime) => runtime.comments).filter((comment) => comment.status === 'open').length };
}

const addWaiting = (counts: readonly WaitingCounts[]): WaitingCounts => counts.reduce((sum, count) => ({ toReview: sum.toReview + count.toReview, needsYou: (sum.needsYou ?? 0) + (count.needsYou ?? count.toReview), pickup: sum.pickup + count.pickup, openComments: sum.openComments + count.openComments }), { toReview: 0, needsYou: 0, pickup: 0, openComments: 0 });

/** The root plans of each project this server knows, by project id, from one pass over the plans' plan-meta.json. */
function rootPlansByProject(ctx: DashboardContext): Map<string, string[]> {
	const byProject = new Map<string, string[]>();
	for (const id of [...ctx.plans.keys()].sort()) {
		const meta = readPlanMeta(extraPlanDir(ctx.dataDir, id));
		if (meta.parent || !meta.project || !ctx.live.projects.has(projectScope(meta.project))) continue;
		byProject.set(meta.project, [...(byProject.get(meta.project) ?? []), id]);
	}
	return byProject;
}

/** A root plan and its sub plans, as runtimes. */
type OwnedPlans = ReturnType<typeof ownedPlansReader>;

const familyOf = (ctx: DashboardContext, owned: OwnedPlans, planId: string): PlanRuntime[] => owned(planId).flatMap((id) => ctx.plans.get(id) ?? []);

function projectPlanSummary(plan: PlanRuntime, registry: SessionRegistry, owned: OwnedPlans): ProjectPlanSummary {
	const { ctx } = plan;
	return { id: plan.id, title: plan.title, status: plan.status, tasks: taskCounts(plan.state.tasks), waiting: waitingIn(familyOf(ctx, owned, plan.id)), session: ownSessionInfo(ctx, { kind: 'plan', id: plan.id }, registry), subplans: owned(plan.id).slice(1) };
}

function projectSummary(runtime: PlanRuntime, planIds: readonly string[], registry: SessionRegistry, owned: OwnedPlans): ProjectSummary {
	const { ctx } = runtime;
	const id = runtime.project;
	const file = projectFileOf(ctx, id);
	const peers = peerCountsOf(runtime, registry);
	const projectPlans = planIds.flatMap((planId) => {
		const plan = ctx.plans.get(planId);
		return plan ? [projectPlanSummary(plan, registry, owned)] : [];
	});
	return {
		id,
		title: file?.title ?? runtime.title,
		status: file?.status ?? 'active',
		plans: projectPlans,
		waiting: addWaiting([waitingIn([runtime]), ...projectPlans.map((plan) => plan.waiting)]),
		main: ownSessionInfo(ctx, { kind: 'project', id }, registry),
		planSessionsAlive: projectPlans.filter((plan) => plan.session.state === 'alive').length,
		...(peers && { peers }),
		...projectTaskCounts(runtime),
	};
}

/** One summary per project: its plans with their boards and plan sessions, what waits across it, and its main session. */
export function projectSummaries(ctx: DashboardContext): ProjectSummary[] {
	const registry = readRegistry(ctx.stateDir);
	const byProject = rootPlansByProject(ctx);
	const owned = ownedPlansReader(ctx.dataDir);
	return [...ctx.live.projects.values()].sort((a, b) => (a.project < b.project ? -1 : 1)).map((runtime) => projectSummary(runtime, byProject.get(runtime.project) ?? [], registry, owned));
}

/** The global docs for the plans page: every doc with the plans it relates to (empty: all plans). */
export function globalDocSummaries(ctx: DashboardContext): GlobalDocSummary[] {
	return (ctx.live.global?.docs ?? []).map((doc) => ({ name: doc.name, id: doc.id, title: doc.title, kind: doc.kind, format: doc.format, related: doc.related, created: doc.created, updatedAt: doc.updatedAt }));
}

/** The plan list and the project list of one pass, each computed on first use: a broadcast's snapshots and its push share them. */
interface Lists {
	plans: () => PlanSummary[];
	projects: () => ProjectSummary[];
}

function listsOf(ctx: DashboardContext): Lists {
	let plans: PlanSummary[] | undefined;
	let projects: ProjectSummary[] | undefined;
	return { plans: () => (plans ??= planSummaries(ctx)), projects: () => (projects ??= projectSummaries(ctx)) };
}

/**
 * Pushes the plan list and the project list to every page, each only when it changed (or `force`). With no page open nothing is computed, and what
 * was last pushed is forgotten: a page that connects gets a fresh snapshot, so the next push is compared with nothing older than that.
 */
export function pushPlansSummary(ctx: DashboardContext, force = false, lists: Lists = listsOf(ctx)): void {
	if (!force && ctx.sseClients.size === 0 && ctx.wsClients.size === 0) {
		ctx.pushed.summaryJson = '';
		ctx.pushed.projectsJson = '';
		return;
	}
	const summaries = lists.plans();
	const json = JSON.stringify(summaries);
	if (force || json !== ctx.pushed.summaryJson) {
		ctx.pushed.summaryJson = json;
		const frame = `event: plans\ndata: ${json}\n\n`;
		for (const res of ctx.sseClients) res.write(frame);
		sendWs(ctx, null, { type: 'plans', plans: summaries });
	}
	const projects = lists.projects();
	const projectsJson = JSON.stringify(projects);
	if (force || projectsJson !== ctx.pushed.projectsJson) {
		ctx.pushed.projectsJson = projectsJson;
		const frame = `event: projects\ndata: ${projectsJson}\n\n`;
		for (const res of ctx.sseClients) res.write(frame);
		sendWs(ctx, null, { type: 'projects', projects });
	}
}


export const SERVER_STARTED = Date.now().toString(36);
/** Restamps the built page. -> whether the stamp changed (open pages only hear from the server when data changes: the caller pushes to them). */
export function refreshUiBuild(): boolean {
	const stamps: number[] = [];
	for (const entry of Object.values(STATIC_FILES)) {
		try {
			stamps.push(statSync(entry.file).mtimeMs);
		} catch {
			stamps.push(0);
		}
	}
	const previous = processState.uiBuild;
	processState.uiBuild = `${SERVER_STARTED}-${stamps.reduce((sum, value) => sum + value, 0).toString(36)}`;
	return Boolean(previous) && previous !== processState.uiBuild;
}

export function composePayload(plan: PlanRuntime, lists: Lists = listsOf(plan.ctx)): StatePayload {
	const { ctx } = plan;
	const subplans = subplansOf(ctx.dataDir, plan.id);
	const shared = visibleGlobal(plan);
	const fromProject = visibleProject(plan);
	const project = projectRuntimeOf(plan);
	const docs = [...docsOf(plan), ...shared.docs];
	return {
		build: processState.uiBuild,
		cliHome: HOME_DIR,
		plan: { id: plan.id, title: plan.title, status: plan.status },
		autopilot: project ? autopilotViewOf(ctx, project.project) : null,
		verifyChoice: readVerifyChoice(extraPlanDir(ctx.dataDir, plan.id)),
		isRootPlan: rootPlanOf(ctx.dataDir, plan.id) === plan.id,
		hasVerifyCard: Object.values(plan.taskDetails ?? {}).some((details) => details.kind === 'verify'),
		project: project ? { id: project.project, title: projectFileOf(ctx, project.project)?.title ?? project.title } : null,
		plans: lists.plans(),
		projects: lists.projects(),
		pending: [...plan.pending, ...fromProject.pending, ...shared.pending],
		archived: plan.archived + (project?.archived ?? 0) + (plan.ctx.live.global && !plan.global ? plan.ctx.live.global.archived : 0),
		traces: plan.traces,
		attachments: plan.attachments,
		daemon: daemonSettings(ctx),
		activity: ctx.activityLog.snapshot(),
		comments: withDocTargets([...plan.comments, ...fromProject.comments, ...shared.comments], docs),
		docs,
		planDoc: plan.planDoc ? { path: plan.planDoc.path, updatedAt: plan.planDoc.updatedAt, content: plan.planDoc.content, lineCount: plan.planDoc.lineCount } : null,
		meta: plan.state.meta,
		tasks: payloadTasks(plan, subplans),
		findings: plan.state.findings,
		log: plan.state.log,
		live: {
			git: ctx.live.git,
		},
		peers: peerSummaries(plan),
		serverTime: new Date().toISOString(),
	};
}

// A task that has a sub plan carries it: { id, title, status, done, total, closedBy, keptBy }.
const subplanOfTask = (subplans: SubplansByTask, task: StateTask): Pick<PayloadTask, 'subplan'> => {
	const subplan = subplans.get(String(task.id));
	return subplan ? { subplan } : {};
};

/** The root plans of a project and their sub plans, as runtimes. */
const projectPlansOf = (runtime: PlanRuntime, rootPlans: readonly string[] = rootPlansByProject(runtime.ctx).get(runtime.project) ?? [], owned: OwnedPlans = ownedPlansReader(runtime.ctx.dataDir)): PlanRuntime[] => rootPlans.flatMap((id) => familyOf(runtime.ctx, owned, id));

/** Each plan of the project with items waiting on someone (Pending review, Ready for pickup), with those items' comments and attachments. */
function planInboxesOf(plans: readonly PlanRuntime[]): ProjectPlanInbox[] {
	return plans.flatMap((plan) => {
		const pending = plan.pending.filter((item) => item.status !== 'done');
		if (!pending.length) return [];
		const docs = new Set(pending.map((item) => `pending:${item.id}`));
		const attachments: AttachmentListing = {};
		for (const item of pending) {
			const files = plan.attachments[item.id];
			if (files) attachments[item.id] = files;
		}
		return [{ plan: plan.id, title: plan.title, pending, comments: plan.comments.filter((comment) => docs.has(comment.doc)), attachments }];
	});
}

/** The most tasks of one plan the project map carries. */
export const MAP_TASK_CAP = 300;

/** A running or waiting-user task also says who works it, its note and its last change: the project page's Now strip shows them. */
const NOW_STRIP_STATUSES = new Set(['running', 'waiting-user']);
const NOW_STRIP_NOTE_MAX = 200;
function nowStripFields(task: { agent?: unknown; agent_kind?: unknown; note?: unknown; updatedAt?: unknown }): Pick<ProjectMapTask, 'agent' | 'agentKind' | 'note' | 'updatedAt'> {
	const kind = task.agent_kind === 'peer' || task.agent_kind === 'main' || task.agent_kind === 'subagent' ? task.agent_kind : undefined;
	const [agent, note, updatedAt] = [textField(task.agent).slice(0, 80), textField(task.note).slice(0, NOW_STRIP_NOTE_MAX), textField(task.updatedAt).slice(0, 40)];
	return { ...(agent ? { agent } : {}), ...(kind ? { agentKind: kind } : {}), ...(note ? { note } : {}), ...(updatedAt ? { updatedAt } : {}) };
}

/** Each plan of the project with its tasks (capped), root plans first in the project's order and each sub plan after its root plan. */
function mapOf(ctx: DashboardContext, plans: readonly PlanRuntime[]): ProjectMapPlan[] {
	return plans.map((plan) => {
		const parent = subplanFields(ctx, plan.id).parent;
		// The times are the Map add-on's (absent while it is off); the plans and tasks are core, the Now strip reads them too.
		const times = mapTimesOf(plan);
		const tasks = payloadTasks(plan, new Map()).slice(0, MAP_TASK_CAP).map((task) => {
			const at = times?.taskAt(String(task.id), task.status);
			return {
				id: String(task.id),
				title: String(task.title ?? ''),
				status: task.status,
				...(task.phase ? { phase: String(task.phase) } : {}),
				...(task.kind ? { kind: task.kind } : {}),
				...(task.manifestStatus ? { manifestStatus: task.manifestStatus } : {}),
				...(task.improvementState ? { improvementState: task.improvementState } : {}),
				...(at ? { at } : {}),
				...(NOW_STRIP_STATUSES.has(task.status) ? nowStripFields(task) : {}),
			};
		});
		return { id: plan.id, title: plan.title, status: plan.status, ...(parent ? { parent } : {}), ...(times?.startedAt ? { startedAt: times.startedAt } : {}), ...(times?.doneAt ? { doneAt: times.doneAt } : {}), tasks, more: Math.max(0, plan.state.tasks.length - tasks.length) };
	});
}

/** The project's own tasks' times, only while the Map add-on is on. */
function mapOwnField(runtime: PlanRuntime): { mapOwn?: ProjectMapOwn } {
	const own = mapOwnOf(runtime, runtime.state.tasks.slice(0, MAP_TASK_CAP));
	return own ? { mapOwn: own } : {};
}

/**
 * The comments the project page shows on the docs in its folder: its own (on project-wide docs and its items), and each plan's on the plan and
 * task docs about that plan (a comment on such a doc lives with the plan, routes/comments.ts ownerOnProjectPage), so it shows on both pages.
 */
function projectPageComments(runtime: PlanRuntime, plans: readonly PlanRuntime[]): PayloadComment[] {
	const fromPlans = plans.flatMap((plan) => {
		const names = new Set(runtime.docs.filter((doc) => docIsAbout(doc, [plan.id])).map((doc) => doc.name));
		return withDocTargets(plan.comments, runtime.docs).filter((comment) => names.has(comment.doc));
	});
	return [...withDocTargets(runtime.comments, runtime.docs), ...fromPlans];
}

/** A project page's whole snapshot (GET /api/project?id=): its summary, its docs, its own review items and comments, each plan's waiting items, its traces. */
export function composeProjectPayload(runtime: PlanRuntime, lists?: Lists): ProjectPayload {
	const { ctx } = runtime;
	const registry = readRegistry(ctx.stateDir);
	const rootPlans = rootPlansByProject(ctx).get(runtime.project) ?? [];
	const owned = ownedPlansReader(ctx.dataDir);
	const plans = projectPlansOf(runtime, rootPlans, owned);
	return {
		build: processState.uiBuild,
		cliHome: HOME_DIR,
		project: { ...(lists?.projects().find((summary) => summary.id === runtime.project) ?? projectSummary(runtime, rootPlans, registry, owned)), created: projectFileOf(ctx, runtime.project)?.created ?? '', repos: (projectFileOf(ctx, runtime.project)?.repos ?? []).map((repo) => ({ name: repo.name, home: repo.home === true })) },
		autopilot: autopilotViewOf(ctx, runtime.project),
		docs: [...runtime.docs, ...globalDocsForProject(ctx, rootPlans.flatMap(owned))],
		pending: runtime.pending,
		archived: runtime.archived,
		comments: projectPageComments(runtime, plans),
		planInboxes: planInboxesOf(plans),
		tasks: payloadTasks(runtime, new Map()),
		map: mapOf(ctx, plans),
		...mapOwnField(runtime),
		traces: runtime.traces,
		attachments: runtime.attachments,
		daemon: daemonSettings(ctx),
		activity: ctx.activityLog.snapshot(),
		peers: peerSummaries(runtime, registry),
		serverTime: new Date().toISOString(),
	};
}

const hasClients = (ctx: DashboardContext, pageId: string): boolean => [...ctx.sseClients].some((res) => res.planId === pageId) || [...ctx.wsClients].some((socket) => socket.planId === pageId);

/** A plan's snapshot to its open pages. -> whether any page is open. */
function sendPlanPayload(plan: PlanRuntime, lists: Lists): boolean {
	const { ctx } = plan;
	if (!hasClients(ctx, plan.id)) return false;
	const payload = composePayload(plan, lists);
	const frame = `data: ${JSON.stringify(payload)}\n\n`;
	for (const res of ctx.sseClients) if (res.planId === plan.id) res.write(frame);
	sendWs(ctx, plan.id, { type: 'snapshot', payload });
	return true;
}

/** A project's snapshot to its open pages (`event: project` on SSE, a `project` frame on the WebSocket). -> whether any page is open. */
function sendProjectPayload(runtime: PlanRuntime, lists: Lists): boolean {
	const { ctx } = runtime;
	if (!hasClients(ctx, runtime.id)) return false;
	const payload = composeProjectPayload(runtime, lists);
	const frame = `event: project\ndata: ${JSON.stringify(payload)}\n\n`;
	for (const res of ctx.sseClients) if (res.planId === runtime.id) res.write(frame);
	sendWs(ctx, runtime.id, { type: 'project', payload });
	return true;
}

/** A plan changed: its pages, and its project's pages (the plan's board and items are on them), then the lists. */
export function broadcast(plan: PlanRuntime): void {
	const project = projectRuntimeOf(plan);
	const lists = listsOf(plan.ctx);
	const sentPlan = sendPlanPayload(plan, lists);
	const sentProject = project ? sendProjectPayload(project, lists) : false;
	if (sentPlan || sentProject) pushPlansSummary(plan.ctx, false, lists);
}

/** A project's folder changed: its pages, and the pages of its plans (they show its docs, items and comments), then the lists. */
export function broadcastProject(runtime: PlanRuntime): void {
	const lists = listsOf(runtime.ctx);
	sendProjectPayload(runtime, lists);
	for (const plan of projectPlansOf(runtime)) sendPlanPayload(plan, lists);
	pushPlansSummary(runtime.ctx, false, lists);
}

export function broadcastAll(ctx: DashboardContext): void {
	const lists = listsOf(ctx);
	for (const plan of ctx.plans.values()) sendPlanPayload(plan, lists);
	for (const project of ctx.live.projects.values()) sendProjectPayload(project, lists);
	pushPlansSummary(ctx, false, lists);
}


export function daemonSettings(ctx: DashboardContext): DaemonSettings {
	return readDaemonSettings(ctx.stateDir);
}
