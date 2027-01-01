// One task's autopilot trail (specs/core/data-and-inbox.md, "Autopilot: one task's trail"): everything that touched the task, oldest first, read on
// request from what already exists. The review cards about the task and their archive, the takes of the project's switch file, the trace events
// whose target is the task (or one of its cards, or a peer that worked it), the peer records, the plan's CLI history, and git limited to commits
// that name the task id plus the merge that brought each one into main (a revert names the merge's sha, so it is found from the merge).
// git runs fixed commands with no shell; the task id reaches `--grep` only after the route checked it against the plan id pattern and the board.
// A merge with no record card (merge.ts reverted it by itself when the record was refused) still shows, from git alone.

import { execFile } from 'node:child_process';
import path from 'node:path';
import { COMMIT_SHA_RE } from '@agent-planner/core/domain/commit-refs.ts';
import { TRACE_FILE } from '@agent-planner/core/domain/trace.ts';
import { logFiles } from '@agent-planner/core/storage/log-roll.ts';
import { readFileCapped } from '@agent-planner/core/storage/fs-safe.ts';
import { objectFields } from '@agent-planner/core/storage/json-fields.ts';
import type { AutopilotTake } from '@agent-planner/core/storage/autopilot-switch.ts';
import type { ScannedItem } from '@agent-planner/core/types/review-items.ts';
import type { PeerEntry } from '@agent-planner/core/types/sessions.ts';
import type { TaskTrail, TrailEntry, TrailKind } from '@agent-planner/core/types/payloads.ts';
import { parseAutopilotReason } from '@agent-planner/core/domain/autopilot-wait.ts';
import { escapeRegExp } from '@agent-planner/core/domain/regexp.ts';

const GIT_TIMEOUT_MS = 8000;
const GIT_MAX_BUFFER = 1024 * 1024;
/** The newest part of trace.jsonl and history.jsonl read (a cut first line fails to parse and is skipped). */
const LOG_TAIL_BYTES = 8 * 1024 * 1024;
const TASK_COMMITS_MAX = 100;
const MERGES_MAX = 10;
const MAINLINE_MAX = 5000;
const REVERTS_PER_COMMIT_MAX = 5;
const TEXT_MAX = 300;
/** git's own revert message: `This reverts commit <sha>.` (with `, reversing` after it for a merge). */
const REVERTS_RE = /This reverts commit ([0-9a-f]{40})/;

export type { TaskTrail, TrailEntry, TrailKind };

export interface TaskTrailInput {
	/** The runtime's id: a plan id, or `project:<id>` for a task on a project. */
	planId: string;
	/** The project id the plan or project belongs to ('' for none): a take's `plan` names it for a project task. */
	projectId: string;
	/** A task id the route checked (pattern and board). */
	task: string;
	/** The task's row now: who is on it. */
	agent?: string;
	agentKind?: string;
	/** Every review card of the runtime, pending, pickup and archived (pendingStore.scan()). */
	items: readonly ScannedItem[];
	/** The takes of the project's switch file. */
	takes: readonly AutopilotTake[];
	/** The registry's peers. */
	peers: readonly PeerEntry[];
	/** The folder holding trace.jsonl. */
	traceRoot: string;
	historyFile: string;
	/** The checkout of main whose git is read; '' reads no git. */
	repoDir: string;
}

const clip = (text: string): string => (text.length > TEXT_MAX ? `${text.slice(0, TEXT_MAX - 1)}…` : text);
const validTime = (value: unknown): value is string => typeof value === 'string' && Number.isFinite(Date.parse(value));
/** The task id as a whole word: `p-trail` is not found inside `p-trail-design`. */
const wordRe = (task: string): RegExp => new RegExp(`(?<![A-Za-z0-9_.-])${escapeRegExp(task)}(?![A-Za-z0-9_-]|\\.[A-Za-z0-9])`);

/** Is a card about the task: its `task` names it bare or as `<plan>:<task>`. */
export const cardOfTask = (item: Pick<ScannedItem, 'task'>, planId: string, task: string): boolean => item.task === task || item.task === `${planId}:${task}`;

/** The `- name: value` lines of a card body's `## Checks` section. */
export function checksOf(body: string): string[] {
	const section = /^## Checks[ \t]*\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(body)?.[1] ?? '';
	return section
		.split('\n')
		.map((line) => /^\s*[-*]\s+(.+?)\s*$/.exec(line)?.[1] ?? '')
		.filter(Boolean)
		.map(clip);
}

