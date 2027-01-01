// What each kind of review item looks like and which buttons it gets, one row per kind, with no DOM: a new kind needs a row here.

import type { ItemKind } from '@agent-planner/core/types/review-items.ts';
import type { ActionInput, ListFooterInput } from '../detail/detail-actions.ts';

export interface ItemKindLook {
	/** The list pill's word. */
	label: string;
	/** The detail page's heading word. */
	detailLabel: string;
	/** The pill's colour key: a review is blue, a summary has its own, every other kind waits on the user. */
	status: string;
	/** Which detail page bar it gets (a live ask gets `ask` instead). */
	actionKind: ActionInput['kind'];
	/** Which footer its card in the review list gets. */
	footerKind: ListFooterInput['kind'];
	/** A ticket is decided with Approve or Reject on the Review page, never marked complete. */
	closable: boolean;
}

const ITEM_KINDS: Record<ItemKind, ItemKindLook> = {
	question: { label: 'question', detailLabel: 'Question', status: 'waiting-user', actionKind: 'question', footerKind: 'review', closable: true },
	review: { label: 'review', detailLabel: 'Review', status: 'running', actionKind: 'review', footerKind: 'review', closable: true },
	comments: { label: 'comments', detailLabel: 'Comment batch', status: 'waiting-user', actionKind: 'comments', footerKind: 'review', closable: true },
	ticket: { label: 'Ticket', detailLabel: 'Ticket', status: 'waiting-user', actionKind: 'ticket', footerKind: 'ticket', closable: false },
	summary: { label: 'Summary', detailLabel: 'Summary', status: 'summary', actionKind: 'summary', footerKind: 'summary', closable: true },
	ask: { label: 'Ask', detailLabel: 'Ask', status: 'waiting-user', actionKind: 'review', footerKind: 'review', closable: true },
	// Closes itself once the new session picked everything up: nothing for the user to decide, so no button.
	handoff: { label: 'Handoff', detailLabel: 'Handoff', status: 'running', actionKind: 'handoff', footerKind: 'handoff', closable: false },
};

const isKnown = (kind: string): kind is ItemKind => Object.hasOwn(ITEM_KINDS, kind);

/** The row of an item's kind; a kind the page does not know reads as a review under its own name. */
export function itemKind(item: { kind?: string | undefined }): ItemKindLook {
	const kind = item.kind ?? '';
	return isKnown(kind) ? ITEM_KINDS[kind] : { ...ITEM_KINDS.review, label: kind, status: 'waiting-user' };
}
