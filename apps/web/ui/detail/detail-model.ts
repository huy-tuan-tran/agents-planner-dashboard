// What the detail page shows, with no DOM: the review item or doc a route names as one model (its title, tags, meta line, comment target,
// body and the previous / next neighbours), and the lines the review item's status and pick-up show. Pure, so it is unit tested;
// DetailPanel.svelte only draws what it returns.

import type { DocFormat } from '@agent-planner/core/types/docs.ts';
import { SHORT, formatClock } from '../lib/format.ts';
import type { DetailRoute } from '../lib/state.svelte.ts';
import type { DetailType, InboxItem, ListedDoc } from '../lib/types.ts';
import type { AssetSource, DocRenderOptions } from '../docs/doc-blocks.ts';
import { canDecideTicket, inBrainstorm, isAsk } from '../review/review-view.ts';
import { becauseOf, outcomeWords } from '../review/item-outcomes.ts';
import { itemKind } from '../review/item-kinds.ts';
import { type ItemTag, itemTags } from '../review/item-tags.ts';
import type { WaitedFields } from '@agent-planner/core/domain/autopilot-wait.ts';
import { docKey } from '../lib/links.ts';

/** "Follows up <item>" / "Follow-up: <item>": a link to another review item's detail page. */
export interface ItemLink {
	label: string;
	id: string;
	title: string;
}

/** A review item or a doc as the detail page shows it. */
export interface DetailModel {
	type: DetailType;
	id: string;
	/** Only a review item still in Pending review or Picked up can be marked complete. */
	closable?: boolean;
	/** A session summary: Complete session and Update status beside a secondary Mark read (archives it as read). */
	summary?: boolean;
	/** A session summary the user pressed Complete session on (the click's ISO time): the page shows it as completing. */
	completeSessionRequested?: string;
	label: string;
	title: string;
	meta: string[];
	tags: string[];
	/** A review item's kind, lane and state tags (review/item-tags.ts), drawn by ItemTags; none for a doc. */
	itemTags?: ItemTag[];
	/** A review item's autopilot record (the fields the page draws as "Autopilot stopped: ..." under the title). */
	autopilotWait?: WaitedFields & { status?: string };
	/** A ticket still in Pending review: the page offers Approve and Reject. */
	decidable?: boolean;
	/** The task ids a ticket improves; the page links each to its project's Tasks tab. */
	improves?: string[];
	trace: string;
	format: DocFormat;
	content: string;
	omitted: boolean | undefined;
	/** The comment target. */
	target: string;
	assets: AssetSource;
	options: DocRenderOptions;
	links?: ItemLink[];
	/** A review item linked to code (`pending.ts --commits` or `--worktree`): the page then offers its Changes view. */
	hasChanges: boolean;
	/** The previous / next thing in the same list, by its detail id. */
	prev: string | null;
	next: string | null;
}

type ReviewGroup = 'brainstorm' | 'pending' | 'pickup' | 'working' | 'done';

/** What the page says in place of a body the live snapshot left out. */
export const OMITTED_NOTE = 'This doc is not included in the live view (too many large docs). Read it with: docs.ts show <id>';

export const notFoundText = (route: DetailRoute): string => `Nothing found for ${route.type}/${route.id}. It may have been archived, removed or renamed.`;

/** What the page lists: the review items, and the docs in the order the Docs tab shows them (`listedDocs(payload)` in ui/lib/state.svelte.ts). */
export interface DetailSource {
	pending: readonly InboxItem[];
	docs: readonly ListedDoc[];
	/** The page's plan and its sub plans (an old link may name a doc about either); just the plan when left out. */
	family?: readonly string[];
}

const KIND_LABEL: Record<string, string> = { decision: 'Decision doc', report: 'Report', explainer: 'Explainer' };

// Which section of Review an item sits in; previous / next stay inside it.
const reviewGroup = (item: InboxItem): ReviewGroup => (inBrainstorm(item) ? 'brainstorm' : item.status === 'pickup' ? (item.working ? 'working' : 'pickup') : item.status);

const STUCK_AFTER_MS = 30 * 60 * 1000;

/** How the item ended, or '' while it is still open. */
export function outcomeStatus(item: InboxItem): string {
	return outcomeWords(item.outcome).status?.(item.reason, becauseOf(item.reason)) ?? '';
}

/** When the main session picked the item up, its note, and a warning once it has been quiet for 30 minutes; '' for an item nobody picked up. */
export function workingStatus(item: InboxItem, now: number): string {
	const working = item.working;
	if (!working) return '';
	const quiet = now - new Date(working.lastActivityAt || working.at).getTime() > STUCK_AFTER_MS;
	return `picked up ${formatClock(working.at)}${working.note ? `: ${working.note}` : ''}${quiet ? ' · no activity for 30+ min (stuck?)' : ''}`;
}

// "Follows up <item>" on a follow-up and "Follow-ups: <items>" on the item it follows, each a link to that item's detail page.
function itemLinks(item: InboxItem, items: readonly InboxItem[]): ItemLink[] {
	const links: ItemLink[] = [];
	const target = item.follows ? items.find((entry) => entry.id === item.follows) : null;
	if (item.follows) links.push({ label: 'Follows up', id: item.follows, title: target?.title ?? item.follows });
	for (const entry of items) {
		if (entry.follows !== item.id) continue;
		links.push({ label: item.outcome === 'superseded' && item.reason === entry.id ? 'Superseded by' : 'Follow-up', id: entry.id, title: entry.title });
	}
	return links;
}