function jsonLines(file: string, problems: string[], what: string): Record<string, unknown>[] {
	// Every month of the log, oldest first (the current file is only this month's: storage/log-roll.ts).
	const records: Record<string, unknown>[] = [];
	for (const part of logFiles(file)) {
		const read = readFileCapped(part, LOG_TAIL_BYTES, { part: 'tail' });
		if (read.status === 'missing') continue;
		if (read.status !== 'read') {
			problems.push(`the ${what} could not be read`);
			continue;
		}
		for (const line of read.text.split('\n')) {
			if (!line.trim()) continue;
			try {
				const record = objectFields(JSON.parse(line));
				if (record) records.push(record);
			} catch {
				// a damaged line, or the cut first line of a capped read
			}
		}
	}
	return records;
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '');

// --- git -----------------------------------------------------------------------------------------------------------------

type Git = (args: readonly string[]) => Promise<string | null>;

function gitIn(cwd: string): Git {
	return (args) =>
		new Promise((resolve) => {
			execFile('git', ['-c', 'core.fsmonitor=false', ...args], { cwd, timeout: GIT_TIMEOUT_MS, maxBuffer: GIT_MAX_BUFFER, encoding: 'utf8', env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } }, (err, stdout) => resolve(err ? null : stdout));
		});
}

interface Commit {
	sha: string;
	parents: string[];
	subject: string;
	message: string;
	at: string;
}

const RECORD = '\x1e';
const FIELD = '\x1f';
const COMMIT_FORMAT = `--format=${RECORD}%H${FIELD}%P${FIELD}%cI${FIELD}%s${FIELD}%B`;

function parseCommits(stdout: string): Commit[] {
	return stdout.split(RECORD).flatMap((record) => {
		const [sha = '', parents = '', at = '', subject = '', message = ''] = record.split(FIELD);
		const id = sha.trim();
		return COMMIT_SHA_RE.test(id) && id.length === 40 ? [{ sha: id, parents: parents.trim().split(/\s+/).filter(Boolean), at, subject, message }] : [];
	});
}

async function readGit(task: string, repoDir: string, problems: string[]): Promise<{ commits: Commit[]; merges: Commit[]; reverts: Commit[] }> {
	const git = gitIn(repoDir);
	const named = await git(['log', '--branches', '--fixed-strings', `--grep=${task}`, `-n${TASK_COMMITS_MAX}`, COMMIT_FORMAT, '--']);
	if (named === null) {
		problems.push('git could not be read');
		return { commits: [], merges: [], reverts: [] };
	}
	const word = wordRe(task);
	const taskCommits = parseCommits(named).filter((commit) => word.test(commit.message));
	const mainline = new Set((await git(['rev-list', '--first-parent', `-n${MAINLINE_MAX}`, 'HEAD', '--']))?.split('\n').filter(Boolean) ?? []);

	const merges = new Map<string, Commit>();
	const covered = new Set<string>();
	const commits: Commit[] = [];
	// Oldest first, so the merge that brought a commit is found once and covers the commits after it.
	for (const commit of [...taskCommits].reverse()) {
		if (commit.parents.length > 1) {
			if (mainline.has(commit.sha)) merges.set(commit.sha, commit);
			else commits.push(commit);
			continue;
		}
		commits.push(commit);
		if (mainline.has(commit.sha) || covered.has(commit.sha) || merges.size >= MERGES_MAX) continue;
		const ancestry = await git(['rev-list', '--first-parent', '--merges', '--ancestry-path', '--reverse', `${commit.sha}..HEAD`, '--']);
		const mergeSha = ancestry?.split('\n')[0]?.trim() ?? '';
		if (!COMMIT_SHA_RE.test(mergeSha) || merges.has(mergeSha)) continue;
		const merge = parseCommits((await git(['log', '-1', COMMIT_FORMAT, mergeSha, '--'])) ?? '')[0];
		if (!merge) continue;
		merges.set(merge.sha, merge);
		for (const sha of (await git(['rev-list', `${mergeSha}^1..${mergeSha}`, '--']))?.split('\n') ?? []) if (sha) covered.add(sha.trim());
	}

	// A revert names the sha it reverts; a re-apply (a revert of that revert) names the revert.
	const reverts = new Map<string, Commit>();
	const revertsOf = async (sha: string): Promise<Commit[]> =>
		parseCommits((await git(['log', 'HEAD', '--fixed-strings', `--grep=This reverts commit ${sha}`, `-n${REVERTS_PER_COMMIT_MAX}`, COMMIT_FORMAT, '--'])) ?? '').filter((revert) => REVERTS_RE.exec(revert.message)?.[1] === sha);
	for (const merge of merges.values()) {
		for (const revert of await revertsOf(merge.sha)) {
			reverts.set(revert.sha, revert);
			for (const again of await revertsOf(revert.sha)) reverts.set(again.sha, again);
		}
	}
	const known = new Set([...merges.keys(), ...reverts.keys()]);
	return { commits: commits.filter((commit) => !known.has(commit.sha)), merges: [...merges.values()], reverts: [...reverts.values()] };
}

