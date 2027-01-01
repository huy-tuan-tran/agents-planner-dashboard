<script lang="ts">
	// A static visual (level C): an SVG drawing or an `html preview` page from a reply, shown only inside a frame with an empty `sandbox` (no
	// scripts, no same-origin, no forms, no popups) and the docs' frame CSP, built from the page made safe by sanitizeHtmlPage (ui/docs/html-doc.ts),
	// like HtmlDoc. It runs nothing, so it cannot say its height: an SVG's follows its shape, a page gets a fixed one; Expand shows it whole.
	import { htmlFrameCsp, sanitizeHtmlPage } from '../../docs/html-doc.ts';
	import { pageId } from '../../lib/state.svelte.ts';
	import { staticFrameHeight } from './visual-frames.ts';

	let { source, title, ratio = null, expanded = false }: { source: string; title: string; ratio?: number | null; expanded?: boolean } = $props();
	const page = $derived(sanitizeHtmlPage(source, null, pageId));
	// Svelte's iframe type does not know the `csp` attribute, so it is set through a spread.
	const frameCsp = htmlFrameCsp(location.origin);
	let width = $state(0);
	const height = $derived(staticFrameHeight(width, ratio));
</script>

<iframe class="chat-frame chat-frame-static" class:is-expanded={expanded} {title} sandbox="" {...{ csp: frameCsp }} referrerpolicy="no-referrer" srcdoc={page.html} height={height} bind:clientWidth={width}></iframe>

<style>
	.chat-frame { display: block; width: 100%; border: 1px solid var(--border); border-radius: 8px; background: #fff; }
	.chat-frame.is-expanded { height: min(80vh, 1100px); }
</style>
