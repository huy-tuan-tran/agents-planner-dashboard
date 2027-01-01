// Writes the session summary (imp-32; specs/addons/autopilot.md, "The session summary"): one `summary` item in the user's inbox, built from the board,
// the autopilot takes, the decision log, the peers and git. Git is only read, with fixed argv and no hooks. A failure throws; the callers decide
// whether it stops them (the plan-done path and the pause print it, the turn-off reports it and still switches off).

import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { parseCommitRefs, shasOf } from '../domain/commit-refs.ts';
import { cliCommand } from '../domain/commands.ts';
import { parseTracedWait, parseAutopilotReason } from '../domain/autopilot-wait.ts';
import { peersOfPlan } from '../domain/plan-delete.ts';
import { effectivePeerState, peerCounts, unfinishedTasksOnDisk } from '../domain/peer-state.ts';
import { questionSection } from '../domain/question-card.ts';
import { incidentFromLesson } from '../domain/session-lessons.ts';
import { lessonFixOf, lessonsForWindow, taskKey } from '../domain/lesson-window.ts';
import { delegateRefusal } from '../domain/delegate-guard.ts';
import type { LessonEntry, WindowLesson, WindowMerge } from '../domain/lesson-window.ts';
import type { Incident, KnownImprovement } from '../domain/session-lessons.ts';
import { reworkOf } from '../domain/plan-rework.ts';
import type { HistoryRecord, ReworkItem } from '../domain/plan-rework.ts';
import { improvementState } from '../domain/improvement-state.ts';
import { mainBranchRef } from './worktree-sweep.ts';
import { ANSWERED_IN_CHAT_OUTCOME } from '../domain/user-said.ts';
import { foldComments } from '../storage/comments-core.ts';
import type { Comment } from '../types/comments.ts';
import { buildSessionSummary, reasonsOfTitle, hunkFiles, hunkLines, isTestFile, meaningfulHunk, safeText } from '../domain/session-summary.ts';
import type { FileChange, SessionSummaryInput, SummaryCommit, SummaryPlan, SummaryReason, SummaryRunning, SummaryTake, SummaryTask, SummaryWaited, SummaryWaiting, SummaryWhy, TakeDetail, TaskChanges } from '../domain/session-summary.ts';
import { appendTraceEvent, newTraceId, readTraceEvents } from '../domain/trace.ts';
import { ATTACH_FILE_RE, attachmentLabel, listAttachments, resolveAttachment } from '../storage/attachments.ts';
import { readAutopilotSwitch } from '../storage/autopilot-switch.ts';
import type { AutopilotTake } from '../storage/autopilot-switch.ts';
import { readJsonFile } from '../storage/fs-safe.ts';
import { jsonObject, listField, textField } from '../storage/json-fields.ts';
import { projectDir, projectRoot, projectScope } from '../storage/locations.ts';
import { createPendingStore } from '../storage/pending-store.ts';
import { PLAN_ID_RE, extraPlanDir, readPlanMeta } from '../storage/plans.ts';
import { projectRepos, repoPath } from '../storage/project-repos.ts';
import { plansOfProject } from '../storage/projects.ts';
import { plansOwnedBy } from '../storage/subplans.ts';
import { readRegistry } from '../storage/sessions.ts';
import type { PeerEntry } from '../types/sessions.ts';
import { readLogText } from '../storage/log-roll.ts';

const GIT_TIMEOUT_MS = 15000;
const COMMITS_MAX = 50;
const DECISIONS_MAX = 20;
const HUNK_FILES_READ = 4;
export const PROOF_PER_TASK = 2;
export const PROOF_PER_CARD = 8;
const BODY_IMAGE_RE = /^!\[([^\]]{0,200})\]\(attachments\/([A-Za-z0-9][A-Za-z0-9._-]{0,99}\.(?:png|jpe?g|webp))\)\s*$/gm;
const WHY_MAX = 400;
const BRANCH_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/;

export interface WriteSessionSummaryOptions {
	dataDir: string;
	/** The dashboard's `.runtime/` folder: the autopilot switch and the peer registry live there. */
	stateDir: string;
	projectId: string;
	reason: SummaryReason;
	/** The user's words for a pause. */
	why?: string;
	/** Only these plans; the plans the switch, its takes and the open peers name when left out. */
	plans?: readonly string[];
	/** The repo main is in; the project root when left out. */
	repoRoot?: string;
	/** ISO time: the card covers only what happened after it (takes, decisions, tasks finished); the whole board when left out. */
	since?: string;
	/** True: write only while the user's switch is on (a pause with the switch off writes nothing). */
	onlyWhileOn?: boolean;
}

export interface SessionSummaryWritten {
	/** The plan whose inbox holds it (the project's id when it covers several plans or the project's own tasks). */
	plan: string;
	item: string;
	title: string;
}

const gitEnv = { ...process.env, GIT_OPTIONAL_LOCKS: '0' };

/** One read-only git call with fixed argv and no hooks; null when git cannot answer. */
function git(repo: string, args: readonly string[]): string | null {
	const run = spawnSync('git', ['-C', repo, '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', ...args], { timeout: GIT_TIMEOUT_MS, maxBuffer: 1024 * 1024, env: gitEnv });
	return run.status === 0 ? run.stdout.toString('utf8') : null;
}

interface PlanTaskRow {
	id: string;
	title: string;
	status: string;
	dependsOn: string[];
	repo: string;
	agent: string;
	updatedAt: string;
}

function readTasks(planDir: string): PlanTaskRow[] {
	const manifest = jsonObject(readJsonFile(path.join(planDir, 'plan.json')));
	if (!manifest) return [];
	return listField(manifest.tasks).flatMap((entry) => {
		const task = jsonObject(entry);
		if (!task || typeof task.id !== 'string' || typeof task.status !== 'string') return [];
		return [{ id: task.id, title: textField(task.title), status: task.status, dependsOn: listField(task.depends_on).filter((id): id is string => typeof id === 'string'), repo: textField(task.repo), agent: textField(task.agent), updatedAt: textField(task.updatedAt) }];
	});
}

function readDecisions(planDir: string, since: string): { at: string; text: string }[] {
	const state = jsonObject(readJsonFile(path.join(planDir, 'state.json')));
	if (!state) return [];
	const entries = listField(state.log).flatMap((entry) => {
		const log = jsonObject(entry);
		return log && log.kind === 'decision' && typeof log.text === 'string' ? [{ at: typeof log.at === 'string' ? log.at : '', text: log.text }] : [];
	});
	return entries.filter((entry) => !since || entry.at > since).slice(-DECISIONS_MAX);
}

/** The folder of each git worktree by its folder name, with the branch it has checked out (git worktree list --porcelain). */
function worktreeBranches(root: string): Map<string, { folder: string; branch: string }> {
	const listed = git(root, ['worktree', 'list', '--porcelain']);
	const found = new Map<string, { folder: string; branch: string }>();
	if (!listed) return found;
	for (const block of listed.split('\n\n')) {
		const folder = /^worktree (.+)$/m.exec(block)?.[1];
		const branch = /^branch refs\/heads\/(.+)$/m.exec(block)?.[1];
		if (folder && branch && BRANCH_RE.test(branch)) found.set(path.basename(folder), { folder, branch });
	}
	return found;
}

const subjectOf = (repo: string, sha: string): string | null => git(repo, ['log', '-n1', '--no-color', '--format=%s', sha])?.trim() ?? null;

/** The commits of `main..<branch>` (those not in main), newest first. */
function commitsAhead(repo: string, base: string, branch: string): SummaryCommit[] | null {
	const out = git(repo, ['log', '--no-color', `-n${COMMITS_MAX}`, '--format=%H%x09%s', `${base}..refs/heads/${branch}`]);
	if (out === null) return null;
	return out.split('\n').filter(Boolean).map((line) => ({ sha: line.slice(0, line.indexOf('\t')), subject: line.slice(line.indexOf('\t') + 1) }));
}

/** The merges into each repo's main branch in the window, along its first parent (a merge of main into a branch is not one); null when git cannot read one. */
function countMerges(repos: readonly string[], since: string, to: string): number | null {
	const from = Number.isFinite(Date.parse(since)) ? [`--since=${new Date(since).toISOString()}`] : [];
	let count = 0;
	for (const repo of repos) {
		const out = git(repo, ['rev-list', '--merges', '--first-parent', '--count', ...from, `--until=${to}`, mainBranchRef(repo) ?? 'HEAD']);
		if (out === null) return null;
		count += Number(out.trim());
	}
	return count;
}

