<script lang="ts">
	// A Changes view: the commits and the files one read-only route answers (a review item's linked code, or what the page's chat changed), one
	// DiffView per file. Everything in it is git output or transcript text, so it is drawn as {...} text, never as markup.
	import { tick } from 'svelte';
	import { formatClock } from '../lib/format.ts';
	import DiffView from '../chat/DiffView.svelte';
	import type { ChangesProps } from './changes-view.ts';
	import { changeGroups, changesNotes, changesSummary, chatChangesUrl, commitChangesUrl, fileCounts, fileIndexOf, focusedCommitSha, fileNote, fileTitle, reviewChangesUrl, shortSha, type ChangesReply } from './changes-view.ts';

	let { page, item, focusSha = null, commit, label }: ChangesProps = $props();
	// A review item's linked code, or what the page's chat changed.
	const url = $derived(item !== null ? reviewChangesUrl(page, item) : commit ? commitChangesUrl(page, commit.sha, commit.repo, commit.item) : chatChangesUrl(page));

	let reply = $state.raw<ChangesReply | null>(null);
	let error = $state('');
	let loading = $state(false);
	// The file a commit link named: only it starts open, and the page scrolls to it.
	const focusIndex = $derived(reply && commit ? fileIndexOf(reply, commit.file) : -1);

	async function load(): Promise<void> {
		loading = true;
		try {
			const res = await fetch(url);
			if (!res.ok) {
				error = res.status === 404 ? (commit ? 'This commit is not named by the card it was opened from, or the repository does not have it.' : 'No changes are linked here (the item or page is gone, or has no code).') : `Could not load the changes (${res.status}).`;
				reply = null;
			} else {
				reply = (await res.json()) as ChangesReply;
				error = '';
			}
		} catch {
			error = 'Could not load the changes.';
		}
		loading = false;
		const row = reply ? focusedCommitSha(reply, focusSha) : null;
		if (row) await tick().then(() => document.getElementById(`change-${row}`)?.scrollIntoView({ block: 'start' }));
		else if (focusIndex >= 0) await tick().then(() => document.getElementById(`change-file-${focusIndex}`)?.scrollIntoView({ block: 'start' }));
	}

	// Loads again when the address changes (another item) or when a link asks for a commit.
	$effect(() => {
		void url;
		void focusSha;
		void load();
	});

	const groups = $derived(reply ? changeGroups(reply) : []);
	const notes = $derived(reply ? changesNotes(reply) : []);
</script>

<div class="changes" aria-label={label}>
	<div class="changes-head">
		<span class="doc-meta">{loading && !reply ? 'Loading...' : reply ? changesSummary(reply) : ''}</span>
		<button type="button" class="filter-btn" disabled={loading} onclick={() => void load()}>Refresh</button>
	</div>
	{#if error}<p class="doc-meta">{error}</p>{/if}
	{#each notes as note}<p class="changes-note">{note}</p>{/each}
	{#each groups as group (group.repo ?? '')}
		<div class="changes-group">
			{#if group.repo !== null}<h3 class="changes-repo">{group.repo || 'Outside the project repos'}</h3>{/if}
			{#if group.commits.length}
				<ul class="changes-commits" aria-label={group.repo ? `Commits in ${group.repo}` : 'Commits'}>
					{#each group.commits as commit (commit.sha)}
						<li id="change-{commit.sha}"><code class="mono">{shortSha(commit.sha)}</code> {commit.subject} <span class="doc-meta">{commit.author}{commit.date ? `, ${formatClock(commit.date)}` : ''}</span></li>
					{/each}
				</ul>
			{:else if group.repo}<p class="doc-meta">No commits since the session started.</p>{/if}
			{#each group.sections as section (section.key)}
				<section class="changes-section">
					<h4 class="changes-title">{section.title}</h4>
					{#each section.files as file, index (`${section.key}:${file.path}:${index}`)}
						<details class="changes-file" id={commit ? `change-file-${index}` : undefined} open={focusIndex >= 0 ? index === focusIndex : index < 5}>
							<summary><span class="mono changes-path">{fileTitle(file)}</span> <span class="doc-tag mono">{file.status}</span> <span class="doc-meta mono">{fileCounts(file)}</span></summary>
							{#if file.hunks.length}<DiffView hunks={file.hunks} />{:else}<p class="doc-meta">{fileNote(file)}</p>{/if}
						</details>
					{/each}
				</section>
			{/each}
		</div>
	{/each}
</div>

<style>
	.changes { display: flex; flex-direction: column; gap: 0.5rem; min-width: 0; }
	.changes-head { display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; }
	.changes-note { margin: 0; padding: 0.35rem 0.6rem; border: 1px solid var(--border); border-radius: 6px; background: var(--bg-sunken); font-size: 0.8rem; }
	.changes-group { display: flex; flex-direction: column; gap: 0.5rem; min-width: 0; }
	.changes-repo { margin: 0.75rem 0 0; font-size: 1rem; overflow-wrap: anywhere; }
	.changes-commits { margin: 0; padding-left: 1.1rem; font-size: 0.85rem; overflow-wrap: anywhere; }
	.changes-title { margin: 0.5rem 0 0.25rem; font-size: 0.9rem; overflow-wrap: anywhere; }
	.changes-file { margin: 0.25rem 0; }
	.changes-file > summary { cursor: pointer; overflow-wrap: anywhere; }
	.changes-path { font-size: 0.8rem; }
</style>
