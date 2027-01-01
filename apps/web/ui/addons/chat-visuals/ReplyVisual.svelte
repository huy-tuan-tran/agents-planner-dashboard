<script lang="ts">
	// One visual of a reply in place, as the page's registry hands it to ReplyBody: an image file a `::visual` line names (enlargeable, drawn by
	// the chat's own ChatPicture), or an HTML visual file or a mermaid, svg or `html preview` fence in its frame (ChatVisual).
	import ChatPicture from '../../chat/ChatPicture.svelte';
	import type { VisualReplyPart } from '../../chat/chat-content.ts';
	import { pageId } from '../../lib/state.svelte.ts';
	import ChatVisual from './ChatVisual.svelte';

	let { part }: { part: VisualReplyPart } = $props();
</script>

{#if part.kind === 'visual-file' && part.type === 'image'}
	<ChatPicture source={{ kind: 'file', plan: pageId, file: part.file }} name={part.file} caption={part.title} />
{:else}
	<ChatVisual {part} />
{/if}
