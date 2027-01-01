<script lang="ts">
	// Move to Brainstorm on a question or review's detail page: the user's own click, after a confirm. The card keeps its id, trace and comments and becomes an ask
	// (the same call the review list used to make; the list row keeps one line, so this secondary button lives only in the detail bar).
	import { errorMessage } from '../lib/format.ts';
	import { moveToBrainstorm } from '../review/brainstorm-state.svelte.ts';
	import { MOVE_TO_BRAINSTORM_TEXT } from '../review/review-view.ts';
	import { pageId } from '../lib/state.svelte.ts';
	import { CONFIRM_ORDER, NOTE_ORDER, placementOf, slotClass, type ActionPlan } from './detail-actions.ts';

	let { id, plan }: { id: string; plan: ActionPlan } = $props();
	const place = $derived(placementOf(plan, 'to-brainstorm'));
	let confirming = $state(false);
	let busy = $state(false);
	let error = $state('');

	async function move() {
		busy = true;
		error = '';
		try {
			await moveToBrainstorm(pageId, id);
			confirming = false;
		} catch (err) {
			error = `Not moved: ${errorMessage(err)}`;
		}
		busy = false;
	}
</script>

<div class="bar-part" data-move-to-brainstorm>
	{#if confirming}
		<span class="confirm-text" style:order={CONFIRM_ORDER.text}>{MOVE_TO_BRAINSTORM_TEXT}</span>
		<button type="button" class="comment-cancel" style:order={CONFIRM_ORDER.cancel} onclick={() => (confirming = false)}>Cancel</button>
		<button type="button" class="comment-send" style:order={CONFIRM_ORDER.yes} disabled={busy} onclick={move}>Yes, move to Brainstorm</button>
	{:else if place}
		<button type="button" class={slotClass(place.slot)} style:order={place.order} title="Read only from then on: sessions answer it and start no work. No session is told." onclick={() => (confirming = true)}>Move to Brainstorm</button>
	{/if}
	<span class="comment-status" style:order={NOTE_ORDER} role="alert">{error}</span>
</div>

<style>
	.bar-part { display: contents; }
	.confirm-text { flex: 1 1 100%; font-size: 0.8rem; color: var(--status-waiting-fg); }
	.comment-status { flex: 1 1 100%; }
	.comment-status:empty { display: none; }
</style>