/** The shas a review item or a take names for a task: `commits` of the item (a range is expanded) and the merge commit of a take. */
function shasNamed(repo: string, commits: string): string[] {
	const parsed = parseCommitRefs(commits);
	if (!parsed.ok) return [];
	if (parsed.refs.kind === 'list') return parsed.refs.shas;
	const range = git(repo, ['rev-list', '--reverse', `-n${COMMITS_MAX}`, `${parsed.refs.from}..${parsed.refs.to}`]);
	return range === null ? shasOf(parsed.refs) : range.split('\n').filter(Boolean);
}

interface Classified {
	merged: SummaryCommit[];
	unmerged: SummaryCommit[];
}

/** Each sha as merged into `base` (an ancestor of it) or committed and not merged; a sha git does not know is left out. */
function classify(repo: string, base: string, shas: readonly string[]): Classified {
	const result: Classified = { merged: [], unmerged: [] };
	const seen = new Set<string>();
	for (const sha of shas) {
		const full = git(repo, ['rev-parse', '--verify', '--quiet', `${sha}^{commit}`])?.trim();
		if (!full || seen.has(full)) continue;
		seen.add(full);
		const subject = subjectOf(repo, full);
		if (subject === null) continue;
		const inBase = spawnSync('git', ['-C', repo, 'merge-base', '--is-ancestor', full, base], { timeout: GIT_TIMEOUT_MS, env: gitEnv }).status === 0;
		(inBase ? result.merged : result.unmerged).push({ sha: full, subject });
	}
	return result;
}

/**
 * What a merged commit changed: `git diff --numstat <sha>^1 <sha>` for every file; the files that are not tests are listed and counted, the tests only counted.
 * One excerpt: the most meaningful hunk of the key code files with the most changed lines (a new file, imports, types and comments are skipped).
 * null when git cannot read the diff (a root commit, a missing object).
 */
function readChanges(repo: string, sha: string, item: string): TaskChanges | null {
	const range = [`${sha}^1`, sha];
	const numstat = git(repo, ['diff', '--numstat', '--no-color', '--no-ext-diff', '--no-renames', ...range]);
	if (numstat === null) return null;
	const all: FileChange[] = numstat.split('\n').filter(Boolean).flatMap((line) => {
		const [added, removed, ...name] = line.split('\t');
		const file = name.join('\t');
		return file && !file.startsWith('-') ? [{ file, added: Number(added) || 0, removed: Number(removed) || 0 }] : [];
	});
	const files = all.filter((entry) => !isTestFile(entry.file)).sort((a, b) => b.added + b.removed - (a.added + a.removed));
	let hunk: TaskChanges['hunk'] = null;
	for (const file of hunkFiles(files).slice(0, HUNK_FILES_READ)) {
		const diff = git(repo, ['diff', '-U1', '--no-color', '--no-ext-diff', '--no-renames', ...range, '--', file]);
		const lines = diff === null ? null : meaningfulHunk(diff);
		if (lines) {
			hunk = { file, lines: hunkLines(lines) };
			break;
		}
	}
	return { commit: sha, subject: subjectOf(repo, sha) ?? '', files, testFiles: all.length - files.length, hunk, item };
}

/**
 * The screenshots of a task: the images of every review card linked to it (the merge record `merge.ts --proof` filed, any `pending.ts add review --task`),
 * those its body shows first, then the ones attached beside it. Each is checked as the page checks an attachment (a regular file, an image type, under the
 * size cap, no symlink); `file` is the checked path of the source, which writeSessionSummary copies into the summary's own folder.
 */
function proofOf(attachRoot: string, items: readonly ItemLike[], isLinked: (item: ItemLike) => boolean): { caption: string; file: string }[] {
	const found: { caption: string; file: string }[] = [];
	const listing = listAttachments(attachRoot);
	for (const item of items.filter((entry) => entry.kind !== 'summary' && isLinked(entry))) {
		const seen = new Set<string>();
		const add = (name: string, caption: string): void => {
			const resolved = ATTACH_FILE_RE.test(name) && !seen.has(name) ? resolveAttachment(attachRoot, item.id, name) : null;
			if (!resolved || !('file' in resolved)) return;
			seen.add(name);
			found.push({ caption, file: resolved.file });
		};
		for (const match of item.body.matchAll(BODY_IMAGE_RE)) add(match[2] ?? '', match[1] ?? '');
		for (const entry of listing[item.id] ?? []) add(entry.name, attachmentLabel(entry.name));
	}
	return found.slice(0, PROOF_PER_TASK);
}

/** The text of one `## <name>` section of an item body, '' when it has none. */
const sectionOf = (body: string, name: string): string => questionSection(body, name).trim();

const planCommand = (scope: string): string => cliCommand('plan', scope);

/** What the session does next for a task that is not done, as one line with the exact command (ids are pattern-checked, other text is escaped). */
function nextStep(scope: string, task: PlanTaskRow, context: { peer: PeerEntry | undefined; unmerged: readonly SummaryCommit[] | null; branch: string; question: SummaryWaiting | undefined; blockedBy: string[] }): string {
	const command = planCommand(scope);
	const merge = context.unmerged?.length && context.branch ? ` Then merge branch ${safeText(context.branch, 80)} (${context.unmerged.length} commit${context.unmerged.length === 1 ? '' : 's'} not in main) after its checks.` : '';
	switch (task.status) {
		case 'running':
			return context.peer ? `wait for the peer on it (worktree ${safeText(context.peer.worktree, 60)}) to report, then check its work.${merge}` : `carry on: \`${command} show ${task.id}\` shows it, finish with \`${command} finish ${task.id} '<evidence>'\`.${merge}`;
		case 'needs-rerun':
			return `run it again: \`${command} start ${task.id}\`.${merge}`;
		case 'ready':
			return `start it: \`${command} start ${task.id}\`.${merge}`;
		case 'pending':
			return context.blockedBy.length ? `waits for ${context.blockedBy.map((id) => `\`${id}\``).join(', ')}; then \`${command} start ${task.id}\`.` : `start it: \`${command} start ${task.id}\`.`;
		case 'blocked':
			return `unblock it first (\`${command} show ${task.id}\` says why); ask the user if it needs them.`;
		case 'waiting-user':
			return context.question ? `waits for your answer on \`${context.question.item}\` (${safeText(context.question.title, 80)}); act on it when it is answered.` : 'waits for your answer: ask again if no card holds the question.';
		default:
			return `a ${safeText(task.status, 20)} task: decide with the user whether it joins the plan (\`${command} show ${task.id}\`).`;
	}
}

/** What a pending item gives the summary: its fields and body. */
interface ItemLike {
	id: string;
	kind: string;
	task?: string;
	improves?: readonly string[];
	commits?: string;
	body: string;
	created?: string;
	title: string;
	follows?: string;
	outcome?: string;
	reason?: string;
	autopilotWaited?: string;
	autopilotWaitedRule?: string;
	autopilotWaitedVerdict?: string;
	autopilotVerdictTicket?: string;
	questionKind?: string;
}

interface Gathered {
	plan: SummaryPlan;
	incidents: Incident[];
	running: SummaryRunning[];
	waiting: SummaryWaiting[];
}

interface LogEntry {
	at: string;
	kind: string;
	text: string;
}

function readLog(planDir: string): LogEntry[] {
	const state = jsonObject(readJsonFile(path.join(planDir, 'state.json')));
	if (!state) return [];
	return listField(state.log).flatMap((entry) => {
		const log = jsonObject(entry);
		return log && typeof log.text === 'string' ? [{ at: typeof log.at === 'string' ? log.at : '', kind: typeof log.kind === 'string' ? log.kind : '', text: log.text }] : [];
	});
}

/** The kinds of card that hold a request: an improvement ticket (its "Why") and a question (what was asked). The merge record and a summary never do. */
const REQUEST_KINDS = ['ticket', 'question'];

/**
 * What made a task change, only from what is on record: a line of the decision log that names the task, else a ticket or question card that names it
 * (a ticket's "## Why", a question's "## Question"); and the merge record's "## Summary" (the review card the merge filed, named by the task). Nothing is made up.
 */
