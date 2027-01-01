<script lang="ts">
	// A markdown doc with a comment button on every block, table row and list item, images that enlarge, and (for a long one) a contents list
	// and folding by `##` section. Its markup is one `article`. `assets` names where `![alt](assets/<file>)` images come from (null: alt text
	// only); `readOnly` is an archived item. Fold state lives in doc-state.svelte.ts, so it survives the doc being drawn again.
	import { tick } from 'svelte';
	import type { Comment } from '@agent-planner/core/types/comments.ts';
	import { S } from '../lib/state.svelte.ts';
	import { parseMarkdown } from '../lib/markdown.ts';
	import CommentButton from '../comments/CommentButton.svelte';
	import CommentList from '../comments/CommentList.svelte';
	import CommentThread from '../comments/CommentThread.svelte';
	import OrphanComments from '../comments/OrphanComments.svelte';
	import { matchesFilter } from '../comments/comment-logic.ts';
	import MarkdownBlock from './MarkdownBlock.svelte';
	import WholeDocComments from './WholeDocComments.svelte';
	import { arrangeComments, blockDomId, diagramBlocks, blockText, foldKey, isFoldable, quoteOf, rowQuotes, sectionIndexOf, sectionsOf, tocEntries } from './doc-blocks.ts';
	import type { AssetSource, DocRenderOptions, RenderableDoc } from './doc-blocks.ts';
	import { docView } from './doc-state.svelte.ts';
	import { addedByDashboardFrom } from '../handoff/handoff-body.ts';

	let { doc, comments, assets = null, options = {} }: { doc: RenderableDoc; comments: readonly Comment[]; assets?: AssetSource | null; options?: DocRenderOptions } = $props();

	const readOnly = $derived(options.readOnly === true);
	const blocks = $derived(parseMarkdown(doc.content));
	const addedFrom = $derived(options.marksAdded ? addedByDashboardFrom(blocks) : -1);
	const arranged = $derived(arrangeComments(doc.name, blocks, comments, assets));
	const diagrams = $derived(diagramBlocks(blocks));
	const sections = $derived(sectionsOf(blocks));
	const foldable = $derived(isFoldable(sections.length, blocks.length));
	const toc = $derived(foldable ? tocEntries(blocks, sections, arranged.allByBlock) : []);
	// What an archived item shows of the comments the filter lets through.
	const shown = (list: readonly Comment[]) => list.filter((comment) => matchesFilter(comment, S.commentFilter));

	// A long document opens with every section expanded: nothing is folded until the user folds it, and docView keeps that across a redraw.
	const isFolded = (section: number) => docView.folded.has(foldKey(doc.name, section));

	function toggleFold(section: number): void {
		const id = foldKey(doc.name, section);
		if (docView.folded.has(id)) docView.folded.delete(id);
		else docView.folded.add(id);
	}

	let tocOpen = $state(false);

	function setAllFolds(folded: boolean): void {
		for (let n = 0; n < sections.length; n += 1) {
			if (folded) docView.folded.add(foldKey(doc.name, n));
			else docView.folded.delete(foldKey(doc.name, n));
		}
	}

	async function jumpTo(entry: { index: number; section: number }): Promise<void> {
		if (entry.section !== -1) docView.folded.delete(foldKey(doc.name, entry.section));
		await tick();
		requestAnimationFrame(() => document.getElementById(blockDomId(doc.name, entry.index))?.scrollIntoView({ block: 'start' }));
	}
</script>

<article class="doc-body">
	<WholeDocComments docName={doc.name} comments={arranged.whole} {readOnly} buttonInBar={options.commentInBar === true} />

	{#if foldable}
		<nav class="doc-toc" class:is-open={tocOpen} aria-label="Contents">
			<div class="doc-toc-head">
				<!-- On a phone (style.css) Contents is this one folded line; a tap opens the list and the two buttons. -->
				<button class="doc-toc-fold" type="button" aria-expanded={tocOpen} onclick={() => (tocOpen = !tocOpen)}>Contents ({sections.length} sections) {tocOpen ? '\u25BE' : '\u25B8'}</button>
				<strong>Contents ({sections.length} sections)</strong>
				<button class="comment-cancel" type="button" onclick={() => setAllFolds(false)}>Expand all</button>
				<button class="comment-cancel" type="button" onclick={() => setAllFolds(true)}>Collapse all</button>
			</div>
			<ul>
				{#each toc as entry (entry.index)}
					<li class="doc-toc-l{entry.level}">
						<button class="doc-toc-link" type="button" onclick={() => jumpTo(entry)}>{entry.text}{#if entry.open}<span class="tab-badge">{entry.open}</span>{/if}</button>
					</li>
				{/each}
			</ul>
		</nav>
	{/if}

	{#each blocks as block, index (index)}
		{@const here = arranged.byBlock[index] ?? []}
		{@const section = foldable ? sectionIndexOf(sections, index) : -1}
		{@const info = sections[section]}
		{@const folded = info !== undefined && isFolded(section)}
		{@const rows = arranged.byRow[index] ?? []}
		{@const quotes = rowQuotes(block)}
		{@const key = `${doc.name}:${index}`}
		{#snippet rowTools(r: number)}
			<CommentButton target={doc.name} quote={quotes[r] ?? ''} key="{key}:r{r}" count={(rows[r] ?? []).length} />
		{/snippet}
		{#snippet rowExtras(r: number)}
			{#if readOnly}
				<CommentList comments={shown(rows[r] ?? [])} editable={false} />
			{:else}
				<CommentThread place={{ target: doc.name, block: index, quote: quotes[r] ?? '', row: r }} key="{key}:r{r}" comments={rows[r] ?? []} />
			{/if}
		{/snippet}
		<div class={['doc-block', info && index === info.start && 'doc-section-head', addedFrom >= 0 && index >= addedFrom && 'handoff-added']} id={blockDomId(doc.name, index)} hidden={info !== undefined && index !== info.start && folded}>
			{#if info && index === info.start}
				<button class="doc-fold" type="button" aria-expanded={!folded} aria-label="{folded ? 'Expand' : 'Collapse'} section: {info.title}" onclick={() => toggleFold(section)}>{folded ? '\u25B8' : '\u25BE'}</button>
			{/if}
			<MarkdownBlock {block} {assets} diagram={diagrams.has(index)} rowTools={readOnly ? undefined : rowTools} {rowExtras} hasRowExtras={(r) => shown(rows[r] ?? []).length > 0 || (!readOnly && S.composerKey === `${key}:r${r}`)} />
			{#if readOnly}
				{#if here.length}<CommentList comments={shown(here)} editable={false} />{/if}
			{:else}
				<div class="doc-block-tools">
					<CommentButton target={doc.name} quote={quoteOf(blockText(block, assets))} {key} count={here.length} />
				</div>
				<CommentThread place={{ target: doc.name, block: index, quote: quoteOf(blockText(block, assets)) }} {key} comments={here} />
			{/if}
		</div>
	{/each}

	{#if arranged.orphans.some((comment) => matchesFilter(comment, S.commentFilter))}
		<OrphanComments title="Comments on text that changed or was removed" orphans={arranged.orphans} />
	{/if}
</article>
