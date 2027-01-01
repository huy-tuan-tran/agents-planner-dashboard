// The Projects & storage card's view model (GET /api/storage): the compact rows, the total line and the detail panel of the dashboard and of each
// project. Pure: it decides every row, its order, its size text and its bar; StorageCard.svelte only draws what it returns.

import { projectHref } from '../project/project-view.ts';
import type { StoragePart, StoragePartKey, StorageProject, StorageRepo, StorageResponse } from '../lib/types.ts';
import { plural } from '@agent-planner/core/domain/plural.ts';

export const PART_LABEL: Record<StoragePartKey, string> = {
	attachments: 'Attachments',
	docs: 'Docs',
	archive: 'Done and archive',
	library: 'Library and databases',
	logs: 'Logs',
	board: 'Board files',
	brainstorm: 'Brainstorm workspace',
	plans: 'Plans',
	global: 'Global docs and items',
	runtime: 'Runtime (.runtime)',
	deleted: 'Deleted projects',
	other: 'Other',
};

const UNITS = ['B', 'KB', 'MB', 'GB', 'TB'];

/** A size as a short text: "0 B", "512 B", "1.4 KB", "29 MB" (one decimal below 10, none from 10). */
export function formatBytes(bytes: number): string {
	let value = Math.max(0, bytes);
	let unit = 0;
	while (value >= 1024 && unit < UNITS.length - 1) {
		value /= 1024;
		unit += 1;
	}
	const digits = unit === 0 || value >= 10 ? 0 : 1;
	return `${value.toFixed(digits)} ${UNITS[unit]}`;
}

/** A measured size: a walk stopped by its caps read only part of the folder, so its size is "at least". */
export const sizeText = (bytes: number, truncated: boolean): string => `${truncated ? '≥ ' : ''}${formatBytes(bytes)}`;

const filesText = (files: number): string => plural(files, 'file', 'files', files.toLocaleString('en-US'));
const share = (bytes: number, total: number): number => (total > 0 ? Math.min(1, Math.max(0, bytes / total)) : 0);

export interface CompactRow {
	id: string;
	title: string;
	href: string;
	status: StorageProject['status'];
	statusText: string;
	sizeText: string;
	/** 0 to 1: the project's share of the dashboard's data folder. */
	share: number;
}

export interface CompactView {
	/** "Dashboard 29 MB · 3 projects". */
	totalLine: string;
	/** True while a walk runs (before the first one ends, no row is drawn). */
	measuring: boolean;
	statusLine: string;
	rows: CompactRow[];
	others: { name: string; sizeText: string }[];
	othersTitle: string;
}

const STATUS_TEXT: Record<StorageProject['status'], string> = { active: 'active', done: 'done (archived)' };

/** The rows: active projects first, then done ones, each biggest first (a tie by title). */
export function compactView(reply: StorageResponse | null, now: number = Date.now()): CompactView {
	if (!reply || reply.measuredAt === null) {
		return { totalLine: 'Measuring…', measuring: true, statusLine: 'Measuring…', rows: [], others: [], othersTitle: '' };
	}
	const ordered = [...reply.projects].sort((a, b) => Number(a.status === 'done') - Number(b.status === 'done') || b.bytes - a.bytes || a.title.localeCompare(b.title));
	const count = reply.projects.length;
	return {
		totalLine: `Dashboard ${sizeText(reply.dashboard.bytes, reply.dashboard.truncated)} · ${plural(count, 'project')}`,
		measuring: reply.state !== 'fresh',
		statusLine: measuredLine(reply, now),
		rows: ordered.map((project) => ({
			id: project.id,
			title: project.title,
			href: projectHref(project.id),
			status: project.status,
			statusText: STATUS_TEXT[project.status],
			sizeText: sizeText(project.bytes, project.truncated),
			share: share(project.bytes, reply.dashboard.bytes),
		})),
		others: reply.others.map((other) => ({ name: other.name, sizeText: sizeText(other.bytes, other.truncated) })),
		othersTitle: `Other dashboards (${reply.others.length})`,
	};
}

