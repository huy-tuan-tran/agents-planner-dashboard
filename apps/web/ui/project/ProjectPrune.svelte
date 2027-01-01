<script lang="ts">
	// Prune at the foot of the project page's Plans tab (specs/core/data-lifecycle.md, "Prune"): the one way the page deletes history. Preview asks what a prune of
	// everything older than N months would remove (counts and sizes, nothing removed); only Confirm, after a preview, removes it. Archived cards, their pictures
	// and the old log months go; "pictures only" keeps every card's text. The same preview is `data.ts prune --dry-run`; the CLI's real run needs the user's words.
	import { url } from '../lib/base.ts';
	import { live } from '../lib/live.svelte.ts';
	import { errorMessage } from '../lib/format.ts';
	import { JSON_HEADERS } from '../lib/post.ts';
	import { plural } from '@agent-planner/core/domain/plural.ts';

	interface PruneReply {
		dryRun: boolean;
		lines: string[];
		total: { cards: number; attachments: number; logs: number; bytes: number };
		error?: string;
		token?: string;
	}

	const project = $derived(live.project?.project ?? null);
	let months = $state(3);
	let picturesOnly = $state(false);
	let preview = $state<PruneReply | null>(null);
	let note = $state('');
	let busy = $state(false);

	async function send(dryRun: boolean): Promise<void> {
		if (!project) return;
		busy = true;
		note = '';
		try {
			const res = await fetch(url('/api/data/prune'), {
				method: 'POST',
				headers: JSON_HEADERS,
				body: JSON.stringify({ project: project.id, months, picturesOnly, dryRun, ...(dryRun ? {} : { confirm: true, token: preview?.token }) }),
			});
			const data: PruneReply = await res.json().catch(() => ({ dryRun, lines: [], total: { cards: 0, attachments: 0, logs: 0, bytes: 0 } }));
			if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
			if (dryRun) preview = data;
			else {
				preview = null;
				note = `Removed: ${data.lines.join(' ')}`;
			}
		} catch (err) {
			note = `Not pruned: ${errorMessage(err)}`;
		} finally {
			busy = false;
		}
	}

	function changed(): void {
		preview = null;
		note = '';
	}
</script>

{#if project}
	<details class="manage-zone" id="project-prune">
		<summary>Prune…</summary>
		<p class="manage-hint">Deletes history for good: archived cards older than the number of months you pick, their pictures and the old log months. It shows what it would remove first; nothing is removed until you confirm. Pictures only keeps every card's text. Live cards, docs, comments and the board are never touched.</p>
		<div class="draft-form-row">
			<select class="draft-input" id="prune-months" aria-label="Older than" bind:value={months} onchange={changed}>
				{#each [1, 2, 3, 6, 12] as option (option)}
					<option value={option}>older than {plural(option, 'month')}</option>
				{/each}
			</select>
			<label class="manage-hint"><input type="checkbox" id="prune-pictures" bind:checked={picturesOnly} onchange={changed} /> pictures only</label>
			<button type="button" class="filter-btn" id="prune-preview" disabled={busy} onclick={() => void send(true)}>Preview</button>
		</div>
		{#if preview}
			<div class="manage-preview" id="prune-result">
				<pre class="mono">{preview.lines.join('\n')}</pre>
				{#if preview.total.bytes > 0 || preview.total.cards > 0 || preview.total.attachments > 0 || preview.total.logs > 0}
					<button type="button" class="filter-btn danger-btn" id="prune-confirm" disabled={busy} onclick={() => void send(false)}>Confirm: delete this for good</button>
				{/if}
			</div>
		{/if}
		{#if note}<p class="comment-status" role="status" id="prune-note">{note}</p>{/if}
	</details>
{/if}
