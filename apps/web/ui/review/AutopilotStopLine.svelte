<script lang="ts">
	// The reason line right under a card's title when autopilot handed the card to the user (specs/addons/autopilot.md, "Why a card was handed to the
	// user"): "Autopilot stopped: <reason> (rule: <id>, <verdict>)", drawn as text from the card's own recorded fields. Nothing is drawn for any other card.
	import { autopilotRequestLine } from './item-tags.ts';
	import type { WaitedFields } from '@agent-planner/core/domain/autopilot-wait.ts';

	let { item }: { item: WaitedFields & { status?: string } } = $props();
	const line = $derived(autopilotRequestLine(item));
</script>

{#if line}
	<p class="autopilot-stop-line" data-autopilot-stop>{line}</p>
{/if}

<style>
	.autopilot-stop-line { margin: 0.3rem 0 0.1rem; font-size: 0.78rem; line-height: 1.35; color: var(--fg-muted); overflow-wrap: anywhere; }
</style>
