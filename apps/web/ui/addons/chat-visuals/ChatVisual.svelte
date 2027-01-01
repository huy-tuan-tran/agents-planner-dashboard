<script lang="ts">
	// One visual of a reply in place: its title, Expand (the lightbox shows it full size) and the frame; a fence also keeps its source under a
	// fold. An SVG fence or an `html preview` fence is static (VisualFrame); an HTML visual file or a mermaid fence is scripted (ScriptedFrame).
	import { openLightboxFrame } from '../../docs/lightbox-state.svelte.ts';
	import { pageId } from '../../lib/state.svelte.ts';
	import CodeBlock from '../../chat/CodeBlock.svelte';
	import ScriptedFrame from './ScriptedFrame.svelte';
	import VisualFrame from './VisualFrame.svelte';
	import type { ScriptedTarget, VisualReplyPart } from '../../chat/chat-content.ts';
	import { FENCE_TITLES, staticVisualSource, svgAspectRatio } from './visual-frames.ts';

	let { part }: { part: VisualReplyPart } = $props();
	const title = $derived(part.kind === 'visual-file' ? part.title || part.file : FENCE_TITLES[part.fence]);
	const staticFence = $derived(part.kind === 'visual-fence' && part.fence !== 'mermaid' ? part.fence : null);
	const staticSource = $derived(part.kind === 'visual-fence' && staticFence ? staticVisualSource(staticFence, part.text) : '');
	const ratio = $derived(part.kind === 'visual-fence' && staticFence === 'svg' ? svgAspectRatio(part.text) : null);
	const target = $derived<ScriptedTarget>(part.kind === 'visual-file' ? { kind: 'file', plan: pageId, file: part.file } : { kind: 'mermaid', text: part.text });

	function expand(): void {
		openLightboxFrame(staticFence ? { kind: 'static', source: staticSource } : { kind: 'scripted', target }, title);
	}
</script>

<figure class="chat-visual">
	<div class="chat-visual-head">
		<span class="chat-visual-title">{title}</span>
		<button type="button" class="chat-visual-expand" aria-label="Expand {title}" onclick={expand}>Expand</button>
	</div>
	{#if staticFence}
		<VisualFrame source={staticSource} {title} {ratio} />
	{:else}
		<ScriptedFrame {target} {title} />
	{/if}
	{#if part.kind === 'visual-fence'}
		<details class="chat-visual-source">
			<summary>Source</summary>
			<CodeBlock text={part.text} lang={part.fence === 'mermaid' ? '' : part.fence === 'svg' ? 'svg' : 'html'} />
		</details>
	{/if}
</figure>

<style>
	.chat-visual { margin: 0.5rem 0; min-width: 0; }
	.chat-visual-head { display: flex; align-items: baseline; justify-content: space-between; gap: 0.5rem; margin-bottom: 0.25rem; }
	.chat-visual-title { font-size: 0.78rem; color: var(--fg-muted); overflow-wrap: anywhere; }
	.chat-visual-expand { flex: none; padding: 0.1rem 0.5rem; border: 1px solid var(--border); border-radius: 999px; background: var(--bg-raised); color: var(--fg); font-size: 0.72rem; cursor: pointer; }
	.chat-visual-expand:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
	.chat-visual-source { margin-top: 0.25rem; font-size: 0.75rem; color: var(--fg-muted); }
	.chat-visual-source summary { cursor: pointer; }
</style>
