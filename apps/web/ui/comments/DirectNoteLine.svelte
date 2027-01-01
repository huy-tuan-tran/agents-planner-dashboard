<script lang="ts">
	// The lasting line about the last Send to agent now on one target: the time and how the note arrived (direct-note-view.ts). Nothing when no
	// note was sent to it.
	import { directNoteViewFor } from './comment-state.svelte.ts';

	let { target }: { target: string } = $props();
	const view = $derived(directNoteViewFor(target));
</script>

{#if view}
	<p class="direct-note-line" data-tone={view.tone} role="status">{view.text}</p>
{/if}
