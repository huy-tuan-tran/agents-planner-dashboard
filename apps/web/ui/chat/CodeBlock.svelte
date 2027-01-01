<script lang="ts">
	// A fenced code block of a reply, highlighted: code-tokens.ts cuts it into tokens, and each is {...} text in a span whose class names its
	// kind. A language the tokenizer does not know is drawn plain.
	import { tokenizeCode } from './code-tokens.ts';

	let { text, lang }: { text: string; lang: string } = $props();
	const tokens = $derived(tokenizeCode(text, lang));
</script>

<pre class="doc-code chat-code"><code>{#each tokens as token, index (index)}{#if token.kind === 'plain'}{token.text}{:else}<span class="tok-{token.kind}">{token.text}</span>{/if}{/each}</code></pre>

<style>
	/* Colours from the theme's status palette, so both themes read; the type and tag purple has its own light and dark values. */
	.chat-code { --tok-purple: #7c3aed; }
	:global(:root[data-theme='dark']) .chat-code { --tok-purple: #c4a7ff; }
	@media (prefers-color-scheme: dark) {
		:global(:root:not([data-theme='light'])) .chat-code { --tok-purple: #c4a7ff; }
	}
	.tok-comment { color: var(--fg-faint); font-style: italic; }
	.tok-string { color: var(--status-done-fg); }
	.tok-number, .tok-literal { color: var(--status-waiting-fg); }
	.tok-keyword { color: var(--status-running-fg); font-weight: 600; }
	.tok-type, .tok-tag { color: var(--tok-purple); }
	.tok-function { color: var(--accent); }
	.tok-property, .tok-attribute { color: var(--status-running-fg); }
	.tok-variable, .tok-meta { color: var(--status-waiting-fg); }
	.tok-inserted { color: var(--status-done-fg); background: var(--status-done-bg); }
	.tok-deleted { color: var(--status-blocked-fg); background: var(--status-blocked-bg); }
</style>
