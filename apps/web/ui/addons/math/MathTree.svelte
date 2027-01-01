<script lang="ts">
	// One node of a checked formula tree (math-tree.ts), drawn as a MathML element of its own. The namespace is bound as an expression
	// (xmlns={MATHML_NS}): that is what makes Svelte create the element in the MathML namespace; a fixed `xmlns` or a bare tag would make an
	// SVG or HTML element. Every attribute is bound by name, from the allowed list only, and never as a spread, a style, a class or an address.
	import { MATHML_NS } from './math-tree.ts';
	import type { MathNodeData } from './math-tree.ts';
	import MathTree from './MathTree.svelte';

	let { node }: { node: MathNodeData } = $props();
</script>

{#if typeof node === 'string'}{node}{:else}<svelte:element
		this={node.tag}
		xmlns={MATHML_NS}
		displaystyle={node.attributes.displaystyle}
		scriptlevel={node.attributes.scriptlevel}
		mathvariant={node.attributes.mathvariant}
		mathcolor={node.attributes.mathcolor}
		mathbackground={node.attributes.mathbackground}
		mathsize={node.attributes.mathsize}
		width={node.attributes.width}
		height={node.attributes.height}
		depth={node.attributes.depth}
		lspace={node.attributes.lspace}
		rspace={node.attributes.rspace}
		voffset={node.attributes.voffset}
		minsize={node.attributes.minsize}
		maxsize={node.attributes.maxsize}
		linethickness={node.attributes.linethickness}
		rowspacing={node.attributes.rowspacing}
		columnspacing={node.attributes.columnspacing}
		columnalign={node.attributes.columnalign}
		columnlines={node.attributes.columnlines}
		rowlines={node.attributes.rowlines}
		notation={node.attributes.notation}
		linebreak={node.attributes.linebreak}
		stretchy={node.attributes.stretchy}
		fence={node.attributes.fence}
		separator={node.attributes.separator}
		accent={node.attributes.accent}
		accentunder={node.attributes.accentunder}
		largeop={node.attributes.largeop}
		symmetric={node.attributes.symmetric}
		movablelimits={node.attributes.movablelimits}
	>{#each node.children as child}<MathTree node={child} />{/each}</svelte:element>{/if}
