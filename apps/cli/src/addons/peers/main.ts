// The body of peers.ts, the peers add-on's CLI (specs/addons/peers.md): peers.ts asks offRefusal first and loads this only while the add-on is on.
// Its usage is in the entry file's header.

import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { cliCommand, hookCommand } from '@agent-planner/core/domain/commands.ts';
import { buildPeerBrief } from '@agent-planner/core/domain/peer-brief.ts';
import { finishedWorker, lostWorker, ownerName } from '@agent-planner/core/domain/peer-close.ts';
import { LAUNCH_WINDOW_MS, effectivePeerState, peerCounts, peerTaskTitle, peerTasksLabel, unfinishedTasksOnDisk } from '@agent-planner/core/domain/peer-state.ts';
import { appendTraceEvent } from '@agent-planner/core/domain/trace.ts';
import { dropClosedPeers, linkPeerSession, markPeerTasksRunning, peerTraceFolders, tracePeerLink } from '@agent-planner/core/integrations/peer-link.ts';
import { TESTED_ORCA_VERSION, listRunWorkers, orcaVersion, readRunCreated, readWorkerStart, runOrchestration, showWorker } from '@agent-planner/core/integrations/orca-orchestration.ts';
import { TERMINAL_HANDLE_RE } from '@agent-planner/core/integrations/transports.ts';
import { errorMessage } from '@agent-planner/core/storage/fs-safe.ts';
import { projectDir, projectOfScope, projectRoot, projectScope } from '@agent-planner/core/storage/locations.ts';
import { projectOf } from '@agent-planner/core/storage/membership.ts';
import { PEER_KEY_RE } from '@agent-planner/core/storage/peer-ids.ts';
import { PLAN_ID_RE, SUBPLAN_TASK_RE, extraPlanDir, listPlanIds, planPaths, readPlanMeta } from '@agent-planner/core/storage/plans.ts';
import { projectOfAnyScope, repoPath, sessionRepo } from '@agent-planner/core/storage/project-repos.ts';
import { PROJECT_ID_RE, plansOfProject, readProject } from '@agent-planner/core/storage/projects.ts';
import { SESSION_ID_RE, allPeers, joinEarlyLinks, peerOfSession, mainSessionLiveness, ownerEntry, peerByKey, planIsDone, readRegistry, resolveMainSession, sessionState, transcriptMtime, updateRegistry, withOwnerEntry, withPeer, withoutClosedPeer, withoutPeer, withoutPlanRegistration } from '@agent-planner/core/storage/sessions.ts';
import { rootPlanOf } from '@agent-planner/core/storage/subplans.ts';
import { listChildPointers, removeChildPointer, writeChildPointer } from '@agent-planner/core/storage/worktree-pointer.ts';
import type { ManifestTask, PlanManifest } from '@agent-planner/core/types/plans.ts';
import type { MainSessionEntry, MainSessionOwner, OrcaWorktree, OrchestrationCommand, PeerEntry, PeerLink, SessionRegistry, WorkerObservation, WorkerStartOutcome } from '@agent-planner/core/types/sessions.ts';
import type { CallerIds } from '../../cli-caller.ts';
import { requireCaller, startCli } from '../../cli-caller.ts';
import { improvementGateRefusal, ticketLookup } from '../installed.ts';
import { capRefusal, childWorktreeName, chooseWorkspace, peerRepo, taskRefusals } from './open.ts';
import { closeDelegate, delegate, delegateConfirm, delegateForgetRefusal, delegateReport, delegateStatus, type PeersCli } from './delegate.ts';
import { handlerLabel } from '../../session-label.ts';
import { loadPlan } from '../../plan-store.ts';
import { dashboardRepos, runTeardown } from '../../worktree-run.ts';
import { realFolder } from '../../dashboard-repo.ts';
import { registerWorktree } from '@agent-planner/core/integrations/worktree-sweep.ts';
import { readWorktreeRecords } from '@agent-planner/core/storage/worktree-records.ts';
import type { WorktreeRecord } from '@agent-planner/core/types/worktrees.ts';
import { flagValue } from '@agent-planner/core/domain/cli-args.ts';

/** worker-start waits until the worker is ready; this stays under the main session's 2-minute Bash limit. */
const START_TIMEOUT_MS = 90000;

const { base, hookDir, command, caller, args } = startCli();
const USAGE = 'usage: peers.ts delegate --project <id> | --plan <id> --task <id>[,<id>...] --worktree <path> --brief-file <path> [--mode <permission mode>] | confirm <key> | report <key> --body-file <path> | open --plan <id> --task <id>[,<id>...] [--own-worktree] | open --project <id> --plan <plan> | open --project <id> --task <id>[,<id>...] | status --plan <id> | --project <id> [--json] | close <key> [--stop] | forget <key>   (delegate, confirm, report, open, close and forget need --trace <id|new>; session: $CLAUDE_CODE_SESSION_ID or --session <id>)';

function usage(): never {
	console.error(USAGE);
	process.exit(2);
}

function refuse(message: string): never {
	console.error(message);
	process.exit(1);
}

const short = (id: string) => id.slice(0, 8);
/** The plan.json of a plan, or of a project's own tasks for its `project:<id>` scope. */
const planJson = (plan: string) => path.join(projectOfScope(plan) ? projectDir(base, projectOfScope(plan)) : extraPlanDir(base, plan), 'plan.json');

function readManifest(plan: string): PlanManifest | null {
	try {
		return loadPlan(planJson(plan));
	} catch {
		// A project starts with no plan.json: it has no tasks yet.
		return projectOfScope(plan) ? { tasks: [] } : null;
	}
}

/** The ids of each plan's tasks that are not done: null when its plan.json cannot be read, 'gone' when the plan was deleted. */
const unfinishedTasks = unfinishedTasksOnDisk(base);

const countingPeers = (registry: SessionRegistry, now: number) => allPeers(registry).filter((peer) => peerCounts(peer, unfinishedTasks, now));
const liveSession = (sessionId: string) => SESSION_ID_RE.test(sessionId) && sessionState(transcriptMtime(sessionId)) === 'alive';

function tracePeer(ids: CallerIds, peer: PeerEntry, action: string, detail: string): void {
	for (const folder of peerTraceFolders(base, peer)) appendTraceEvent(folder, { trace: ids.trace, session: ids.session, actor: 'agent', plan: peer.taskPlan, action, target: `peer:${peer.key}`, detail });
}

// --- open ------------------------------------------------------------------------------------------------------------------

/**
 * What `open` asks for: a plan session for a project's plan, or task peers for a plan's tasks or for a project's own tasks (taskPlan is then the
 * project's `project:<id>` scope).
 */
type OpenRequest = { role: 'plan-session'; project: string; plan: string } | { role: 'task-peer'; taskPlan: string; tasks: string[] };

