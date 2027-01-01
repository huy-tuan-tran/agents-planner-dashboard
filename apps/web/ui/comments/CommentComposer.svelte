<script lang="ts">
	import { relayFollowUp } from '../review/brainstorm-state.svelte.ts';
	// The box for a new comment: text, screenshots, Add comment, and Send to agent now. `key` identifies the box (the same key as its comment
	// button), so a draft survives closing it, and the screenshots stay with it.
	import { onMount, untrack } from 'svelte';
	import { S } from '../lib/state.svelte.ts';
	import { live } from '../lib/live.svelte.ts';
	import { errorMessage } from '../lib/format.ts';
	import { postComment } from './comment-api.ts';
	import { commentDrafts, closeComposer, sendDirectNoteTo } from './comment-state.svelte.ts';
	import { askSessionOn } from '../review/ask-answer.svelte.ts';
	import DirectNoteLine from './DirectNoteLine.svelte';
	import { COMPOSER_NOTE, SHOT_FAILED_MESSAGE, directNoteAllowed, directNoteButton, fieldId, newCommentProblem } from './comment-logic.ts';
	import type { CommentPlace } from './comment-logic.ts';
	import { imageDraft } from './image-draft.svelte.ts';
	import ImagePicker from './ImagePicker.svelte';

	let { place, key }: { place: CommentPlace; key: string } = $props();
	const draft = $derived(imageDraft(key, S.planId));
	// Read once: a composer is for one key, so a caller that opens another mounts another composer.
	let text = $state(untrack(() => commentDrafts.get(key) ?? ''));
	let status = $state('');
	let sending = $state(false);
	let box = $state<HTMLTextAreaElement | null>(null);
	const directButton = $derived(directNoteButton(place.target, live.payload?.pending ?? []));
	const directAllowed = $derived(directNoteAllowed(place.target, live.payload?.pending ?? [], askSessionOn()));

	// Opened by its comment button: the box takes the focus.
	onMount(() => {
		if (S.focusAfterRender?.type !== 'composer' || !box) return;
		box.focus();
		if (document.activeElement === box) S.focusAfterRender = null;
	});

	async function add(): Promise<void> {
		const typed = text.trim();
		sending = true;
		status = 'Saving...';
		try {
			await draft.settled();
			if (draft.failed()) throw new Error(SHOT_FAILED_MESSAGE);
			const images = draft.ids();
			const problem = newCommentProblem(typed, images.length);
			if (problem) throw new Error(problem);
			const savedId = await postComment(S.planId, place, typed, images);
			// A comment on an ask goes to the Brainstorm session too (while the chat-engine add-on is on); its reply becomes the next answer.
			if (typed) void relayFollowUp(place.target, savedId);
			commentDrafts.delete(key);
			draft.clear();
			closeComposer(key);
		} catch (err) {
			sending = false;
			status = `Not saved: ${errorMessage(err)}`;
		}
	}

	// The box stays open after a send: the line under it (DirectNoteLine) says how the note arrived and stays after the box closes.
	async function sendNow(): Promise<void> {
		sending = true;
		status = '';
		if (await sendDirectNoteTo(S.planId, place, text.trim())) {
			text = '';
			commentDrafts.delete(key);
		}
		sending = false;
	}
</script>

<div class="comment-composer">
	<label class="visually-hidden" for={fieldId(key, 'text')}>Comment text</label>
	<textarea
		bind:this={box}
		bind:value={text}
		id={fieldId(key, 'text')}
		name="comment"
		class="comment-input"
		rows="3"
		maxlength="2000"
		autocomplete="off"
		placeholder="Comment or change of direction for the coordinator"
		aria-describedby={fieldId(key, 'note')}
		oninput={() => commentDrafts.set(key, text)}
		onkeydown={(event) => event.key === 'Escape' && closeComposer(key)}
		onpaste={draft.onPaste}
		ondragover={draft.onDragOver}
		ondrop={draft.onDrop}
	></textarea>
	<ImagePicker {draft} />
	<div class="comment-actions">
		<button type="button" class="comment-send" disabled={sending} onclick={add}>Add comment</button>
		{#if directAllowed}
			<button type="button" class="comment-direct" disabled={sending} title={directButton.title} onclick={sendNow}>{directButton.label}</button>
		{/if}
		<button type="button" class="comment-cancel" onclick={() => closeComposer(key)}>Cancel</button>
		<span class="comment-status" role="status">{status}</span>
	</div>
	<DirectNoteLine target={place.target} />
	<p class="comment-note" id={fieldId(key, 'note')}>{COMPOSER_NOTE}</p>
</div>
