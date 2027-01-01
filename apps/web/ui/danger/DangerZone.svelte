<script lang="ts">
	// The plan page's danger zone: delete the plan by MOVING it to plans/_deleted/ (nothing is erased). Opening it shows what would move
	// and what blocks it; the plan id must be typed to confirm.
	import { errorMessage } from '../lib/format.ts';
	import { currentPlan } from '../lib/state.svelte.ts';
	import type { ErrorReply, FootprintReply } from '../lib/types.ts';
	import { PREVIEW_UNREADABLE, deleteAllowed, describeDelete } from './danger-zone.ts';
	import { url } from '../lib/base.ts';
	import { JSON_HEADERS } from '../lib/post.ts';

	let previewText = $state('Loading...');
	// Blocked until a preview says otherwise; a re-open keeps the last answer while the new one loads.
	let blocked = $state(true);
	let typed = $state('');
	let deleting = $state(false);
	let status = $state('');
	const canDelete = $derived(deleteAllowed({ blocked, typed, planId: currentPlan, deleting }));

	async function loadPreview(event: Event & { currentTarget: HTMLDetailsElement }): Promise<void> {
		if (!event.currentTarget.open) return;
		previewText = 'Loading...';
		let preview = PREVIEW_UNREADABLE;
		try {
			const res = await fetch(url(`/api/plans/footprint?plan=${encodeURIComponent(currentPlan)}`));
			if (!res.ok) throw new Error(String(res.status));
			const reply: FootprintReply = await res.json();
			preview = describeDelete(reply);
		} catch {
			// An unknown plan (404, plain text) or a server that is down: the zone says so and stays blocked.
		}
		previewText = preview.text;
		blocked = preview.blocked;
	}

	async function deletePlan(): Promise<void> {
		deleting = true;
		status = 'moving...';
		try {
			const res = await fetch(url('/api/plans/delete'), { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ plan: currentPlan, confirm: typed.trim() }) });
			const reply: ErrorReply = await res.json().catch(() => ({}));
			if (!res.ok) throw new Error(reply.error ?? `request failed (${res.status})`);
			location.assign(url('/'));
		} catch (err) {
			status = errorMessage(err);
			deleting = false;
		}
	}
</script>

<details class="danger-zone" id="danger-zone" ontoggle={loadPreview}>
	<summary>Danger zone</summary>
	<p class="danger-text" id="danger-text">{previewText}</p>
	<div class="draft-form-row">
		<input type="text" id="danger-confirm" class="draft-input" autocomplete="off" placeholder="Type the plan id to confirm" aria-label="Type the plan id to confirm" bind:value={typed} />
		<button type="button" class="filter-btn danger-btn" id="danger-delete" disabled={!canDelete} onclick={deletePlan}>Delete plan (move to _deleted)</button>
	</div>
	<span class="comment-status" id="danger-status" role="status">{status}</span>
</details>
