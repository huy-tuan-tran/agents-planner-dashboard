// `peers.ts delegate`, `confirm` and `report`, and what `status` and `close` do for a delegated session (specs/addons/peers.md, "Delegated
// sessions"): a task peer that takes over the main session's work in an existing worktree. main.ts loads it and passes what they share.

import { spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, realpathSync, rmSync } from 'node:fs';
import path from 'node:path';
import { delegateRefusal } from '@agent-planner/core/domain/delegate-guard.ts';
import { cliCommand, cliPath } from '@agent-planner/core/domain/commands.ts';
import { ownerName } from '@agent-planner/core/domain/peer-close.ts';
import { LAUNCH_WINDOW_MS, effectivePeerState, peerTaskTitle, peerTasksLabel } from '@agent-planner/core/domain/peer-state.ts';
import { claudeBinary } from '@agent-planner/core/integrations/claude-env.ts';
import { orcaVersion, readWorkerStart, runOrchestration } from '@agent-planner/core/integrations/orca-orchestration.ts';
import { markPeerTasksRunning } from '@agent-planner/core/integrations/peer-link.ts';
import { readFileCapped, sleepAsync, writeFileAtomic } from '@agent-planner/core/storage/fs-safe.ts';
import { projectOfScope, projectScope } from '@agent-planner/core/storage/locations.ts';
import { projectOf } from '@agent-planner/core/storage/membership.ts';
import { PEER_KEY_RE } from '@agent-planner/core/storage/peer-ids.ts';
import { sessionHolders } from '@agent-planner/core/storage/session-holders.ts';
import { SESSION_ID_RE, allPeers, ownerEntry, peerByKey, peerOfSession, readRegistry, resolveMainSession, updateRegistry, withPeer, withoutClosedPeer, withoutPeer } from '@agent-planner/core/storage/sessions.ts';
import { rootPlanOf } from '@agent-planner/core/storage/subplans.ts';
import type { ManifestTask, PlanManifest } from '@agent-planner/core/types/plans.ts';
import type { MainSessionEntry, MainSessionOwner, PeerDelegate, PeerEntry, SessionRegistry } from '@agent-planner/core/types/sessions.ts';
import { flagValue } from '@agent-planner/core/domain/cli-args.ts';
import type { Caller } from '@agent-planner/core/types/trace.ts';
import type { CallerIds } from '../../cli-caller.ts';
import { requireCaller } from '../../cli-caller.ts';
import { realFolder } from '../../dashboard-repo.ts';
import { dashboardRepos } from '../../worktree-run.ts';
import { closePane, endByName, endStarted, paneName, paneRecorded, paneState, paneUnsets, startPane, tmuxAvailable } from './delegate-host.ts';
import { buildDelegateBrief, chooseHost, claudeCommand, firstPrompt, pathProblem, permissionModeOf, resolveMode, type Host } from './delegate-plan.ts';
import { capRefusal, taskRefusals } from './open.ts';

/** What main.ts's commands share. */
export interface PeersCli {
	base: string;
	hookDir: string;
	args: string[];
	caller: Caller;
	refuse: (message: string) => never;
	usage: () => never;
	ownIds: (what: string) => CallerIds;
	openRequest: () => { role: 'plan-session' } | { role: 'task-peer'; taskPlan: string; tasks: string[] };
	countingPeers: (registry: SessionRegistry, now: number) => PeerEntry[];
	liveSession: (sessionId: string) => boolean;
	readManifest: (plan: string) => PlanManifest | null;
	specOf: (plan: string, task: ManifestTask | undefined) => string | null;
	improvementProblems: (project: string, tasks: readonly ManifestTask[]) => string[];
	requireRegisteredTerminal: (entry: MainSessionEntry, owner: MainSessionOwner, verb?: string) => void;
	ownerRun: (owner: MainSessionOwner, release: () => void, onFailure?: string) => Promise<string>;
	tracePeer: (ids: CallerIds, peer: PeerEntry, action: string, detail: string) => void;
}

const MAX_BRIEF_BYTES = 64 * 1024;
/** A transcript's newest lines hold the mode in force; reading a long one whole is not needed. */
const TRANSCRIPT_TAIL_BYTES = 4 * 1024 * 1024;
/** Waits that keep `delegate` under the main session's 2-minute Bash limit; DASHBOARD_DELEGATE_WAIT_MS shortens each (tests). */
const INPUT_WAIT_MS = 30000;
const CONFIRM_WAIT_MS = 60000;
const ORCA_CONFIRM_WAIT_MS = 10000;
const START_TIMEOUT_MS = 60000;
const POLL_MS = 500;
const SETTLE_MS = 3000;

