<script lang="ts">
	// One comment: when and how it stands, its text, screenshots, evidence and resolution; or, while it is being edited, its editor.
	// `editable: false` for a comment that can no longer change (a comment under an archived item). Every comment carries `data-comment-id`.
	import type { Comment } from '@agent-planner/core/types/comments.ts';
	import { S } from '../lib/state.svelte.ts';
	import { formatClock } from '../lib/format.ts';
	import { openLightbox } from '../docs/lightbox-state.svelte.ts';
	import { OUTCOME_LABEL, outcomeOf } from '../lib/outcome.ts';
	import TraceChip from '../traces/TraceChip.svelte';
	import CommentReplies from './CommentReplies.svelte';
	import CommentEditor from './CommentEditor.svelte';
	import { commentItemClass, commentShotUrl, statusPillClass } from './comment-logic.ts';
	import { startEditing, stopEditing } from './comment-state.svelte.ts';

	let { comment, editable = true }: { comment: Comment; editable?: boolean } = $props();
	const editing = $derived(editable && S.editingComment === comment.id);
	const outcome = $derived(outcomeOf(comment));
</script>

<li class={commentItemClass(comment.status, editing) + (comment.kind === 'changelog' ? ' changelog' : '')} data-comment-id={comment.id}>
	{#if comment.kind === 'changelog'}
		<span class="comment-time mono">{formatClock(comment.at)}</span> <span class="changelog-text">{comment.text}</span> <span class="changelog-by mono">{comment.by || ''}</span>
		{#if comment.trace}<TraceChip trace={comment.trace} />{/if}
	{:else if editing}
		<CommentEditor plan={S.planId} {comment} onDone={stopEditing} />
	{:else}
		<div class="comment-head">
			<span class={statusPillClass(comment.status)} data-outcome={outcome}>{comment.kind === 'direct' ? 'sent to agent' : (OUTCOME_LABEL[outcome] ?? outcome)}</span>
			<span class="comment-time mono">{formatClock(comment.at)}</span>
			{#if comment.edited}
				<span class="comment-edited mono" title="You changed this comment">edited {formatClock(comment.edited)}</span>
			{/if}
			{#if comment.trace}
				<TraceChip trace={comment.trace} />
			{/if}
			{#if editable && comment.status === 'open'}
				<button class="comment-cancel comment-edit-open" type="button" aria-label="Edit this comment" onclick={() => startEditing(comment.id)}>Edit</button>
			{/if}
		</div>
		{#if comment.text}
			<p class="comment-text">{comment.text}</p>
		{/if}
		{#if comment.images?.length}
			<div class="comment-shots">
				{#each comment.images as name (name)}
					{@const src = commentShotUrl(S.planId, comment.id, name)}
					<button class="doc-image-open comment-shot" type="button" aria-label="Enlarge the screenshot" onclick={() => openLightbox(src, `Screenshot on a comment (${formatClock(comment.at)})`)}>
						<img alt="Screenshot attached to the comment" loading="lazy" {src} />
					</button>
				{/each}
			</div>
		{/if}
		{#if comment.evidence?.length}
			<details class="comment-evidence">
				<summary>Evidence ({comment.evidence.length})</summary>
				<ul>
					{#each comment.evidence as line, index (index)}
						<li class="mono">{line}</li>
					{/each}
				</ul>
			</details>
		{/if}
		{#if comment.resolution || comment.followItem}
			<p class="comment-resolution" data-outcome={outcome}>
				{comment.resolution || ''}
				{#if comment.followItem}
					<a class="comment-followup-link" href="#review/{comment.followItem}">Open linked item →</a>
				{/if}
			</p>
		{/if}
		<CommentReplies {comment} />
	{/if}
</li>
