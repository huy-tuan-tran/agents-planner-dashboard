<script lang="ts">
	// The context library (/library, on the plans shell): the list of items, a search, and one item in full. Read only: agents add and
	// change items with context.ts. What to show comes from the address (pageRequest), so the search form is a plain GET form and the
	// back button walks through searches and items. Search uses an embedder only when one already runs, and says when it is keyword only.
	import { onMount } from 'svelte';
	import LibraryEntry from './LibraryEntry.svelte';
	import LibraryItemView from './LibraryItemView.svelte';
	import LibraryResult from './LibraryResult.svelte';
	import { library, loadLibraryItem, loadLibraryList, runLibrarySearch } from './library-state.svelte.ts';
	import { KIND_LABELS, LIBRARY_KINDS, allTags, filterEntries, pageRequest, semanticLine } from './library-view.ts';
	import { url } from '../../lib/base.ts';
	import DashboardSwitcher from '../../lib/DashboardSwitcher.svelte';

	const request = pageRequest(location.search);
	const list = $derived(library.list);
	const items = $derived(list?.library ? list.items : []);
	const tags = $derived(allTags(items));
	const shown = $derived(filterEntries(items, request.filter));
	const search = $derived(library.search);
	let form: HTMLFormElement | undefined = $state();

	onMount(() => {
		void loadLibraryList();
		if (request.item) void loadLibraryItem(request.item);
		else if (request.query) void runLibrarySearch(request.query, request.filter);
	});
</script>

<svelte:head><title>Library - Dashboard</title></svelte:head>

<main class="plans-page library-page">
	<header class="header">
		<div class="header-top">
			<div class="header-titles">
				<a class="back-link" href={url('/')}>&larr; Plans</a>
				<DashboardSwitcher />
				<h1>Library</h1>
			</div>
			{#if list?.library}<span class="count-chip" id="library-count">{items.length} items</span>{/if}
		</div>
		<p class="headline">Notes, links and documents agents saved to search later. Agents add and change them with context.ts; this page only reads them.</p>
	</header>

	{#if list && !list.library}
		<section><div class="empty-state" id="library-empty">{list.notice}</div></section>
	{:else if request.item}
		<section id="library-item">
			<a class="back-link" href={url('/library')}>&larr; All items</a>
			{#if library.item}
				<LibraryItemView item={library.item} />
			{:else if library.itemError}
				<div class="empty-state">This item could not be shown ({library.itemError}).</div>
			{/if}
		</section>
	{:else}
		<section id="library-search">
			<form class="library-form" method="get" action={url('/library')} role="search" bind:this={form}>
				<input class="draft-input" type="search" name="q" value={request.query} placeholder="Search the library" aria-label="Search the library" maxlength="500" />
				<select class="draft-input library-select" name="kind" value={request.filter.kind} aria-label="Kind" onchange={() => form?.requestSubmit()}>
					<option value="">All kinds</option>
					{#each LIBRARY_KINDS as kind (kind)}<option value={kind}>{KIND_LABELS[kind]}</option>{/each}
				</select>
				<select class="draft-input library-select" name="tag" value={request.filter.tag} aria-label="Tag" onchange={() => form?.requestSubmit()}>
					<option value="">All tags</option>
					{#each tags as tag (tag)}<option value={tag}>{tag}</option>{/each}
					{#if request.filter.tag && !tags.includes(request.filter.tag)}<option value={request.filter.tag}>{request.filter.tag}</option>{/if}
				</select>
				<button class="filter-btn" type="submit">Search</button>
				{#if request.query || request.filter.kind || request.filter.tag}<a class="back-link" href={url('/library')}>Clear</a>{/if}
			</form>

			{#if request.query}
				{#if library.searchError}
					<div class="empty-state">The search failed ({library.searchError}).</div>
				{:else if search?.library}
					<p class="library-mode" id="library-mode" data-semantic={search.semantic.on}>{semanticLine(search.semantic)}</p>
					{#if search.results.length === 0}
						<div class="empty-state">Nothing in the library matches “{search.query}”.</div>
					{/if}
					<div class="plan-list" id="library-results">
						{#each search.results as hit (hit.chunk)}<LibraryResult {hit} />{/each}
					</div>
				{:else if library.searching}
					<p class="library-mode">Searching…</p>
				{/if}
			{:else if list?.library}
				{#if items.length === 0}
					<div class="empty-state">The library is empty: agents add notes, links and documents with context.ts.</div>
				{:else if shown.length === 0}
					<div class="empty-state">No item matches these filters.</div>
				{/if}
				<div class="plan-list" id="library-list">
					{#each shown as entry (entry.id)}<LibraryEntry {entry} />{/each}
				</div>
			{:else if library.listError}
				<div class="empty-state">The library could not be read ({library.listError}).</div>
			{/if}
		</section>
	{/if}
	<footer>Served locally on 127.0.0.1.</footer>
</main>
