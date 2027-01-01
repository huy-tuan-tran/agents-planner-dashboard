<script lang="ts">
	// The comments whose block, task or finding is gone, each under the text it quoted. Draws nothing when the filter hides them all.
	import type { Comment } from '@agent-planner/core/types/comments.ts';
	import { S } from '../lib/state.svelte.ts';
	import CommentItem from './CommentItem.svelte';
	import { matchesFilter } from './comment-logic.ts';

	let { title, orphans }: { title: string; orphans: readonly Comment[] } = $props();
	const visible = $derived(orphans.filter((comment) => matchesFilter(comment, S.commentFilter)));
</script>

<div class="comment-orphans">
	<h4>{title}</h4>
	<ul class="comment-list">
		{#each visible as comment (comment.id)}
			<li class="comment-orphan">
				<div class="comment-quote mono">{comment.quote || `block ${comment.block}`}</div>
				<ul class="comment-list"><CommentItem {comment} /></ul>
			</li>
		{/each}
	</ul>
</div>

<style>
	/* The comment sits in a list of its own inside the quote's list item: no gap under it. */
	.comment-orphan > .comment-list {
		margin-bottom: 0;
	}
</style>
