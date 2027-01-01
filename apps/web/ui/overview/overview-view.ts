// What the Overview tab shows, decided without the DOM: the plan status view (the generated plan-status.md), the working tree (live git),
// the key findings and the activity log. OverviewTab.svelte renders these.

import type { Comment } from '@agent-planner/core/types/comments.ts';
import type { Finding, StateLogEntry } from '@agent-planner/core/types/plans.ts';
import { relativeTime } from '../lib/format.ts';
import type { GitSnapshot, ListedDoc } from '../lib/types.ts';
import { plural } from '@agent-planner/core/domain/plural.ts';

/** `label[key]`, or the key itself when the map does not know it. */
export const labelled = (labels: Readonly<Record<string, string>>, key: string): string => labels[key] || key;

// --- working tree (live git) ----------------------------------------------

/** One file of `git diff --stat`: `changes` the count git prints, `plus` / `minus` the lengths of its +/- bar. */
export interface DiffRow {
	path: string;
	changes: string;
	plus: number;
	minus: number;
}

export function parseDiffStat(diffStat: string | undefined): DiffRow[] {
	const lines = (diffStat || '').split('\n').filter((line) => line.includes('|'));
	return lines.map((line) => {
		const match = line.match(/^\s*(.+?)\s*\|\s*(\d+)\s*(\+*)(-*)/);
		if (!match) return { path: line.trim(), changes: '', plus: 0, minus: 0 };
		const [, path = '', changes = '', plus = '', minus = ''] = match;
		return { path, changes, plus: plus.length, minus: minus.length };
	});
}

// The part of `git status --short` the diff table does not already list (untracked files, mostly). A long path is shortened in the diffstat to
// ".../name", so a status path also counts as listed when it ends with that tail.
export function statusNotInDiff(statusLines: string[], diffRows: DiffRow[]): string[] {
	const listed = (path: string) => diffRows.some((row) => row.path === path || (row.path.startsWith('...') && path.endsWith(row.path.slice(3))));
	return statusLines.filter((line) => !listed((line.slice(3).split(' -> ').at(-1) ?? '').trim()));
}

export interface ChangesView {
	/** The chip beside the heading: "3 files · 5s ago", or just the age. */
	updated: string;
	/** Set when there is nothing to list: git's error, or "clean". */
	message: string;
	rows: DiffRow[];
	/** Untracked files and other lines the diff table does not list. */
	extra: string[];
	extraTitle: string;
}

export function changesView(git: Partial<GitSnapshot>, now: number): ChangesView {
	const age = git.updatedAt ? relativeTime(now - new Date(git.updatedAt).getTime()) : '--';
	if (git.error) return { updated: age, message: `git is unavailable right now: ${git.error}`, rows: [], extra: [], extraTitle: '' };
	const statusLines = (git.status || '').split('\n').filter(Boolean);
	const rows = parseDiffStat(git.diffStat);
	const fileCount = Math.max(statusLines.length, rows.length);
	const updated = fileCount ? `${plural(fileCount, 'file')} · ${age}` : age;
	if (statusLines.length === 0 && rows.length === 0) return { updated, message: 'Working tree is clean -- no pending changes.', rows, extra: [], extraTitle: '' };
	// The diff table lists every changed file already; only what it cannot show (untracked files) is added.
	const extra = statusNotInDiff(statusLines, rows);
	return { updated, message: '', rows, extra, extraTitle: rows.length ? 'Not in the diff (untracked)' : 'git status --short' };
}

// --- plan (generated plan-status.md, grouped by wave/phase) -----------------

/** One task row of the generated plan-status.md table. */
export interface PlanStatusRow {
	id: string;
	title: string;
	owner: string;
	status: string;
	ready: string;
	evidence: string;
}

export interface PlanStatusGroup {
	label: string;
	rows: PlanStatusRow[];
}

// Parses the fixed table shape plan.ts writes (see apps/cli/src/plan-store.ts renderPlanMarkdown): a `## <wave or phase>` heading per group,
// each followed by a `| Task | Title | Owner | Status | Ready | Evidence |` table. Parsed by hand (not via parseMarkdown) so status/ready/evidence
// land in their own styled cells instead of generic table markup.
export function parsePlanStatusDoc(content: string): { summaryLine: string; groups: PlanStatusGroup[] } {
	const rowPattern = /^\|\s*(.+?)\s*\|\s*(.+?)\s*\|\s*(.+?)\s*\|\s*(.+?)\s*\|\s*(.+?)\s*\|\s*(.+?)\s*\|\s*$/;
	const groups: PlanStatusGroup[] = [];
	let current: PlanStatusGroup | null = null;
	let summaryLine = '';
	for (const line of content.split('\n')) {
		const heading = /^##\s+(.+)$/.exec(line);
		if (heading) {
			current = { label: heading[1] ?? '', rows: [] };
			groups.push(current);
			continue;
		}
		if (!current && /^Ready:/.test(line)) {
			summaryLine = line;
			continue;
		}
		const row = rowPattern.exec(line);
		if (!row || !current) continue;
		const [, id = '', title = '', owner = '', status = '', ready = '', evidence = ''] = row;
		if (id === 'Task' || /^-+$/.test(id)) continue;
		current.rows.push({ id, title, owner, status, ready, evidence: evidence.replace(/^`|`$/g, '') });
	}
	return { summaryLine, groups };
}