// --- the trail -----------------------------------------------------------------------------------------------------------

/** Reads the trail. Pure but for its reads (the two logs, git); every argument comes from the server, never from the request but the task. */
export async function readTaskTrail(input: TaskTrailInput): Promise<TaskTrail> {
	const { planId, task } = input;
	const problems: string[] = [];
	const entries: TrailEntry[] = [];
	const word = wordRe(task);

	// The cards about the task, and what autopilot did with each.
	const cards = input.items.filter((item) => cardOfTask(item, planId, task));
	const cardIds = new Set(cards.map((card) => card.id));
	const takePlan = planId.startsWith('project:') ? input.projectId : planId;
	const takes = input.takes.filter((take) => take.task === task && (take.plan === takePlan || take.plan === planId));
	const takeOf = new Map(takes.map((take) => [take.item, take]));
	const records = new Map<string, ScannedItem>();
	for (const card of cards) {
		entries.push({ at: card.created, kind: 'card', title: clip(card.title), detail: card.kind, item: card.id });
		const take = takeOf.get(card.id);
		// A merge record: by its archive reason, or by its take (kind merge), which names the merge commit even after a Reopen.
		const said = parseAutopilotReason(card.reason);
		const merged = (said?.kind === 'merged' && said.sha.length === 40 ? said.sha : undefined) ?? (take?.kind === 'merge' ? take.commit : undefined);
		if (merged) {
			records.set(merged, card);
			continue;
		}
		if (card.outcome !== 'autopilot' && !take) continue;
		const at = card.archivedAt ?? card.movedAt ?? take?.at ?? card.created;
		const option = said?.kind === 'taken' ? said.option : undefined;
		if (option !== undefined || take) {
			entries.push({ at, kind: 'take', title: clip(card.title), item: card.id, option: clip(option ?? take?.option ?? ''), ...(take ? { takeKind: take.kind } : {}), ...(take?.reopened ? { reopened: true } : {}) });
		} else {
			entries.push({ at, kind: 'record', title: clip(card.title), detail: clip(card.reason), item: card.id, checks: checksOf(card.body) });
		}
	}
	// A take whose card is gone from the inbox still shows.
	for (const take of takes) {
		if (cardIds.has(take.item) || take.kind === 'merge') continue;
		entries.push({ at: take.at, kind: 'take', title: take.item, item: take.item, option: clip(take.option), takeKind: take.kind, ...(take.reopened ? { reopened: true } : {}) });
	}

	// The peers that worked the task: the registry's (with their sessions), and any the trace names that the registry let go.
	const peersOfTask = input.peers.filter((peer) => peer.tasks.includes(task) && (peer.taskPlan === planId || peer.taskPlan === takePlan));
	const peerKeys = new Set(peersOfTask.map((peer) => peer.key));
	for (const peer of peersOfTask) entries.push({ at: peer.openedAt, kind: 'peer', title: `opened (${peer.role})`, peer: peer.key.slice(0, 8), sessions: [...peer.sessionIds] });

	// The trace: the task's own events, its cards' events and its peers' events. A status change is also in the history: it is joined there.
	const restarts: { at: string; sha: string; forced: boolean }[] = [];
	const statusNotes: { at: number; detail: string; used?: boolean }[] = [];
	for (const event of jsonLines(path.join(input.traceRoot, TRACE_FILE), problems, 'trace')) {
		const at = event.at;
		const action = text(event.action);
		const target = text(event.target);
		const detail = text(event.detail);
		if (!validTime(at)) continue;
		if (target === `task:${task}` && action === 'merge.restart') {
			const [sha = '', how = ''] = detail.split(' ');
			if (COMMIT_SHA_RE.test(sha)) restarts.push({ at, sha, forced: how === 'forced' });
			continue;
		}
		if (target === `state:tasks:${task}` && action === 'plan.set') {
			statusNotes.push({ at: Date.parse(at), detail });
			continue;
		}
		if (target === `state:tasks:${task}` || target === `task:${task}`) {
			entries.push({ at, kind: 'step', title: action, detail: clip(detail) });
			continue;
		}
		const card = /^pending:(.+)$/.exec(target)?.[1];
		if (card !== undefined && cardIds.has(card)) {
			// item.add repeats the card's own row and item.autopilot its take or record; the rest (Complete, Reopen, done) are steps.
			if (action === 'item.add' || action === 'item.autopilot') continue;
			const reopened = detail.includes('(reopened from autopilot)');
			entries.push({ at, kind: reopened ? 'reopen' : 'step', title: action, detail: clip(detail), item: card });
			continue;
		}
		const peerKey = /^peer:([0-9a-f]{32})$/.exec(target)?.[1];
		if (peerKey !== undefined && (peerKeys.has(peerKey) || word.test(detail))) {
			if (action === 'peer.open' && peerKeys.has(peerKey)) continue;
			entries.push({ at, kind: 'peer', title: action, detail: clip(detail), peer: peerKey.slice(0, 8) });
		}
	}

	// The CLI history: each status move (with the reason plan.ts set gave it) and each change of who is on the task.
	const history = jsonLines(input.historyFile, problems, 'history').filter((record) => record.id === task && validTime(record.at));
	const agentChanges = history.filter((record) => Array.isArray(record.fields) && record.fields.includes('agent'));
	const lastAgentChange = agentChanges[agentChanges.length - 1];
	for (const record of history) {
		const at = text(record.at);
		const from = text(record.from);
		const to = text(record.to);
		if (from !== to) {
			// plan.set traces "<from> -> <to>: <why>" at the same moment: its reason joins this move, once.
			const move = `${from} -> ${to}`;
			const note = statusNotes.find((entry) => !entry.used && entry.detail.startsWith(move) && Math.abs(entry.at - Date.parse(at)) < 2000);
			if (note) note.used = true;
			const why = note ? note.detail.slice(move.length).replace(/^:\s*/, '') : '';
			entries.push({ at, kind: 'status', title: `${from || 'new'} → ${to}`, detail: clip(text(record.evidence) || why) });
		}
		if (record === lastAgentChange && input.agent && input.agentKind !== 'peer') {
			entries.push({ at, kind: 'agent', title: input.agentKind === 'main' ? 'the main session' : 'subagent', agent: clip(input.agent), agentKind: input.agentKind || 'subagent' });
		}
	}
	for (const note of statusNotes) {
		if (!note.used) entries.push({ at: new Date(note.at).toISOString(), kind: 'status', title: 'status', detail: clip(note.detail) });
	}

	// git: the commits that name the task, the merges that brought them in (with their record and restarts) and the reverts.
	if (input.repoDir) {
		const found = await readGit(task, input.repoDir, problems);
		for (const commit of found.commits) entries.push({ at: commit.at, kind: 'commit', title: clip(commit.subject), sha: commit.sha });
		const revertOf = new Map(found.reverts.map((revert) => [REVERTS_RE.exec(revert.message)?.[1] ?? '', revert]));
		for (const merge of found.merges) {
			const record = records.get(merge.sha) ?? cards.find((card) => card.kind === 'review' && card.title === merge.subject && checksOf(card.body).length > 0);
			const revertedBy = revertOf.get(merge.sha)?.sha;
			entries.push({
				at: merge.at,
				kind: 'merge',
				title: clip(merge.subject),
				sha: merge.sha,
				...(record ? { item: record.id, checks: checksOf(record.body) } : { noRecord: true }),
				...(record && takeOf.get(record.id)?.reopened ? { reopened: true } : {}),
				...(revertedBy ? { revertedBy } : {}),
			});
		}
		for (const revert of found.reverts) entries.push({ at: revert.at, kind: 'revert', title: clip(revert.subject), sha: revert.sha, reverts: REVERTS_RE.exec(revert.message)?.[1] ?? '' });
	}
	for (const restart of restarts) entries.push({ at: restart.at, kind: 'restart', title: restart.forced ? 'restarted with --force' : 'restarted', sha: restart.sha, forced: restart.forced });

	entries.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
	return { task, entries, problems };
}
