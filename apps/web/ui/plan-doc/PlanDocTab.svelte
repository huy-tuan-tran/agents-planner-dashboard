<script lang="ts">
	// The Plan document tab: the plan markdown, commentable as a whole, per block (rendered view) or per source line (source view). A comment's
	// target is `plan:file` or `plan:L<n>[-<m>]`; where each one points now is decided in plan-doc-view.ts.
	import { parseMarkdown } from '../lib/markdown.ts';
	import { S } from '../lib/state.svelte.ts';
	import { relativeTime } from '../lib/format.ts';
	import CommentButton from '../comments/CommentButton.svelte';
	import CommentThread from '../comments/CommentThread.svelte';
	import OrphanComments from '../comments/OrphanComments.svelte';
	import { matchesFilter } from '../comments/comment-logic.ts';
	import MarkdownBlock from '../docs/MarkdownBlock.svelte';
	import { live } from '../lib/live.svelte.ts';
	import SourceLine from './SourceLine.svelte';
	import { setPlanView, togglePlanExpanded } from './plan-doc-state.svelte.ts';
	import { PLAN_FILE_TARGET, PLAN_ORPHAN_TITLE, PLAN_VIEWS, arrangePlanComments, blockButtonSubject, blockLinesLabel, commentsByBlock, commentsByLine, lineQuote, openCount, planComments, planLineKey, planMetaLine } from './plan-doc-view.ts';

	const payload = $derived(live.payload);
	const planDoc = $derived(payload?.planDoc ?? null);
	const comments = $derived(planComments(payload?.comments ?? []));
	const arranged = $derived(planDoc ? arrangePlanComments(planDoc.content, comments) : null);
	const blocks = $derived(planDoc ? parseMarkdown(planDoc.content) : []);
	const byBlock = $derived(arranged ? commentsByBlock(blocks, arranged.inText) : []);
	const byLine = $derived(arranged ? commentsByLine(arranged.lines.length, arranged.inText) : []);
	const showOrphans = $derived(arranged?.orphans.some((comment) => matchesFilter(comment, S.commentFilter)) ?? false);
</script>

<div class="tabpanel" role="tabpanel" id="panel-plan" data-panel="plan" aria-labelledby="tab-plan" hidden>
	<section id="plandoc-section">
		<div class="section-head">
			<h2>Plan document</h2>
			<span class="count-chip" id="plandoc-count">{openCount(comments)} open</span>
		</div>
		<div id="plandoc-body">
			{#if payload && !planDoc}
				<div class="empty-state">No plan file configured for this plan. Set "planFile" (a file in .agents/plans/) in plan.json or plan-meta.json.</div>
			{:else if planDoc && arranged}
				<div class="plandoc-toolbar">
					<div class="filter-group" role="group" aria-label="Plan view">
						{#each PLAN_VIEWS as view (view)}
							<button class="filter-btn" type="button" aria-pressed={S.planView === view} onclick={() => setPlanView(view)}>{view === 'rendered' ? 'Rendered' : 'Source lines'}</button>
						{/each}
					</div>
					<button class="filter-btn" type="button" onclick={togglePlanExpanded}>{S.planExpanded ? 'Collapse' : 'Show full height'}</button>
				</div>
				<div class="doc-meta mono">{planMetaLine(planDoc.path, arranged.lines.length, relativeTime(Date.now() - new Date(planDoc.updatedAt).getTime()), S.planView)}</div>

				<div class="plandoc-whole">
					<CommentButton target={PLAN_FILE_TARGET} quote={planDoc.path} key={PLAN_FILE_TARGET} count={arranged.whole.length} label="Comment on the whole plan" />
					<CommentThread place={{ target: PLAN_FILE_TARGET, block: 0, quote: planDoc.path }} key={PLAN_FILE_TARGET} comments={arranged.whole} />
				</div>

				<div class={['plandoc-scroll', S.planExpanded && 'is-expanded']}>
					{#if S.planView === 'rendered'}
						{#each blocks as block, index (index)}
							{@const key = planLineKey(block.line, block.endLine)}
							{@const mine = byBlock[index] ?? []}
							<div class="doc-block plan-block">
								<MarkdownBlock {block} />
								<div class="doc-block-tools">
									<span class="plan-lines mono">{blockLinesLabel(block)}</span>
									<CommentButton target={key} quote={blockButtonSubject(block)} {key} count={mine.length} />
								</div>
								<CommentThread place={{ target: key, block: block.line, quote: lineQuote(arranged.lines, block.line) }} {key} comments={mine} />
							</div>
						{/each}
					{:else}
						{#each arranged.lines as text, index (index)}
							<SourceLine line={index + 1} {text} quote={lineQuote(arranged.lines, index + 1)} comments={byLine[index + 1] ?? []} />
						{/each}
					{/if}
				</div>

				{#if showOrphans}
					<OrphanComments title={PLAN_ORPHAN_TITLE} orphans={arranged.orphans} />
				{/if}
			{/if}
		</div>
	</section>
</div>