function taskList(value: string | undefined): string[] {
	const tasks = (value ?? '').split(',').map((task) => task.trim()).filter(Boolean);
	if (tasks.length === 0 || tasks.some((task) => !SUBPLAN_TASK_RE.test(task)) || new Set(tasks).size !== tasks.length) usage();
	return tasks;
}

function openRequest(): OpenRequest {
	const plan = flagValue(args, '--plan');
	const project = flagValue(args, '--project');
	const taskFlag = flagValue(args, '--task');
	if (project !== undefined && plan === undefined && taskFlag !== undefined) {
		if (!PROJECT_ID_RE.test(project)) usage();
		if (!readProject(base, project)) refuse(`unknown project "${project}" (projects.ts list shows them)`);
		if (args.includes('--own-worktree')) usage();
		return { role: 'task-peer', taskPlan: projectScope(project), tasks: taskList(taskFlag) };
	}
	if (!plan || !PLAN_ID_RE.test(plan) || !listPlanIds(base).includes(plan)) {
		console.error(plan ? `unknown plan "${plan}" (plans.ts list shows them)` : USAGE);
		process.exit(2);
	}
	if (project !== undefined) {
		if (taskFlag !== undefined || !PROJECT_ID_RE.test(project)) usage();
		if (!readProject(base, project)) refuse(`unknown project "${project}" (projects.ts list shows them)`);
		return { role: 'plan-session', project, plan };
	}
	return { role: 'task-peer', taskPlan: plan, tasks: taskList(taskFlag) };
}

/** The owner whose main session opens this request, checked against the caller; refuses with the reason. */
/**
 * The caller's terminal must be the one the owner's main session registered (its Orca handle, or its pane, which survives an Orca restart): the
 * session id alone is only an environment variable, and Orca makes the calling terminal the coordinator the peers report to.
 */
function requireRegisteredTerminal(entry: MainSessionEntry, owner: MainSessionOwner, verb = 'open'): void {
	const handle = process.env.ORCA_TERMINAL_HANDLE;
	const pane = process.env.ORCA_AGENT_PANE;
	if ((handle && entry.terminal === handle) || (pane && entry.pane === pane)) return;
	refuse(`${ownerName(owner)}'s main session is registered ${entry.terminal ? `in Orca terminal ${entry.terminal}` : 'with no Orca terminal'}, not this terminal: run peers.ts ${verb} from that terminal, or register this one first (${hookCommand('remind')} --register-main --${owner.kind} ${owner.id})`);
}

function openingOwner(registry: SessionRegistry, request: OpenRequest, session: string): MainSessionOwner {
	if (peerOfSession(registry, session)?.role === 'task-peer') refuse('this session is a task peer: only a main session opens peers (a task peer asks its main session with Orca\'s ask)');
	if (request.role === 'plan-session') {
		const entry = registry.projects[request.project];
		if (entry?.sessionId !== session) refuse(`only project ${request.project}'s main session opens its plan sessions (${entry ? `that is ${short(entry.sessionId)}...` : 'none is registered'}; this session is ${short(session)}...)`);
		if (entry.engine === 'chat') refuse(`project ${request.project}'s main session runs as a dashboard chat session: Orca workers need a coordinator in an Orca terminal`);
		requireRegisteredTerminal(entry, { kind: 'project', id: request.project });
		if (rootPlanOf(base, request.plan) !== request.plan || projectOf(base, request.plan) !== request.project) refuse(`plan ${request.plan} is not a root plan of project ${request.project} (projects.ts show ${request.project} lists them)`);
		const own = registry.plans[request.plan];
		if (own && mainSessionLiveness(own) === 'alive') refuse(`plan ${request.plan} already has a live plan session (${short(own.sessionId)}...)`);
		return { kind: 'project', id: request.project };
	}
	const project = projectOfScope(request.taskPlan);
	if (project) {
		// A project's own tasks belong to the project's main session alone.
		const entry = registry.projects[project];
		if (entry?.sessionId !== session) refuse(`only project ${project}'s main session opens peers for the project's own tasks (${entry ? `that is ${short(entry.sessionId)}...` : 'none is registered'}; this session is ${short(session)}...)`);
		if (entry.engine === 'chat') refuse(`project ${project}'s main session runs as a dashboard chat session: Orca workers need a coordinator in an Orca terminal`);
		requireRegisteredTerminal(entry, { kind: 'project', id: project });
		return { kind: 'project', id: project };
	}
	const handler = resolveMainSession(base, hookDir, request.taskPlan, {}, registry);
	if (handler?.entry.sessionId !== session) refuse(`only the session that handles plan ${request.taskPlan} opens its peers: that is ${handlerLabel(base, hookDir, request.taskPlan, registry)} (this session is ${short(session)}...)`);
	if (handler.entry.engine === 'chat') refuse(`plan ${request.taskPlan}'s main session runs as a dashboard chat session: Orca workers need a coordinator in an Orca terminal`);
	requireRegisteredTerminal(handler.entry, handler.owner);
	return handler.owner;
}

/**
 * The repo a peer for these tasks works in, when it is not the opener's: its name and checkout folder, or the refusal (the tasks span repos, or
 * the repo's folder is no longer a git checkout). `repo: null` for tasks in the opener's repo, and for a project that lists no repos.
 */
function repoOfPeer(plan: string, tasks: readonly ManifestTask[]): { repo: { name: string; checkout: string } | null; problems: string[] } {
	// projectOfAnyScope reads a project's `project:<id>` scope directly, so a project's own tasks are checked against its repos the same way.
	const repos = readProject(base, projectOfAnyScope(base, plan))?.repos;
	if (!repos) return { repo: null, problems: [] };
	const home = repos.find((repo) => repo.home)?.name ?? '';
	const found = peerRepo(tasks, sessionRepo(repos)?.name ?? home, home);
	if ('refusal' in found) return { repo: null, problems: [found.refusal] };
	if (found.repo === null) return { repo: null, problems: [] };
	const checkout = repoPath(base, plan, found.repo);
	if (!checkout) return { repo: null, problems: [`repo ${found.repo} is not a git checkout on disk (projects.ts shows its folder): fix its path, or use a subagent`] };
	return { repo: { name: found.repo, checkout }, problems: [] };
}

/** The task rows of the request, or a refusal when plan.json cannot be read. */
function requestTasks(request: Extract<OpenRequest, { role: 'task-peer' }>): { manifest: PlanManifest; tasks: ManifestTask[] } {
	const manifest = readManifest(request.taskPlan);
	if (!manifest) refuse(`plan ${request.taskPlan} has no readable plan.json`);
	return { manifest, tasks: (manifest.tasks ?? []).filter((task) => request.tasks.includes(task.id)) };
}