/** Is a doc about one of these plans: a plan doc of one, or a task doc of one's task? A global or project-wide doc is about none. */
const aboutAny = (doc: Pick<ListedDoc, 'target' | 'plan' | 'task'>, plans: readonly string[]): boolean => (doc.target === 'plan' && plans.includes(doc.plan)) || (doc.target === 'task' && plans.includes(doc.task.split(':')[0] ?? ''));

/**
 * An old deep link to a doc a move renamed (a plan joining a project whose folder already had the name): the doc records
 * `movedFrom: <plan>/<old name>`, so `/plan/<plan>#docs/<old name>` (or the old id) still finds it. Only a doc about the page's plan (or its
 * sub plans) counts: movedFrom is text in the file, and a global or project-wide doc, which any session writes, must not take a plan's link.
 */
function movedHere(doc: Pick<ListedDoc, 'movedFrom' | 'target' | 'plan' | 'task'>, ref: string, planId: string, family: readonly string[]): boolean {
	const [plan = '', name = ''] = (doc.movedFrom ?? '').split('/');
	const onProjectPage = planId.startsWith('project:');
	return Boolean(name) && (onProjectPage ? doc.target === 'plan' || doc.target === 'task' : plan === planId && aboutAny(doc, family)) && (name === ref || name.replace(/\.(md|html)$/, '') === ref);
}

/** The route's thing as one model the page renders, or null when it does not exist (any more). `planId` is the plan the page shows. */
export function detailModel(route: DetailRoute, source: DetailSource, planId: string, now = Date.now()): DetailModel | null {
	if (route.type === 'docs') {
		const list = source.docs;
		const family = source.family ?? [planId];
		const named = list.findIndex((doc) => docKey(doc) === route.id || doc.name === route.id || doc.id === route.id);
		const moved = list.findIndex((doc) => movedHere(doc, route.id, planId, family));
		// The doc that has the name wins when it is about this plan, and everywhere on the project page. On a plan page an old link otherwise
		// means that plan's renamed doc, even where the name now belongs to a project-wide or global doc the page shows.
		const namedWins = named !== -1 && (planId.startsWith('project:') || aboutAny(list[named] ?? { target: 'global', plan: '', task: '' }, family));
		const at = namedWins || moved === -1 ? named : moved;
		const doc = list[at];
		if (!doc) return null;
		const previous = list[at - 1];
		const following = list[at + 1];
		const task = doc.target === 'task' ? (doc.task.startsWith(`${planId}:`) ? doc.task.split(':')[1] : doc.task) : '';
		return {
			type: 'docs',
			id: docKey(doc),
			label: KIND_LABEL[doc.kind] ?? 'Doc',
			title: doc.title,
			meta: [doc.created ? `saved ${formatClock(doc.created)}` : `edited ${formatClock(doc.updatedAt)}`, doc.edited ? `edited ${formatClock(doc.edited)}` : '', doc.session ? `session ${SHORT(doc.session)}` : ''],
			tags: [doc.format ?? 'md', task ? `task ${task}` : '', doc.target === 'global' ? (doc.related.length ? `global: ${doc.related.join(', ')}` : 'global: all plans') : ''],
			trace: doc.trace,
			format: doc.format ?? 'md',
			content: doc.content,
			omitted: doc.bodyOmitted,
			target: docKey(doc),
			assets: { kind: doc.target === 'global' ? 'global' : 'doc', stem: doc.id, plan: doc.storedOn },
			options: {},
			hasChanges: false,
			prev: previous ? docKey(previous) : null,
			next: following ? docKey(following) : null,
		};
	}
	const items = source.pending;
	const item = items.find((entry) => entry.id === route.id);
	if (!item) return null;
	const group = reviewGroup(item);
	const peers = items.filter((entry) => reviewGroup(entry) === group);
	const at = peers.findIndex((entry) => entry.id === item.id);
	return {
		type: 'review',
		id: item.id,
		closable: itemKind(item).closable && (item.status === 'pending' || (item.status === 'pickup' && item.outcome !== 'user-complete')),
		label: itemKind(item).detailLabel,
		...(item.kind === 'summary' ? { summary: true, ...(item.completeSessionRequested ? { completeSessionRequested: item.completeSessionRequested } : {}) } : {}),
		title: item.title,
		meta: [outcomeStatus(item), workingStatus(item, now), `created ${formatClock(item.created)}`, item.edited ? `edited ${formatClock(item.edited)}` : '', item.session ? `session ${SHORT(item.session)}` : ''],
		tags: [item.task ? `task ${item.task}` : ''],
		itemTags: itemTags(item, { size: 'full' }),
		autopilotWait: item,
		decidable: canDecideTicket(item),
		improves: item.kind === 'ticket' ? [...(item.improves ?? [])] : undefined,
		trace: item.trace,
		format: 'md',
		content: item.body,
		omitted: false,
		target: `pending:${item.id}`,
		assets: { kind: 'attachment', stem: item.id },
		// An archived item takes no comments (move it back to review first); otherwise rows and the whole item can be commented.
		options: { readOnly: item.status === 'done', ...(item.kind === 'handoff' && { marksAdded: true }) },
		links: itemLinks(item, items),
		hasChanges: Boolean(item.commits || item.worktree),
		prev: peers[at - 1]?.id ?? null,
		next: peers[at + 1]?.id ?? null,
	};
}

/** The meta line under the title: the parts that have something to say, joined. */
export const metaLine = (model: DetailModel): string => model.meta.filter(Boolean).join(' · ');
