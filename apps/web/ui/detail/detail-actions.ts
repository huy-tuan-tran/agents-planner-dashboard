// The detail page's one action bar, with no DOM: which buttons a card shows and in which place. Every kind uses the same order, left to right:
// Comment on this item (drawn first, on the left), then on the right Delete (the one destructive action, quiet, apart), the secondary buttons, and
// the one primary last. The controls (CloseControl, TicketDecision, TransformAskButton, AskDeleteControls, SummaryActions) draw their own buttons
// and confirm steps in that row, each asking this plan for its place (`placementOf`). Pure, so it is unit tested; specs/core/overview.md,
// "Detail page and deep links".

export type ActionId = 'discard' | 'to-brainstorm' | 'delete' | 'keep' | 'confirm-delete' | 'reject' | 'status' | 'mark-complete' | 'mark-ready' | 'reopen' | 'turn-into-task' | 'approve' | 'complete-session';
export type ActionSlot = 'danger' | 'secondary' | 'primary';

/** One button of the bar and the slot it sits in. */
export interface PlannedAction {
	id: ActionId;
	slot: ActionSlot;
}

/** The bar's buttons in the order they are drawn and tabbed to (after Comment). */
export type ActionPlan = readonly PlannedAction[];

/** What decides the buttons of a card. */
export interface ActionInput {
	kind: 'review' | 'question' | 'ticket' | 'summary' | 'ask' | 'comments' | 'handoff';
	/** The item can be marked complete (or, for a summary, completed or read). */
	closable: boolean;
	/** A ticket that still waits for Approve or Reject. */
	decidable: boolean;
	/** A summary the user pressed Complete session on: the row shows that it is completing instead of the buttons. */
	completing: boolean;
	/** A live ask in Brainstorm (status not done). */
	askLive: boolean;
	askStatus?: string | undefined;
	/** A question or review still in Pending review: its detail bar offers Move to Brainstorm as a secondary button (the list row does not: it keeps one line). */
	canMoveToBrainstorm?: boolean;
	/** The ask is waiting in pickup for a Turn into a task request. */
	transformRequested: boolean;
	/** The ask is still waiting in Pending review (Delete and the delete request only work there). */
	askPending: boolean;
}

// Within a slot, buttons keep this order (Keep and Reject first, the status helpers, then the closing buttons).
const RANK: Record<ActionId, number> = { discard: 0, 'to-brainstorm': 1, delete: 0, keep: 0, reject: 1, status: 2, 'mark-complete': 3, 'mark-ready': 4, reopen: 4, 'turn-into-task': 5, 'confirm-delete': 5, approve: 5, 'complete-session': 5 };
const SLOT_RANK: Record<ActionSlot, number> = { danger: 0, secondary: 1, primary: 2 };

const sorted = (actions: PlannedAction[]): ActionPlan => [...actions].sort((a, b) => SLOT_RANK[a.slot] - SLOT_RANK[b.slot] || RANK[a.id] - RANK[b.id]);

/** The buttons of a card, in the bar's order; empty when the card has no action of its own (the Comment button is always the bar's first). */
export function detailActions(input: ActionInput): ActionPlan {
	if (input.kind === 'summary') {
		if (!input.closable || input.completing) return [];
		return [
			{ id: 'status', slot: 'secondary' },
			{ id: 'complete-session', slot: 'primary' },
		];
	}
	if (input.kind === 'ticket') {
		if (!input.decidable) return [];
		return [
			{ id: 'reject', slot: 'secondary' },
			{ id: 'approve', slot: 'primary' },
		];
	}
	if (input.kind === 'ask' && input.askLive) {
		const out: PlannedAction[] = [];
		const deleteWorks = input.askPending && !input.transformRequested;
		if (input.askStatus === 'delete-requested') {
			// A delete the Brainstorm session asked for waits for the user: Keep or Confirm delete first, so nothing else closes the card.
			if (deleteWorks) out.push({ id: 'keep', slot: 'secondary' }, { id: 'confirm-delete', slot: 'primary' });
			return sorted(out);
		}
		const canTurn = !input.transformRequested && (input.askStatus === undefined || input.askStatus === 'open' || input.askStatus === 'ready');
		if (deleteWorks) out.push({ id: 'delete', slot: 'danger' });
		if (input.closable) out.push({ id: 'mark-complete', slot: canTurn ? 'secondary' : 'primary' });
		if (canTurn) out.push({ id: input.askStatus === 'ready' ? 'reopen' : 'mark-ready', slot: 'secondary' }, { id: 'turn-into-task', slot: 'primary' });
		return sorted(out);
	}
	const rest: PlannedAction[] = input.closable ? [{ id: 'mark-complete', slot: 'primary' }] : [];
	if (input.canMoveToBrainstorm && (input.kind === 'question' || input.kind === 'review')) rest.push({ id: 'to-brainstorm', slot: 'secondary' });
	return sorted(rest);
}