/** A project task's row as the brief quotes it: a project's tasks have no spec files. */
function projectTaskData(task: ManifestTask): string {
	const lines = [`Title: ${task.title ?? task.id}`];
	if (task.repo) lines.push(`Repo: ${task.repo}`);
	if (task.depends_on?.length) lines.push(`Depends on: ${task.depends_on.join(', ')}`);
	lines.push(`Owned paths: ${task.owned_paths?.length ? task.owned_paths.join(', ') : '(none listed: ask the main session)'}`);
	if (task.acceptance_gates?.length) lines.push('Acceptance gates:', ...task.acceptance_gates.map((gate) => `- ${gate}`));
	return lines.join('\n');
}

/** The improvement tasks that may not start yet (their ticket is not approved): the same gate plan.ts start applies, checked before Orca. */
function improvementProblems(project: string, tasks: readonly ManifestTask[]): string[] {
	const ticketOf = ticketLookup(projectDir(base, project));
	return tasks.flatMap((task) => {
		const refusal = improvementGateRefusal(task, { kind: 'status', from: task.status, to: 'running' }, ticketOf);
		return refusal ? [refusal] : [];
	});
}

/** The spec text of a task, or null when it has none. Spec files are written by the main session (plan.ts task edit --spec). */
function specOf(plan: string, task: ManifestTask | undefined): string | null {
	if (task && projectOfScope(plan)) return projectTaskData(task);
	if (!task?.spec_file) return null;
	try {
		return readFileSync(path.join(planPaths(base, plan).specsDir, path.basename(task.spec_file)), 'utf8');
	} catch {
		return null;
	}
}

const sameTasks = (peer: PeerEntry, request: OpenRequest) =>
	request.role === 'plan-session' ? peer.role === 'plan-session' && peer.plan === request.plan : peer.role === 'task-peer' && peer.taskPlan === request.taskPlan && peer.tasks.length === request.tasks.length && request.tasks.every((task) => peer.tasks.includes(task));

/**
 * A reserved peer to launch, and how: a fresh start; the retry of a start whose outcome was unknown (by its request id) or that failed (by its
 * dispatch); or, for an unknown start that left a dispatch but no request id, adopting that dispatch once Orca shows it.
 */
interface Launch {
	peer: PeerEntry;
	retry: { retryRequest: string } | { retryOf: string } | { adopt: string } | null;
	/** The retry of a lost worker restarts in its existing worktree, by its folder (Orca's --retry-of does not inherit placement). */
	worktreePath?: string;
}

/** An opened peer whose latest dispatch Orca lost (lostWorker), and the folder of its child worktree when git still lists it. */
interface LostPeer {
	dispatch: string;
	folder: string | null;
}

/**
 * The opener's opened peers holding exactly the requested tasks whose worker Orca lost, by key. Read before the registry lock, since it asks
 * Orca; reserve checks again under the lock that the dispatch is still the peer's latest.
 */
async function lostPeers(request: OpenRequest, session: string): Promise<Map<string, LostPeer>> {
	const registry = readRegistry(hookDir);
	const candidates = Object.values(ownerEntry(registry, openingOwner(registry, request, session))?.peers ?? {}).filter((peer) => !peer.delegate && sameTasks(peer, request) && effectivePeerState(peer) === 'opened' && peer.dispatchIds.length);
	const lost = new Map<string, LostPeer>();
	for (const peer of candidates) {
		const dispatch = peer.dispatchIds.at(-1) ?? '';
		const shown = await showWorker(dispatch, { caller: 'reader' });
		if (shown && lostWorker(shown)) lost.set(peer.key, { dispatch, folder: peer.worktree === 'current' || peer.repo ? null : worktreePathOf(peer.worktree) });
	}
	return lost;
}

/** Under the registry lock: the checks that depend on other opens, then the reservation (or the earlier one to retry). */
function reserve(request: OpenRequest, ids: CallerIds, ownWorktree: boolean, lost: ReadonlyMap<string, LostPeer>): Launch {
	const now = Date.now();
	let launch: Launch | undefined;
	let refusal: string | undefined;
	updateRegistry(hookDir, (registry) => {
		const owner = openingOwner(registry, request, ids.session);
		const lostNow = (peer: PeerEntry) => lost.get(peer.key)?.dispatch === peer.dispatchIds.at(-1);
		const earlier = Object.values(ownerEntry(registry, owner)?.peers ?? {}).find((peer) => !peer.delegate && sameTasks(peer, request) && (effectivePeerState(peer, now) !== 'opened' || lostNow(peer)));
		if (earlier) {
			const lostPeer = lostNow(earlier) ? lost.get(earlier.key) : undefined;
			const retry: Launch['retry'] = lostPeer ? { retryOf: lostPeer.dispatch } : earlier.requestId ? { retryRequest: earlier.requestId } : earlier.dispatchIds.length ? (earlier.launchFailed ? { retryOf: earlier.dispatchIds.at(-1) ?? '' } : { adopt: earlier.dispatchIds.at(-1) ?? '' }) : null;
			const retryingLost = lostPeer && earlier.retryingAt !== undefined && now - Date.parse(earlier.retryingAt) < LAUNCH_WINDOW_MS;
			if (effectivePeerState(earlier, now) === 'launching' || retryingLost) refusal = `peer ${short(earlier.key)} for these tasks is being launched (since ${earlier.retryingAt ?? earlier.openedAt}): wait for it`;
			else if (!retry) refusal = `peer ${short(earlier.key)}'s start has an unknown outcome and Orca gave no request id to retry it: if Orca started it, the dashboard adopts it by its title; otherwise ${cliCommand('peers')} forget ${earlier.key} --trace new`;
			if (refusal || !retry) return null;
			// Reserved like a fresh launch: until this retry records its outcome, a second open reads the peer as being launched.
			const retrying: PeerEntry = { ...earlier, retryingAt: new Date(now).toISOString() };
			launch = { peer: retrying, retry, ...(lostPeer?.folder && { worktreePath: lostPeer.folder }) };
			return withPeer(registry, retrying);
		}
		const counting = countingPeers(registry, now);
		const root = request.role === 'plan-session' ? request.plan : projectOfScope(request.taskPlan) ? request.taskPlan : rootPlanOf(base, request.taskPlan);
		const cap = capRefusal(counting, root);
		if (cap) {
			refusal = cap;
			return null;
		}
		if (request.role === 'plan-session' && counting.some((peer) => peer.role === 'plan-session' && peer.plan === request.plan)) {
			refusal = `plan ${request.plan} already has a plan session peer (peers.ts status --plan ${request.plan})`;
			return null;
		}
		let worktree = 'child';
		let repo: string | undefined;
		if (request.role === 'task-peer') {
			const { manifest, tasks } = requestTasks(request);
			const held = new Map(counting.filter((peer) => peer.role === 'task-peer' && peer.taskPlan === request.taskPlan).flatMap((peer) => peer.tasks.map((task) => [task, peer.key] as const)));
			const project = projectOfScope(request.taskPlan);
			const inRepo = repoOfPeer(request.taskPlan, tasks);
			const problems = [...taskRefusals(manifest, request.tasks, { peers: held, liveSession }), ...(project ? improvementProblems(project, tasks) : []), ...inRepo.problems];
			if (problems.length) {
				refusal = `cannot open a peer for ${peerTasksLabel(request.taskPlan)}: ${problems.join('; ')}`;
				return null;
			}
			// Peers share a checkout when they are in `current` of the same repo: the opener's (no repo) or one project repo's.
			const inCurrent = counting.filter((peer) => peer.role === 'task-peer' && !peer.delegate && peer.worktree === 'current' && peer.repo === inRepo.repo?.name);
			const pathsInCurrent = inCurrent.flatMap((peer) => (readManifest(peer.taskPlan)?.tasks ?? []).filter((task) => peer.tasks.includes(task.id)).flatMap((task) => task.owned_paths ?? []));
			if (inRepo.repo) {
				// A child worktree is made from the opener's checkout, so a peer in another repo works in that repo's checkout itself.
				if (chooseWorkspace(tasks, pathsInCurrent, ownWorktree) === 'child') {
					refusal = `cannot open a peer for ${peerTasksLabel(request.taskPlan)} in repo ${inRepo.repo.name}: a peer there shares the repo's checkout, so every task needs owned_paths that no open peer in it overlaps, and --own-worktree has no meaning there`;
					return null;
				}
				worktree = 'current';
				repo = inRepo.repo.name;
			} else {
				// A project's own tasks always get a child worktree of the opener's checkout (the home repo's, see repoOfPeer).
				worktree = project ? 'child' : chooseWorkspace(tasks, pathsInCurrent, ownWorktree);
			}
		}
		const key = randomBytes(16).toString('hex');
		const taskPlan = request.role === 'plan-session' ? request.plan : request.taskPlan;
		const tasks = request.role === 'plan-session' ? [] : request.tasks;
		const peer: PeerEntry = {
			key,
			owner,
			role: request.role,
			plan: root,
			taskPlan,
			tasks,
			dispatchIds: [],
			worktree: worktree === 'current' ? 'current' : childWorktreeName(taskPlan, tasks[0] ?? null, randomBytes(2).toString('hex')),
			...(repo && { repo }),
			mode: 'terminal',
			openedBy: ids.session,
			openedAt: new Date(now).toISOString(),
			trace: ids.trace,
			state: 'launching',
			sessionIds: [],
			transcriptPaths: [],
		};
		launch = { peer, retry: null };
		return withPeer(registry, peer);
	});
	if (refusal) refuse(refusal);
	if (!launch) refuse('the session registry could not be updated');
	return launch;
}