const waitMs = (usual: number): number => Number(process.env.DASHBOARD_DELEGATE_WAIT_MS) || usual;
const short = (id: string) => id.slice(0, 8);
const delegateDir = (base: string, key: string) => path.join(base, '.runtime', 'delegates', key);
const reportPath = (base: string, key: string) => path.join(delegateDir(base, key), 'report.md');
const taskNames = (peer: PeerEntry) => `${peerTasksLabel(peer.taskPlan)}, task${peer.tasks.length > 1 ? 's' : ''} ${peer.tasks.join(', ')}`;
/** `close` as it will be accepted now: before a report it ends running work, so it needs --stop. */
const closeHint = (peer: PeerEntry) => `${cliCommand('peers')} close ${peer.key}${peer.delegate?.reportedAt ? '' : ' --stop'} --trace new`;
/** How SendMessage reaches it; an Orca worker is reached through orchestration. */
const messageLine = (peer: PeerEntry) => (peer.delegate?.host === 'orca' ? [] : [`message it: SendMessage to "${peer.delegate?.name}"`]);
const openHint = (peer: PeerEntry) => (peer.delegate?.host === 'background' ? `Open it with: tmux attach -t ${peer.delegate.tmuxSession}   (detach with Ctrl-b d)` : `It is in ${paneName(peer)}, beside this one.`);

// --- delegate -------------------------------------------------------------------------------------------------------------

/** The owner whose main session delegates: the caller itself, which may run in any terminal or as a chat session. */
function delegatingOwner(cli: PeersCli, registry: SessionRegistry, taskPlan: string, session: string): { owner: MainSessionOwner; entry: MainSessionEntry } {
	const delegated = delegateRefusal('delegates further', { runtime: cli.hookDir });
	if (delegated) cli.refuse(delegated);
	if (peerOfSession(registry, session)?.role === 'task-peer') cli.refuse('this session is a peer: only a main session delegates');
	const project = projectOfScope(taskPlan);
	if (project) {
		const entry = registry.projects[project];
		if (entry?.sessionId !== session) cli.refuse(`only project ${project}'s main session delegates its own tasks (${entry ? `that is ${short(entry.sessionId)}...` : 'none is registered: run remind.ts --register-main'}; this session is ${short(session)}...)`);
		return { owner: { kind: 'project', id: project }, entry };
	}
	const handler = resolveMainSession(cli.base, cli.hookDir, taskPlan, {}, registry);
	if (handler?.entry.sessionId !== session) cli.refuse(`only the main session that handles plan ${taskPlan} delegates its tasks (${handler ? `that is ${short(handler.entry.sessionId)}...` : 'none is registered: run remind.ts --register-main'}; this session is ${short(session)}...)`);
	return { owner: handler.owner, entry: handler.entry };
}

const git = (cwd: string, args: string[]) => spawnSync('git', args, { cwd, encoding: 'utf8', timeout: 20000 });