function whyOf(task: PlanTaskRow, scopeId: string, items: readonly ItemLike[], log: readonly LogEntry[], merge: ItemLike | undefined): SummaryWhy {
	const named = (item: ItemLike): boolean => item.task === task.id || item.task === `${scopeId}:${task.id}` || (item.improves ?? []).includes(task.id);
	const decision = log.filter((entry) => entry.kind === 'decision' && entry.text.includes(task.id)).at(-1);
	let asked = decision ? decision.text : '';
	let askedFrom = decision ? 'decision' : '';
	if (!asked) {
		const card = items.find((item) => REQUEST_KINDS.includes(item.kind) && named(item));
		const text = card ? sectionOf(card.body, card.kind === 'ticket' ? 'Why' : 'Question') || sectionOf(card.body, 'Why') : '';
		if (card && text) {
			asked = text;
			askedFrom = card.id;
		}
	}
	return { asked, askedFrom, summary: merge ? sectionOf(merge.body, 'Summary') : '' };
}

const SHA_TOKEN_RE = /(?<![0-9A-Za-z_-])(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}(?![0-9A-Za-z_-])/g;

/** The full shas a text names that are commits of the repo (a hex word git does not know is left out). */
function verifiedShas(repo: string, text: string): string[] {
	const found = new Set<string>();
	for (const token of text.match(SHA_TOKEN_RE) ?? []) {
		const full = git(repo, ['rev-parse', '--verify', '--quiet', `${token}^{commit}`])?.trim();
		if (full) found.add(full);
	}
	return [...found].slice(0, 3);
}

function readHistory(planDir: string): HistoryRecord[] {
	let raw = '';
	try {
		raw = readLogText(path.join(planDir, 'history.jsonl'));
	} catch {
		return [];
	}
	return raw.split('\n').flatMap((line) => {
		try {
			const record = JSON.parse(line) as unknown;
			return record && typeof record === 'object' && !Array.isArray(record) ? [record as HistoryRecord] : [];
		} catch {
			return [];
		}
	});
}

/**
 * What went wrong in one plan's window, from its records only: the `lesson` log lines (with the cause and fix they carry), what `plan.ts rework` reads
 * (tasks sent back, failed verify rounds, withdrawn cards, the user's comments) and the autopilot choices the user reopened or answered in chat. An
 * incident with no lesson naming it has no cause: the card says "not recorded".
 */
function incidentsOf(planDir: string, scopeId: string, since: string, items: readonly ItemLike[], takes: readonly AutopilotTake[], repoMain: string): Incident[] {
	const inWindow = (at: string): boolean => !since || at > since;
	const log = readLog(planDir).filter((entry) => entry.kind === 'lesson' && inWindow(entry.at));
	const incidents: Incident[] = log.map((entry) => {
		const parsed = incidentFromLesson(entry.text, scopeId);
		return { ...parsed, item: items.find((item) => entry.text.includes(item.id))?.id ?? '', commit: '', fixCommits: verifiedShas(repoMain, parsed.fix || parsed.what) };
	});
	const covered = (id: string): boolean => log.some((entry) => id !== '' && entry.text.includes(id));
	const bug = (what: string, item = ''): Incident => ({ kind: 'bug', what, item, commit: '', cause: '', fix: '', fixCommits: [], origin: '', next: '', source: scopeId });
	const comments = readComments(planDir);
	const reworkItems: ReworkItem[] = items.map((item) => ({ id: item.id, ...(item.created ? { created: item.created } : {}), title: item.title, follows: item.follows ?? '', outcome: item.outcome ?? '', reason: item.reason ?? '' }));
	const rework = reworkOf(readHistory(planDir), reworkItems, comments, since ? { since } : {});
	for (const entry of rework.sentBack) if (!covered(entry.task)) incidents.push(bug(`task ${entry.task} sent back (${entry.from || '?'} to ${entry.to})${entry.why ? `: ${entry.why}` : ''}`));
	for (const entry of rework.failedRounds) if (!covered(entry.card)) incidents.push(bug(`verify round ${entry.round} of ${entry.card} did not pass (${entry.verdict})`, items.some((item) => item.id === entry.card) ? entry.card : ''));
	for (const entry of rework.withdrawn) if (!covered(entry.item)) incidents.push(bug(`card withdrawn: ${entry.title}`, entry.item));
	for (const entry of rework.userComments) if (!covered(entry.item)) incidents.push(bug(`you commented ${entry.count} time${entry.count === 1 ? '' : 's'} on a card (a correction or a rejection)`, entry.item));
	for (const take of takes) {
		if (covered(take.item)) continue;
		const answered = items.find((item) => item.id === take.item)?.outcome === ANSWERED_IN_CHAT_OUTCOME;
		if (take.reopened === true) incidents.push({ ...bug(`autopilot's ${take.kind} choice (${take.option.slice(0, 60)}) was reopened by you`, take.item), kind: 'autopilot', origin: 'dashboard-harness' });
		else if (answered) incidents.push({ ...bug(`autopilot's ${take.kind} choice (${take.option.slice(0, 60)}) was answered by you in chat instead`, take.item), kind: 'autopilot', origin: 'dashboard-harness' });
	}
	return incidents;
}

/** The improvement ticket proposed from each source (`improve.ts propose --source`): a harness-fail card's ticket is the one whose source is the card. */
function improvementSources(dataDir: string, projectId: string): Map<string, string> {
	const manifest = jsonObject(readJsonFile(path.join(projectDir(dataDir, projectId), 'plan.json')));
	const found = new Map<string, string>();
	for (const entry of manifest ? listField(manifest.tasks) : []) {
		const task = jsonObject(entry);
		const improvement = task ? jsonObject(task.improvement) : null;
		if (improvement && typeof improvement.source === 'string' && typeof improvement.ticket === 'string') found.set(improvement.source, improvement.ticket);
	}
	return found;
}

/** The improvement tasks of a project (plan.json `improvement`) with the state of their tickets: what a suggested improvement may already exist as. */
function knownImprovements(dataDir: string, projectId: string): KnownImprovement[] {
	const dir = projectDir(dataDir, projectId);
	const manifest = jsonObject(readJsonFile(path.join(dir, 'plan.json')));
	if (!manifest) return [];
	const store = createPendingStore({ root: dir, dbPath: '', useDb: false });
	return listField(manifest.tasks).flatMap((entry) => {
		const task = jsonObject(entry);
		const improvement = task ? jsonObject(task.improvement) : null;
		if (!task || !improvement || typeof task.id !== 'string' || typeof improvement.ticket !== 'string' || typeof improvement.cause !== 'string') return [];
		return [{ task: task.id, ticket: improvement.ticket, cause: improvement.cause, state: improvementState(store.readItem(improvement.ticket)) }];
	});
}

/** The commits of the window that revert another (`Revert "..."`): a merge reverted, as an autopilot incident (the revert commit is the fix; its cause is in a lesson, else not recorded). */
function revertedMerges(repo: string, base: string, since: string, projectId: string): Incident[] {
	if (!since || !Number.isFinite(Date.parse(since))) return [];
	const out = git(repo, ['log', '--no-color', '-n20', `--since=${new Date(since).toISOString()}`, '--grep=^Revert', '--format=%H%x09%s', base]);
	return (out ?? '').split('\n').filter(Boolean).map((line) => ({ kind: 'autopilot', what: `a merge was reverted: ${line.slice(line.indexOf('\t') + 1)}`, item: '', commit: line.slice(0, line.indexOf('\t')), cause: '', fix: '', fixCommits: [], origin: 'dashboard-harness', next: '', source: projectId }));
}

/** What a take's card says, from its sections only: `## Question`, and for a merge record `## Summary` (first line) and the bullets of `## Checks` (`- name: value`, stop kinds apart). */
function takeDetail(title: string, body: string): TakeDetail {
	const checks: { name: string; value: string }[] = [];
	let stopKinds = '';
	for (const line of sectionOf(body, 'Checks').split('\n')) {
		const match = /^\s*[-*]\s+([^:]+?):\s*(.+?)\s*$/.exec(line);
		if (!match?.[1] || !match[2]) continue;
		if (match[1].toLowerCase() === 'stop kinds') stopKinds = match[2];
		else checks.push({ name: match[1], value: match[2] });
	}
	const summary = sectionOf(body, 'Summary').split('\n').map((line) => line.trim()).find(Boolean) ?? '';
	return { cardTitle: title, question: sectionOf(body, 'Question'), brought: summary, checks, stopKinds };
}

