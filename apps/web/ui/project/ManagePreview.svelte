<script lang="ts">
	// A project-form change's preview: the lines the server answered (as text), Confirm and Cancel while it may be applied, and the status line.
	import type { ManageFlow } from './manage-flow.svelte.ts';
	import { confirmLabel } from './project-manage.ts';

	let { flow, onConfirm }: { flow: ManageFlow; onConfirm: () => void } = $props();
</script>

{#if flow.lines.length}
	<ul class="manage-preview" id="manage-preview">
		{#each flow.lines as line, index (index)}
			<li>{line}</li>
		{/each}
	</ul>
{/if}
{#if flow.pending}
	<div class="draft-form-row">
		<button type="button" class="filter-btn" class:danger-btn={flow.pending.request.action === 'remove'} id="manage-confirm" disabled={flow.busy} onclick={onConfirm}>{confirmLabel(flow.pending.request.action)}</button>
		<button type="button" class="filter-btn" id="manage-cancel" disabled={flow.busy} onclick={() => flow.cancel()}>Cancel</button>
	</div>
{/if}
<span class="comment-status" id="manage-status" role="status">{flow.status}</span>
