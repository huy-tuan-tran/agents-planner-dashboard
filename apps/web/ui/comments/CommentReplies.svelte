<script lang="ts">
	// The replies threaded under one comment (the main session's `comments.ts reply`, the Brainstorm session's answer), indented, each labeled by who wrote it.
	import type { Comment } from '@agent-planner/core/types/comments.ts';
	import { formatClock } from '../lib/format.ts';
	import { replyAuthorLabel } from './comment-logic.ts';

	let { comment }: { comment: Pick<Comment, 'id' | 'replies'> } = $props();
</script>

{#if comment.replies?.length}
	<ul class="comment-replies" data-replies-of={comment.id}>
		{#each comment.replies as reply (reply.replyId)}
			<li class="comment-reply" data-reply-id={reply.replyId} data-by={reply.by === 'brainstorm' ? 'brainstorm' : 'main'}>
				<div class="comment-head">
					<span class="pill comment-reply-by">{replyAuthorLabel(reply.by)}</span>
					<span class="comment-time mono">{formatClock(reply.at)}</span>
				</div>
				<p class="comment-text">{reply.text}</p>
			</li>
		{/each}
	</ul>
{/if}
