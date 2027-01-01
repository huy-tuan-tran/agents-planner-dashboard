<script lang="ts">
	// What shows under a commentable item: its comments the filter lets through, and its composer while it is open. Its button is
	// CommentButton, which the item places where it wants; give both the same `key`.
	import type { Comment } from '@agent-planner/core/types/comments.ts';
	import { S } from '../lib/state.svelte.ts';
	import CommentComposer from './CommentComposer.svelte';
	import CommentList from './CommentList.svelte';
	import { matchesFilter } from './comment-logic.ts';
	import type { CommentPlace } from './comment-logic.ts';

	let { place, key, comments }: { place: CommentPlace; key: string; comments: readonly Comment[] } = $props();
	const visible = $derived(comments.filter((comment) => matchesFilter(comment, S.commentFilter)));
</script>

{#if visible.length}
	<CommentList comments={visible} />
{/if}
{#if S.composerKey === key}
	<CommentComposer {place} {key} />
{/if}