export interface PlanGroupView {
	/** "Phase 1 (2/5 done)". */
	title: string;
	rows: PlanStatusRow[];
}

export interface PlanView {
	/** The chip beside the heading: "3 ready". */
	readyChip: string;
	/** Set when there is no table to show: the doc is missing, or it lists no task. */
	message: string;
	summaryLine: string;
	/** "<plan>'s docs/plan-status.md · edited 5m ago". */
	meta: string;
	groups: PlanGroupView[];
}

/** `command` is the CLI line that generates the doc (shown when it is missing). */
export function planView(doc: Pick<ListedDoc, 'name' | 'content' | 'updatedAt'> | undefined, planId: string, command: string, now: number): PlanView {
	if (!doc) return { readyChip: '0 ready', message: `Run \`${command} status\` (or \`set\`/\`log\`) once to generate docs/plan-status.md.`, summaryLine: '', meta: '', groups: [] };
	const { summaryLine, groups } = parsePlanStatusDoc(doc.content);
	const ready = groups.reduce((sum, group) => sum + group.rows.filter((row) => row.ready === 'ready').length, 0);
	return {
		readyChip: `${ready} ready`,
		message: groups.length === 0 ? 'No tasks in plan.json yet.' : '',
		summaryLine,
		meta: `${planId}'s docs/${doc.name} · edited ${relativeTime(now - new Date(doc.updatedAt).getTime())}`,
		groups: groups.map((group) => ({ title: `${group.label} (${group.rows.filter((row) => row.status === 'done').length}/${group.rows.length} done)`, rows: group.rows })),
	};
}

/** The Ready column: "ready", or "--". */
export const readyText = (ready: string): string => (ready === 'ready' ? 'ready' : '--');

// --- findings -------------------------------------------------------------

/** What a comment on a finding is addressed to: findings have no ids in state.json, so the list index names them (the server uses the same). */
export const findingTarget = (index: number): string => `state:findings:${index}`;
export const findingKey = (index: number): string => `finding:${index}`;
export const FINDINGS_PREFIX = 'state:findings:';
export const FINDINGS_ORPHAN_TITLE = 'Comments on findings that changed or were removed';

export interface FindingRow {
	index: number;
	title: string;
	severity: string;
	detail: string;
	target: string;
	key: string;
	/** What the comment quotes: the title's first 120 characters. */
	quote: string;
	comments: Comment[];
}

export interface FindingsView {
	rows: FindingRow[];
	/** The comments no finding on the list claims (their finding changed or was removed). */
	orphans: Comment[];
}

const SEVERITY_ORDER: Record<string, number> = { blocker: 0, info: 1, win: 2 };

/** Blockers first, then info, then wins (display only: a finding's number stays its place in state.json). `comments` are those on any finding. */
export function findingsView(findings: readonly Finding[], comments: readonly Comment[]): FindingsView {
	const sorted = findings.map((finding, index) => ({ finding, index })).sort((a, b) => (SEVERITY_ORDER[a.finding.severity] ?? 9) - (SEVERITY_ORDER[b.finding.severity] ?? 9));
	const placed = new Set<string>();
	const rows = sorted.map(({ finding, index }): FindingRow => {
		const title = finding.title || 'Untitled finding';
		const target = findingTarget(index);
		const mine = comments.filter((comment) => comment.doc === target && (!comment.quote || title.startsWith(comment.quote.slice(0, 120))));
		for (const comment of mine) placed.add(comment.id);
		return { index, title, severity: finding.severity || 'info', detail: finding.detail ?? '', target, key: findingKey(index), quote: title.slice(0, 120), comments: mine };
	});
	return { rows, orphans: comments.filter((comment) => !placed.has(comment.id)) };
}

// --- activity log -----------------------------------------------------------

export interface LogRow {
	at: string;
	kind: string;
	text: string;
}

/** Newest first. */
export function logRows(log: readonly StateLogEntry[]): LogRow[] {
	return log
		.slice()
		.sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime())
		.map((entry) => ({ at: entry.at, kind: entry.kind || 'event', text: entry.text || '' }));
}
