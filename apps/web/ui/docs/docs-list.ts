// The Docs tab as it shows: its filters, and each doc's row (title, what it follows, dates, counts and the summary line). Pure, so it is
// unit tested; DocsTab.svelte only renders what it returns.

import type { Comment } from '@agent-planner/core/types/comments.ts';
import { formatClock, relativeTime } from '../lib/format.ts';
import { summaryOf } from '../lib/markdown.ts';
import type { ListedDoc } from '../lib/types.ts';
import type { AssetSource } from './doc-blocks.ts';
import { plural } from '@agent-planner/core/domain/plural.ts';

/** A Docs tab filter: its name, its label and which docs it keeps. */
export interface DocFilter {
	name: string;
	label: string;
	keeps: (doc: ListedDoc) => boolean;
}

export const SHOW_ALL: DocFilter = { name: 'all', label: 'All', keeps: () => true };

export const DOC_FILTERS: readonly DocFilter[] = [
	SHOW_ALL,
	{ name: 'plan', label: 'Plan', keeps: (doc) => doc.target === 'plan' },
	{ name: 'task', label: 'Tasks', keeps: (doc) => doc.target === 'task' },
	{ name: 'global', label: 'Global', keeps: (doc) => doc.target === 'global' },
	{ name: 'project', label: 'Project docs', keeps: (doc) => doc.target === 'project' },
	{ name: 'report', label: 'Reports', keeps: (doc) => doc.kind === 'report' },
];

export const filterNamed = (name: string): DocFilter => DOC_FILTERS.find((filter) => filter.name === name) ?? SHOW_ALL;

/**
 * What a doc follows, as its chip says it: "task 3-2" (a task of another plan: "task sub:1-1"), "global", "project" (a project-wide doc),
 * "plan <id>" (another plan's doc, on a project page) or nothing (the plan itself).
 */
export function followsChip(doc: Pick<ListedDoc, 'target' | 'task' | 'related'> & Partial<Pick<ListedDoc, 'plan'>>, plan: string): string {
	if (doc.target === 'task') return `task ${doc.task.startsWith(`${plan}:`) ? doc.task.slice(plan.length + 1) : doc.task}`;
	if (doc.target === 'global') return doc.related?.length ? 'global' : 'global, all plans';
	if (doc.target === 'project') return 'project';
	if (doc.plan && doc.plan !== plan) return `plan ${doc.plan}`;
	return '';
}

/** The filter buttons a list shows: "Project docs" only where there are some. */
export const docFiltersFor = (docs: readonly ListedDoc[]): DocFilter[] => DOC_FILTERS.filter((filter) => filter.name !== 'project' || docs.some(filter.keeps));

/** A heading of the Docs tab and the docs under it; `label` '' is the plan's own (no heading). */
export interface DocGroup {
	key: string;
	label: string;
	docs: ListedDoc[];
}

/** The plan a doc of a project's folder is about: a plan doc's plan, a task doc's task's plan; '' for any other. */
const planOfDoc = (doc: ListedDoc): string => (doc.target === 'plan' ? doc.plan : doc.target === 'task' ? (doc.task.split(':')[0] ?? '') : '');

/**
 * The Docs tab's groups, in order. A project page (`page` is `project:<id>`): the project docs, then the docs of each plan (by its id, sorted),
 * then the global docs. A plan page: its own docs (no heading) and the global ones, then, for a plan in a project, the
 * "Project docs" group. Empty groups are left out.
 */
export function docGroups(docs: readonly ListedDoc[], page: string): DocGroup[] {
	const groups: DocGroup[] = [];
	const add = (key: string, label: string, list: ListedDoc[]) => {
		if (list.length) groups.push({ key, label, docs: list });
	};
	if (page.startsWith('project:')) {
		add('project', 'Project docs', docs.filter((doc) => doc.target === 'project'));
		const plans = [...new Set(docs.map(planOfDoc).filter(Boolean))].sort();
		for (const plan of plans) add(`plan:${plan}`, `Plan ${plan}`, docs.filter((doc) => doc.target !== 'project' && doc.target !== 'global' && planOfDoc(doc) === plan));
		add('global', 'Global docs', docs.filter((doc) => doc.target === 'global'));
		return groups;
	}
	add('plan', '', docs.filter((doc) => doc.target !== 'project'));
	add('project', 'Project docs', docs.filter((doc) => doc.target === 'project'));
	return groups;
}

/** `command` is the docs CLI as the page names it (`cli('docs', plan)`). */
export const emptyDocsText = (command: string): string => `No docs yet. The main session stores them with: ${command} add --title "..." --body-file <path> [--kind report|explainer] [--task <id>] --trace new (add --global instead of --plan for a doc about no single plan).`;

export const NO_DOCS_OF_KIND = 'No docs of this kind.';

/** How many comments a target holds, and how many of them are open. */
export function countComments(comments: readonly Comment[], target: string): { total: number; open: number } {
	const mine = comments.filter((comment) => comment.doc === target);
	return { total: mine.length, open: mine.filter((comment) => comment.status === 'open').length };
}

/** The line under a row's title: its dates, then its comment and image counts, joined with " · ". */
export function metaLine(meta: readonly string[], totalComments: number, imageCount: number): string {
	return [...meta, totalComments ? plural(totalComments, 'comment') : '', imageCount ? plural(imageCount, 'image') : ''].filter(Boolean).join(' · ');
}

export const BODY_OMITTED_SUMMARY = 'Not included in the live view (too many large docs): open it to read it with docs.ts show';
export const HTML_ROW_NOTE = 'An HTML page: open the detail view to see it (it is shown in a locked frame).';

export interface DocRowView {
	/** The key a detail link and the row's preview state use: `docs:<docKey>`. */
	key: string;
	id: string;
	title: string;
	meta: string;
	tags: string[];
	openComments: number;
	summary: string;
	assets: AssetSource;
}

/** `id` is the doc's key (`docKey(doc)`: its name, or `global:<name>`); `now` is the clock (a number of milliseconds), so a test names it. */
export function docRowView(doc: ListedDoc, id: string, comments: readonly Comment[], plan: string, now: number): DocRowView {
	const counts = countComments(comments, id);
	const edited = doc.edited ? `edited ${formatClock(doc.edited)}` : '';
	const dated = doc.created ? formatClock(doc.created) : `edited ${relativeTime(now - new Date(doc.updatedAt).getTime())}`;
	return {
		key: `docs:${id}`,
		id,
		title: doc.title,
		meta: metaLine([dated, edited], counts.total, doc.assetCount ?? 0),
		tags: [doc.format ?? 'md', doc.kind === 'decision' ? '' : doc.kind, followsChip(doc, plan)].filter(Boolean),
		openComments: counts.open,
		summary: doc.bodyOmitted ? BODY_OMITTED_SUMMARY : doc.format === 'html' ? 'HTML page' : summaryOf(doc.content),
		assets: { kind: doc.target === 'global' ? 'global' : 'doc', stem: doc.id, plan: doc.storedOn },
	};
}