/** The owner's Orca Run: the one it has, or a new one bound to this terminal. Refuses (and releases a fresh reservation) when Orca cannot make one. */
async function ownerRun(owner: MainSessionOwner, release: () => void, onFailure = 'Nothing was started, and the reservation is released.'): Promise<string> {
	const existing = ownerEntry(readRegistry(hookDir), owner)?.orcaRun;
	if (existing) return existing;
	const title = owner.kind === 'project' ? (readProject(base, owner.id)?.title ?? owner.id) : readPlanMeta(extraPlanDir(base, owner.id)).title || owner.id;
	const created = readRunCreated(await runOrchestration({ command: 'run-create', objective: `${owner.id}: ${title}` }, { caller: 'coordinator' }));
	if (!created) {
		release();
		refuse('Orca is not reachable: `orca orchestration run-create` made no Run. ' + onFailure);
	}
	let run = created;
	// Two first opens at once each made a Run; the first one recorded wins, and every later call names it.
	updateRegistry(hookDir, (registry) => {
		const entry = ownerEntry(registry, owner);
		if (!entry) return null;
		if (entry.orcaRun) {
			run = entry.orcaRun;
			return null;
		}
		return withOwnerEntry(registry, owner, { ...entry, orcaRun: created });
	});
	return run;
}

function brief(peer: PeerEntry): string {
	const manifest = peer.role === 'task-peer' ? readManifest(peer.taskPlan) : null;
	const tasks = peer.tasks.map((id) => ({ id, spec: specOf(peer.taskPlan, manifest?.tasks?.find((task) => task.id === id)) }));
	const checkout = peer.repo ? repoPath(base, peer.taskPlan, peer.repo) : null;
	return buildPeerBrief({ key: peer.key, owner: peer.owner, role: peer.role, plan: peer.plan, taskPlan: peer.taskPlan, tasks, worktree: peer.worktree, ...(peer.repo && checkout && { repo: { name: peer.repo, checkout } }) });
}

/** The registry with the peer's retry mark removed (its start may be retried again). */
function endRetry(registry: SessionRegistry, key: string): SessionRegistry {
	const peer = peerByKey(registry, key);
	if (!peer?.retryingAt) return registry;
	const { retryingAt: _ended, ...rest } = peer;
	return withPeer(registry, rest) ?? registry;
}

/**
 * Under the lock: the receipt on the peer, with the early links it names joined (a plan session peer then becomes its plan's session). Returns
 * the peer as recorded (null when it was dropped) and the sessions it joined.
 */
function record(launch: Launch, outcome: WorkerStartOutcome): { recorded: PeerEntry | null; joined: PeerLink[] } {
	let recorded: PeerEntry | null = null;
	let joinedLinks: PeerLink[] = [];
	updateRegistry(hookDir, (registry) => {
		const current = peerByKey(registry, launch.peer.key);
		if (!current) return null;
		const withDispatch = (dispatchId: string | undefined) => (dispatchId && !current.dispatchIds.includes(dispatchId) ? [...current.dispatchIds, dispatchId] : current.dispatchIds);
		if (outcome.outcome === 'started') {
			const { requestId: _retried, launchFailed: _failed, retryingAt: _retrying, ...rest } = current;
			const opened: PeerEntry = { ...rest, state: 'opened', dispatchIds: withDispatch(outcome.dispatchId), mode: outcome.mode, ...(outcome.taskId ? { orcaTask: outcome.taskId } : {}), ...(outcome.terminal ? { terminal: outcome.terminal } : {}) };
			const joined = joinEarlyLinks(withPeer(registry, opened) ?? registry, opened.key);
			joinedLinks = joined.joined;
			recorded = peerByKey(joined.registry, opened.key);
			const latest = joined.joined.at(-1);
			if (recorded?.role !== 'plan-session' || !latest) return joined.registry;
			const linked = linkPeerSession(joined.registry, recorded, latest, { lastActivityOf: (id) => transcriptMtime(id) });
			recorded = linked.peer;
			return linked.registry ?? joined.registry;
		}
		if (outcome.outcome === 'unknown' || (outcome.outcome === 'failed' && outcome.dispatchId)) {
			const { requestId: _old, launchFailed: _oldFailure, retryingAt: _retrying, ...rest } = current;
			const requestId = outcome.outcome === 'unknown' ? (outcome.requestId ?? (launch.retry && 'retryRequest' in launch.retry ? launch.retry.retryRequest : undefined)) : undefined;
			recorded = { ...rest, state: 'unknown', dispatchIds: withDispatch(outcome.dispatchId), ...(requestId ? { requestId } : {}), ...(outcome.outcome === 'failed' ? { launchFailed: true } : {}) };
			return withPeer(registry, recorded);
		}
		// Nothing started: a fresh reservation is released; a retry keeps the earlier record, ready to be retried again.
		if (launch.retry) {
			const released = endRetry(registry, current.key);
			recorded = peerByKey(released, current.key);
			return released;
		}
		return withoutPeer(registry, current.key);
	});
	return { recorded, joined: joinedLinks };
}