/** "Measured 3 min ago", "Measuring…" (no walk ended yet), "Updating…" (a walk runs over current numbers) or "Out of date, updating…". */
export function measuredLine(reply: StorageResponse, now: number): string {
	if (reply.state === 'stale') return 'Out of date, updating…';
	if (reply.state === 'measuring') return reply.measuredAt ? 'Updating…' : 'Measuring…';
	if (!reply.measuredAt) return 'Measuring…';
	const minutes = Math.max(0, Math.round((now - Date.parse(reply.measuredAt)) / 60_000));
	const when = minutes < 1 ? 'just now' : minutes < 60 ? `${minutes} min ago` : `${Math.round(minutes / 60)} h ago`;
	return `Measured ${when}`;
}

export interface PartRow {
	key: StoragePartKey;
	label: string;
	sizeText: string;
	filesText: string;
	/** 0 to 1 of the scope's total. */
	share: number;
}

export interface RepoRow {
	name: string;
	home: boolean;
	checkoutText: string;
	gitText: string;
	state: StorageRepo['state'];
}

export interface GrowthRow {
	month: string;
	attachmentsText: string;
	archiveText: string;
	/** 0 to 1 of the biggest month. */
	share: number;
}

export interface DetailView {
	/** `dashboard`, or a project's id. */
	scope: string;
	title: string;
	totalText: string;
	filesText: string;
	parts: PartRow[];
	repos: RepoRow[];
	growth: GrowthRow[];
	/** False until the data-lifecycle feature says it exists: the "Prune old data..." link shows only then. */
	canPrune: boolean;
	measuredLine: string;
	measuring: boolean;
}

const partRows = (parts: readonly StoragePart[], total: number): PartRow[] =>
	[...parts]
		.sort((a, b) => b.bytes - a.bytes || a.key.localeCompare(b.key))
		.map((part) => ({ key: part.key, label: PART_LABEL[part.key], sizeText: formatBytes(part.bytes), filesText: filesText(part.files), share: share(part.bytes, total) }));

/** The detail panel of the whole dashboard (`scope` 'dashboard') or of one project; null for a project the reply does not hold. */
export function detailView(reply: StorageResponse | null, scope: string, now: number = Date.now()): DetailView | null {
	if (!reply || reply.measuredAt === null) return null;
	const line = measuredLine(reply, now);
	const measuring = reply.state !== 'fresh';
	if (scope === 'dashboard') {
		return {
			scope,
			title: reply.name ? `Dashboard ${reply.name}` : 'Dashboard',
			totalText: sizeText(reply.dashboard.bytes, reply.dashboard.truncated),
			filesText: filesText(reply.dashboard.files),
			parts: partRows(reply.dashboard.parts, reply.dashboard.bytes),
			repos: [],
			growth: [],
			canPrune: reply.canPrune,
			measuredLine: line,
			measuring,
		};
	}
	const project = reply.projects.find((entry) => entry.id === scope);
	if (!project) return null;
	const biggest = Math.max(0, ...project.growth.map((month) => month.attachments + month.archive));
	const repoText = (repo: StorageRepo, bytes: number): string => (repo.state === 'ok' ? sizeText(bytes, repo.truncated) : repo.state === 'measuring' ? 'measuring…' : 'not measured');
	return {
		scope,
		title: project.title,
		totalText: sizeText(project.bytes, project.truncated),
		filesText: filesText(project.files),
		parts: partRows(project.parts, project.bytes),
		repos: project.repos.map((repo) => ({ name: repo.name, home: repo.home, state: repo.state, checkoutText: repoText(repo, repo.checkoutBytes), gitText: repoText(repo, repo.gitBytes) })),
		growth: project.growth.map((month) => ({ month: month.month, attachmentsText: formatBytes(month.attachments), archiveText: formatBytes(month.archive), share: share(month.attachments + month.archive, biggest) })),
		canPrune: reply.canPrune,
		measuredLine: line,
		measuring,
	};
}

/** The scopes the detail panel's picker offers: the dashboard, then each project in the card's order. */
export const detailScopes = (reply: StorageResponse | null): { scope: string; label: string }[] => (reply ? [{ scope: 'dashboard', label: 'Dashboard' }, ...compactView(reply).rows.map((row) => ({ scope: row.id, label: row.title }))] : []);