function readComments(planDir: string): Comment[] {
	try {
		return foldComments(readFileSync(path.join(planDir, 'comments.jsonl'), 'utf8'));
	} catch {
		return [];
	}
}

const WAIT_STOP_RE = /\((security|destructive|outward|direction)\)/i;
const WAIT_STOP_KINDS: readonly string[] = ['security', 'destructive', 'outward', 'direction', 'merge'];

/** The bolded label of the card's recommended option (`## Options`): the bold text that says "recommended", else the first bold text; '' when the section has none. Its "(recommended)" mark is dropped. */
function recommendedOption(body: string): string {
	const labels = [...sectionOf(body, 'Options').matchAll(/\*\*(.+?)\*\*/g)].map((match) => match[1] ?? '');
	const label = labels.find((text) => /recommended/i.test(text)) ?? labels[0] ?? '';
	return label.replace(/\s*\(recommended\)/i, '').replace(/\s+/g, ' ').replace(/[\s.:;,]+$/, '').trim();
}

/**
 * How a closed question was answered, from its own record only: withdrawn or discarded (with the reason), answered in chat (the user's words), Complete (`user-closed`: the user
 * picked the recommended option, with their note when they typed one), else the first line of a comment the user left on it; '' when none of these is on record.
 */
function waitedAnswer(item: ItemLike, comments: readonly Comment[]): string {
	const reason = (item.reason ?? '').replace(/\s+/g, ' ').trim();
	if (item.outcome === 'withdrawn') return reason ? `withdrawn: ${reason}` : 'withdrawn';
	if (item.outcome === 'discarded') return reason ? `discarded: ${reason}` : 'discarded by you';
	if (item.outcome === ANSWERED_IN_CHAT_OUTCOME && reason) return `you answered: ${reason}`;
	if (item.outcome === 'user-closed') {
		const option = recommendedOption(item.body);
		const picked = option ? `you picked the recommended option: ${option}` : 'you completed it (the recommended option)';
		return reason ? `${picked} (your note: ${reason})` : picked;
	}
	const comment = comments.find((entry) => entry.doc === `pending:${item.id}` && entry.text.trim());
	return comment ? `you commented: ${comment.text.trim().split('\n')[0] ?? ''}` : '';
}

/**
 * Question cards created in the window that autopilot did not take (`taken`: every item any take of the switch names): they waited for the user. The reason is
 * the one the gate recorded (the card's `autopilotWaited`, else its `autopilot.waited` trace event), else only what the card shows (the `--kind` stored on it when
 * that is a stop kind, a stop kind in its title, no Recommendation), '' when nothing says (a non-stop kind never explains a wait by itself); the answer is `waitedAnswer`.
 */
function waitedCards(items: readonly (ItemLike & { status?: string })[], windowStart: string, taken: ReadonlySet<string>, planDir: string, comments: readonly Comment[], ticketBySource: ReadonlyMap<string, string> = new Map()): SummaryWaited[] {
	// The recorded reason first (the card's `autopilotWaited`), then the `autopilot.waited` trace event, then what the card shows; never a guess.
	const traced = new Map<string, string>();
	for (const event of readTraceEvents(planDir)) if (event.action === 'autopilot.waited' && event.target.startsWith('item:') && event.detail) traced.set(event.target.slice('item:'.length), event.detail);
	return items
		.filter((item) => (item.kind === 'question' || item.autopilotWaited) && !taken.has(item.id) && (!windowStart || (item.created ?? '') > windowStart))
		.map((item) => {
			const storedKind = (item.questionKind ?? '').toLowerCase();
			const stop = WAIT_STOP_KINDS.includes(storedKind) ? storedKind : WAIT_STOP_RE.exec(item.title)?.[1]?.toLowerCase();
			const tracedWait = parseTracedWait(traced.get(item.id) ?? '');
			const reason = item.autopilotWaited || tracedWait.reason || (stop ? `its kind is ${stop}, a stop kind` : sectionOf(item.body, 'Recommendation') ? '' : 'the card has no Recommendation');
			const open = item.status !== 'done';
			const rule = item.autopilotWaitedRule ?? tracedWait.rule;
			const verdict = item.autopilotWaitedVerdict ?? tracedWait.verdict;
			// A harness-fail's ticket: the one recorded on the card, else the improvement task whose source is the card.
			const ticket = item.autopilotVerdictTicket || ticketBySource.get(item.id) || '';
			return { item: item.id, task: item.task ?? '', title: item.title, reason, answer: open ? '' : waitedAnswer(item, comments), open, at: item.created ?? '', ...(rule ? { rule } : {}), ...(verdict ? { verdict } : {}), ...(ticket ? { ticket } : {}) };
		});
}

function gather(options: WriteSessionSummaryOptions, windowStart: string, scopeId: string, takes: readonly AutopilotTake[], allTakes: ReadonlySet<string>, base: string, repoMain: string, peers: readonly PeerEntry[]): Gathered {
	const { dataDir, projectId } = options;
	const planDir = scopeId === projectId ? projectDir(dataDir, projectId) : extraPlanDir(dataDir, scopeId);
	const scope = scopeId === projectId ? projectScope(projectId) : scopeId;
	const store = createPendingStore({ root: planDir, dbPath: '', useDb: false });
	// The live cards, and the archived ones since the window began (the older archive stays unread: the card is about this window).
	const items = store.scanWithArchive((entry) => entry.archivedAt >= windowStart);
	const allTasks = readTasks(planDir);
	// With a `since`, a task finished before it was in an earlier card: it stays as done (for the counts and the dependencies) but gets no row.
	const tasks = options.since ? allTasks.filter((task) => task.status !== 'done' || !task.updatedAt || task.updatedAt > (options.since ?? '')) : allTasks;
	const planPeers = peers.filter((peer) => (peer.role === 'plan-session' ? peer.plan === scopeId : peer.taskPlan === scope));
	const unfinished = unfinishedTasksOnDisk(dataDir);
	const openPeers = planPeers.filter((peer) => peerCounts(peer, unfinished));
	const branches = openPeers.some((peer) => peer.worktree !== 'current') ? worktreeBranches(repoMain) : new Map<string, { folder: string; branch: string }>();
	const waiting: SummaryWaiting[] = items.filter((item) => item.status !== 'done' && item.kind !== 'summary' && (item.kind !== 'handoff' || item.handoff?.state.step === 'failed')).map((item) => ({ plan: scopeId, item: item.id, kind: item.kind, title: item.title }));
	const done = new Set(allTasks.filter((task) => task.status === 'done').map((task) => task.id));
	const summaryTasks: SummaryTask[] = tasks.map((task) => {
		const repo = (task.repo ? repoPath(dataDir, scope, task.repo) : null) ?? repoMain;
		const peer = openPeers.find((entry) => entry.tasks.includes(task.id));
		const found = peer && peer.worktree !== 'current' ? branches.get(peer.worktree) : undefined;
		const named = [
			...items.filter((item) => item.commits && (item.task === task.id || item.task === `${scopeId}:${task.id}`)).flatMap((item) => shasNamed(repo, item.commits)),
			...takes.filter((take) => take.task === task.id && take.commit).map((take) => take.commit as string),
		];
		const classified = classify(repo, base, named);
		let unmerged: SummaryCommit[] | null = classified.unmerged;
		if (found) {
			const ahead = commitsAhead(repo, base, found.branch);
			unmerged = ahead === null ? null : [...ahead, ...classified.unmerged.filter((commit) => !ahead.some((other) => other.sha === commit.sha))];
		}
		const where = found ? `branch ${found.branch} (worktree ${peer?.worktree})` : peer && peer.worktree !== 'current' ? `worktree ${peer.worktree} (gone)` : peer?.repo ? `checkout of repo ${peer.repo}` : '';
		const question = waiting.find((entry) => entry.kind === 'question' && items.some((item) => item.id === entry.item && (item.task === task.id || item.task === `${scopeId}:${task.id}`)));
		const mergeTake = takes.find((take) => take.task === task.id && take.commit && classified.merged.some((commit) => commit.sha === take.commit));
		const lastMerged = classified.merged.at(-1);
		const changeCommit = mergeTake?.commit ?? lastMerged?.sha;
		const naming = items.find((item) => item.commits && (item.task === task.id || item.task === `${scopeId}:${task.id}`));
		const changes = changeCommit ? readChanges(repo, changeCommit, naming?.id ?? mergeTake?.item ?? '') : undefined;
		const why = whyOf(task, scopeId, items, readLog(planDir), naming);
		const proof = task.status === 'done' ? proofOf(path.join(planDir, 'attachments'), items, (item) => item.task === task.id || item.task === `${scopeId}:${task.id}`) : [];
		const step = task.status === 'done' ? '' : nextStep(scope, task, { peer, unmerged, branch: found?.branch ?? '', question, blockedBy: task.dependsOn.filter((id) => !done.has(id)) });
		return { id: task.id, title: task.title, status: task.status, repo: task.repo, where, merged: classified.merged, unmerged, nextStep: step, why, proof, ...(changes === undefined ? {} : { changes }) };
	});
	const running: SummaryRunning[] = [
		...openPeers.map((peer) => ({ plan: scopeId, label: peer.role === 'plan-session' ? 'plan session peer' : `task peer on ${peer.tasks.join(', ')}`, where: peer.worktree === 'current' ? (peer.repo ? `checkout of repo ${peer.repo}` : "the opener's worktree") : `child worktree ${peer.worktree}`, state: effectivePeerState(peer), dispatches: peer.dispatchIds.length })),
		...tasks.filter((task) => task.status === 'running' && !openPeers.some((peer) => peer.tasks.includes(task.id))).map((task) => ({ plan: scopeId, label: `task ${task.id}${task.title ? ` ${task.title}` : ''}`, where: task.agent ? `agent ${task.agent}` : 'the main session', state: 'running', dispatches: 0 })),
	];
	const summaryTakes: SummaryTake[] = takes.map((take) => {
		const card = store.readItem(take.item);
		const recommendation = card ? questionSection(card.body, 'Recommendation').trim() : '';
		const fallback = take.kind === 'merge' ? `every recorded check passed and git showed a signed, clean merge${take.commit ? ` (${take.commit.slice(0, 12)})` : ''}` : take.kind === 'review' ? 'kept as a record: it needed no answer' : '';
		const detail: TakeDetail | undefined = card ? takeDetail(card.title, card.body) : undefined;
		return { item: take.item, kind: take.kind, option: take.option, task: take.task, why: (recommendation || fallback).slice(0, WHY_MAX), reopened: take.reopened === true, commit: take.kind === 'merge' && take.commit ? take.commit : '', at: take.at, ...(detail ? { detail } : {}) };
	});
	const waited = waitedCards(items, windowStart, allTakes, planDir, readComments(planDir), improvementSources(dataDir, projectId));
	return { plan: { id: scopeId, title: scopeId === projectId ? '' : readPlanMeta(planDir).title, logged: readDecisions(planDir, options.since ?? ''), takes: summaryTakes, tasks: summaryTasks, waited }, incidents: incidentsOf(planDir, scopeId, windowStart, items, takes, repoMain), running, waiting };
}

