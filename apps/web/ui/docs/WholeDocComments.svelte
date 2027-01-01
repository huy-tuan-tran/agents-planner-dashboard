<script lang="ts">
	// The "comment on the whole document" control: a button, the comments made that way, and the composer. An archived item (`readOnly`)
	// takes no comments: they are shown without a button.
	import type { Comment } from '@agent-planner/core/types/comments.ts';
	import CommentButton from '../comments/CommentButton.svelte';
	import CommentList from '../comments/CommentList.svelte';
	import CommentThread from '../comments/CommentThread.svelte';
	import { wholeDocButton } from './doc-blocks.ts';

	// `buttonInBar`: the caller draws the Comment button itself (the detail page's action bar); the thread and the composer stay here.
	let { docName, comments, readOnly = false, buttonInBar = false }: { docName: string; comments: readonly Comment[]; readOnly?: boolean; buttonInBar?: boolean } = $props();
	const button = $derived(wholeDocButton(docName));
</script>

<div class="doc-whole">
	{#if readOnly}
		{#if comments.length}<CommentList {comments} editable={false} />{/if}
	{:else}
		{#if !buttonInBar}
			<div class="doc-whole-actions">
				<CommentButton target={docName} quote="" key={button.key} count={comments.length} label={button.label} />
			</div>
		{/if}
		<CommentThread place={{ target: docName, block: 0, quote: '', whole: true }} key={button.key} {comments} />
	{/if}
</div>

<style>
	.doc-whole-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 0.4rem; }
</style>
