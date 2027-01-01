<script lang="ts">
	// A chat visual full size, as the page's registry hands it to the lightbox: in the same kind of frame the chat drew it in.
	import type { LightboxFrame } from '../../docs/lightbox-state.svelte.ts';
	import ScriptedFrame from './ScriptedFrame.svelte';
	import VisualFrame from './VisualFrame.svelte';

	let { frame, title }: { frame: LightboxFrame; title: string } = $props();
</script>

{#if frame.kind === 'static'}
	<VisualFrame source={frame.source} {title} expanded />
{:else}
	<ScriptedFrame target={frame.target} {title} expanded />
{/if}