/** The folder of a scope: the project's own (its id) or one plan's. */
export const scopeDirOf = (dataDir: string, projectId: string, scope: string): string => (scope === projectId ? projectDir(dataDir, projectId) : extraPlanDir(dataDir, scope));

/** The project itself and every plan of it (a sub plan too), whatever the plan's status: done plans are part of what happened. */
export function projectScopes(dataDir: string, projectId: string): string[] {
	return [projectId, ...plansOfProject(dataDir, projectId).flatMap((root) => plansOwnedBy(dataDir, root))];
}

/** The scopes with a task touched after `since` ('' : any task at all), the project's own tasks included. */
export function scopesTouchedSince(dataDir: string, projectId: string, since: string): string[] {
	return projectScopes(dataDir, projectId).filter((scope) => PLAN_ID_RE.test(scope) && readTasks(scopeDirOf(dataDir, projectId, scope)).some((task) => (since ? task.updatedAt > since : true)));
}

interface Rendered {
	card: { title: string; body: string };
	copies: { from: string; name: string }[];
	holder: string;
	holderDir: string;
}

/** Gathers the records of `scopes` and builds the card; `to` is the end of its window. null when the folder that would hold it is gone. */
function renderSummary(options: WriteSessionSummaryOptions, file: NonNullable<ReturnType<typeof readAutopilotSwitch>>, scopes: readonly string[], reason: SummaryReason, why: string, to: string, reasons: readonly SummaryReason[] = []): Rendered | null {
	const { dataDir, stateDir, projectId } = options;
	const repoMain = options.repoRoot ?? projectRoot();
	const registry = readRegistry(stateDir);
	const projectPlans = plansOfProject(dataDir, projectId);
	const base = git(repoMain, ['rev-parse', '--verify', '--quiet', 'refs/heads/main']) === null ? 'HEAD' : 'main';
	const peers = [...projectPlans, ...scopes, projectScope(projectId)].flatMap((plan) => peersOfPlan(registry, plan)).filter((peer, at, all) => all.findIndex((other) => other.key === peer.key) === at);
	const gathered = scopes.map((scopeId) => gather(options, options.since || file.since, scopeId, file.takes.filter((take) => take.plan === scopeId && (!options.since || take.at > options.since) && take.at <= to), new Set(file.takes.map((take) => take.item)), base, repoMain, peers));
	const input: SessionSummaryInput = {
		reason,
		...(reasons.length > 1 ? { reasons } : {}),
		why,
		plans: gathered.map((entry) => entry.plan),
		running: gathered.flatMap((entry) => entry.running),
		waiting: gathered.flatMap((entry) => entry.waiting),
		base,
		merges: countMerges([repoMain, ...projectRepos(projectId, dataDir).flatMap((repo) => (repo.home ? [] : [repo.path]))], options.since || file.since, to),
		incidents: [...gathered.flatMap((entry) => entry.incidents), ...revertedMerges(repoMain, base, options.since || file.since, projectId)],
		improvements: knownImprovements(dataDir, projectId),
		from: options.since || file.since,
		to,
		boardCommand: `${planCommand(scopes.length === 1 && scopes[0] !== projectId ? (scopes[0] ?? '') : projectScope(projectId))} tasks`,
	};
	// At most eight screenshots per card; each gets a name of its own in the summary's attachments folder (the source card may be archived later).
	const copies: { from: string; name: string }[] = [];
	const planned = input.plans.map((plan) => ({
		...plan,
		tasks: plan.tasks.map((task) => ({
			...task,
			proof: task.proof.slice(0, Math.max(0, PROOF_PER_CARD - copies.length)).map((shot) => {
				const name = `proof-${copies.length + 1}${path.extname(shot.file).toLowerCase()}`;
				copies.push({ from: shot.file, name });
				return { caption: shot.caption, file: name };
			}),
		})),
	}));
	const card = buildSessionSummary({ ...input, plans: planned }, projectId);
	const [only] = scopes;
	const holder = scopes.length === 1 && only !== undefined ? only : projectId;
	const holderDir = holder === projectId ? projectDir(dataDir, projectId) : extraPlanDir(dataDir, holder);
	return existsSync(holderDir) ? { card, copies, holder, holderDir } : null;
}

/** Copies the card's screenshots into its own attachments folder, replacing the `proof-*` files of an earlier version. */
function writeProof(holderDir: string, item: string, copies: readonly { from: string; name: string }[]): void {
	const folder = path.join(holderDir, 'attachments', item);
	if (!copies.length && !existsSync(folder)) return;
	mkdirSync(folder, { recursive: true });
	for (const old of readdirSync(folder)) if (/^proof-\d+\.(png|jpe?g|webp)$/.test(old)) unlinkSync(path.join(folder, old));
	for (const copy of copies) copyFileSync(copy.from, path.join(folder, copy.name));
}
/**
 * Writes the session summary and returns where, or null when there is nothing to write about: no switch file for the project, a pause while the
 * switch is off, a plan done that autopilot did not work on (switch off, no take in it), or no plan the switch, its takes or an open peer names. It never touches the switch file.
 */
