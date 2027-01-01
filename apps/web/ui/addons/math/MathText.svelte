<script lang="ts">
	// A formula in the text: the checked tree, or the TeX source as code when it does not parse or is over a cap (the user then sees what the
	// reply wrote instead of a hole). Display math sits on a line of its own and scrolls sideways when it is wider than the column.
	import MathTree from './MathTree.svelte';
	import { renderMath } from './math-render.ts';

	let { source, display = false }: { source: string; display?: boolean } = $props();
	const result = $derived(renderMath(source, display));
</script>

{#if result.ok}<span class={display ? 'math-text math-display' : 'math-text'}><MathTree node={result.tree} /></span>{:else}<code class={display ? 'math-source math-display' : 'math-source'}>{source}</code>{/if}

<style>
	.math-display {
		display: block;
		overflow-x: auto;
		margin: 0.5rem 0;
		padding-block: 0.2rem;
	}
	/* The root element's `display` attribute is not bound (MathTree.svelte); display math gets the same from CSS. */
	.math-display :global(math) {
		display: block;
		display: block math;
	}
	/* The walker bounds every length; this keeps whatever a formula shifts or pads from painting outside its own box, over the text around
	   it. The small margin leaves room for glyphs that overhang their box (italic letters, large operators). */
	.math-text :global(math) {
		clip-path: inset(-0.25em);
	}
	/* An inline formula stays inside its line's column: wider than it, it scrolls on its own. */
	.math-text:not(.math-display) {
		display: inline-block;
		max-width: 100%;
		overflow-x: auto;
		vertical-align: middle;
	}
	code.math-display {
		white-space: pre-wrap;
		overflow-wrap: anywhere;
	}
</style>
