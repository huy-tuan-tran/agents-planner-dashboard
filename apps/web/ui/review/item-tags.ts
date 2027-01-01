// The one tag system for a review item, with no DOM: its kind tag (QUESTION, REVIEW, SUMMARY, ASK, TICKET, COMMENTS), its lane tag (Brainstorm,
// Pending review, Ready for pickup, Picked up, Archived), and its state and status tags (an ask's state, how it ended, turn into a task requested).
// Every place that shows an item's tags (the sidebar cards, the detail page header, the Traces tab) draws what this returns through ItemTags.svelte,
// so the words and the colours are the same everywhere (specs/core/data-and-inbox.md, "Item tags").

import type { InboxItem } from '../lib/types.ts';
import { REQUEST_LABEL, autopilotStopLine } from '@agent-planner/core/domain/autopilot-wait.ts';
import type { WaitedFields } from '@agent-planner/core/domain/autopilot-wait.ts';
import { becauseOf, outcomeWords } from './item-outcomes.ts';
import { askBadge, askOwnsTag, inBrainstorm, isAsk, kindLabel, kindStatus } from './review-view.ts';
import { plural } from '@agent-planner/core/domain/plural.ts';

/** `kind` is the coloured pill (its colour is `status`); the others are rounded tags in one of three tones. */
export interface ItemTag {
	role: 'kind' | 'lane' | 'state';
	text: string;
	title?: string;
	/** The pill's colour key (role `kind` only). */
	status?: string;
	/** Green for an answer or a done thing, amber while it waits, grey when dropped or only informational. */
	tone: 'answered' | 'unanswered' | 'discarded';
	/** data-ask-state for an ask's state tag, data-outcome for autopilot's. */
	data?: Record<string, string>;
}

type TagItem = Pick<InboxItem, 'status' | 'outcome' | 'reason'> & WaitedFields & { kind?: string; working?: unknown; edited?: unknown; shared?: boolean; askStatus?: string | undefined; askTransformRequested?: string };

export interface TagContext {
	/** compact (a sidebar card, its section is the lane): kind and state tags; full (the detail page): the lane tag and the item's flags too. */
	size: 'compact' | 'full';
	/** What autopilot took, the chat decision, and how many comments the user wrote: the page's own lookups, shown as the state of an item in pickup or archived with no outcome. */
	taken?: { tag: string; option?: string; note: string } | null;
	decision?: { tag: string; note: string } | null;
	comments?: number;
}

/** A card autopilot handed to the user that still waits in Pending review: a request for the user, not a routine card. */
export const isAutopilotRequest = (item: WaitedFields & { status?: string }): boolean => item.status === 'pending' && Boolean(item.autopilotWaited);

/** The line under the title ("Autopilot stopped: <reason> (rule: <id>, <verdict>)"), or null when the card is not such a request. */
export const autopilotRequestLine = (item: WaitedFields & { status?: string }): string | null => (isAutopilotRequest(item) ? autopilotStopLine(item) : null);

/** The lane an item is in: a live ask is in Brainstorm whatever its folder. */
export function laneLabel(item: Pick<InboxItem, 'status'> & { kind?: string; working?: unknown }): string {
	if (inBrainstorm(item)) return 'Brainstorm';
	if (item.status === 'pickup') return item.working ? 'Picked up (in progress)' : 'Ready for pickup';
	return item.status === 'done' ? 'Archived' : 'Pending review';
}

export const kindTag = (item: { kind?: string }): ItemTag => ({ role: 'kind', text: kindLabel(item as never), status: kindStatus(item as never), tone: 'discarded' });

/** How an item ended, in its fixed words; null while it has no outcome. */
export function outcomeTag(item: TagItem): ItemTag | null {
	const words = outcomeWords(item.outcome).tag;
	return words ? { role: 'state', text: words.text, tone: words.tone, title: words.title(becauseOf(item.reason)) } : null;
}

/** The ordered tags of an item: kind, lane (full only), then the state (an ask's state, or how it ended), then the flags. */
export function itemTags(item: TagItem, context: TagContext = { size: 'compact' }): ItemTag[] {
	const tags: ItemTag[] = [kindTag(item)];
	// Next to the kind tag, in the attention tone: the same label in the header, the list row and the banner.
	if (isAutopilotRequest(item)) tags.push({ role: 'state', text: REQUEST_LABEL, tone: 'unanswered', title: 'Autopilot is on and did not take this card: it is handed to you. The line under the title says why.', data: { 'data-autopilot-request': 'true' } });
	if (context.size === 'full') tags.push({ role: 'lane', text: laneLabel(item), tone: 'discarded' });
	if (item.shared) tags.push({ role: 'state', text: 'shared by several plans', tone: 'answered', title: "Comments on a global doc: one item shared by every plan that can see the doc. Whichever plan's main session picks it up handles it." });
	if (isAsk(item)) {
		const badge = askBadge(item);
		tags.push({ role: 'state', text: badge.tag, tone: badge.tone, title: badge.title, data: { 'data-ask-state': badge.state } });
	}
	if ((item.status === 'done' || item.status === 'pickup') && !askOwnsTag(item)) {
		const ended = outcomeTag(item);
		if (ended) tags.push(ended);
		else if (context.taken) tags.push({ role: 'state', text: `${context.taken.tag}${context.taken.option ? `: ${context.taken.option}` : ''}`, tone: 'answered', title: context.taken.note, data: { 'data-outcome': 'autopilot' } });
		else if (context.decision) tags.push({ role: 'state', text: context.decision.tag, tone: 'answered', title: context.decision.note });
		else if (context.comments !== undefined) {
			const count = context.comments;
			tags.push(
				count > 0
					? { role: 'state', text: `answered · ${plural(count, 'comment')}`, tone: 'answered', title: 'You commented on this item' }
					: { role: 'state', text: item.status === 'done' ? 'archived without an answer' : 'no comment yet', tone: 'unanswered', title: 'No comment from you on this item' },
			);
		}
	}
	if (isAsk(item) && item.status === 'pickup' && item.askTransformRequested) tags.push({ role: 'state', text: 'turn into a task requested', tone: 'unanswered', title: 'The user pressed Turn into a task; a session turns it into one when it picks the ask up.' });
	if (context.size === 'full' && item.edited) tags.push({ role: 'state', text: 'edited', tone: 'discarded', title: 'The session that created this item changed it' });
	return tags;
}

/** The tags on an ask's one-line row: the kind tag, and the state tag only when the state is not Open (Open is the default, and the Open filter above says it). */
export const askRowTags = (tags: readonly ItemTag[]): ItemTag[] => tags.filter((tag) => tag.data?.['data-ask-state'] !== 'open');
