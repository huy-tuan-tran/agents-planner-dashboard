<script lang="ts">
	// The comments of one item, as given (a caller filters them with `matchesFilter`, or uses CommentThread, which does).
	import type { Comment } from '@agent-planner/core/types/comments.ts';
	import CommentItem from './CommentItem.svelte';

	let { comments, editable = true }: { comments: readonly Comment[]; editable?: boolean } = $props();
</script>

<ul class="comment-list">
	{#each comments as comment (comment.id)}
		<CommentItem {comment} {editable} />
	{/each}
</ul>
