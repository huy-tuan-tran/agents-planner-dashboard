// What one "Mark complete" control keeps while its detail page is open: whether it is asking for the confirm, the open comments the server
// reported, the optional note, the line its last try reported, and whether a try is under way. CloseControl.svelte makes one per item.
// `send` is the one place that calls POST /api/pending/move, and only for the user's own click on the confirm button.

import { pageRefOf } from '../lib/page-ref.ts';
import { errorMessage } from '../lib/format.ts';
import type { CloseItemReply } from '../lib/types.ts';
import { closeFailedText, closeOutcome } from './detail-close.ts';
import { url } from '../lib/base.ts';
import { JSON_HEADERS } from '../lib/post.ts';

export class CloseBox {
	confirming = $state(false);
	openComments = $state(0);
	note = $state('');
	status = $state('');
	busy = $state(false);
	/** Set by a reply that completed the item: the confirm button stays off even before the next snapshot hides it. */
	completed = $state(false);

	ask(): void {
		this.confirming = true;
	}

	/** Back to the single button; the line of the last try stays. */
	cancel(): void {
		this.confirming = false;
		this.openComments = 0;
	}

	async send(plan: string, id: string): Promise<void> {
		if (this.busy || this.completed) return;
		this.busy = true;
		this.status = '';
		try {
			const res = await fetch(url('/api/pending/move'), { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ ...pageRefOf(plan), id, to: 'close', note: this.note, closeComments: this.openComments > 0 }) });
			const data: CloseItemReply = await res.json().catch(() => ({}));
			const outcome = closeOutcome(res.status, res.ok, data);
			if (outcome.kind === 'comments') this.openComments = outcome.count;
			else {
				this.status = outcome.text;
				if (outcome.kind === 'done') this.completed = true;
			}
		} catch (err) {
			this.status = closeFailedText(errorMessage(err));
		}
		this.busy = false;
	}
}