/**
 * The buttons of a live ask in the review list: the places of its detail page without Mark complete, and without Mark ready or Reopen, which stay
 * on the detail page so the row keeps one line in the 312 px sidebar.
 */
export const askListActions = (item: { status: string; askStatus?: string | undefined; askTransformRequested?: string | undefined }): ActionPlan =>
	detailActions({ kind: 'ask', closable: false, decidable: false, completing: false, askLive: true, askStatus: item.askStatus, transformRequested: Boolean(item.askTransformRequested), askPending: item.status === 'pending' }).filter((action) => action.id !== 'mark-ready' && action.id !== 'reopen');

/** The one quiet link on the left of a card's footer in the review list (the summary card's To pickup is the model). */
export type FooterLink = 'open-to-decide' | 'open' | 'to-pickup' | 'move-back-to-review' | null;

/** What a card's footer in the review list shows: its one left link and its buttons in the bar's order (specs/core/overview.md, "Detail page and deep links"). */
export interface ListFooterInput {
	kind: 'review' | 'question' | 'ticket' | 'summary' | 'comments' | 'handoff';
	status: 'pending' | 'pickup' | 'done';
	improvementOn: boolean;
	canComplete: boolean;
}

export function listFooter(input: ListFooterInput): { link: FooterLink; actions: ActionPlan } {
	// A handoff card is moved only by the handoff itself, wherever it is.
	if (input.kind === 'handoff') return { link: null, actions: [] };
	if (input.status === 'done') return { link: 'move-back-to-review', actions: [] };
	if (input.status === 'pickup') return { link: 'move-back-to-review', actions: input.canComplete ? [{ id: 'mark-complete', slot: 'primary' }] : [] };
	if (input.kind === 'ticket') {
		return input.improvementOn
			? { link: 'open-to-decide', actions: sorted([{ id: 'reject', slot: 'secondary' }, { id: 'approve', slot: 'primary' }]) }
			: { link: 'open', actions: [] };
	}
	// A summary keeps its own footer (SummaryActions: Status, Complete session, and the To pickup link).
	if (input.kind === 'summary') return { link: null, actions: sorted([{ id: 'status', slot: 'secondary' }, { id: 'complete-session', slot: 'primary' }]) };
	// One line like the summary card: Move to Brainstorm is a secondary of the detail page's bar only.
	return { link: 'to-pickup', actions: sorted([{ id: 'discard', slot: 'secondary' }, { id: 'mark-complete', slot: 'primary' }]) };
}

/** Where one button sits: its CSS `order` (after Comment, which is 0) and its slot; null when the card does not show it. */
export function placementOf(plan: ActionPlan, id: ActionId): { order: number; slot: ActionSlot } | null {
	const at = plan.findIndex((action) => action.id === id);
	const action = plan[at];
	return action ? { order: at + 1, slot: action.slot } : null;
}

/** The classes of a button by slot: the one primary is the blue button, the destructive one is quiet red text with a divider after it. */
export const slotClass = (slot: ActionSlot): string => (slot === 'primary' ? 'comment-send slot-primary' : slot === 'danger' ? 'comment-cancel slot-danger' : 'comment-open slot-secondary');

/** The order of a confirm step's own parts: its question and note field first (above the row), Cancel and the Yes button after every other button. */
export const CONFIRM_ORDER = { text: -1, cancel: 98, yes: 99 } as const;
/** Where a result or error line sits: under the row, full width. */
export const NOTE_ORDER = 100;
