<script lang="ts">
	// An item's URL: the one clickable link in the library, http(s) only (checked by the server and again here), opened in a new tab with
	// no opener and no referrer, and a button that copies it. Any other URL is shown as text.
	import { linkHref } from './library-view.ts';

	let { url }: { url: string } = $props();
	const href = $derived(linkHref(url));
	let copied = $state<'' | 'Copied' | 'Copy failed'>('');
	let timer: ReturnType<typeof setTimeout> | undefined;

	async function copy(): Promise<void> {
		try {
			await navigator.clipboard.writeText(href ?? url);
			copied = 'Copied';
		} catch {
			copied = 'Copy failed';
		}
		clearTimeout(timer);
		timer = setTimeout(() => (copied = ''), 1500);
	}
</script>

{#if url}
	<span class="library-link">
		{#if href}
			<a class="library-url" {href} rel="noopener noreferrer" target="_blank">{url}</a>
		{:else}
			<span class="library-url">{url}</span>
		{/if}
		<button type="button" class="filter-btn" onclick={copy}>{copied || 'Copy link'}</button>
	</span>
{/if}
