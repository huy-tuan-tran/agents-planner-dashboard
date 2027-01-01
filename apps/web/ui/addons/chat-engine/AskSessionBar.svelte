<script lang="ts">
	// The Brainstorm session's control in the Brainstorm panel's header (specs/addons/chat-engine.md, "The Brainstorm session"): whether the project's one
	// session runs, and Start, Restart and Stop for it. The Brainstorm box sends chat messages to the session, and Save as card here makes a card from them; this has no box of its own.
	import { onMount } from 'svelte';
	import { askAnswer } from '../../review/ask-answer.svelte.ts';
	import { saveWithTitle } from './ask-log-state.svelte.ts';
	import HandoffControl from '../../handoff/HandoffControl.svelte';
	import { ASK_NOTE, askRunning, askStatusLine } from './ask-view.ts';
	import { ask, readAskNow, restartAsk, startAsk, startAskPolling, stopAsk, stopAskPolling } from './ask-state.svelte.ts';

	const running = $derived(askRunning(ask.reply?.status ?? null));
	const working = $derived(ask.reply?.status?.state === 'working' || ask.reply?.status?.state === 'starting');

	onMount(() => {
		startAskPolling();
		return stopAskPolling;
	});
	$effect(() => {
		if (askAnswer.kick > 0) readAskNow();
	});
</script>

<span class="ask-bar">
	<span class="ask-status" title={ASK_NOTE}>
	<span class="ask-dot" class:is-running={running} class:is-working={working} aria-hidden="true"></span>
	<span class="ask-line" id="ask-status" role="status" title={ask.message ? `${askStatusLine(ask.reply)} (${ask.message})` : askStatusLine(ask.reply)}>{ask.message ? `${askStatusLine(ask.reply)} (${ask.message})` : askStatusLine(ask.reply)}</span>
	</span>
	<a class="ask-open" id="ask-open" href="#sessions/ask" title="The Brainstorm session's answers are in the Sessions tab's Brainstorm session chat">Open the conversation</a>
	<button type="button" class="filter-btn ask-btn" id="ask-save" disabled={!running} title="Make one ask card in Brainstorm from the discussion since the last save" onclick={() => void saveWithTitle()}>Save as card</button>
	{#if running}
		<button type="button" class="filter-btn ask-btn" id="ask-restart" onclick={() => void restartAsk()} disabled={ask.busy} title="Stop it and start a new session">Restart</button>
		<button type="button" class="filter-btn ask-btn" id="ask-stop" onclick={() => void stopAsk()} disabled={ask.busy} title="End the Brainstorm session; the next ask starts a new one">Stop</button>
	{:else}
		<button type="button" class="filter-btn ask-btn" id="ask-start" onclick={() => void startAsk()} disabled={ask.busy || !ask.reply?.startable.available}>Start</button>
	{/if}
</span>
<HandoffControl kind="brainstorm" idPrefix="ask-bar" />

<style>
	/* The bar's pieces flow in the panel's Ask row (ReviewSection): the status on the left, cut short with an ellipsis (hover shows it whole) before the buttons wrap, then the buttons on the right. */
	.ask-bar { display: contents; }
	.ask-status { display: inline-flex; align-items: center; gap: 0.4rem; flex: 1 1 9rem; min-width: 0; font-size: 0.75rem; color: var(--fg-muted); }
	.ask-line { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
	.ask-dot { width: 0.55rem; height: 0.55rem; border-radius: 50%; background: var(--border); flex: none; }
	.ask-dot.is-running { background: var(--status-done-fg, #2e9d5b); }
	.ask-dot.is-working { background: var(--status-waiting-fg, var(--accent)); animation: ask-bar-pulse 1.2s ease-in-out infinite; }
	.ask-open { flex: none; font-size: 0.75rem; }
	.ask-btn { flex: none; padding: 0.1rem 0.5rem; font-size: 0.75rem; }
	@keyframes ask-bar-pulse { 50% { opacity: 0.4; } }
	@media (prefers-reduced-motion: reduce) { .ask-dot.is-working { animation: none; } }
</style>
