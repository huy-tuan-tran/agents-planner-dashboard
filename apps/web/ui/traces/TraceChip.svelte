<script lang="ts">
	import { openTrace } from './traces-state.svelte.ts';

	let { trace }: { trace: string } = $props();
</script>

<button class="trace-chip mono" type="button" title="Show this workflow in the Traces tab" onclick={() => openTrace(trace)}>{trace}</button>