export function writeSessionSummary(options: WriteSessionSummaryOptions): SessionSummaryWritten | null {
	const { dataDir, stateDir, projectId, reason, why = '', onlyWhileOn = false } = options;
	const file = readAutopilotSwitch(stateDir, projectId);
	if (!file || ((onlyWhileOn || reason === 'all done') && !file.on)) return null;
	// A plan done writes one only for autopilot's work: the switch is on now, or autopilot took a choice in that plan.
	if (reason === 'done' && !file.on && !file.takes.some((take) => options.plans?.includes(take.plan))) return null;
	const registry = readRegistry(stateDir);
	const projectPlans = plansOfProject(dataDir, projectId);
	const exists = (scopeId: string): boolean => PLAN_ID_RE.test(scopeId) && existsSync(scopeId === projectId ? projectDir(dataDir, projectId) : extraPlanDir(dataDir, scopeId));
	const named = new Set<string>(options.plans ?? []);
	if (!options.plans) {
		if (file.plan) named.add(file.plan);
		for (const take of file.takes) named.add(take.plan);
		for (const plan of projectPlans) if (peersOfPlan(registry, plan).some((peer) => peerCounts(peer, unfinishedTasksOnDisk(dataDir)))) named.add(plan);
		// A pause or the switch turned off covers every plan and project task touched since the window began, not only the plans named above.
		if (reason !== 'done') for (const scope of scopesTouchedSince(dataDir, projectId, options.since ?? file.since)) named.add(scope);
	}
	const scopes = [...named].filter(exists).sort();
	if (scopes.length === 0) return null;
	// At most one unread Session summary card per project (the user's request of 2026-12-09): every unread card of the project, from this switch-on or an earlier one,
	// is folded into the newest, whose window starts at the oldest start. A card already marked read is not touched.
	const unread = unreadSummaries(dataDir, projectId, file.since);
	const newest = unread.at(-1);
	if (newest) return foldCards(options, file, newest, unread.slice(0, -1), { reason, why, plans: scopes }, new Date().toISOString());
	// The window starts when the switch was turned on, or where the card the user marked read ended (a merged card never bounds it); it is stored on the card.
	const windowFrom = options.since || sessionWindowStart(dataDir, projectId, file.since);
	const windowTo = new Date().toISOString();
	const rendered = renderSummary(windowFrom === file.since ? options : { ...options, since: windowFrom }, file, scopes, reason, why, windowTo);
	if (!rendered) return null;
	const { card, copies, holder, holderDir } = rendered;
	const trace = newTraceId();
	const store = createPendingStore({ root: holderDir, dbPath: '', useDb: false });
	const item = store.addItem({ kind: 'summary', title: card.title, body: card.body, trace, windowFrom, windowTo });
	writeProof(holderDir, item, copies);
	appendTraceEvent(holderDir, { trace, plan: holder, actor: 'daemon', session: null, action: 'item.add', target: `pending:${item}`, detail: `summary: ${card.title}`.slice(0, 190) });
	foldAutopilotSummaries(dataDir, projectId, item);
	return { plan: holder, item, title: card.title };
}

export interface ResummarizeOptions {
	dataDir: string;
	stateDir: string;
	projectId: string;
	/** The repo main is in; the project root when left out. */
	repoRoot?: string;
	/** The `summary` item to render again. */
	item: string;
}

const TITLE_RE = /^Session summary: (.+) \(([^()]+)\)$/;

/** A Session summary card still in Pending review, read from its title (its plans and the reasons it was written for). */
interface UnreadCard {
	id: string;
	holder: string;
	holderDir: string;
	title: string;
	created: string;
	trace: string;
	reasons: SummaryReason[];
	plans: string[];
	/** Where its window starts: the one stored on the card, else derived once for a card written before it was stored. */
	windowFrom: string;
	/** Where its window ends: the one stored on the card, else its created time. */
	windowTo: string;
}

/** The newest card of the project archived as `session-completed`: where its window ended and when the main session closed it (`--complete-summary`). */
export interface CompletedSession {
	windowTo: string;
	closedAt: string;
}

function newestCompletedSession(dataDir: string, projectId: string, switchSince: string, before = ''): CompletedSession | null {
	let newest: CompletedSession | null = null;
	for (const holder of holdersOf(dataDir, projectId)) {
		for (const entry of createPendingStore({ root: scopeDirOf(dataDir, projectId, holder), dbPath: '', useDb: false }).scanWithArchive((indexed) => indexed.kind === 'summary' && indexed.outcome === 'session-completed')) {
			if (entry.kind !== 'summary' || entry.outcome !== 'session-completed') continue;
			const windowTo = entry.windowTo || entry.created || '';
			if (!(windowTo > switchSince) || (before && windowTo >= before)) continue;
			if (!newest || windowTo > newest.windowTo) newest = { windowTo, closedAt: entry.archivedAt || windowTo };
		}
	}
	return newest;
}

/**
 * Where a summary window starts: when the switch was turned on (`switchSince`), or the end (`windowTo`) of the newest card the user completed with Complete session
 * (`session-completed`), or the creation time of the newest card the user marked read (`user-read`), in that period, before `before` when given. A card archived as
 * `merged` (or kept, or unread) never bounds a window. A completed card bounds it so the next card does not repeat the work the card already covered.
 */
export function sessionWindowStart(dataDir: string, projectId: string, switchSince: string, before = ''): string {
	let start = switchSince;
	for (const holder of holdersOf(dataDir, projectId)) {
		for (const entry of createPendingStore({ root: scopeDirOf(dataDir, projectId, holder), dbPath: '', useDb: false }).scanWithArchive((indexed) => indexed.kind === 'summary' && indexed.outcome === 'user-read')) {
			const created = entry.created ?? '';
			if (entry.kind === 'summary' && entry.outcome === 'user-read' && created > start && (!before || created < before)) start = created;
		}
	}
	const completed = newestCompletedSession(dataDir, projectId, start, before);
	return completed && completed.windowTo > start ? completed.windowTo : start;
}

/** The newest completed session of the project in this switch-on period, or null: its close time bounds the wrap-up's own work (see `writeAllDoneSummary`). */
export function lastCompletedSession(dataDir: string, projectId: string, switchSince: string): CompletedSession | null {
	return newestCompletedSession(dataDir, projectId, switchSince);
}

/** True while a summary card of the project is live and past the point where a fold is safe: picked up, or its Complete session was pressed and the wrap-up has not closed it. */
export function hasSummaryInWrapUp(dataDir: string, projectId: string): boolean {
	for (const holder of holdersOf(dataDir, projectId)) {
		for (const card of createPendingStore({ root: scopeDirOf(dataDir, projectId, holder), dbPath: '', useDb: false }).scan()) {
			if (card.kind === 'summary' && (card.status === 'pickup' || card.completeSessionRequested)) return true;
		}
	}
	return false;
}

const holdersOf = (dataDir: string, projectId: string): string[] => projectScopes(dataDir, projectId).filter((scope) => PLAN_ID_RE.test(scope) && existsSync(scopeDirOf(dataDir, projectId, scope)));

/** True while the project or one of its plans holds a Session summary card still in Pending review (the choices of autopilot then go into it). */
export function hasUnreadSummary(dataDir: string, projectId: string): boolean {
	return unreadSummaries(dataDir, projectId, '').length > 0;
}

/** Archives each unread "Autopilot summary: N choices" review card of the project as merged into the session summary card `keep`: its choices are in that card's own section. */
function foldAutopilotSummaries(dataDir: string, projectId: string, keep: string): void {
	for (const holder of holdersOf(dataDir, projectId)) {
		const holderDir = scopeDirOf(dataDir, projectId, holder);
		const store = createPendingStore({ root: holderDir, dbPath: '', useDb: false });
		for (const card of store.scan()) {
			if (card.kind !== 'review' || card.status !== 'pending' || !/^Autopilot summary: \d+ choices? in /.test(card.title)) continue;
			if (!store.discard(card.id, { outcome: 'merged', reason: `merged into ${keep}` }).ok) continue;
			appendTraceEvent(holderDir, { trace: card.trace || newTraceId(), plan: holder, actor: 'daemon', session: null, action: 'item.merged', target: `pending:${card.id}`, detail: `merged into ${keep}`.slice(0, 190) });
		}
	}
}

