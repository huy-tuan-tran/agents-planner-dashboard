<script lang="ts">
	// The state of a handoff card, on the Review list and the detail page: its steps with the current one, a failed one with its reason, the new
	// session's note and, on a failed card only, the user's Complete (the handoff is run again) and Discard (it is dropped). Card text is untrusted
	// and drawn as {...} text.
	import { tick } from 'svelte';
	import CardFooter from '../review/CardFooter.svelte';
	import type { InboxItem } from '../lib/types.ts';
	import { handoffs, moveFailedHandoff } from './handoff-state.svelte.ts';
	import { DISCARD_CONFIRM_TEXT, DISCARD_TEXT, RETRY_CONFIRM_TEXT, cardSteps, retryText, stepSentence } from './handoff-view.ts';

	let { item }: { item: InboxItem } = $props();

	const handoff = $derived(item.handoff);
	const failed = $derived(handoff?.state.step === 'failed' && item.status !== 'done' ? handoff.state : null);
	/** Which confirm row is open. */
	let confirming = $state<'close' | 'discard' | null>(null);
	let busy = $state(false);
	let result = $state('');
	let yes = $state<HTMLButtonElement>();

	async function ask(to: 'close' | 'discard'): Promise<void> {
		confirming = to;
		result = '';
		await tick();
		yes?.focus();
	}

	async function move(to: 'close' | 'discard'): Promise<void> {
		busy = true;
		result = await moveFailedHandoff(item.id, to);
		confirming = null;
		busy = false;
	}
</script>

{#if handoff}
	<div class="handoff-progress" data-handoff-card={handoff.state.step}>
		<p class="handoff-now" class:is-failed={Boolean(failed)}>{stepSentence(handoff.state)}</p>
		{#if handoff.state.step !== 'done'}
			<ol class="handoff-steps" aria-label="Steps of the handoff">
				{#each cardSteps(handoff.state) as step (step.step)}
					<li class="is-{step.mark}" aria-current={step.mark === 'current' || step.mark === 'failed' ? 'step' : undefined}>{step.name} <span class="handoff-mark">({step.markText})</span></li>
				{/each}
			</ol>
		{/if}
		{#if handoff.note}<p class="handoff-note"><strong>New session:</strong> {handoff.note}</p>{/if}
		{#if failed}
			<p class="handoff-retry">{retryText(failed.failedStep)}</p>
			<p class="handoff-retry">{DISCARD_TEXT}</p>
			<CardFooter>
				{#if confirming}
					<span class="confirm-text">{confirming === 'close' ? RETRY_CONFIRM_TEXT : DISCARD_CONFIRM_TEXT}</span>
					<button type="button" class="comment-cancel" onclick={() => (confirming = null)}>Cancel</button>
					<button type="button" class="comment-send" bind:this={yes} disabled={busy || handoffs.busy} onclick={() => void move(confirming ?? 'close')}>{confirming === 'close' ? 'Yes, run it again' : 'Yes, discard it'}</button>
				{:else}
					<button type="button" class="comment-cancel" disabled={busy} onclick={() => void ask('discard')}>Discard</button>
					<button type="button" class="comment-send" disabled={busy} onclick={() => void ask('close')}>Complete</button>
				{/if}
				<span class="comment-status" role="status">{result}</span>
			</CardFooter>
		{/if}
	</div>
{/if}

<style>
	.handoff-progress { margin: 0.4rem 0; font-size: 0.85rem; overflow-wrap: anywhere; }
	.handoff-now { margin: 0 0 0.3rem; font-weight: 600; }
	.handoff-now.is-failed, .handoff-steps .is-failed { color: var(--status-waiting-fg); }
	.handoff-steps { margin: 0; padding-left: 1.4rem; color: var(--fg-muted); }
	.handoff-steps .is-current, .handoff-steps .is-failed { color: var(--fg); font-weight: 600; }
	.handoff-steps .is-failed { color: var(--status-waiting-fg); }
	.handoff-mark { font-size: 0.75rem; font-weight: 400; }
	.handoff-note, .handoff-retry { margin: 0.35rem 0 0; }
</style>
