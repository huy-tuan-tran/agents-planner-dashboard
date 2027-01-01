<script lang="ts">
	// The screenshots on a comment being written: their thumbnails and the hint that says how to add one. There is no file button (the user's choice,
	// 2026-12-10): pasting and dropping happen on the comment box (ImageDraft.onPaste / onDragOver / onDrop), which the box's own component wires up.
	import type { ImageDraft } from './image-draft.svelte.ts';
	import { imageCaption, imagesHint } from './comment-logic.ts';

	let { draft }: { draft: ImageDraft } = $props();
</script>

<div class="comment-images">
	<div class="comment-image-list">
		{#each draft.entries as entry (entry.uid)}
			<figure class="comment-image is-{entry.state}">
				<button type="button" class="comment-image-remove" aria-label="Remove {entry.name}" onclick={() => draft.remove(entry.uid)}>×</button>
				<img alt={entry.name} src={entry.dataUrl || undefined} />
				<figcaption class="mono">{imageCaption(entry)}</figcaption>
			</figure>
		{/each}
	</div>
	<div class="comment-image-tools">
		<span class="comment-image-hint mono">{imagesHint(draft.count)}</span>
	</div>
</div>
