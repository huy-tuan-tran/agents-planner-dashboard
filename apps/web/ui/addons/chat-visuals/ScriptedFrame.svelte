<script lang="ts">
	// A scripted visual (level D): an HTML visual file of the plan, or a mermaid diagram, in a frame whose `sandbox` allows scripts and nothing
	// else (never the same origin: its origin stays null, so it cannot reach this page, its storage or the dashboard's API). The page it loads
	// carries its own CSP (apps/server/src/addons/chat-visuals/chat-visual.ts): scripts only from /vendor/ and inline, no requests. The frame posts its
	// height on every change; the mermaid page asks for its diagram, which is posted to it as plain text.
	import type { ScriptedTarget } from '../../chat/chat-content.ts';
	import { FRAME_MESSAGES, frameMessage, scriptedFrameSrc } from './visual-frames.ts';

	let { target, title, expanded = false }: { target: ScriptedTarget; title: string; expanded?: boolean } = $props();
	const src = $derived(scriptedFrameSrc(target));
	let frame = $state<HTMLIFrameElement | null>(null);
	let height = $state(160);
	let ready = $state(false);

	function darkTheme(): boolean {
		const theme = document.documentElement.dataset.theme;
		return theme === 'dark' || (theme !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches);
	}

	// The frame's origin is null, so a message is known to be its own only by the window it came from, never by the origin it names.
	function onMessage(event: MessageEvent): void {
		if (!frame || event.source !== frame.contentWindow) return;
		const message = frameMessage(event.data);
		if (message?.type === 'height') height = message.height;
		else if (message?.type === 'ready') ready = true;
	}

	// The diagram goes again whenever its text changes (a reply still streaming). '*' because a null origin cannot be named.
	$effect(() => {
		if (ready && target.kind === 'mermaid') frame?.contentWindow?.postMessage({ type: FRAME_MESSAGES.render, text: target.text, dark: darkTheme() }, '*');
	});
</script>

<svelte:window onmessage={onMessage} />

{#if src}
	<iframe bind:this={frame} class="chat-frame" class:is-expanded={expanded} {title} sandbox="allow-scripts" src={src} referrerpolicy="no-referrer" height={height}></iframe>
{:else}
	<p class="chat-frame-note">{title}</p>
{/if}

<style>
	/* content-box: the height the frame reports is its content's, and the border goes around it (the page's default is border-box). */
	.chat-frame { display: block; box-sizing: content-box; width: calc(100% - 2px); border: 1px solid var(--border); border-radius: 8px; background: transparent; }
	.chat-frame.is-expanded { height: min(80vh, 1100px); }
	.chat-frame-note { font-size: 0.75rem; color: var(--fg-faint); }
</style>