/** The unread summary cards of the project and its plans, whatever switch-on wrote them, oldest first; `since` (the switch-on time) only dates a card that has no stored start. */
function unreadSummaries(dataDir: string, projectId: string, since: string): UnreadCard[] {
	const found: UnreadCard[] = [];
	for (const holder of holdersOf(dataDir, projectId)) {
		const holderDir = scopeDirOf(dataDir, projectId, holder);
		for (const card of createPendingStore({ root: holderDir, dbPath: '', useDb: false }).scan()) {
			const matched = card.kind === 'summary' && card.status === 'pending' ? TITLE_RE.exec(card.title) : null;
			const created = card.created ?? '';
			if (!matched || !Number.isFinite(Date.parse(created))) continue;
			found.push({ id: card.id, holder, holderDir, title: card.title, created, trace: card.trace ?? '', reasons: reasonsOfTitle(card.title), plans: (matched[1] ?? '').split(', ').filter((plan) => PLAN_ID_RE.test(plan)), windowFrom: card.windowFrom ?? (created < since ? created : sessionWindowStart(dataDir, projectId, since, created)), windowTo: card.windowTo ?? created });
		}
	}
	return found.sort((a, b) => a.created.localeCompare(b.created) || a.id.localeCompare(b.id));
}

/**
 * Renders `keep` again over the union of its window and plans with those of `others` (and of a new trigger), in place: its id and trace stay, its title lists the reasons in
 * order (at most three, then "…"), its body is replaced through `editPending` (the edit path of `pending.ts edit`), its screenshots are copied again, each other card is
 * archived as `merged` ("merged into <keep>") and an `item.edit` trace event records it. The window runs from the earliest start of the cards to `to`.
 */
function foldCards(options: WriteSessionSummaryOptions, file: NonNullable<ReturnType<typeof readAutopilotSwitch>>, keep: UnreadCard, others: readonly UnreadCard[], trigger: { reason?: SummaryReason; why?: string; plans?: readonly string[] }, to: string): SessionSummaryWritten {
	const { dataDir, projectId } = options;
	const cards = [...others, keep].sort((a, b) => a.created.localeCompare(b.created) || a.id.localeCompare(b.id));
	const reasons: SummaryReason[] = [];
	for (const reason of [...cards.flatMap((card) => card.reasons), ...(trigger.reason ? [trigger.reason] : [])]) if (reasons.at(-1) !== reason) reasons.push(reason);
	const scopes = [...new Set([...cards.flatMap((card) => card.plans), ...(trigger.plans ?? [])])].filter((plan) => PLAN_ID_RE.test(plan) && existsSync(scopeDirOf(dataDir, projectId, plan))).sort();
	if (scopes.length === 0) throw new Error(`${keep.id} names no plan this dashboard still has`);
	// The window starts at the earliest of the cards' own stored starts: a card archived as merged never bounds it, only a card the user marked read (inside `windowFrom`).
	const since = cards.map((card) => card.windowFrom).sort()[0] ?? file.since;
	const reason = reasons.at(-1) ?? 'all done';
	// The window ends at the latest of the end asked for and the ends stored on the cards folded together.
	const end = [to, ...cards.map((card) => card.windowTo)].sort().at(-1) ?? to;
	const rendered = renderSummary({ ...options, reason, since }, file, scopes, reason, trigger.why ?? '', end, reasons);
	if (!rendered) throw new Error(`${keep.id}'s folder is gone`);
	const store = createPendingStore({ root: keep.holderDir, dbPath: '', useDb: false });
	const edited = store.editPending(keep.id, { title: rendered.card.title, body: rendered.card.body, windowFrom: since, windowTo: end });
	if (!edited.ok) throw new Error(edited.error);
	writeProof(keep.holderDir, keep.id, rendered.copies);
	for (const other of others) {
		const archived = createPendingStore({ root: other.holderDir, dbPath: '', useDb: false }).discard(other.id, { outcome: 'merged', reason: `merged into ${keep.id}` });
		if (!archived.ok) throw new Error(`could not archive ${other.id} as merged: ${archived.error}`);
		appendTraceEvent(other.holderDir, { trace: other.trace || newTraceId(), plan: other.holder, actor: 'daemon', session: null, action: 'item.merged', target: `pending:${other.id}`, detail: `merged into ${keep.id}`.slice(0, 190) });
	}
	const why = trigger.reason ? `summary updated by ${trigger.reason}` : 'summary rendered again in the current layout';
	appendTraceEvent(keep.holderDir, { trace: keep.trace || newTraceId(), plan: keep.holder, actor: 'daemon', session: null, action: 'item.edit', target: `pending:${keep.id}`, detail: `${why}${others.length ? `; merged ${others.map((other) => other.id).join(', ')}` : ''}: ${rendered.card.title}`.slice(0, 190) });
	foldAutopilotSummaries(dataDir, projectId, keep.id);
	return { plan: keep.holder, item: keep.id, title: rendered.card.title };
}

/**
 * Renders a session summary card again in place, from the same records and the layout of today: it keeps the item's id, its trace, its reasons and its plans, and takes its
 * window from the card itself (its end is now while the session is open, else the `windowTo` stored on it, never before its created time; its start the `windowFrom` stored on it, else the end of the card the user marked read before it, else when the switch was turned on). It also folds in
 * the other unread summary cards of the same autopilot session (created since the switch was turned on): their plans and reasons join this card's, the window starts at the
 * earliest of them, and each is archived as `merged`. The body is replaced through the edit path of `pending.ts edit` (the item's edited time is set), its screenshots are
 * copied again, and a trace event records it. Only a card still in Pending review and of kind `summary` is touched; anything else throws.
 */
export function resummarizeSession(options: ResummarizeOptions): { plan: string; item: string; title: string } {
	const { dataDir, stateDir, projectId, item: id } = options;
	const file = readAutopilotSwitch(stateDir, projectId);
	if (!file) throw new Error(`project ${projectId} has no autopilot switch file: there is nothing to render a summary from`);
	for (const holder of holdersOf(dataDir, projectId)) {
		const holderDir = scopeDirOf(dataDir, projectId, holder);
		const card = createPendingStore({ root: holderDir, dbPath: '', useDb: false }).scanWithArchive((indexed) => indexed.id === id).find((entry) => entry.id === id);
		if (!card) continue;
		if (card.kind !== 'summary') throw new Error(`${id} is a ${card.kind} item, not a session summary: refused`);
		if (card.status !== 'pending') throw new Error(`${id} is no longer in Pending review (${card.status}): only a card still waiting there is rendered again`);
		if (!TITLE_RE.test(card.title)) throw new Error(`${id}'s title does not read as a session summary title: refused`);
		const created = card.created ?? '';
		if (!Number.isFinite(Date.parse(created))) throw new Error(`${id} has no valid created time to take its window from`);
		const session = unreadSummaries(dataDir, projectId, file.since);
		const self = session.find((entry) => entry.id === id) ?? { id, holder, holderDir, title: card.title, created, trace: card.trace ?? '', reasons: reasonsOfTitle(card.title), plans: (TITLE_RE.exec(card.title)?.[1] ?? '').split(', ').filter((plan) => PLAN_ID_RE.test(plan)), windowFrom: card.windowFrom ?? sessionWindowStart(dataDir, projectId, file.since, created), windowTo: card.windowTo ?? created };
		const others = session.filter((entry) => entry.id !== id);
		// An open session (the switch is on with the same `since`, so the card is among the session's) renders up to now and stores that time; an ended one up to the stored end.
		const open = file.on && session.some((entry) => entry.id === id);
		const end = open ? new Date().toISOString() : [self, ...others].flatMap((entry) => [entry.created, entry.windowTo]).sort().at(-1) ?? created;
		return foldCards({ ...options, reason: 'all done' }, file, self, others, {}, end);
	}
	throw new Error(`no session summary ${id} in the inbox of project ${projectId} or its plans`);
}

/**
 * The work the Complete session wrap-up started that is still open, one line each (empty: the card may close). Boundary: the time of the user's Complete session
 * click (`completeSessionRequested`). Open is: a task of the project or its plans that is `running` (whenever it started) or not done and touched after the click
 * (a lesson fix added or started since), and a live question or ticket card (pending or in pickup) created after the click (the lessons card, a follow-up question,
 * a lesson ticket). The click time is the reliable "since" because the server stamps it on the card and the trace line backs it.
 */
