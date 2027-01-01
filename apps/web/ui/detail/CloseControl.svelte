<script lang="ts">
	// "Mark complete" on a review item: one button, then a confirm step with an optional note. The server asks for a second confirm while
	// the item has open comments (what it keeps is in detail-state.svelte.ts, what it says in detail-close.ts). Once the item cannot be
	// completed any more only the line of the last try stays (closeControlParts).
	import { S } from '../lib/state.svelte.ts';
	import { CLOSE_NOTE_LABEL, closeButtonDisabled, CLOSE_NOTE_PLACEHOLDER, closeButtonText, closeConfirmText, closeControlParts } from './detail-close.ts';
	import { CloseBox } from './detail-state.svelte.ts';
	import SummaryActions from '../review/SummaryActions.svelte';
	import { pageId } from '../lib/state.svelte.ts';
	import { CONFIRM_ORDER, NOTE_ORDER, placementOf, slotClass, type ActionPlan } from './detail-actions.ts';

	// `plan`: the detail page's action bar (detail-actions.ts): the buttons then sit in its row, in its order, instead of a row of their own.
	let { id, closable = false, summary = false, completeSessionRequested = '', plan }: { id: string; closable?: boolean; summary?: boolean; completeSessionRequested?: string; plan: ActionPlan } = $props();
	const place = $derived(placementOf(plan, 'mark-complete'));
	const box = new CloseBox();
	const parts = $derived(closeControlParts(closable, box.status));
	const focusNote = (input: HTMLInputElement) => input.focus();
</script>

{#if parts.shown}
	<div class="bar-part">
		{#if parts.actions && box.confirming}
			<span class="confirm-text" style:order={CONFIRM_ORDER.text}>{closeConfirmText(box.openComments, summary)}</span>
			<input type="text" class="close-note" style:order={CONFIRM_ORDER.text} id={`close-note-${id}`} name="close-note" maxlength={200} placeholder={CLOSE_NOTE_PLACEHOLDER} aria-label={CLOSE_NOTE_LABEL} bind:value={box.note} {@attach focusNote} />
			<button type="button" class="comment-cancel" style:order={CONFIRM_ORDER.cancel} onclick={() => box.cancel()}>Cancel</button>
			<button type="button" class="comment-send" style:order={CONFIRM_ORDER.yes} disabled={closeButtonDisabled(box.busy, box.completed)} onclick={() => box.send(S.planId, id)}>{closeButtonText(box.openComments)}</button>
		{:else if parts.actions}
			{#if summary}
				<SummaryActions page={pageId} {id} requested={completeSessionRequested} {plan} />
			{:else if place}
				<button type="button" class={slotClass(place.slot)} style:order={place.order} onclick={() => box.ask()}>Mark complete</button>
			{/if}
		{/if}
		<span class="comment-status" style:order={NOTE_ORDER} role="alert">{box.status}</span>
	</div>
{/if}

<style>
	.bar-part { display: contents; }
	.confirm-text { flex: 1 1 100%; font-size: 0.8rem; color: var(--status-waiting-fg); }
	.close-note { flex: 1 1 14rem; min-width: 0; padding: 0.3rem 0.5rem; border: 1px solid var(--border); border-radius: 6px; background: var(--bg); color: var(--fg); font: inherit; font-size: 0.85rem; }
	.comment-status { flex: 1 1 100%; }
	.comment-status:empty { display: none; }
</style>
