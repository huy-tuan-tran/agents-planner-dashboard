<script lang="ts">
	// One line of the plan's source: its number (a button that opens the composer; shift+click another line for a range), its text, the
	// comments that start here, and the composer while one that starts here is open (a range's composer sits under its first line).
	import type { Comment } from '@agent-planner/core/types/comments.ts';
	import { S } from '../lib/state.svelte.ts';
	import CommentComposer from '../comments/CommentComposer.svelte';
	import CommentList from '../comments/CommentList.svelte';
	import { matchesFilter } from '../comments/comment-logic.ts';
	import { clickSourceLine } from './plan-doc-state.svelte.ts';
	import { keyStart, planLineKey, sourceLineLabel } from './plan-doc-view.ts';

	let { line, text, quote, comments }: { line: number; text: string; quote: string; comments: readonly Comment[] } = $props();
	const key = $derived(planLineKey(line, line));
	const visible = $derived(comments.filter((comment) => matchesFilter(comment, S.commentFilter)));
	const composerKey = $derived(S.composerKey !== null && keyStart(S.composerKey) === line ? S.composerKey : null);
	let button = $state<HTMLButtonElement | null>(null);

	// Closing the composer asks for the focus to come back to this line's number.
	$effect(() => {
		const wanted = S.focusAfterRender;
		if (wanted?.type !== 'button' || wanted.key !== key || !button) return;
		button.focus();
		S.focusAfterRender = null;
	});
</script>

<div class="src-line">
	<button bind:this={button} class={['src-no', comments.length > 0 && 'has-comments']} type="button" data-comment-key={key} aria-label={sourceLineLabel(line, comments.length)} onclick={(event) => clickSourceLine(line, event.shiftKey)}>{line}</button>
	<code class="src-text">{text || ' '}</code>
</div>
{#if visible.length}
	<div class="src-comments"><CommentList comments={visible} /></div>
{/if}
{#if composerKey !== null}
	{#key composerKey}
		<div class="src-comments"><CommentComposer place={{ target: composerKey, block: line, quote }} key={composerKey} /></div>
	{/key}
{/if}
