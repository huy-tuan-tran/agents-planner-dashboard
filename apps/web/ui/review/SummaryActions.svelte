<script lang="ts">
	// A session summary card's one action row, the user's clicks: Complete session (primary, right; a confirm step, then the row reads "Completing session…"
	// until the main session closes the card with the wrap-up result), Status (secondary, beside it, tooltip and aria-label "Update status": the Main session chat's button, same route and
	// words) and, apart on the left, the quiet links the caller passes as `quiet` (Move to pickup in the list); nothing else.
	// Always one line, never wrapped or stacked: on a narrow card (the card's own width) the gaps, padding and font shrink; no label is cut.
	// specs/addons/autopilot.md, "The session summary".
	import type { Snippet } from 'svelte';
	import { errorMessage } from '../lib/format.ts';
	import { completeNotifyError, requestCompleteSession, requestStatusUpdate } from './summary-state.svelte.ts';
	import { COMPLETE_SESSION_TEXT, completeNotSentText, completingText } from './summary-view.ts';
	import { CONFIRM_ORDER, NOTE_ORDER, placementOf, slotClass, type ActionPlan } from '../detail/detail-actions.ts';

	// `page`: a plan id or `project:<id>`; `requested`: the card's completeSessionRequested stamp, when there is one.
	// `plan`: the detail page's action bar (detail/detail-actions.ts): the two buttons then sit in its row, in its order, instead of a row of their own.
	let { page, id, requested = '', quiet, plan = undefined }: { page: string; id: string; requested?: string | undefined; quiet?: Snippet; plan?: ActionPlan | undefined } = $props();
	const statusPlace = $derived(plan ? placementOf(plan, 'status') : null);
	const completePlace = $derived(plan ? placementOf(plan, 'complete-session') : null);
	let confirming = $state(false);
	let busy = $state(false);
	let error = $state('');
	let statusNote = $state('');

	async function complete(resend = false) {
		busy = true;
		error = '';
		try {
			await requestCompleteSession(page, id, resend);
			confirming = false;
		} catch (err) {
			error = `Not requested: ${errorMessage(err)}`;
		}
		busy = false;
	}

	async function updateStatus() {
		busy = true;
		error = '';
		statusNote = '';
		try {
			await requestStatusUpdate(page);
			statusNote = 'Update status sent to the main session.';
		} catch (err) {
			error = `Not sent: ${errorMessage(err)}`;
		}
		busy = false;
	}
</script>

<div class="summary-actions" class:in-bar={Boolean(plan)} data-summary-actions>
	<div class="row">
		{#if requested}
			<span class="confirm-text" data-complete-session-running>{completingText(requested)}</span>
			{#if completeNotifyError[id]}
				<span class="confirm-text" data-complete-session-failed>{completeNotSentText(completeNotifyError[id])}</span>
				<button type="button" class="comment-cancel small" disabled={busy} onclick={() => complete(true)}>Send again</button>
			{/if}
		{:else if confirming}
			<span class="confirm-text wide" style:order={plan ? CONFIRM_ORDER.text : undefined}>{COMPLETE_SESSION_TEXT}</span>
			<button type="button" class="comment-send primary" style:order={plan ? CONFIRM_ORDER.yes : undefined} disabled={busy} onclick={() => complete()}>Yes, complete the session</button>
			<button type="button" class="comment-cancel secondary" style:order={plan ? CONFIRM_ORDER.cancel : undefined} onclick={() => (confirming = false)}>Cancel</button>
		{:else}
			<button type="button" class="{completePlace ? slotClass(completePlace.slot) : 'comment-send'} primary" style:order={completePlace?.order} data-complete-session title="The main session runs the whole wrap-up (docs, harness, eval, verify) and closes this card with the result" onclick={() => (confirming = true)}>Complete session</button>
			<button type="button" class="{statusPlace ? slotClass(statusPlace.slot) : 'comment-open'} secondary" style:order={statusPlace?.order} data-summary-status-update disabled={busy} aria-label="Update status" title="Update status: ask the main session for a status update (the Main session chat's button)" onclick={updateStatus}>Status</button>
			{#if quiet}
				<span class="quiet">{@render quiet()}</span>
			{/if}
		{/if}
	</div>
	<span class="comment-status" style:order={plan ? NOTE_ORDER : undefined} role="alert">{error || statusNote}</span>
</div>

<style>
	.summary-actions { container-type: inline-size; flex: 1 1 100%; min-width: 0; }
	/* One line: quiet links on the left (short visible labels, the full words in the tooltip and aria-label), Status then Complete session on the right. Nothing truncates. */
	.row { display: flex; flex-wrap: nowrap; align-items: center; justify-content: flex-end; gap: 0.5rem; min-width: 0; }
	.row > button { flex: 0 0 auto; white-space: nowrap; }
	.primary { order: 3; }
	.secondary { order: 2; }
	.quiet { order: 1; margin-right: auto; display: inline-flex; flex-wrap: nowrap; align-items: center; gap: 0.9rem; min-width: 0; flex: 0 0 auto; }
	.quiet > :global(.link-button) { white-space: nowrap; flex: 0 0 auto; }
	.confirm-text { font-size: 0.8rem; color: var(--fg-muted); margin-right: auto; }
	.confirm-text.wide { flex: 1 1 100%; }
	.row:has(.confirm-text.wide) { flex-wrap: wrap; }
	.small { font-size: 0.75rem; padding: 0.15rem 0.5rem; }
	.comment-status:empty { display: none; }
	/* In the detail page's bar both wrappers only group: the buttons are items of the bar's row (its order), the notes take a full line under it. */
	.summary-actions.in-bar, .in-bar .row { display: contents; container-type: normal; }
	.in-bar .row > button, .in-bar .primary, .in-bar .secondary { order: unset; }
	.in-bar .comment-status { flex: 1 1 100%; margin-top: 0; }
	.in-bar .confirm-text { margin-right: 0; }
	.comment-status { display: block; margin-top: 0.35rem; }
	@container (max-width: 26rem) {
		.row { gap: 0.3rem; }
		.row > button { font-size: 0.75rem; padding: 0.25rem 0.45rem; }
		.quiet > :global(.link-button) { font-size: 0.72rem; }
	}
	@container (max-width: 16rem) {
		.row { gap: 0.2rem; }
		.row > button { font-size: 0.68rem; padding: 0.2rem 0.3rem; }
		.quiet { gap: 0.3rem; }
		.quiet > :global(.link-button) { font-size: 0.66rem; }
	}
</style>
