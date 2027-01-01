<script lang="ts">
	// The Refresh and handoff button of one session, with its confirm, the step of the handoff under way and why it is off. Drawn on the Main
	// session chat and on the Brainstorm session, wherever each is shown; nothing where the page has no such session.
	import { onMount, tick } from 'svelte';
	import type { HandoffSessionKind } from '@agent-planner/core/types/handoff.ts';
	import type { HandoffWorker } from '@agent-planner/core/types/handoff-status.ts';
	import { handoffs, startHandoff, watchHandoffs } from './handoff-state.svelte.ts';
	import { WORKERS_SHOWN, buttonText, buttonTitle, confirmText, hintShown, offReason, buttonNote, workersText } from './handoff-view.ts';
	import { hrefFor } from '../tabs/tab-route.ts';

	let { kind, idPrefix }: { kind: HandoffSessionKind; idPrefix: string } = $props();

	const status = $derived(handoffs.reply?.[kind] ?? null);
	let confirming = $state(false);
	let opener = $state<HTMLButtonElement>();
	let yes = $state<HTMLButtonElement>();
	const off = $derived(status ? offReason(status) : '');
	const live = $derived(status?.live ?? null);
	const note = $derived(live ? buttonNote(live.state) : handoffs.message[kind] || off);

	onMount(watchHandoffs);
	// A confirm that no longer applies (a handoff began elsewhere) closes.
	$effect(() => {
		if (off) confirming = false;
	});

	async function open(): Promise<void> {
		confirming = true;
		await tick();
		yes?.focus();
	}

	async function cancel(): Promise<void> {
		confirming = false;
		await tick();
		opener?.focus();
	}

	async function confirm(): Promise<void> {
		confirming = false;
		await startHandoff(kind);
	}

	function onKeydown(event: KeyboardEvent): void {
		if (event.key !== 'Escape') return;
		event.stopPropagation();
		void cancel();
	}
</script>

{#snippet workerList(workers: readonly HandoffWorker[])}
	<ul class="handoff-workers">
		{#each workers as worker (worker.ref)}
			<li>{worker.title} <span class="handoff-agent">({worker.agent})</span></li>
		{/each}
	</ul>
{/snippet}

{#if status}
	<div class="handoff" data-handoff={kind}>
		{#if confirming}
			<div class="handoff-confirm" role="group" aria-label="Confirm Refresh and handoff">
				<div class="handoff-text" id="{idPrefix}-handoff-confirm">
					<p>{confirmText(kind)}</p>
					{#if kind === 'main'}
						<p>{workersText(status.workers)}</p>
						{#if status.workers.length}{@render workerList(status.workers.slice(0, WORKERS_SHOWN))}{/if}
						{#if status.workers.length > WORKERS_SHOWN}
							<details>
								<summary>and {status.workers.length - WORKERS_SHOWN} more</summary>
								{@render workerList(status.workers.slice(WORKERS_SHOWN))}
							</details>
						{/if}
					{/if}
				</div>
				<button type="button" class="comment-cancel" onkeydown={onKeydown} onclick={() => void cancel()}>Cancel</button>
				<button type="button" class="comment-send" bind:this={yes} onkeydown={onKeydown} aria-describedby="{idPrefix}-handoff-confirm" disabled={handoffs.busy} onclick={() => void confirm()}>Yes, refresh and handoff</button>
			</div>
		{:else}
			<button type="button" class="filter-btn handoff-btn" class:is-full={hintShown(status.context)} bind:this={opener} id="{idPrefix}-handoff" disabled={Boolean(off) || handoffs.busy} title={off || buttonTitle(status.context)} aria-describedby={note ? `${idPrefix}-handoff-note` : undefined} onclick={() => void open()}>{buttonText(status.context)}</button>
		{/if}
		<span class="handoff-note" class:is-failed={live?.state.step === 'failed'} id="{idPrefix}-handoff-note" role="status">{note}{#if live}{' '}<a href={hrefFor('review', live.id)}>Open the card</a>{/if}</span>
	</div>
{/if}

<style>
	.handoff { display: flex; flex-wrap: wrap; align-items: center; gap: 0.35rem 0.6rem; min-width: 0; margin: 0.25rem 0; }
	.handoff:has(.handoff-confirm) { width: 100%; }
	.handoff-btn { flex: none; padding: 0.1rem 0.5rem; font-size: 0.75rem; }
	.handoff-btn.is-full { border-color: var(--status-waiting-fg); color: var(--status-waiting-fg); font-weight: 600; }
	.handoff-btn:disabled { border-color: var(--border); color: var(--fg-muted); opacity: 0.55; cursor: default; }
	.handoff-confirm { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 0.5rem; flex: 1 1 100%; min-width: 0; }
	.handoff-text { flex: 1 1 100%; font-size: 0.8rem; color: var(--status-waiting-fg); overflow-wrap: anywhere; }
	.handoff-text p { margin: 0 0 0.3rem; }
	.handoff-workers { margin: 0 0 0.3rem; padding-left: 1.2rem; }
	.handoff-agent { color: var(--fg-muted); }
	.handoff-text summary { cursor: pointer; }
	.handoff-note { flex: 1 1 10rem; min-width: 0; font-size: 0.75rem; color: var(--fg-muted); overflow-wrap: anywhere; }
	.handoff-note:empty { display: none; }
	.handoff-note.is-failed { color: var(--status-waiting-fg); }
</style>