/** Where Orca starts the worker: this session's worktree, a new child, or the checkout of the project repo the peer works in. */
function startWorktree(peer: PeerEntry, worktreePath?: string): OrcaWorktree {
	if (worktreePath) return { kind: 'path', path: worktreePath };
	if (peer.repo) {
		const checkout = repoPath(base, peer.taskPlan, peer.repo);
		if (!checkout) refuse(`repo ${peer.repo} is not a git checkout on disk any more: fix its path, then run peers.ts open again for the same tasks`);
		return { kind: 'path', path: checkout };
	}
	return peer.worktree === 'current' ? { kind: 'current' } : { kind: 'new-child', name: peer.worktree };
}

async function startWorker(launch: Launch, run: string): Promise<WorkerStartOutcome> {
	const { peer, retry } = launch;
	const again = retry && !('adopt' in retry) ? retry : {};
	const start: OrchestrationCommand = { command: 'worker-start', run, taskTitle: peerTaskTitle(peer), spec: brief(peer), worktree: startWorktree(peer, launch.worktreePath), timeoutMs: START_TIMEOUT_MS, ...again };
	return readWorkerStart(await runOrchestration(start, { caller: 'coordinator' }));
}

/**
 * The dispatch an unknown start left, as Orca shows it now: started when Orca has it and it did not fail, so it is recorded without a second
 * launch. Orca may not show it yet: then it stays unknown.
 */
async function adopt(dispatch: string, peer: PeerEntry): Promise<WorkerStartOutcome> {
	const shown = await showWorker(dispatch, { caller: 'coordinator' });
	if (!shown) return { outcome: 'unknown', dispatchId: dispatch, error: `Orca shows no dispatch ${dispatch} yet` };
	if (shown.state === 'failed') return { outcome: 'failed', dispatchId: dispatch, error: `dispatch ${dispatch} failed` };
	return { outcome: 'started', dispatchId: dispatch, ...(shown.taskId ? { taskId: shown.taskId } : {}), ...(shown.terminal ? { terminal: shown.terminal } : {}), mode: peer.mode, unobserved: shown.state !== 'ready' };
}

function describePeer(peer: PeerEntry): string {
	const what = peer.role === 'plan-session' ? `plan session for plan ${peer.plan}` : `peer for ${peerTasksLabel(peer.taskPlan)}, task${peer.tasks.length > 1 ? 's' : ''} ${peer.tasks.join(', ')}`;
	return `${what} (key ${peer.key}), workspace ${peer.repo ? `the checkout of repo ${peer.repo}` : peer.worktree === 'current' ? "this session's worktree" : `child worktree ${peer.worktree}`}`;
}

/** open and forget act as the main session itself: its id comes from the environment Claude Code sets for it, never from --session. */
function ownIds(what: string): CallerIds {
	const ids = requireCaller(caller);
	const fromEnvironment = process.env.CLAUDE_CODE_SESSION_ID ?? '';
	if (!SESSION_ID_RE.test(fromEnvironment) || ids.session !== fromEnvironment) refuse(`peers.ts ${what} runs from the main session itself: its Claude session id comes from $CLAUDE_CODE_SESSION_ID, never from --session`);
	return ids;
}

