// Drift between the task board and the real work: a pure check (findDrift) plus the loader that reads the main session's subagents
// (agentsOfSession). Used by `plan.ts status|drift`, the reminder hook and the Stop hook, which print each finding with the exact fix.
//
// Real work is seen through the main session's subagents: Claude Code keeps each one as <session>/subagents/agent-<id>.jsonl (its mtime is
// its last activity) next to agent-<id>.meta.json (its description). A subagent belongs to a task when the task's `agent` field names it
// (`plan.ts start <id> --agent <agent id>`), or when its description starts with the task id ("7-3 icon parity"). A sub plan has no main session
// of its own: its subagents are the root plan's, so there only the explicit `--agent` link counts (task ids repeat from one plan to the next).
// A task worked by a peer session (`start --peer <session id>`) is watched through that session's own transcript; one the main session works
// itself (`start --main`) has no one else to be quiet. A task with a sub plan is watched through the sub plan's own drift.
// The plan itself is checked too: a `project` field in plan-meta.json that names no project, or one a sub plan carries (findProjectDrift), and
// a finished peer of the plan whose branch is merged but that is still open (peer-close.ts): its opener closes it with peers.ts close.
// A task `waiting-user` that no live card backs is drift too (waiting-cards.ts); loadProjectDrift runs all of it over a project's own tasks and every plan in it.
import { closeSync, existsSync, fstatSync, openSync, readFileSync, readSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { cliCommand } from './commands.ts';
import { runtimeDir } from '../storage/runtime-dir.ts';
import { SESSION_ID_RE, allPeers, readRegistry, resolveMainSession, transcriptPath } from '../storage/sessions.ts';
import { projectRoot } from '../storage/locations.ts';
import { isAddonOnIn } from './addon-switch.ts';
import { closablePeers, closeCommand, describeOpenPeer, openPeers } from './peer-close.ts';
import { unfinishedTasksOnDisk } from './peer-state.ts';
import { subplansOf } from '../storage/subplans.ts';
import { plansOfProject, projectExists } from '../storage/projects.ts';
import { plansOwnedBy } from '../storage/subplans.ts';
import { liveCardsOf } from '../storage/live-cards.ts';
import { projectDir, projectScope } from '../storage/locations.ts';
import { type WaitingTask, findUnbackedWaiting } from './waiting-cards.ts';
import { planPaths, readPlanMeta } from '../storage/plans.ts';
import { jsonObject, objectFields } from '../storage/json-fields.ts';
import type { DriftFinding, DriftKind, ManifestTask, PlanMeta, Subagent, SubplansByTask } from '../types/plans.ts';

/** The plan.json task fields the drift rules read. */
type DriftTask = Pick<ManifestTask, 'id' | 'status' | 'owner' | 'updatedAt' | 'agent' | 'agent_kind'>;

export const ACTIVE_AGENT_MINUTES = 5;
export const AGENT_QUIET_MINUTES = 10;
export const STALE_RUNNING_MINUTES = 45;

const minutesBetween = (later: number, earlier: number) => Math.floor((later - earlier) / 60000);

const TAIL_BYTES = 512 * 1024;

/**
 * When the subagent last did something: the time of its last assistant or user message. A subagent file keeps growing after the agent finished
 * (hook and notification attachments are appended when the main session reads its hand-back), so its modified time is not its activity; the file
 * has no final "finished" entry either. Falls back to the modified time when no message can be read from the end of the file.
 */
export function lastRealActivity(file: string, fallbackMs: number): number {
	let fd: number | undefined;
	try {
		fd = openSync(file, 'r');
		const size = fstatSync(fd).size;
		const length = Math.min(size, TAIL_BYTES);
		const buffer = Buffer.alloc(length);
		readSync(fd, buffer, 0, length, size - length);
		const lines = buffer.toString('utf8').split('\n');
		if (size > length) lines.shift(); // the first line of the tail may be cut in the middle
		for (let i = lines.length - 1; i >= 0; i -= 1) {
			const line = lines[i];
			if (!line) continue;
			try {
				const row = objectFields(JSON.parse(line));
				const at = Date.parse(String(row?.timestamp ?? ''));
				if ((row?.type === 'assistant' || row?.type === 'user') && Number.isFinite(at)) return at;
			} catch {
				// a line cut off or not JSON: keep looking
			}
		}
	} catch {
		// unreadable: use the modified time
	} finally {
		if (fd !== undefined) closeSync(fd);
	}
	return fallbackMs;
}

/** The subagents already listed, by transcript file: one hook or CLI run asks for the same main session once per plan it handles. Never kept past that run. */
export type AgentsCache = Map<string, Subagent[]>;

/**
 * The subagents of one main session: [{ id, description, lastActivityAt (ms) }]. Empty when there is no such folder.
 * `lastActivityAt` reads the end of the subagent's file, so it is read on first use: the drift rules ask only for the subagents of a tracked task.
 */
export function agentsOfSession(transcriptFile: string | null | undefined): Subagent[] {
	if (!transcriptFile) return [];
	const dir = path.join(path.dirname(transcriptFile), path.basename(transcriptFile, '.jsonl'), 'subagents');
	if (!existsSync(dir)) return [];
	const agents: Subagent[] = [];
	for (const name of readdirSync(dir)) {
		const agentId = /^agent-(.+)\.jsonl$/.exec(name)?.[1];
		if (!agentId) continue;
		// Claude Code's agent-<id>.meta.json gives the subagent's name and description. Without one (or with a file or field of another
		// shape) the id alone identifies it.
		let meta: Record<string, unknown> = {};
		try {
			meta = jsonObject(JSON.parse(readFileSync(path.join(dir, `agent-${agentId}.meta.json`), 'utf8'))) ?? {};
		} catch {
			// no metadata
		}
		const file = path.join(dir, name);
		const { mtimeMs } = statSync(file);
		let lastActivityAt: number | undefined;
		agents.push({
			id: agentId,
			name: typeof meta.name === 'string' ? meta.name : '',
			description: typeof meta.description === 'string' ? meta.description : '',
			get lastActivityAt() {
				return (lastActivityAt ??= lastRealActivity(file, mtimeMs));
			},
		});
	}
	return agents;
}

const agentMatches = (agent: Subagent, ref: string | undefined) => Boolean(ref) && (agent.id === ref || `agent-${agent.id}` === ref || (agent.name && agent.name === ref));

// A task's `agent` names a subagent only when its kind says so (no kind = a subagent, how every task was written before kinds existed).
const subagentKind = (task: DriftTask) => !task.agent_kind || task.agent_kind === 'subagent';

/** The task a subagent works on: the task whose `agent` names it, else (not in a sub plan) the task whose id is the first word of its description. */
function taskOfAgent(agent: Subagent, tasks: readonly DriftTask[], strict: boolean): DriftTask | null {
	return tasks.find((task) => subagentKind(task) && agentMatches(agent, task.agent)) ?? (strict ? null : tasks.find((task) => agent.description.split(/\s+/)[0] === task.id)) ?? null;
}

/**
 * Findings: { kind, task, text, fix }. `fix` is the command to run, built with `cmd` (e.g. 'bun .../apps/cli/plan.ts --plan tera').
 *   tasks         plan.json tasks (id, status, updatedAt, agent, agent_kind)
 *   agents        agentsOfSession(...)
 *   peers         { <session id>: last activity (ms) } of the peer sessions tasks name (`--peer`)
 *   subplans      subplansOf(...): Map<task id, { id, status, done, total, keptBy }>
 *   strictAgents  true in a sub plan: a subagent belongs to a task only by the task's `--agent`, never by its description
 *   plansCmd      the plans.ts command, for the fix of a sub plan finding
 */
export function findDrift({ tasks, agents = [], peers = {}, subplans = new Map(), strictAgents = false, now = Date.now(), cmd = 'plan.ts', plansCmd = 'plans.ts', staleMinutes = STALE_RUNNING_MINUTES }: { tasks: readonly DriftTask[]; agents?: readonly Subagent[]; peers?: Partial<Record<string, number>>; subplans?: SubplansByTask; strictAgents?: boolean; now?: number; cmd?: string; plansCmd?: string; staleMinutes?: number }): DriftFinding[] {
	// A task the user owns (their own smoke test) is not the main session's to keep in step: no rule applies to it.
	const tracked = tasks.filter((task) => String(task.owner ?? '').toLowerCase() !== 'user');
	const findings: DriftFinding[] = [];
	const push = (kind: DriftKind, task: DriftTask, text: string, fix: string) => findings.push({ kind, task: task.id, text, fix });
	const agentOf = new Map(agents.map((agent) => [agent.id, taskOfAgent(agent, tasks, strictAgents)]));

	for (const agent of agents) {
		const task = agentOf.get(agent.id);
		if (!task || !tracked.includes(task) || minutesBetween(now, agent.lastActivityAt) >= ACTIVE_AGENT_MINUTES) continue;
		// An agent whose last work is older than the task's last board update is news the board already has (the task was finished or restarted after
		// it): only work after the update is drift.
		if (agent.lastActivityAt <= (Date.parse(task.updatedAt ?? '') || 0)) continue;
		if (task.status !== 'running' && task.status !== 'waiting-user') {
			push('active-not-running', task, `task ${task.id} is "${task.status}" but subagent ${agent.id} ("${agent.description}") is working (last activity ${minutesBetween(now, agent.lastActivityAt)} min ago)`, `${cmd} start ${task.id} --agent ${agent.id}   # work in progress; when the work is evidently done: ${cmd} finish ${task.id} '<evidence>'`);
		}
	}

	for (const task of tracked.filter((entry) => entry.status === 'running')) {
		const linked = agents.filter((agent) => agentOf.get(agent.id)?.id === task.id);
		// Only an agent the task names (--agent) can be reported quiet: a description that merely starts with the task id says nothing about who owns the work.
		const named = linked.filter((agent) => subagentKind(task) && agentMatches(agent, task.agent));
		const lastAgentActivity = Math.max(0, ...linked.map((agent) => agent.lastActivityAt));
		const updated = Date.parse(task.updatedAt ?? '') || 0;
		// A subagent that stopped is news only if it worked after the board was last updated: otherwise the board already knows.
		const lastNamedActivity = Math.max(0, ...named.map((agent) => agent.lastActivityAt));
		const [firstNamed] = named;
		if (firstNamed && lastNamedActivity > updated && minutesBetween(now, lastNamedActivity) >= AGENT_QUIET_MINUTES) {
			push('agent-quiet', task, `task ${task.id} is "running" but its subagent ${firstNamed.id} has been quiet for ${minutesBetween(now, lastNamedActivity)} min (finished or stuck)`, `${cmd} finish ${task.id} '<evidence>'   # or: ${cmd} set ${task.id} needs-rerun '<why>'`);
			continue;
		}
		// The same for the peer session a task names: its own transcript is its activity.
		const peerAt = task.agent_kind === 'peer' ? peers[String(task.agent)] : undefined;
		if (peerAt && peerAt > updated && minutesBetween(now, peerAt) >= AGENT_QUIET_MINUTES) {
			push('agent-quiet', task, `task ${task.id} is "running" but its peer session ${String(task.agent).slice(0, 8)} has been quiet for ${minutesBetween(now, peerAt)} min (finished or stuck)`, `${cmd} finish ${task.id} '<evidence>'   # or: ${cmd} set ${task.id} needs-rerun '<why>'`);
			continue;
		}
		// Work on a task with a sub plan happens inside the sub plan, which is checked on its own (a finished one is reported below).
		if (subplans.has(task.id)) continue;
		const lastSignal = Math.max(updated, lastAgentActivity, peerAt ?? 0);
		const agentActive = (linked.length > 0 && minutesBetween(now, lastAgentActivity) < ACTIVE_AGENT_MINUTES) || (peerAt && minutesBetween(now, peerAt) < ACTIVE_AGENT_MINUTES);
		if (!agentActive && lastSignal && minutesBetween(now, lastSignal) >= staleMinutes) {
			push('stale-running', task, `task ${task.id} has been "running" for ${minutesBetween(now, lastSignal)} min with no update and no active subagent`, `${cmd} start ${task.id}   # still working: refreshes it; otherwise: ${cmd} finish ${task.id} '<evidence>'  or  ${cmd} set ${task.id} pending '<why>'`);
		}
	}

	// A task and its sub plan have separate statuses (main sets each on its own), so only the two that cannot both be right are drift.
	for (const task of tracked) {
		const sub = subplans.get(task.id);
		if (!sub) continue;
		const finished = sub.status === 'done' || (sub.total > 0 && sub.done === sub.total);
		if (finished && task.status !== 'done') {
			push('subplan-finished', task, `sub plan ${sub.id} of task ${task.id} is finished (${sub.done}/${sub.total} done) but the task is "${task.status}"`, `${cmd} finish ${task.id} '<evidence>'   # or reopen the sub plan: ${plansCmd} status ${sub.id} active`);
		} else if (!finished && task.status === 'done' && sub.status === 'active' && !sub.keptBy) {
			push('subplan-open', task, `task ${task.id} is done but its sub plan ${sub.id} is still active (${sub.done}/${sub.total} done)`, `${plansCmd} status ${sub.id} done   # ends it with the task; or keep it on purpose: ${cmd} set ${task.id} done --keep-subplan`);
		}
	}

	return findings;
}

/**
 * The plan's own `project` field against the projects that exist: one that names no project (the page shows the plan as having none), or one
 * a sub plan carries (it follows its root plan's project, so the field is ignored). The fix clears the field. `projectsCmd`: the projects.ts command.
 */
export function findProjectDrift({ planId, meta, projectExists: exists, projectsCmd = 'projects.ts' }: { planId: string; meta: Pick<PlanMeta, 'project' | 'parent'>; projectExists: (id: string) => boolean; projectsCmd?: string }): DriftFinding[] {
	if (!meta.project) return [];
	const fix = `${projectsCmd} remove ${meta.project} ${planId}`;
	if (meta.parent) return [{ kind: 'project-on-subplan', task: '', text: `plan ${planId} is a sub plan of ${meta.parent} but names project "${meta.project}" (a sub plan follows its root plan's project)`, fix }];
	if (!exists(meta.project)) return [{ kind: 'project-unknown', task: '', text: `plan ${planId} names project "${meta.project}", which does not exist (the dashboard shows the plan in no project)`, fix: `${fix}   # or put the deleted project back: projects.ts deleted, then projects.ts restore <name>` }];
	return [];
}

/** The findings as printable lines (empty array = no drift). */
export const driftLines = (findings: readonly DriftFinding[]): string[] => findings.flatMap((finding) => [`- ${finding.text}`, `    fix: ${finding.fix}`]);

/** The plan's finished peers whose branch is merged but that are still open: their opener closes each (peers.ts close). */
export function peerFindings(base: string, stateDir: string, planId: string, now: number = Date.now(), checkout?: string): DriftFinding[] {
	// The peers add-on off: no finding tells a session to run peers.ts close (the records stay in the registry, and plan delete still counts them).
	if (!isAddonOnIn(base, 'peers')) return [];
	const peers = allPeers(readRegistry(stateDir)).filter((peer) => peer.plan === planId);
	if (!peers.length) return [];
	let root: string;
	try {
		root = checkout ?? projectRoot();
	} catch {
		return [];
	}
	return closablePeers(openPeers(peers, unfinishedTasksOnDisk(base), root, now)).map(({ peer, base: branch }) => ({ kind: 'peer-finished', task: '', text: `the ${describeOpenPeer(peer)} is finished and its branch is merged into ${branch}, but it is still open (its Orca worker and worktree): ${peer.owner.kind} ${peer.owner.id}'s main session closes it now, without asking the user`, fix: closeCommand(peer) }));
}

/**
 * Drift of a plan, read from disk: plan.json, the sub plans under it, and the subagents of the session that handles it (mainSessionFor: the plan
 * session of its root plan while alive, else its project's main session). When that session handles more than this plan (a sub plan, or a plan
 * worked by its project's main session) only the explicit `--agent` link counts, because task ids repeat from one plan to the next.
 */
export function loadDrift({ planId, planDir, stateDir = runtimeDir(), base = path.dirname(path.dirname(planDir)), now = Date.now(), staleMinutes = Number(process.env.AGENT_PLANNER_STALE_MINUTES) || STALE_RUNNING_MINUTES, agentsCache = new Map() }: { planId: string; planDir: string; stateDir?: string; base?: string; now?: number; staleMinutes?: number; agentsCache?: AgentsCache }): DriftFinding[] {
	let tasks: DriftTask[];
	try {
		// plan.json is written by plan.ts, which checks every task it stores.
		tasks = (JSON.parse(readFileSync(path.join(planDir, 'plan.json'), 'utf8')) as { tasks?: DriftTask[] }).tasks ?? [];
	} catch {
		return [];
	}
	const handler = resolveMainSession(base, stateDir, planId);
	const sessionId = handler?.entry.sessionId;
	const transcript = sessionId ? transcriptPath(sessionId) : null;
	let agents: Subagent[] = [];
	if (transcript) {
		agents = agentsCache.get(transcript) ?? agentsOfSession(transcript);
		agentsCache.set(transcript, agents);
	}
	const sharedHandler = !handler || handler.owner.kind === 'project' || handler.owner.id !== planId;
	const peers: Record<string, number> = {};
	for (const task of tasks) {
		if (task.agent_kind !== 'peer' || typeof task.agent !== 'string' || !SESSION_ID_RE.test(task.agent)) continue;
		const file = transcriptPath(task.agent);
		if (file) peers[task.agent] = lastRealActivity(file, statSync(file).mtimeMs);
	}
	const projectFindings = findProjectDrift({ planId, meta: readPlanMeta(planDir), projectExists: (id) => projectExists(base, id), projectsCmd: cliCommand('projects') });
	const waiting = findUnbackedWaiting({ tasks: tasks as WaitingTask[], cards: liveCardsOf(planDir), scope: planId, cmd: cliCommand('plan', planId), pendingCmd: cliCommand('pending', planId) });
	return [...projectFindings, ...peerFindings(base, stateDir, planId, now), ...findDrift({ tasks, agents, peers, subplans: subplansOf(base, planId), strictAgents: sharedHandler, now, cmd: cliCommand('plan', planId), plansCmd: cliCommand('plans'), staleMinutes }), ...waiting];
}

/** The waiting tasks of a project's own board (projects/<id>/plan.json): it has no subagents or sub plans, so only the cards decide. */
export function loadProjectOwnDrift({ projectId, base }: { projectId: string; base: string }): DriftFinding[] {
	const dir = projectDir(base, projectId);
	let tasks: WaitingTask[];
	try {
		tasks = (JSON.parse(readFileSync(path.join(dir, 'plan.json'), 'utf8')) as { tasks?: WaitingTask[] | null }).tasks ?? [];
	} catch {
		return [];
	}
	const scope = projectScope(projectId);
	return findUnbackedWaiting({ tasks, cards: liveCardsOf(dir), scope, cmd: cliCommand('plan', scope), pendingCmd: cliCommand('pending', scope) });
}

/** Drift of a project: its own tasks, then every plan in it (and their sub plans), each plan's findings marked with the plan's id. */
export function loadProjectDrift({ projectId, base, stateDir = runtimeDir(), now = Date.now() }: { projectId: string; base: string; stateDir?: string; now?: number }): DriftFinding[] {
	const own = loadProjectOwnDrift({ projectId, base }).map((finding) => ({ ...finding, text: `project ${projectId}: ${finding.text}` }));
	const plans = plansOfProject(base, projectId).flatMap((root) => plansOwnedBy(base, root));
	const agentsCache: AgentsCache = new Map();
	return [...own, ...plans.flatMap((plan) => loadDrift({ planId: plan, planDir: planPaths(base, plan).root, stateDir, base, now, agentsCache }).map((finding) => ({ ...finding, text: `plan ${plan}: ${finding.text}` })))];
}
