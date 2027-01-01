<script lang="ts">
	// A formula of a markdown block, drawn by the math add-on through the registry; with no renderer, its TeX source as text.
	import { rendererFor } from '../addons/installed.ts';

	let { source, display = false }: { source: string; display?: boolean } = $props();
	const MathRenderer = rendererFor('math');
</script>

{#if MathRenderer}<MathRenderer {source} {display} />{:else}<code class="math-source">{source}</code>{/if}
