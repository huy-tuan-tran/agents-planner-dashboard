import type { Comment } from '@agent-planner/core/types/comments.ts';
import type { AttachmentListing } from '@agent-planner/core/types/docs.ts';
import { pageId } from '../lib/state.svelte.ts';
import type { InboxItem } from '../lib/types.ts';
import { live } from '../lib/live.svelte.ts';

/** Where a store reads its review items: a snapshot's pending items, their attachments and comments. */
export interface InboxSource {
	pending: InboxItem[];
	/** How many cards are archived (the snapshot's count; the cards come from the archive list). */
	archived?: number;
	attachments: AttachmentListing;
	comments: Comment[];
}

// What Review's lists show: review items, their attachments and the comments on them, read from the latest snapshot (no push on each
// snapshot), and the UI state an item keeps when it changes section. The page has one store; a project page has one more per plan with waiting
// items (its cards are drawn the same way, tagged with the plan), and every request a store's cards make names that store's page.
export class InboxStore {
	/** The page its requests name: a plan id, or `project:<id>` (ui/lib/page-ref.ts). */
	readonly plan: string;
	readonly items: InboxItem[];
	/** How many review cards are archived on this page. */
	readonly archived: number;
	readonly attachments: AttachmentListing;
	/** Only the comments on review items (`pending:<id>`). */
	readonly comments: Comment[];
	/** Item id -> whether the user opened (true) or folded (false) it. */
	expanded = $state<Record<string, boolean>>({});
	/** Item id -> the comment being typed for it. */
	drafts = $state<Record<string, string>>({});
	/** Item id -> what its last Complete reported. */
	notices = $state<Record<string, string>>({});

	constructor(plan: string, read: () => InboxSource | null | undefined) {
		this.plan = plan;
		this.items = $derived(read()?.pending ?? []);
		this.archived = $derived(read()?.archived ?? 0);
		this.attachments = $derived(read()?.attachments ?? {});
		this.comments = $derived((read()?.comments ?? []).filter((comment) => comment.doc.startsWith('pending:')));
	}
}

/** The page's own review items. */
export const store = new InboxStore(pageId, () => live.payload);

const planStores = new Map<string, InboxStore>();
/** A project page's store of one of its plans: made once per plan, so an item keeps its draft and open state across snapshots. */
export function planStoreOf(plan: string): InboxStore {
	let found = planStores.get(plan);
	if (!found) {
		found = new InboxStore(plan, () => live.project?.planInboxes.find((inbox) => inbox.plan === plan));
		planStores.set(plan, found);
	}
	return found;
}
