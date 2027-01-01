<script lang="ts">
	// Editing a comment of yours: its text and its screenshots (remove one, add more). The log stays append-only: the server stores an `edit`
	// record. `onDone(saved)` runs after Save (true) or Cancel (false).
	import { untrack } from 'svelte';
	import { errorMessage } from '../lib/format.ts';
	import type { Comment } from '@agent-planner/core/types/comments.ts';
	import { postCommentEdit } from './comment-api.ts';
	import { SHOT_FAILED_MESSAGE, commentShotUrl, editProblem, fieldId } from './comment-logic.ts';
	import { editDrafts } from './comment-state.svelte.ts';
	import { imageDraft } from './image-draft.svelte.ts';
	import ImagePicker from './ImagePicker.svelte';

	let { plan, comment, onDone }: { plan: string; comment: Pick<Comment, 'id' | 'text' | 'images'>; onDone: (saved: boolean) => void } = $props();
	const key = $derived(`edit:${comment.id}`);
	// What is being typed (and which screenshots stay) survives the page drawing again. Read once: an editor is for one comment, so a
	// caller that shows another comment mounts another editor.
	const saved = untrack(() => editDrafts.get(comment.id) ?? { text: comment.text ?? '', keep: [...(comment.images ?? [])] });
	untrack(() => editDrafts.set(comment.id, saved));
	let text = $state(saved.text);
	let keep = $state<readonly string[]>(saved.keep);
	let status = $state('');
	let saving = $state(false);
	const draft = $derived(imageDraft(key, plan));

	function finish(wasSaved: boolean): void {
		editDrafts.delete(comment.id);
		draft.clear();
		onDone(wasSaved);
	}

	function dropShot(name: string): void {
		keep = keep.filter((other) => other !== name);
		saved.keep = [...keep];
	}

	async function save(): Promise<void> {
		saving = true;
		status = 'Saving...';
		try {
			await draft.settled();
			if (draft.failed()) throw new Error(SHOT_FAILED_MESSAGE);
			const images = draft.ids();
			const typed = text.trim();
			const problem = editProblem(typed, keep.length, images.length);
			if (problem) throw new Error(problem);
			await postCommentEdit(plan, comment.id, typed, keep, images);
			finish(true);
		} catch (err) {
			saving = false;
			status = `Not saved: ${errorMessage(err)}`;
		}
	}
</script>

<div class="comment-editor">
	<label class="visually-hidden" for={fieldId(key, 'text')}>Edit the comment</label>
	<textarea
		bind:value={text}
		id={fieldId(key, 'text')}
		name="comment"
		class="comment-input"
		rows="3"
		maxlength="2000"
		autocomplete="off"
		oninput={() => (saved.text = text)}
		onpaste={draft.onPaste}
		ondragover={draft.onDragOver}
		ondrop={draft.onDrop}
	></textarea>
	<div class="comment-image-list">
		{#each keep as name (name)}
			<figure class="comment-image is-ready">
				<button type="button" class="comment-image-remove" aria-label="Remove this screenshot from the comment" onclick={() => dropShot(name)}>×</button>
				<img alt="Screenshot already on the comment" src={commentShotUrl(plan, comment.id, name)} />
				<figcaption class="mono">on the comment</figcaption>
			</figure>
		{/each}
	</div>
	<ImagePicker {draft} />
	<div class="comment-actions">
		<button type="button" class="comment-send" disabled={saving} onclick={save}>Save changes</button>
		<button type="button" class="comment-cancel" onclick={() => finish(false)}>Cancel</button>
		<span class="comment-status" role="status">{status}</span>
	</div>
</div>
