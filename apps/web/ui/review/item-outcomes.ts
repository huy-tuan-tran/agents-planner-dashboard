// The words for how a review item ended, one row per outcome, with no DOM. The item's tag (item-tags.ts), the detail page's status line
// (detail/detail-model.ts), the Archived card's note (Pending.svelte) and the tag of a decision made in chat (review-view.ts chatDecision) all
// read it. A missing part means that place says nothing of its own about the outcome. `reason` is the item's `reason` field.

import type { ItemKind, ItemOutcome } from '@agent-planner/core/types/review-items.ts';

export interface OutcomeWords {
	/** The state tag; the title gets the reason as ": <reason>", or '' with none. */
	tag?: { text: string; tone: 'answered' | 'discarded'; title: (because: string) => string };
	/** The status line of the detail page. */
	status?: (reason: string, because: string) => string;
	/** The Archived card's note; `tail` adds that archived items take no comments. */
	archived?: { note: (reason: string, because: string) => string; tail?: boolean };
	/** The user decided it in chat; `ticketOnly` for the two outcomes only a ticket has. */
	chat?: { tag: string; note: string; ticketOnly?: boolean };
}

const WORDS: Record<ItemOutcome, OutcomeWords> = {
	'user-complete': {
		tag: { text: 'completed by you, waiting to be archived', tone: 'answered', title: (because) => `You marked this item complete${because}. The main session checks it and archives it.` },
		status: (_, because) => `completed by you${because}, waiting for the main session to archive it`,
	},
	'user-closed': {
		tag: { text: 'completed by you', tone: 'answered', title: (because) => `You marked this item complete${because}` },
		status: (_, because) => `completed by you${because}`,
		archived: { note: (_, because) => `Completed by you${because}. Move it back to review to reopen it.` },
	},
	'user-read': {
		tag: { text: 'read by you', tone: 'answered', title: (because) => `You marked this summary read${because}` },
		status: (_, because) => `read by you${because}`,
	},
	'session-completed': {
		tag: { text: 'session completed', tone: 'answered', title: () => 'You pressed Complete session: the main session ran the wrap-up and closed this card with its Results' },
		status: () => 'session completed: the main session ran the wrap-up and closed it with its Results',
	},
	merged: {
		tag: { text: 'merged into a newer summary', tone: 'answered', title: (because) => `This summary was folded into another card of the same autopilot session${because}` },
		status: (_, because) => `folded into a newer session summary of the same autopilot session${because}`,
	},
	withdrawn: {
		tag: { text: 'withdrawn by creator', tone: 'discarded', title: (because) => `Withdrawn by its creator${because}` },
		status: (reason) => `withdrawn by creator: ${reason}`,
		archived: { note: (reason) => `Withdrawn by the session that created it: ${reason}. Move it back to review to bring it back.`, tail: true },
	},
	discarded: {
		tag: { text: 'discarded by you', tone: 'discarded', title: () => 'You discarded this item; the main session never saw it' },
		status: () => 'discarded by you',
		archived: { note: () => 'Discarded by you: it never went to the main session. Move it back to review to bring it back.', tail: true },
	},
	superseded: {
		tag: { text: 'superseded', tone: 'discarded', title: () => 'A follow-up review replaced this item' },
		status: () => 'superseded by a follow-up review',
	},
	closed: {
		tag: { text: 'completed by main', tone: 'answered', title: (because) => `Completed by the main session${because}` },
		status: (reason) => `completed by the main session: ${reason}`,
		archived: { note: (_, because) => `Completed by the main session${because}. Move it back to review to reopen it.` },
	},
	resolved: {
		tag: { text: 'resolved by main', tone: 'answered', title: (because) => `Resolved by the main session${because}` },
		status: (reason) => `resolved by the main session: ${reason}`,
		archived: { note: (_, because) => `Resolved by the main session${because}. Move it back to review to reopen it.` },
	},
	rejected: {
		tag: { text: 'rejected by main', tone: 'discarded', title: (because) => `Rejected by the main session${because}` },
		status: (reason) => `rejected by the main session: ${reason}`,
		archived: { note: (_, because) => `Rejected by the main session${because}. Move it back to review to reopen it.` },
	},
	'answered-in-chat': {
		status: (reason) => `answered by you in chat: "${reason}"`,
		chat: { tag: 'answered in chat', note: 'Answered by you in chat' },
	},
	'approved-in-chat': { chat: { tag: 'approved in chat', note: 'Approved by you in chat', ticketOnly: true } },
	'rejected-in-chat': { chat: { tag: 'rejected in chat', note: 'Rejected by you in chat', ticketOnly: true } },
	'handed-over': {
		tag: { text: 'handed over', tone: 'answered', title: (because) => `The new session picked everything up${because}` },
		status: (reason) => `handed over: ${reason}`,
		archived: { note: (_, because) => `The new session picked everything up${because}.` },
	},
	// Drawn elsewhere: autopilot's by the add-on (takenByAutopilot), an ask's two by its own badge (askBadge).
	autopilot: {},
	transformed: {},
	'answered-no-task': {},
};

const isOutcome = (outcome: string): outcome is ItemOutcome => Object.hasOwn(WORDS, outcome);

/** The words of an item's outcome; empty for an open item and for an outcome the page does not know (the field is text from a file). */
export const outcomeWords = (outcome: string): OutcomeWords => (isOutcome(outcome) ? WORDS[outcome] : {});

export const becauseOf = (reason: string): string => (reason ? `: ${reason}` : '');

/** The tag and note of an item the user decided in chat, or null. */
export function chatDecision(item: { kind?: ItemKind; outcome: string; reason: string }): { tag: string; note: string } | null {
	const chat = outcomeWords(item.outcome).chat;
	if (!chat || (chat.ticketOnly && item.kind !== 'ticket')) return null;
	return { tag: chat.tag, note: `${chat.note}${item.reason ? `: "${item.reason}"` : ''}.` };
}
