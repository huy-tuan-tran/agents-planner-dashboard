<script lang="ts">
	// Turn into a task on a live ask: the user's own click, after a short confirm. It posts to /api/brainstorm/transform, which records the request on
	// the card, moves it to Ready for pickup and tells the main session (specs/core/data-and-inbox.md, "Brainstorm").
	import { errorMessage } from '../lib/format.ts';
	import { requestTransform, setAskStatus, transformNotified } from './brainstorm-state.svelte.ts';
	import { TRANSFORM_ASK_TEXT, transformRequestedText } from './review-view.ts';
	import { CONFIRM_ORDER, NOTE_ORDER, placementOf, slotClass, type ActionPlan } from '../detail/detail-actions.ts';

	// `page`: a plan id or `project:<id>` (what the request names); `requested`: the card's askTransformRequested stamp, when there is one.
	// `inline`: no top margin, for a row with another button (the detail page's, next to Comment on this item).
	// `plan`: the detail page's action bar (detail/detail-actions.ts): the buttons then sit in its row, in its order, and the notes under it.
	let { page, id, requested = '', askStatus = undefined, inline = false, plan = undefined }: { page: string; id: string; requested?: string | undefined; askStatus?: string | undefined; inline?: boolean; plan?: ActionPlan | undefined } = $props();
	const statusPlace = $derived(plan ? placementOf(plan, askStatus === 'ready' ? 'reopen' : 'mark-ready') : null);
	const turnPlace = $derived(plan ? placementOf(plan, 'turn-into-task') : null);
	const isReady = $derived(askStatus === 'ready');
	let confirming = $state(false);
	let busy = $state(false);
	let error = $state('');

	async function ask() {
		busy = true;
		error = '';
		try {
			await requestTransform(page, id);
			confirming = false;
		} catch (err) {
			error = `Not requested: ${errorMessage(err)}`;
		}
		busy = false;
	}

	// Mark ready / Reopen: the user's own click (the card's status; it transforms nothing and sends no message).
	async function changeStatus() {
		busy = true;
		error = '';
		try {
			await setAskStatus(page, id, isReady ? 'open' : 'ready');
		} catch (err) {
			error = `Not changed: ${errorMessage(err)}`;
		}
		busy = false;
	}
</script>

<span class="transform-ask" class:inline class:in-bar={Boolean(plan)} data-ask-transform>
	{#if askStatus === 'delete-requested' && plan}
		<!-- The bar's Keep and Confirm delete (and the request text under them) say it. -->
	{:else if askStatus === 'delete-requested'}
		<span class="confirm-text" style:order={plan ? NOTE_ORDER : undefined} data-ask-delete-requested-note>A delete is requested: Keep or Confirm delete first.</span>
	{:else if requested}
		<span class="confirm-text" style:order={plan ? NOTE_ORDER : undefined} data-ask-transform-requested>{transformRequestedText(requested, transformNotified[id] === true)}</span>
	{:else if askStatus === 'idea'}
		<span class="confirm-text" style:order={plan ? NOTE_ORDER : undefined} data-ask-idea>Parked idea: not discussed and never a task until you open it.</span>
	{:else if confirming}
		<span class="confirm-text" style:order={plan ? CONFIRM_ORDER.text : undefined}>{TRANSFORM_ASK_TEXT}</span>
		{#if plan}
			<button type="button" class="comment-cancel" style:order={CONFIRM_ORDER.cancel} onclick={() => (confirming = false)}>Cancel</button>
			<button type="button" class="comment-send" style:order={CONFIRM_ORDER.yes} disabled={busy} onclick={ask}>Yes, turn it into a task</button>
		{:else}
			<button type="button" class="comment-send" disabled={busy} onclick={ask}>Yes, turn it into a task</button>
			<button type="button" class="comment-cancel" onclick={() => (confirming = false)}>Cancel</button>
		{/if}
	{:else if plan}
		{#if statusPlace}<button type="button" class={slotClass(statusPlace.slot)} style:order={statusPlace.order} data-ask-status-button={isReady ? 'reopen' : 'ready'} disabled={busy} title={isReady ? 'Back to Open: still being discussed' : 'The discussion is settled: the card can become a task. Nothing is turned into a task by this.'} onclick={changeStatus}>{isReady ? 'Reopen' : 'Mark ready'}</button>{/if}
		{#if turnPlace}<button type="button" class={slotClass(turnPlace.slot)} style:order={turnPlace.order} data-ready={isReady} title="Moves it to Ready for pickup with your request recorded and tells the main session" onclick={() => (confirming = true)}>Turn into a task</button>{/if}
	{:else}
		<button type="button" class="comment-open" data-ask-status-button={isReady ? 'reopen' : 'ready'} disabled={busy} title={isReady ? 'Back to Open: still being discussed' : 'The discussion is settled: the card can become a task. Nothing is turned into a task by this.'} onclick={changeStatus}>{isReady ? 'Reopen' : 'Mark ready'}</button>
		<button type="button" class={isReady ? 'comment-send' : 'comment-open'} data-ready={isReady} title="Moves it to Ready for pickup with your request recorded and tells the main session" onclick={() => (confirming = true)}>Turn into a task</button>
	{/if}
	<span class="comment-status" style:order={plan ? NOTE_ORDER : undefined} role="alert">{error}</span>
</span>

<style>
	.transform-ask { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 0.4rem; margin-top: 0.5rem; }
	.transform-ask.inline { margin-top: 0; }
	.confirm-text { font-size: 0.8rem; color: var(--fg-muted); }
	/* In the detail page's bar the span only groups: its buttons are items of the bar's row, its notes and confirm question take a full line. */
	.transform-ask.in-bar { display: contents; }
	.in-bar .confirm-text, .in-bar .comment-status { flex: 1 1 100%; }
	.in-bar .comment-status:empty { display: none; }
</style>
