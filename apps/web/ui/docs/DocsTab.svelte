<script lang="ts">
	// The Docs tab: one compact list of rows for every doc the plan can see (its own, the tasks' docs, reports and the global docs shared with
	// it). A row shows the title, date, kind, what it follows, comment and image counts and a short preview; "Show more" opens a longer
	// preview in place and "Open detail" goes to the detail page with the whole thing. A plan in a project adds a "Project docs" group; the
	// project page groups its docs: the project's, then each plan's, then the global ones (docGroups).
	import { cli } from '../lib/cli-text.ts';
	import { docKey, listedDocs, pageId } from '../lib/state.svelte.ts';
	import { live } from '../lib/live.svelte.ts';
	import DocRow from './DocRow.svelte';
	import { NO_DOCS_OF_KIND, docFiltersFor, docGroups, emptyDocsText, filterNamed } from './docs-list.ts';
	import { docView } from './doc-state.svelte.ts';

	const all = $derived(live.payload ? listedDocs(live.payload) : []);
	const comments = $derived(live.payload?.comments ?? []);
	const kept = $derived(all.filter(filterNamed(docView.filter).keeps));
	const filters = $derived(docFiltersFor(all));
	const groups = $derived(docGroups(kept, pageId));
</script>

<div class="tabpanel" role="tabpanel" id="panel-docs" data-panel="docs" aria-labelledby="tab-docs" hidden>
	<section id="docs-section">
		<div class="section-head">
			<h2>Docs</h2>
			<span class="count-chip" id="docs-count">{all.length}</span>
		</div>
		<div id="docs-body">
			{#if live.payload && all.length === 0}
				<div class="empty-state">{emptyDocsText(cli('docs', pageId))}</div>
			{:else if all.length > 0}
				<div class="doc-filters" role="group" aria-label="Show docs">
					{#each filters as filter (filter.name)}
						<button type="button" class="filter-btn" aria-pressed={filter.name === docView.filter} onclick={() => (docView.filter = filter.name)}>{filter.label} {all.filter(filter.keeps).length}</button>
					{/each}
				</div>
				{#if kept.length === 0}
					<div class="empty-state">{NO_DOCS_OF_KIND}</div>
				{:else}
					{#each groups as group (group.key)}
						{#if group.label}<h3 class="doc-group-head">{group.label} <span class="count-chip">{group.docs.length}</span></h3>{/if}
						<ul class="doc-list" data-group={group.key}>
							{#each group.docs as doc (docKey(doc))}
								<DocRow {doc} {comments} />
							{/each}
						</ul>
					{/each}
				{/if}
			{/if}
		</div>
	</section>
</div>
