<script lang="ts">
	// Approve and Reject on a ticket's detail page: the same confirm texts and the same calls as the sidebar (review/ticket-decision.ts), only
	// on the user's own click. Mounted for the whole visit: after Approve the ticket leaves Pending review, and the result line (the sidebar's
	// notice, kept in the shared store) must stay.
	import { REJECT_CONFIRM_TEXT, approveConfirmText } from '../review/review-view.ts';
	import { store } from '../review/store.svelte.ts';
	import { approveItem, rejectItem } from '../review/ticket-decision.ts';
	import { S } from '../lib/state.svelte.ts';
	import { CONFIRM_ORDER, NOTE_ORDER, placementOf, slotClass, type ActionPlan } from './detail-actions.ts';

	let { id, taskIds, decidable, plan }: { id: string; taskIds: readonly string[]; decidable: boolean; plan: ActionPlan } = $props();
	const approve = $derived(placementOf(plan, 'approve'));
	const reject = $derived(placementOf(plan, 'reject'));
	let confirming = $state<'approve' | 'reject' | null>(null);
	let busy = $state(false);
	let error = $state('');

	async function decide(action: 'approve' | 'reject') {
		busy = true;
		error = '';
		const result = await (action === 'approve' ? approveItem(S.planId, id) : rejectItem(S.planId, id));
		busy = false;
		if (!result.ok) {
			error = result.text;
			return;
		}
		if (result.text) store.notices[id] = result.text;
		confirming = null;
	}
</script>

{#if decidable || store.notices[id] || error}
	<div class="bar-part" data-ticket-decision>
		{#if decidable && confirming === 'approve'}
			<span class="confirm-text" style:order={CONFIRM_ORDER.text}>{approveConfirmText(taskIds)}</span>
			<button type="button" class="comment-cancel" style:order={CONFIRM_ORDER.cancel} onclick={() => (confirming = null)}>Cancel</button>
			<button type="button" class="comment-send" style:order={CONFIRM_ORDER.yes} disabled={busy} onclick={() => decide('approve')}>Yes, approve</button>
		{:else if decidable && confirming === 'reject'}
			<span class="confirm-text" style:order={CONFIRM_ORDER.text}>{REJECT_CONFIRM_TEXT}</span>
			<button type="button" class="comment-cancel" style:order={CONFIRM_ORDER.cancel} onclick={() => (confirming = null)}>Cancel</button>
			<button type="button" class="comment-send" style:order={CONFIRM_ORDER.yes} disabled={busy} onclick={() => decide('reject')}>Yes, reject</button>
		{:else if decidable}
			{#if reject}<button type="button" class={slotClass(reject.slot)} style:order={reject.order} onclick={() => (confirming = 'reject')}>Reject</button>{/if}
			{#if approve}<button type="button" class={slotClass(approve.slot)} style:order={approve.order} onclick={() => (confirming = 'approve')}>Approve</button>{/if}
		{/if}
		<span class="comment-status" style:order={NOTE_ORDER} role="alert">{error || store.notices[id] || ''}</span>
	</div>
{/if}

<style>
	.bar-part { display: contents; }
	.confirm-text { flex: 1 1 100%; font-size: 0.8rem; color: var(--status-waiting-fg); }
	.comment-status { flex: 1 1 100%; }
	.comment-status:empty { display: none; }
</style>
