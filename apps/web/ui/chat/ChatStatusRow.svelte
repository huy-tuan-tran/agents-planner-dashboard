<script lang="ts">
	// The temporary status row under a chat's last message while the session works (the terminal's "Thinking... 12s" line): what it does, the
	// seconds since the turn began, a small pulsing dot. It is not a message: it is drawn from the rows and the host's state (working-status.ts)
	// and gone when the turn ends. Its text comes from tool inputs and commands (untrusted), so it is drawn as {...} text, cut short.
	import { onMount } from 'svelte';
	import type { ChatRow } from '../lib/types.ts';
	import { elapsedText, workingStatus } from './working-status.ts';

	let { rows, hostWorking, waiting = false, compact = false }: { rows: readonly ChatRow[]; hostWorking: boolean | null; waiting?: boolean; compact?: boolean } = $props();

	let now = $state(Date.now());
	const status = $derived(workingStatus({ rows, hostWorking, waiting, now }));

	onMount(() => {
		const timer = setInterval(() => (now = Date.now()), 1000);
		return () => clearInterval(timer);
	});
</script>

{#if status}
	<div class="chat-working" class:is-waiting={waiting} class:is-compact={compact} data-testid="chat-working">
		<span class="chat-working-dot" aria-hidden="true"></span>
		<span class="chat-working-text">{status.text}</span>
		{#if status.since !== null}<span class="chat-working-time" aria-hidden="true">{elapsedText(now - status.since)}</span>{/if}
	</div>
{/if}

<style>
	.chat-working { display: flex; align-items: center; gap: 0.5rem; min-width: 0; padding: 0.15rem 0.25rem; font-size: 0.8rem; color: var(--fg-muted); }
	/* In a collapsed panel's header: one short line beside the status. */
	.chat-working.is-compact { flex: 0 1 auto; padding: 0; }
	.chat-working-dot { flex: none; width: 0.5rem; height: 0.5rem; border-radius: 50%; background: var(--accent); animation: chat-working-pulse 1.2s ease-in-out infinite; }
	.chat-working.is-waiting .chat-working-dot { background: var(--status-waiting-fg); }
	.chat-working-text { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
	.chat-working-time { flex: none; color: var(--fg-faint); font-variant-numeric: tabular-nums; }
	@keyframes chat-working-pulse { 0%, 100% { opacity: 0.35; } 50% { opacity: 1; } }
	@media (prefers-reduced-motion: reduce) { .chat-working-dot { animation: none; } }
</style>
