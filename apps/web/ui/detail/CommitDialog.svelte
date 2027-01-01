<script lang="ts">
	// The git viewer on one commit, in a dialog: opened by a `#commit/<sha>[@<repo>][/<path>]` link (route.svelte.ts). The Changes view is the code-diff
	// folder's (ui/code-diff/). Esc, a click outside or Close closes it.
	import ChangesView from '../code-diff/ChangesView.svelte';
	import { pageId } from '../lib/state.svelte.ts';
	import { closeCommitView, commitView } from './commit-state.svelte.ts';

	let dialog = $state<HTMLDialogElement | null>(null);

	$effect(() => {
		if (commitView.open && dialog && !dialog.open) dialog.showModal();
	});
</script>

<!-- A click on the backdrop (the dialog itself) closes it; the Close button and Esc do the same for the keyboard. -->
<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
<dialog bind:this={dialog} class="lightbox commit-dialog" id="commit-dialog" aria-label="Commit changes" onclose={closeCommitView} onclick={(event) => event.target === dialog && dialog?.close()}>
	{#if commitView.open && commitView.target}
		<div class="commit-dialog-head">
			<strong class="mono">{commitView.target.sha.slice(0, 12)}{commitView.target.repo ? ` in ${commitView.target.repo}` : ''}</strong>
			<button type="button" class="comment-cancel" id="commit-dialog-close" onclick={() => dialog?.close()}>Close</button>
		</div>
		{#key `${commitView.target.sha}:${commitView.target.repo}:${commitView.target.file}`}
			<ChangesView page={pageId} item={null} commit={commitView.target} label="Changes of this commit" />
		{/key}
	{/if}
</dialog>

<style>
	.commit-dialog { width: min(96vw, 1100px); overflow: auto; }
	.commit-dialog-head { display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; margin-bottom: 0.5rem; }
</style>