/** The worktree to work in, as its real path, with its branch: a linked worktree of a repo of this dashboard, with nothing left to commit. */
function checkedWorktree(cli: PeersCli, given: string): { folder: string; branch: string } {
	let folder: string;
	try {
		folder = realpathSync(path.resolve(given));
	} catch {
		cli.refuse(`${JSON.stringify(given)} is not a worktree: no such folder`);
	}
	// Both paths end up in the arguments of tmux, herdr or Orca: the worktree's, and the data folder's (the brief lives in it).
	const unsafe = pathProblem(folder) ?? pathProblem(cli.base);
	if (unsafe) cli.refuse(unsafe);
	const listed = git(folder, ['worktree', 'list', '--porcelain']);
	const folders = listed.status === 0 ? listed.stdout.split('\n').flatMap((line) => (line.startsWith('worktree ') ? [realFolder(line.slice('worktree '.length))] : [])) : [];
	const [main] = folders;
	if (!main || !folders.includes(folder)) cli.refuse(`${folder} is not a worktree git lists (git worktree list): give the worktree's own folder`);
	if (folder === main) cli.refuse(`${folder} is the main checkout: commit the work on a branch in its own worktree (worktree.ts create), so this session stays free`);
	if (!dashboardRepos(cli.base).map(realFolder).includes(main)) cli.refuse(`${main} is not a repo of this dashboard (projects.ts show lists a project's repos)`);
	const branch = git(folder, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
	if (branch.status !== 0) cli.refuse(`${folder} has a detached HEAD: check out the branch of the work first`);
	const status = git(folder, ['status', '--porcelain']);
	const uncommitted = status.stdout.split('\n').filter((line) => line && !line.slice(3).startsWith('.temp/'));
	if (status.status !== 0 || uncommitted.length) cli.refuse(`${folder} has uncommitted changes: commit the half-done work on ${branch.stdout.trim()} first (${uncommitted.slice(0, 5).map((line) => line.slice(3)).join(', ')})`);
	return { folder, branch: branch.stdout.trim() };
}

function briefText(cli: PeersCli, file: string): string {
	const read = readFileCapped(path.resolve(file), MAX_BRIEF_BYTES);
	if (read.status === 'read' && read.text.trim()) return read.text;
	cli.refuse(`--brief-file ${file}: ${read.status === 'too-large' ? `over ${MAX_BRIEF_BYTES / 1024} KB: point at specs, docs and commits instead of copying them` : read.status === 'read' ? 'it is empty' : read.status === 'missing' ? 'no such file' : read.reason}`);
}

/** From the transcript recorded for the registered main session, never a folder this command's environment names. */
function ownMode(entry: MainSessionEntry): string | null {
	const file = entry.transcriptPath;
	if (!file || !path.isAbsolute(file) || path.basename(file) !== `${entry.sessionId}.jsonl`) return null;
	const read = readFileCapped(file, TRANSCRIPT_TAIL_BYTES, { part: 'tail' });
	return read.status === 'read' ? permissionModeOf(read.text) : null;
}

/** The earlier Orca delegate of these tasks whose worker never started (a dialog in its pane, a lost reply): the same command goes on with it. */
function unstarted(registry: SessionRegistry, owner: MainSessionOwner, taskPlan: string, tasks: readonly string[], folder: string): PeerEntry | null {
	return (
		Object.values(ownerEntry(registry, owner)?.peers ?? {}).find(
			(peer) => peer.delegate?.host === 'orca' && peer.terminal && peer.delegate.folder === folder && peer.taskPlan === taskPlan && peer.tasks.join() === tasks.join() && !peer.dispatchIds.length,
		) ?? null
	);
}

interface Reservation {
	owner: MainSessionOwner;
	taskPlan: string;
	tasks: string[];
	ids: CallerIds;
	delegate: PeerDelegate;
}

/** Under the registry lock: the same checks as `open` on the tasks and the cap, and one delegated session per worktree. */
function reserve(cli: PeersCli, { owner, taskPlan, tasks, ids, delegate: record }: Reservation): PeerEntry {
	const now = Date.now();
	let peer: PeerEntry | undefined;
	let refusal: string | undefined;
	updateRegistry(cli.hookDir, (registry) => {
		delegatingOwner(cli, registry, taskPlan, ids.session);
		const counting = cli.countingPeers(registry, now);
		const root = projectOfScope(taskPlan) ? taskPlan : rootPlanOf(cli.base, taskPlan);
		const there = allPeers(registry).find((other) => other.delegate?.folder === record.folder);
		if (there) {
			refusal = `delegated session ${short(there.key)} already works in ${record.folder}: ${closeHint(there)} ends it`;
			return null;
		}
		const manifest = cli.readManifest(taskPlan);
		const held = new Map(counting.filter((other) => other.role === 'task-peer' && other.taskPlan === taskPlan).flatMap((other) => other.tasks.map((task) => [task, other.key] as const)));
		const rows = (manifest?.tasks ?? []).filter((task) => tasks.includes(task.id));
		const project = projectOfScope(taskPlan);
		const problems = manifest ? [...taskRefusals(manifest, tasks, { peers: held, liveSession: cli.liveSession }), ...(project ? cli.improvementProblems(project, rows) : [])] : ['its plan.json cannot be read'];
		refusal = capRefusal(counting, root) ?? (problems.length ? `cannot delegate ${peerTasksLabel(taskPlan)}: ${problems.join('; ')}` : undefined);
		if (refusal) return null;
		const key = randomBytes(16).toString('hex');
		peer = {
			key,
			owner,
			role: 'task-peer',
			plan: root,
			taskPlan,
			tasks,
			dispatchIds: [],
			// It owns no child worktree, so nothing merges or removes one for it.
			worktree: 'current',
			mode: 'terminal',
			openedBy: ids.session,
			openedAt: new Date(now).toISOString(),
			trace: ids.trace,
			state: 'launching',
			// Given to claude as --session-id, so it is linked before it says anything, and only it can confirm and report.
			sessionIds: [randomUUID()],
			transcriptPaths: [],
			// Recorded before anything starts: a start cut off can still be looked for by these names.
			delegate: { ...record, name: `delegate-${short(key)}`, ...(record.host === 'background' ? { tmuxSession: `apd-delegate-${short(key)}` } : {}) },
		};
		return withPeer(registry, peer);
	});
	if (refusal) cli.refuse(refusal);
	if (!peer) cli.refuse('the session registry could not be updated');
	return peer;
}

/** Changes a delegated peer under the lock; -> the peer as stored, or null when it is gone. */
function change(cli: PeersCli, key: string, edit: (peer: PeerEntry) => PeerEntry): PeerEntry | null {
	let stored: PeerEntry | null = null;
	updateRegistry(cli.hookDir, (registry) => {
		const peer = peerByKey(registry, key);
		if (!peer) return null;
		stored = edit(peer);
		return withPeer(registry, stored);
	});
	return stored;
}

const release = (cli: PeersCli, key: string): void => {
	updateRegistry(cli.hookDir, (registry) => withoutPeer(registry, key));
	rmSync(delegateDir(cli.base, key), { recursive: true, force: true });
};

/** Writes the brief and starts claude in its pane; a failure leaves no record. */
function launch(cli: PeersCli, peer: PeerEntry, host: Host, text: string): PeerEntry {
	const record = peer.delegate as PeerDelegate;
	const folder = delegateDir(cli.base, peer.key);
	const briefPath = path.join(folder, 'brief.md');
	const manifest = cli.readManifest(peer.taskPlan);
	const tasks = peer.tasks.map((id) => ({ id, spec: cli.specOf(peer.taskPlan, manifest?.tasks?.find((task) => task.id === id)) }));
	let failed: string;
	let made: ReturnType<typeof startPane> | undefined;
	try {
		mkdirSync(folder, { recursive: true, mode: 0o700 });
		writeFileAtomic(briefPath, buildDelegateBrief({ key: peer.key, owner: peer.owner, taskPlan: peer.taskPlan, tasks, folder: record.folder, branch: record.branch, trace: peer.trace, orca: host.kind === 'orca', text }));
		const argv = claudeCommand({ claude: claudeBinary(process.env), key: peer.key, dataDir: cli.base, unsets: paneUnsets(host), mode: record.permissionMode, sessionId: peer.sessionIds[0] ?? '', name: record.name, briefDir: folder, prompt: host.kind === 'orca' ? null : firstPrompt(peer.key, briefPath) });
		made = startPane(host, { folder: record.folder, argv, tmuxSession: `apd-delegate-${short(peer.key)}` });
		if (made.ok) {
			const { terminal, ...pane } = made.started;
			const stored = change(cli, peer.key, (current) => ({ ...current, ...(terminal ? { terminal } : {}), delegate: { ...record, ...pane }, state: host.kind === 'orca' ? 'launching' : 'opened' }));
			if (stored) return stored;
		}
		failed = made.ok ? 'its record was dropped meanwhile' : made.error;
	} catch (err) {
		failed = err instanceof Error ? err.message : String(err);
	}
	if (made?.ok) endStarted(host, made.started);
	release(cli, peer.key);
	cli.refuse(`nothing was started: ${failed}`);
}

/** Orca's worker-start types the brief into the pane, so it runs only once claude shows its empty input box. */
async function startOrcaWorker(cli: PeersCli, peer: PeerEntry, ids: CallerIds): Promise<PeerEntry> {
	const deadline = Date.now() + waitMs(INPUT_WAIT_MS);
	let state = await paneState(peer);
	while (state !== 'idle' && state !== 'dialog' && state !== 'gone' && Date.now() < deadline) {
		await sleepAsync(POLL_MS);
		state = await paneState(peer);
	}
	const again = 'then run this same delegate command again';
	if (state === 'gone') {
		release(cli, peer.key);
		cli.refuse(`the new pane closed before claude was ready: nothing was started, run the delegate command again`);
	}
	if (state !== 'idle') cli.refuse(`${state === 'dialog' ? 'the new pane shows a question or a permission prompt: the user answers it there' : 'the new pane does not show claude\'s input box yet'} (${paneName(peer)}), ${again}. Nothing was typed into it. ${closeHint(peer)} ends it instead.`);
	const run = await cli.ownerRun(peer.owner, () => {}, `The new pane (${paneName(peer)}) is open, nothing was typed into it, and the record is kept: run this same delegate command again once Orca answers, or ${closeHint(peer)} ends it.`);
	const manifestBrief = readFileCapped(path.join(delegateDir(cli.base, peer.key), 'brief.md'), 4 * MAX_BRIEF_BYTES);
	if (manifestBrief.status !== 'read') cli.refuse(`the brief of ${short(peer.key)} cannot be read: close it and delegate again`);
	const outcome = readWorkerStart(await runOrchestration({ command: 'worker-start', run, taskTitle: peerTaskTitle(peer), spec: manifestBrief.text, worktree: { kind: 'terminal', terminal: peer.terminal ?? '' }, timeoutMs: START_TIMEOUT_MS, ...(peer.requestId ? { retryRequest: peer.requestId } : {}) }, { caller: 'coordinator' }));
	if (outcome.outcome === 'started') {
		const stored = change(cli, peer.key, ({ requestId: _replayed, ...current }) => ({ ...current, state: 'opened', dispatchIds: [outcome.dispatchId], ...(outcome.taskId ? { orcaTask: outcome.taskId } : {}) }));
		return stored ?? cli.refuse('the delegated session was forgotten while Orca started it');
	}
	const requestId = outcome.outcome === 'unknown' ? outcome.requestId : undefined;
	change(cli, peer.key, (current) => ({ ...current, state: 'unknown', ...(requestId ? { requestId } : {}) }));
	cli.tracePeer(ids, peer, 'peer.delegate', `worker-start ${outcome.outcome}: ${outcome.error}`);
	cli.refuse(`Orca did not confirm the worker (${outcome.outcome}: ${outcome.error}). Look at ${paneName(peer)}: if claude there is already working on the brief, leave it; otherwise ${again} (or ${closeHint(peer)})`);
}

async function waitForConfirm(cli: PeersCli, key: string, limit: number): Promise<PeerEntry | null> {
	const deadline = Date.now() + waitMs(limit);
	for (;;) {
		const peer = peerByKey(readRegistry(cli.hookDir), key);
		if (!peer || peer.delegate?.confirmedAt || Date.now() >= deadline) return peer;
		await sleepAsync(POLL_MS);
	}
}

export async function delegate(cli: PeersCli): Promise<void> {
	const ids = cli.ownIds('delegate');
	const worktreeFlag = flagValue(cli.args, '--worktree');
	const briefFlag = flagValue(cli.args, '--brief-file');
	if (!worktreeFlag || !briefFlag) cli.usage();
	const request = cli.openRequest();
	if (request.role !== 'task-peer') cli.usage();
	const { taskPlan, tasks } = request;
	const registry = readRegistry(cli.hookDir);
	const { owner, entry } = delegatingOwner(cli, registry, taskPlan, ids.session);
	const host = chooseHost(process.env, entry.engine === 'chat' ? 'chat' : 'terminal');
	const { folder, branch } = checkedWorktree(cli, worktreeFlag);
	if (host.kind === 'orca') {
		cli.requireRegisteredTerminal(entry, owner, 'delegate');
		if (!(await orcaVersion())) cli.refuse('Orca is not reachable: `orca --version` failed');
	}
	if (host.kind === 'background' && !tmuxAvailable()) cli.refuse('there is no pane to split and tmux was not found: install it (brew install tmux), or keep the work in this session');

	let peer = host.kind === 'orca' ? unstarted(registry, owner, taskPlan, tasks, folder) : null;
	if (peer) console.log(`going on with delegated session ${short(peer.key)}: it keeps the brief and mode of the first run (--brief-file and --mode are not read again; ${closeHint(peer)} and delegate again to change them)`);
	if (!peer) {
		const text = briefText(cli, briefFlag);
		const mode = resolveMode(ownMode(entry), flagValue(cli.args, '--mode'));
		if ('refusal' in mode) cli.refuse(mode.refusal);
		const reserved = reserve(cli, { owner, taskPlan, tasks, ids, delegate: { host: host.kind, folder, branch, name: '', permissionMode: mode.mode } });
		peer = launch(cli, reserved, host, text);
	}
	if (peer.delegate?.host === 'orca') peer = await startOrcaWorker(cli, peer, ids);
	else {
		// A claude that cannot start ends within moments and takes its pane along; a herdr pane stays with its shell.
		await sleepAsync(waitMs(SETTLE_MS));
		if ((await paneState(peer)) === 'gone') {
			release(cli, peer.key);
			cli.refuse(`the delegated claude ended as soon as it started, so nothing was delegated: the tasks stay with this session. Check that \`${claudeBinary(process.env)}\` starts in ${folder}.`);
		}
	}

	const session = peer.sessionIds[0] ?? '';
	if (!markPeerTasksRunning(cli.base, peer, session)) console.error(`warning: plan.ts did not mark ${peer.tasks.join(', ')} running under the delegated session`);
	cli.tracePeer(ids, peer, 'peer.delegate', `delegated ${taskNames(peer)} to a session in ${paneName(peer)}, worktree ${folder} (${branch}), permission mode ${peer.delegate?.permissionMode}`);
	console.log(`delegated ${taskNames(peer)} (key ${peer.key}) to a new session in ${paneName(peer)}: worktree ${folder}, branch ${branch}, permission mode ${peer.delegate?.permissionMode}.\n${[openHint(peer), ...messageLine(peer)].join('\n')}`);

	const confirmed = await waitForConfirm(cli, peer.key, host.kind === 'orca' ? ORCA_CONFIRM_WAIT_MS : CONFIRM_WAIT_MS);
	if (confirmed?.delegate?.confirmedAt) console.log(`It confirmed at ${confirmed.delegate.confirmedAt}: the work is its own now.`);
	else console.log(`It has not confirmed yet (${STATE_TEXT[await paneState(peer)]}). Keep hold of the work until ${cliCommand('peers')} status --${owner.kind} ${owner.id} says it confirmed.`);
}

// --- confirm and report ---------------------------------------------------------------------------------------------------

/** The delegated peer the calling session runs; refused for any other session, whatever it says about itself. */
function ownDelegation(cli: PeersCli, what: string): { peer: PeerEntry; ids: CallerIds } {
	const key = cli.args.find((arg) => !arg.startsWith('--'));
	if (!key || !PEER_KEY_RE.test(key)) cli.usage();
	const ids = requireCaller(cli.caller);
	const own = process.env.CLAUDE_CODE_SESSION_ID ?? '';
	const peer = peerByKey(readRegistry(cli.hookDir), key);
	if (!peer?.delegate || !SESSION_ID_RE.test(own) || ids.session !== own || !peer.sessionIds.includes(own)) cli.refuse(`only the delegated session of ${short(key)} runs peers.ts ${what} (its session id comes from $CLAUDE_CODE_SESSION_ID)`);
	return { peer, ids };
}

/** How to reach the owner's main session now: names change, and a handoff puts another session in its place. */
function mainAddress(cli: PeersCli, peer: PeerEntry): string {
	if (peer.delegate?.host === 'orca') return "Reach the main session with Orca's `ask` and `worker_done` (from the preamble).";
	const session = ownerEntry(readRegistry(cli.hookDir), peer.owner)?.sessionId;
	if (!session) return `${ownerName(peer.owner)} has no main session registered now.`;
	const name = sessionHolders(session).flatMap((holder) => holder.name ?? [])[0]?.replace(/[\u0000-\u001f\u007f"]/g, ' ');
	return name ? `The main session is "${name}" (session ${session}) now: SendMessage to "${name}".` : `No running process of the main session (session ${session}) is listed: look for it with ListAgents.`;
}

export function delegateConfirm(cli: PeersCli): void {
	const { peer, ids } = ownDelegation(cli, 'confirm');
	const at = new Date().toISOString();
	change(cli, peer.key, (current) => ({ ...current, delegate: { ...(current.delegate as PeerDelegate), confirmedAt: current.delegate?.confirmedAt ?? at } }));
	cli.tracePeer(ids, peer, 'peer.confirm', `the delegated session confirmed it read the brief`);
	console.log(`confirmed: ${taskNames(peer)} is yours, in ${peer.delegate?.folder}.\n${mainAddress(cli, peer)}`);
}

/** Files the report in the dashboard's Docs, where the user reads it. */
function fileDoc(cli: PeersCli, peer: PeerEntry, ids: CallerIds): string | null {
	const name = `delegate-${short(peer.key)}-report.md`;
	const added = spawnSync(process.execPath, [cliPath('docs'), 'add', '--body-file', reportPath(cli.base, peer.key), '--title', `Delegated session report: ${peer.tasks.join(', ')}`, '--name', name, '--kind', 'report', '--force', ...ownerFlag(peer), '--session', ids.session, '--trace', ids.trace], { env: { ...process.env, DASHBOARD_DATA_DIR: cli.base }, encoding: 'utf8', timeout: 30000 });
	return added.status === 0 ? name : null;
}

export function delegateReport(cli: PeersCli): void {
	const { peer, ids } = ownDelegation(cli, 'report');
	const file = flagValue(cli.args, '--body-file');
	if (!file) cli.usage();
	const text = briefText(cli, file);
	mkdirSync(delegateDir(cli.base, peer.key), { recursive: true, mode: 0o700 });
	writeFileAtomic(reportPath(cli.base, peer.key), text);
	change(cli, peer.key, (current) => ({ ...current, delegate: { ...(current.delegate as PeerDelegate), reportedAt: new Date().toISOString() } }));
	const doc = fileDoc(cli, peer, ids);
	cli.tracePeer(ids, peer, 'peer.report', `the delegated session reported: ${reportPath(cli.base, peer.key)}`);
	console.log(`stored: ${reportPath(cli.base, peer.key)}${doc ? `, and in the dashboard's Docs as ${doc}` : ' (it could not be filed in Docs: say so in your message)'}; peers.ts status shows it.\n${mainAddress(cli, peer)}`);
}

// --- status and close -----------------------------------------------------------------------------------------------------

const STATE_TEXT = {
	gone: 'its pane is gone',
	dialog: 'stuck on a question or a permission prompt: answer it in that pane',
	working: 'working',
	idle: 'idle at its prompt',
	unknown: 'its screen is not readable: look at the pane',
} as const;

export async function delegateStatus(cli: PeersCli, peer: PeerEntry): Promise<string[]> {
	const record = peer.delegate as PeerDelegate;
	const stale = effectivePeerState(peer) === 'unknown' && Date.now() - Date.parse(peer.openedAt) > LAUNCH_WINDOW_MS;
	return [
		...messageLine(peer),
		`delegated session in ${paneName(peer)}${record.host === 'background' ? ` (tmux attach -t ${record.tmuxSession})` : ''}: worktree ${record.folder}, branch ${record.branch}, permission mode ${record.permissionMode}`,
		`now: ${STATE_TEXT[await paneState(peer)]}${stale ? '; Orca never confirmed its worker' : ''}`,
		record.confirmedAt ? `confirmed at ${record.confirmedAt}` : 'not confirmed yet: the main session still holds the work',
		record.reportedAt ? `report at ${reportPath(cli.base, peer.key)} (${record.reportedAt}): read and check it, then ${closeHint(peer)}` : 'no report yet',
	];
}

/** A start cut off before its pane was recorded: after the launch window, ends what its name finds. -> what to say, or the refusal to drop it yet. */
function endUnrecorded(peer: PeerEntry, stop: boolean): { line: string } | { refusal: string } {
	if (Date.now() - Date.parse(peer.openedAt) <= LAUNCH_WINDOW_MS) return { refusal: `delegated session ${short(peer.key)} is still being started (since ${peer.openedAt}): its record can be dropped ${LAUNCH_WINDOW_MS / 60000} minutes after that` };
	const atWork = peer.delegate?.confirmedAt || sessionHolders(peer.sessionIds[0] ?? '').length > 0;
	// Without a recorded pane --stop can end only a background session, found by its tmux name.
	const endIt = peer.delegate?.host === 'background' ? `end it with ${closeHint(peer)}` : `first close the terminal or pane running \`claude\` as ${peer.delegate?.name} by hand, then run ${closeHint(peer)}`;
	if (atWork && !peer.delegate?.reportedAt && !stop) return { refusal: `delegated session ${short(peer.key)} was started and may be at work, though its pane was not recorded: wait for its report, or ${endIt}` };
	endByName(peer);
	return { line: `no pane was recorded for it: look for a terminal or pane running \`claude\` as ${peer.delegate?.name} (session ${peer.sessionIds[0]}) and close it by hand` };
}

/** `forget` drops a record without ending anything: for a delegated session only once its pane is proven gone, or was never recorded. */
export async function delegateForgetRefusal(peer: PeerEntry): Promise<string | null> {
	if (!paneRecorded(peer)) {
		const ended = endUnrecorded(peer, false);
		if ('refusal' in ended) return ended.refusal;
		console.log(ended.line);
		return null;
	}
	return (await paneState(peer)) === 'gone' ? null : `delegated session ${short(peer.key)}: ${paneName(peer)} is not proven gone, and forget would leave it running unrecorded: end it with ${closeHint(peer)}`;
}

const ownerFlag = (peer: PeerEntry): [string, string] => {
	const project = projectOfScope(peer.taskPlan);
	return project ? ['--project', project] : ['--plan', peer.taskPlan];
};

/** Its tasks the board still shows running under it. */
function heldTasks(cli: PeersCli, peer: PeerEntry): string[] {
	const session = peer.sessionIds[0];
	return (cli.readManifest(peer.taskPlan)?.tasks ?? []).filter((task) => peer.tasks.includes(task.id) && task.status === 'running' && task.agent === session).map((task) => task.id);
}

/** Before a report the work is unfinished: the tasks still running under the closed session go back to the board as pending. */
function giveTasksBack(cli: PeersCli, peer: PeerEntry, ids: CallerIds): string[] {
	const held = heldTasks(cli, peer);
	if (!held.length) return [];
	const note = `delegated session closed before it reported: its work so far is on branch ${peer.delegate?.branch} (${peer.delegate?.folder})`;
	const set = spawnSync(process.execPath, [cliPath('plan'), ...ownerFlag(peer), 'set', ...held, 'pending', note, '--session', ids.session, '--trace', ids.trace], { env: { ...process.env, DASHBOARD_DATA_DIR: cli.base }, encoding: 'utf8', timeout: 30000 });
	return [set.status === 0 ? `${held.join(', ')} back to pending` : `${held.join(', ')} still shows running under it: set it pending with plan.ts (${String(set.stderr).trim().slice(0, 200)})`];
}

export async function closeDelegate(cli: PeersCli, peer: PeerEntry, ids: CallerIds): Promise<void> {
	const record = peer.delegate as PeerDelegate;
	const done: string[] = [];
	if (!paneRecorded(peer)) {
		const ended = endUnrecorded(peer, cli.args.includes('--stop'));
		if ('refusal' in ended) cli.refuse(ended.refusal);
		done.push(ended.line);
	} else {
		if (!record.reportedAt && !cli.args.includes('--stop') && (await paneState(peer)) !== 'gone') cli.refuse(`delegated session ${short(peer.key)} has not reported yet: closing it stops its work. Wait for the report, or add --stop to end it now (its commits and its worktree stay).`);
		const dispatch = peer.dispatchIds.at(-1);
		if (dispatch) {
			const released = await runOrchestration({ command: 'worker-release', dispatch }, { caller: 'coordinator' });
			done.push(released.exitCode === 0 ? `worker ${dispatch} released` : `worker ${dispatch} not released by Orca`);
		}
		const closed = await closePane(peer);
		if (!closed.ok) cli.refuse(`${closed.error}; the record is kept, run close again`);
		done.push(closed.line);
	}
	if (!record.reportedAt) done.push(...giveTasksBack(cli, peer, ids));
	const left = record.reportedAt ? heldTasks(cli, peer) : [];
	updateRegistry(cli.hookDir, (registry) => withoutClosedPeer(registry, peer));
	cli.tracePeer(ids, peer, 'peer.close', `delegated session in ${record.folder}: ${done.join('; ')}`);
	console.log(`closed delegated session ${short(peer.key)} (${taskNames(peer)}): ${done.join('; ')}. Its worktree ${record.folder} and branch ${record.branch} are kept${record.reportedAt ? `, and so is its report ${reportPath(cli.base, peer.key)}` : ''}.`);
	const planCommand = `${cliCommand('plan')} ${ownerFlag(peer).join(' ')}`;
	if (left.length) console.log(`${left.join(', ')} still shows running: finish it once its work is merged (${planCommand} finish ${left.join(' ')} '<evidence>' --trace new), or take it back if work is left (${planCommand} start ${left.join(' ')} --main --trace new).`);
}