export function openWrapUpWork(dataDir: string, projectId: string, clickedAt: string): string[] {
	const open: string[] = [];
	for (const holder of holdersOf(dataDir, projectId)) {
		const holderDir = scopeDirOf(dataDir, projectId, holder);
		for (const task of readTasks(holderDir)) {
			if (task.status === 'done') continue;
			if (task.status === 'running' || task.updatedAt > clickedAt) open.push(`task ${task.id} in ${holder} (${task.status}): ${task.title}`);
		}
		for (const card of createPendingStore({ root: holderDir, dbPath: '', useDb: false }).scan()) {
			if ((card.kind === 'question' || card.kind === 'ticket') && card.status !== 'done' && card.created > clickedAt) open.push(`${card.kind} card ${card.id} in ${holder}: ${card.title}`);
		}
	}
	return open;
}

export interface CompleteSummaryOptions {
	dataDir: string;
	projectId: string;
	/** The `summary` item the user pressed Complete session on. */
	item: string;
	/** The wrap-up result (docs changed, eval line, verify verdicts, failures, open items); appended to the card as its Results section. */
	result: string;
	/** The registered main session that closes it. */
	sessionId: string;
}

/**
 * `remind.ts --complete-summary`: closes a summary card after the user's Complete session click, with the wrap-up result attached. Refused for anything but a
 * summary card of the project that carries the click's stamp and has the server's matching user trace line (`complete-session.request`, same time first in
 * its detail), so a stamp written by hand alone is not enough (a trace line is a plain file append: this guards against a lazy forgery and a mistake, not a process that writes both; the click's trust is that of the other notices, loopback and the rule that no session presses the page's buttons). One trace line records it (actor `main-session`).
 */
export function completeSummaryCard(options: CompleteSummaryOptions): { plan: string; item: string; title: string } {
	const { dataDir, projectId, item: id, result, sessionId } = options;
	const delegated = delegateRefusal("closes a summary card (the user's Complete session)");
	if (delegated) throw new Error(delegated);
	for (const holder of holdersOf(dataDir, projectId)) {
		const holderDir = scopeDirOf(dataDir, projectId, holder);
		const store = createPendingStore({ root: holderDir, dbPath: '', useDb: false });
		const card = store.readItem(id);
		if (!card) continue;
		if (card.kind !== 'summary') throw new Error(`${id} is a ${card.kind} item, not a session summary: refused`);
		if (card.status === 'done') throw new Error(`${id} is already archived`);
		if (!card.completeSessionRequested) throw new Error(`the user did not press Complete session on ${id}: only their click lets a session close it`);
		const backed = readTraceEvents(holderDir).some((event) => event.actor === 'user' && event.action === 'complete-session.request' && event.target === `pending:${id}` && (event.detail ?? '').startsWith(card.completeSessionRequested ?? '\0'));
		if (!backed) throw new Error(`${id} carries no matching Complete session click in the trace: refused`);
		const open = openWrapUpWork(dataDir, projectId, card.completeSessionRequested);
		if (open.length) throw new Error(`the wrap-up still has open work, so the card stays "Completing session" (close it only when all of it is done, then write the Results last): ${open.slice(0, 8).join('; ')}${open.length > 8 ? `; and ${open.length - 8} more` : ''}`);
		const done = store.completeSummary(id, { result });
		if (!done.ok) throw new Error(done.error);
		appendTraceEvent(holderDir, { trace: card.trace || 'tr_legacy', plan: holder, actor: 'main-session', session: sessionId || null, action: 'complete-session.done', target: `pending:${id}`, detail: `session wrap-up done, summary closed: ${card.title}`.slice(0, 190) });
		return { plan: holder, item: id, title: card.title };
	}
	throw new Error(`no summary ${id} in the inbox of project ${projectId} or its plans`);
}

/**
 * Each task's merge commit, from the merge records of these scopes (live and archived): a card autopilot kept names the sha in its reason, and a merge the
 * user approved carries its commits. A record that waits after autopilot refused it (its merge is reverted) is neither.
 */
function mergedTasks(dataDir: string, projectId: string, scopes: readonly string[], merges: readonly WindowMerge[]): Map<string, string> {
	const found: { key: string; merge: WindowMerge }[] = [];
	for (const scope of scopes) {
		const store = createPendingStore({ root: scopeDirOf(dataDir, projectId, scope), dbPath: '', useDb: false });
		for (const card of store.scanWithArchive((indexed) => indexed.kind === 'review')) {
			if (card.kind !== 'review' || !card.task) continue;
			const key = taskKey(scope, card.task);
			const said = card.outcome === 'autopilot' ? parseAutopilotReason(card.reason ?? '') : null;
			const kept = said?.kind === 'merged' ? said.sha : '';
			const refs = !kept && /^- user answer:/m.test(card.body) ? parseCommitRefs(card.commits ?? '') : null;
			// A range ends at the merge itself; its start is whatever main held before, often another merge.
			const shas = kept ? [kept] : refs?.ok ? (refs.refs.kind === 'range' ? [refs.refs.to] : refs.refs.shas) : [];
			const merge = merges.find((entry) => shas.some((sha) => entry.sha.startsWith(sha)));
			if (merge) found.push({ key, merge });
		}
	}
	found.sort((a, b) => Date.parse(a.merge.at) - Date.parse(b.merge.at));
	return new Map(found.map((entry) => [entry.key, entry.merge.sha]));
}

/**
 * Every task row of these scopes by `taskKey`, with the merge the row says it was finished with ("merged c4f2f9f3: ..."), else '': what a task that shared a
 * branch, and so has no merge record of its own, is linked by.
 */
function taskRows(dataDir: string, projectId: string, scopes: readonly string[]): [string, string][] {
	return scopes.flatMap((scope) => {
		const manifest = jsonObject(readJsonFile(path.join(scopeDirOf(dataDir, projectId, scope), 'plan.json')));
		return (manifest ? listField(manifest.tasks) : []).flatMap((entry): [string, string][] => {
			const task = jsonObject(entry);
			if (typeof task?.id !== 'string') return [];
			const sha = task.status === 'done' && typeof task.evidence === 'string' ? /^merged? ([0-9a-f]{7,40})\b/.exec(task.evidence)?.[1] : undefined;
			return [[taskKey(scope, task.id), sha ?? '']];
		});
	});
}

/**
 * `remind.ts --lessons --since <iso>`: the lessons logged in the window by the project and every plan of it (`plan.ts log lesson`, the lines the summary's
 * "Lessons learned" reads), duplicates grouped, and the ones a merge of the window already fixed marked. Git is read with fixed argv, from the main branch so
 * a worktree on another branch sees the same merges (the checkout's own history when there is none).
 */
export function windowLessons(options: { dataDir: string; projectId: string; since: string; repoRoot?: string }): WindowLesson[] {
	const { dataDir, projectId, since } = options;
	const scopes = projectScopes(dataDir, projectId);
	const logs = scopes.flatMap((scope) => readLog(scopeDirOf(dataDir, projectId, scope)).map((entry) => ({ ...entry, source: scope })));
	const entries: LessonEntry[] = logs.filter((entry) => entry.kind === 'lesson').map((entry) => ({ source: entry.source, at: entry.at, text: entry.text }));
	const fixes = logs.flatMap((entry) => {
		const fix = entry.kind === 'event' ? lessonFixOf(entry.text) : null;
		return fix ? [{ ...fix, scope: entry.source }] : [];
	});
	const repo = options.repoRoot ?? projectRoot();
	const window = since ? [`--since=${since}`] : [];
	const history = mainBranchRef(repo) ?? 'HEAD';
	// Short with git's revert.reference, so matched by prefix.
	const reverted = (git(repo, ['log', history, ...window, '--grep=^This reverts commit ', '--format=%b']) ?? '').match(/(?<=This reverts commit )[0-9a-f]{7,40}/g) ?? [];
	const merges: WindowMerge[] = (git(repo, ['log', history, '--merges', ...window, '--format=%H %cI']) ?? '').split('\n').flatMap((line) => {
		const [sha = '', at = ''] = line.trim().split(' ');
		return sha && !reverted.some((prefix) => sha.startsWith(prefix)) ? [{ sha, at }] : [];
	});
	// Improvement tasks are the project's own.
	const causes = knownImprovements(dataDir, projectId).map((known) => ({ ...known, scope: projectId }));
	const rows = taskRows(dataDir, projectId, scopes);
	const merged = new Map([...rows.filter(([, sha]) => sha), ...mergedTasks(dataDir, projectId, scopes, merges)]);
	const tasks = new Set([...rows.map(([key]) => key), ...merged.keys()]);
	return lessonsForWindow(entries, since, merges, { tasks, merged, causes, fixes });
}