async function open(): Promise<void> {
	const ids = ownIds('open');
	const handle = process.env.ORCA_TERMINAL_HANDLE;
	if (!handle || !TERMINAL_HANDLE_RE.test(handle)) refuse("peers.ts open runs in the main session's own Orca terminal ($ORCA_TERMINAL_HANDLE is not set): Orca makes that terminal the coordinator its peers report to");
	const request = openRequest();
	openingOwner(readRegistry(hookDir), request, ids.session);
	const version = await orcaVersion();
	if (!version) refuse('Orca is not reachable: `orca --version` failed (is Orca installed, and its CLI on PATH?)');
	if (version !== TESTED_ORCA_VERSION) console.error(`warning: Orca ${version} is not the version peers.ts was tested with (${TESTED_ORCA_VERSION}); linking a peer to its chat has fallbacks if Orca changed its preamble`);

	const launch = reserve(request, ids, args.includes('--own-worktree'), await lostPeers(request, ids.session));
	const { peer } = launch;
	const run = await ownerRun(peer.owner, () => updateRegistry(hookDir, (registry) => (launch.retry ? endRetry(registry, peer.key) : withoutPeer(registry, peer.key))));
	if (peer.worktree !== 'current') writeChildPointer({ mainCheckout: projectRoot(), dataDir: base, plan: peer.plan, owner: peer.owner, childName: peer.worktree, createdAt: new Date().toISOString() });
	const outcome = launch.retry && 'adopt' in launch.retry ? await adopt(launch.retry.adopt, peer) : await startWorker(launch, run);
	const { recorded, joined } = record(launch, outcome);
	// Sessions that announced themselves before this receipt get what a first prompt gives a linked session.
	if (recorded) {
		for (const link of joined) {
			tracePeerLink(base, recorded, link.sessionId, 'receipt');
			markPeerTasksRunning(base, recorded, link.sessionId);
		}
	}
	const retried = !launch.retry ? '' : 'retryRequest' in launch.retry ? ` (a retry: --retry-request ${launch.retry.retryRequest})` : 'retryOf' in launch.retry ? ` (a retry: --retry-of ${launch.retry.retryOf})` : ` (adopted dispatch ${launch.retry.adopt})`;
	const again = `run this same peers.ts open command again to retry it (it replays, retries or adopts that start, never a second worker), or drop it with ${cliCommand('peers')} forget ${peer.key} --trace new`;

	if (outcome.outcome === 'started' && recorded) {
		try {
			recordPeerWorktree(recorded);
		} catch {
			// the record is made at close when this could not
		}
		tracePeer(ids, recorded, 'peer.open', `${describePeer(recorded)}; Orca run ${run}, dispatch ${outcome.dispatchId}${outcome.taskId ? `, task ${outcome.taskId}` : ''}, ${outcome.mode}${retried}`);
		console.log(`opened ${describePeer(recorded)}: Orca run ${run}, dispatch ${outcome.dispatchId}${outcome.terminal ? `, ${outcome.mode} ${outcome.terminal}` : ''}${retried}`);
		if (outcome.unobserved) console.log("Orca typed the task in but has not seen the worker start yet: don't resend it; Orca wakes this session when it reports.");
		console.log(`Orca wakes this session on the peer's worker_done, ask or error. ${cliCommand('peers')} status --plan ${peer.plan} shows every peer.`);
		return;
	}
	if (outcome.outcome === 'started') {
		// Started, but its reservation was forgotten meanwhile: Orca runs a worker the registry no longer lists.
		tracePeer(ids, peer, 'peer.open', `${describePeer(peer)}; Orca run ${run}, dispatch ${outcome.dispatchId}, but the reservation was dropped meanwhile`);
		refuse(`Orca started dispatch ${outcome.dispatchId}, but peer ${short(peer.key)} was forgotten meanwhile: the worker runs unlisted (orca orchestration worker-stop --dispatch ${outcome.dispatchId} stops it)`);
	}
	tracePeer(ids, recorded ?? peer, 'peer.open', `${describePeer(peer)}; Orca run ${run}: ${outcome.outcome}: ${outcome.error}${retried}`);
	if (outcome.outcome === 'unknown') refuse(`the start's outcome is unknown (${outcome.error}): the worker may be running, so its tasks stay held. ${outcome.requestId ? `Orca's request id is ${outcome.requestId}; ` : ''}${again}.`);
	if (outcome.outcome === 'failed' && recorded) refuse(`the worker did not start (${outcome.error}). Its tasks stay held: ${again}.`);
	if (peer.worktree !== 'current' && !launch.retry) removeChildPointer(projectRoot(), peer.worktree);
	const released = launch.retry ? '' : ', and the reservation is released';
	refuse(outcome.outcome === 'not-sent' ? `Orca is not reachable (${outcome.error}): nothing was started${released}.` : `the worker did not start (${outcome.error}): nothing was started${released}.`);
}

// --- status ----------------------------------------------------------------------------------------------------------------

/** The owners whose peers `status` shows: a project and its plans, or the peers of one root plan whatever their owner. */
function statusPeers(registry: SessionRegistry): { label: string; peers: PeerEntry[] } {
	const project = flagValue(args, '--project');
	const plan = flagValue(args, '--plan');
	if (project !== undefined && plan === undefined && PROJECT_ID_RE.test(project)) {
		if (!readProject(base, project)) refuse(`unknown project "${project}" (projects.ts list shows them)`);
		const plans = new Set(plansOfProject(base, project));
		return { label: `project ${project}`, peers: allPeers(registry).filter((peer) => (peer.owner.kind === 'project' && peer.owner.id === project) || plans.has(peer.plan)) };
	}
	if (plan !== undefined && project === undefined && PLAN_ID_RE.test(plan)) {
		if (!listPlanIds(base).includes(plan)) refuse(`unknown plan "${plan}" (plans.ts list shows them)`);
		const root = rootPlanOf(base, plan);
		return { label: `plan ${root}`, peers: allPeers(registry).filter((peer) => peer.plan === root) };
	}
	usage();
}

/** Orca's view of each peer's latest dispatch (null for a peer Orca could not be asked about). */
async function liveStates(registry: SessionRegistry, peers: readonly PeerEntry[]): Promise<Map<string, WorkerObservation | null>> {
	const runs = new Map<string, WorkerObservation[] | null>();
	const states = new Map<string, WorkerObservation | null>();
	for (const peer of peers) {
		const dispatch = peer.dispatchIds.at(-1);
		const run = ownerEntry(registry, peer.owner)?.orcaRun;
		if (!dispatch || !run) {
			states.set(peer.key, null);
			continue;
		}
		if (!runs.has(run)) runs.set(run, await listRunWorkers(run, { caller: 'reader' }));
		const listed = runs.get(run)?.find((worker) => worker.dispatchId === dispatch);
		states.set(peer.key, listed ?? (runs.get(run) ? await showWorker(dispatch, { caller: 'reader' }) : null));
	}
	return states;
}

/** The worktree folder names git knows for this checkout's repo, or null when git cannot say. */
function gitWorktreeNames(): Set<string> | null {
	const listed = spawnSync('git', ['worktree', 'list', '--porcelain'], { cwd: projectRoot(), encoding: 'utf8' });
	if (listed.status !== 0) return null;
	return new Set(listed.stdout.split('\n').flatMap((line) => (line.startsWith('worktree ') ? [path.basename(line.slice('worktree '.length))] : [])));
}

/** Deletes the pointers of child worktrees that are gone (old enough that their worktree should exist by now). */
function cleanPointers(): string[] {
	const names = gitWorktreeNames();
	if (!names) return [];
	const now = Date.now();
	return listChildPointers(projectRoot()).flatMap(({ file, pointer }) => {
		const age = now - Date.parse(pointer.createdAt);
		if (names.has(pointer.childName) || !(age > LAUNCH_WINDOW_MS)) return [];
		rmSync(file, { force: true });
		return [pointer.childName];
	});
}

function orcaLine(live: WorkerObservation | null | undefined, peer: PeerEntry): string {
	if (!peer.dispatchIds.length) return 'orca: no dispatch recorded';
	if (!live) return `orca: not reachable or no record of ${peer.dispatchIds.at(-1)} (the dashboard's last known state above)`;
	const waiting = live.waiting === 'waiting' ? ', waiting on a prompt: answer it in Orca' : live.waiting === 'unknown' ? ', wait unknown' : '';
	return `orca: ${live.dispatchId} ${live.state ?? '?'}, ${live.liveness ?? '?'}, terminal ${live.terminalState ?? '?'}${waiting}`;
}

const finishedStillOpen = (live: WorkerObservation | null | undefined) => Boolean(live && (live.state === 'succeeded' || live.state === 'failed') && live.terminalState !== 'released');

async function status(): Promise<void> {
	const registry = readRegistry(hookDir);
	const { label, peers: listed } = statusPeers(registry);
	const live = await liveStates(registry, listed);
	const dropped = dropClosedPeers(hookDir, base, projectRoot(), (peer) => live.get(peer.key));
	const peers = listed.filter((peer) => !dropped.some((gone) => gone.key === peer.key));
	const cleaned = cleanPointers();
	const now = Date.now();
	if (args.includes('--json')) {
		console.log(JSON.stringify({ owner: label, dropped: dropped.map((peer) => peer.key), peers: peers.map((peer) => ({ ...peer, effectiveState: effectivePeerState(peer, now), counts: peerCounts(peer, unfinishedTasks, now), orca: live.get(peer.key) ?? null })), pointersRemoved: cleaned }, null, 2));
		return;
	}
	for (const peer of dropped) console.log(`dropped peer ${short(peer.key)}: Orca closed it (terminal released), so it is no longer tracked (${describePeer(peer)})`);
	if (peers.length === 0) console.log(`${label} has no peers.`);
	for (const peer of peers) {
		const open = unfinishedTasks(peer.role === 'plan-session' ? peer.plan : peer.taskPlan);
		const planLabel = `${peerTasksLabel(peer.role === 'plan-session' ? peer.plan : peer.taskPlan)}${open === 'gone' ? ' (deleted)' : ''}`;
		const tasks = peer.role === 'plan-session' ? `plan session for ${planLabel}` : `${planLabel}: ${peer.tasks.map((task) => `${task}${open instanceof Set && !open.has(task) ? ' (done)' : ''}`).join(', ')}`;
		const run = ownerEntry(registry, peer.owner)?.orcaRun;
		console.log(`peer ${short(peer.key)}  ${tasks}  [${effectivePeerState(peer, now)}${peerCounts(peer, unfinishedTasks, now) ? '' : ', finished'}]  opened by ${ownerName(peer.owner)}'s main session ${short(peer.openedBy)}... at ${peer.openedAt}`);
		if (peer.delegate) {
			for (const line of await delegateStatus(cli, peer)) console.log(`  ${line}`);
			if (peer.dispatchIds.length) console.log(`  ${orcaLine(live.get(peer.key), peer)}`);
			continue;
		}
		console.log(`  workspace ${peer.repo ? `the checkout of repo ${peer.repo}` : peer.worktree}, ${peer.mode}, ${peer.sessionIds.length} linked session${peer.sessionIds.length === 1 ? '' : 's'}${run ? `, Orca run ${run}` : ''}`);
		console.log(`  ${orcaLine(live.get(peer.key), peer)}`);
		const latest = peer.dispatchIds.at(-1);
		if (finishedStillOpen(live.get(peer.key)) && latest) console.log(`  finished and still open: ${peer.worktree === 'current' ? 'Orca releases it about 2 minutes after worker_done, or' : 'merge its branch, then'} ${cliCommand('peers')} close ${peer.key} --trace new (in the same turn, without asking the user)`);
		if (effectivePeerState(peer, now) === 'unknown') console.log(`  its start has an unknown outcome: run the same peers.ts open again to retry it, or ${cliCommand('peers')} forget ${peer.key} --trace new`);
	}
	if (cleaned.length) console.log(`removed the pointers of child worktrees that are gone: ${cleaned.join(', ')}`);
}

// --- close ------------------------------------------------------------------------------------------------------------------

const git = (cwd: string, gitArgs: string[]) => spawnSync('git', gitArgs, { cwd, encoding: 'utf8' });

/** The folder of this checkout's git worktree named `name` (its folder's name, as Orca names a child), or null when git lists none. */
function worktreePathOf(name: string): string | null {
	const listed = git(projectRoot(), ['worktree', 'list', '--porcelain']);
	if (listed.status !== 0) return null;
	return listed.stdout.split('\n').flatMap((line) => (line.startsWith('worktree ') ? [line.slice('worktree '.length)] : [])).find((folder) => path.basename(folder) === name) ?? null;
}

/** The record of a peer's child worktree: the one `open` made, or one made now for a peer opened before records existed (never replaced). */
function peerWorktreeRecord(peer: PeerEntry, folder: string): WorktreeRecord | null {
	const real = realFolder(folder);
	const known = readWorktreeRecords(base).records.find((record) => record.path === real);
	if (known) return known;
	const registered = registerWorktree({ base, repo: projectRoot(), folder, scope: peer.role === 'plan-session' ? peer.plan : peer.taskPlan, tasks: peer.role === 'plan-session' ? [] : peer.tasks, kind: peer.role === 'plan-session' ? 'plan-session' : 'peer', session: peer.key, via: 'orca', lock: false, allowed: dashboardRepos(base) });
	return registered.ok ? registered.record : null;
}

/** Records a child worktree `open` just started a worker in (best effort: `close` makes the record when this could not). */
function recordPeerWorktree(peer: PeerEntry): void {
	if (peer.worktree === 'current') return;
	const folder = worktreePathOf(peer.worktree);
	if (folder) peerWorktreeRecord(peer, folder);
}

async function close(): Promise<void> {
	const key = args.find((arg) => !arg.startsWith('--'));
	if (!key || !PEER_KEY_RE.test(key)) usage();
	const ids = ownIds('close');
	const registry = readRegistry(hookDir);
	const peer = peerByKey(registry, key);
	if (!peer) refuse(`no peer ${key} (peers.ts status lists them)`);
	const opener = ownerEntry(registry, peer.owner);
	if (opener?.sessionId !== ids.session) refuse(`only ${ownerName(peer.owner)}'s main session closes its peers (${opener ? `that is ${short(opener.sessionId)}...` : 'none is registered'})`);
	if (peer.delegate) return closeDelegate(cli, peer, ids);
	const registration = peer.role === 'plan-session' ? registry.plans[peer.plan] : undefined;
	const ownPeers = registration && peer.sessionIds.includes(registration.sessionId) ? Object.keys(registration.peers ?? {}).length : 0;
	if (ownPeers) refuse(`plan ${peer.plan}'s plan session still has ${ownPeers} peer${ownPeers === 1 ? '' : 's'} of its own: it closes them first (${cliCommand('peers')} status --plan ${peer.plan})`);

	// Orca's view of the latest dispatch: a worker still at work is not closed; one Orca no longer lists (or released) needs no release.
	const dispatch = peer.dispatchIds.at(-1);
	const run = opener.orcaRun;
	const workers = dispatch && run ? await listRunWorkers(run, { caller: 'reader' }) : [];
	if (!workers) refuse(`Orca could not be read (orca orchestration worker-list --run ${run}): nothing was closed`);
	const live = workers.find((worker) => worker.dispatchId === dispatch);
	if (live && !finishedWorker(live)) refuse(`peer ${short(key)} is still working in Orca (${live.state ?? 'unknown state'}): wait for its worker_done, then close it`);

	const folder = peer.worktree === 'current' ? null : worktreePathOf(peer.worktree);
	// The worktree goes through the shared lifecycle (packages/core/src/domain/worktree-lifecycle.ts): first a dry run, so nothing is released while it
	// holds a commit outside main or a change that is not scratch.
	const record = folder ? peerWorktreeRecord(peer, folder) : null;
	const closing = (candidate: WorktreeRecord) => candidate.path === record?.path;
	const branch = record?.branch ?? null;
	if (folder) {
		const planned = record ? (await runTeardown(base, null, { dryRun: true, select: closing, event: () => 'peer-closed' }, () => {})).entries[0] : undefined;
		if (!planned || planned.action !== 'removed') refuse(`worktree ${peer.worktree} cannot be removed yet: ${planned?.reason ?? 'git does not list it in this checkout, or its record could not be made'}. Have the peer commit what it left and merge its branch${branch ? ` (git merge ${branch})` : ''}, then run peers.ts close again; if the user dropped that work, the user removes the worktree folder (${JSON.stringify(folder)}) once they are sure; this message holds no command to paste, on purpose.`);
	}

	const done: string[] = [];
	if (dispatch && live && live.terminalState !== 'released') {
		const released = await runOrchestration({ command: 'worker-release', dispatch }, { caller: 'coordinator' });
		const failure = (released.stderr || released.stdout).trim().slice(0, 300);
		// A worker Orca lost has no terminal left to close: a failed release does not keep its record and worktree.
		if (released.exitCode !== 0 && !lostWorker(live)) refuse(`orca orchestration worker-release --dispatch ${dispatch} failed: ${failure}; nothing was closed`);
		done.push(released.exitCode === 0 ? `worker ${dispatch} released` : `worker ${dispatch} not released (Orca had lost it: ${failure})`);
	}
	if (folder) {
		const lines: string[] = [];
		const report = await runTeardown(base, ids, { dryRun: false, select: closing, event: () => 'peer-closed' }, (line) => lines.push(line));
		if (report.removed !== 1) refuse(`${done.length ? `${done.join(', ')}, but ` : ''}worktree ${peer.worktree} was not removed: ${lines.join('; ') || 'nothing to remove'}; fix that, then run peers.ts close ${key} again`);
		done.push(`worktree ${peer.worktree} removed${branch ? `, its branch ${branch} kept` : ''}`);
	}

	let ended = false;
	updateRegistry(hookDir, (current) => {
		const entry = peerByKey(current, key);
		if (!entry) return null;
		const closed = withoutClosedPeer(current, entry);
		// A done plan's registration kept only for its peers ends with its last one (specs/core/plans-and-sessions.md, "A done plan has no plan session").
		const next = entry.owner.kind === 'plan' && planIsDone(base, entry.owner.id) ? withoutPlanRegistration(closed, entry.owner.id) : closed;
		ended = entry.role === 'plan-session' && Boolean(current.plans[entry.plan]) && !next.plans[entry.plan];
		return next;
	});
	if (peer.worktree !== 'current') removeChildPointer(projectRoot(), peer.worktree);
	if (ended) done.push(`plan ${peer.plan}'s plan session registration ended, so the plan goes back to ${ownerName(peer.owner)}'s main session`);
	tracePeer(ids, peer, 'peer.close', `${describePeer(peer)}: ${done.join('; ') || 'dropped (Orca had already closed it)'}`);
	console.log(`closed ${describePeer(peer)}: ${done.join('; ') || 'Orca had already closed it, so only the record was dropped'}.`);
}

// --- forget ----------------------------------------------------------------------------------------------------------------

async function forget(): Promise<void> {
	const key = args.find((arg) => !arg.startsWith('--'));
	if (!key || !PEER_KEY_RE.test(key)) usage();
	const ids = ownIds('forget');
	const before = readRegistry(hookDir);
	const held = peerByKey(before, key);
	// For a start that was cut off this check ends the session it finds, so only its opener gets there; anyone else is refused below.
	const running = held?.delegate && ownerEntry(before, held.owner)?.sessionId === ids.session ? await delegateForgetRefusal(held) : null;
	if (running) refuse(running);
	// Its pane is gone and its record knows it: close also gives its tasks back.
	if (held?.delegate && held.state === 'opened' && ownerEntry(before, held.owner)?.sessionId === ids.session && peerCounts(held, unfinishedTasks)) refuse(`delegated session ${short(key)} still holds its tasks: ${cliCommand('peers')} close ${key} --trace new`);
	let dropped: PeerEntry | undefined;
	let finished = false;
	let refusal: string | undefined;
	updateRegistry(hookDir, (registry) => {
		const peer = peerByKey(registry, key);
		if (!peer) {
			refusal = `no peer ${key} (peers.ts status lists them)`;
			return null;
		}
		const opener = ownerEntry(registry, peer.owner);
		if (opener?.sessionId !== ids.session) {
			refusal = `only ${ownerName(peer.owner)}'s main session forgets its peers (${opener ? `that is ${short(opener.sessionId)}...` : 'none is registered'})`;
			return null;
		}
		// A reservation of unknown outcome, or a peer that no longer counts (its tasks are done, or its plan was deleted), may be forgotten.
		const state = effectivePeerState(peer);
		if (state !== 'unknown' && peerCounts(peer, unfinishedTasks)) {
			refusal = state === 'opened' ? `peer ${short(key)} is opened and its tasks are not done: Orca manages it (orca orchestration worker-stop, worker-release, send)` : `peer ${short(key)} is still being launched (since ${peer.openedAt}): it becomes forgettable ${LAUNCH_WINDOW_MS / 60000} minutes after that`;
			return null;
		}
		finished = state !== 'unknown';
		dropped = peer;
		return withoutPeer(registry, key);
	});
	if (refusal) refuse(refusal);
	if (!dropped) refuse('the session registry could not be updated');
	if (dropped.worktree !== 'current') removeChildPointer(projectRoot(), dropped.worktree);
	tracePeer(ids, dropped, 'peer.forget', `${describePeer(dropped)}: ${finished ? 'finished peer dropped (its tasks are done or its plan is gone)' : 'reservation of unknown outcome dropped'}`);
	const run = ownerEntry(readRegistry(hookDir), dropped.owner)?.orcaRun;
	const orcaNote = run ? ` If its worker still runs in Orca: orca orchestration worker-list --run ${run} shows it.` : '';
	console.log(finished ? `forgot ${describePeer(dropped)}: it had no work left and no longer counts.${orcaNote}` : `forgot ${describePeer(dropped)}: its tasks are free again.${run ? ` If Orca did start it, it still runs: orca orchestration worker-list --run ${run} shows it.` : ''}`);
}

const cli: PeersCli = { base, hookDir, args, caller, refuse, usage, ownIds, openRequest, countingPeers, liveSession, readManifest, specOf, improvementProblems, requireRegisteredTerminal, ownerRun, tracePeer };

try {
	if (command === 'open') await open();
	else if (command === 'delegate') await delegate(cli);
	else if (command === 'confirm') delegateConfirm(cli);
	else if (command === 'report') delegateReport(cli);
	else if (command === 'status') await status();
	else if (command === 'close') await close();
	else if (command === 'forget') await forget();
	else usage();
} catch (err) {
	console.error(errorMessage(err));
	process.exit(1);
}
