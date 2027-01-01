<script lang="ts">
	// Review, at the top of the right sidebar: four lists of review items (Pending), each with its count, and the "Tell main session to pick
	// up" button. On a project page each list also shows its plans' cards (sub plans included), full cards under the plan's name, each acting on
	// that plan's item and session (ui/review/store.svelte.ts planStoreOf). Everything is read from the latest snapshot; the button's send is in
	// review-state.svelte.ts. #review, the header's Review chip and the attention banner scroll here (review-reveal.svelte.ts).
	import type { Snippet } from 'svelte';
	import Pending from './Pending.svelte';
	import { planStoreOf } from './store.svelte.ts';
	import type { InboxSection, ProjectPlanInbox } from '../lib/types.ts';
	import { live } from '../lib/live.svelte.ts';
	import { pageId } from '../lib/state.svelte.ts';
	import { nudgeButtonView } from './nudge-view.ts';
	import { nudge, sendNudge } from './review-state.svelte.ts';
	import AskComposer from './AskComposer.svelte';
	import { brainstorm } from './brainstorm-state.svelte.ts';
	import { addonSections } from '../addons/installed.ts';
	import { archiveFold } from './archive-state.svelte.ts';
	import { ASK_PREVIEW, askShownCount, inboxCounts, showArchived, showWorking } from './review-view.ts';
	import { planHref } from '../lib/links.ts';

	let { children }: { children?: Snippet } = $props();
	const planInboxes = $derived(live.project?.planInboxes ?? []);
	// The archived count is the snapshot's (the archive index): the cards themselves are read a page at a time.
	const counts = $derived({ ...inboxCounts([...(live.payload?.pending ?? []), ...planInboxes.flatMap((inbox) => inbox.pending)]), archived: live.payload?.archived ?? 0 });
	const COUNT_OF: Record<Exclude<InboxSection, 'done'>, 'pending' | 'pickup' | 'working'> = { pending: 'pending', pickup: 'pickup', working: 'working' };
	const hasCards = (inbox: ProjectPlanInbox, status: Exclude<InboxSection, 'done'>) => inboxCounts(inbox.pending)[COUNT_OF[status]] > 0;
	const hasAsks = (inbox: ProjectPlanInbox) => inboxCounts(inbox.pending).brainstorm > 0;
	// "Show all N" counts the cards the pressed tags keep, each inbox with its own selection.
	const askShown = $derived(askShownCount([{ items: live.payload?.pending ?? [], selected: brainstorm.tagsOf(pageId) }, ...planInboxes.map((inbox) => ({ items: inbox.pending, selected: brainstorm.tagsOf(inbox.plan) }))]));
	const button = $derived(nudgeButtonView(live.payload, pageId));
	// The chat-engine add-on's Brainstorm session control, in the Brainstorm heading while the add-on is on.
	const brainstormHead = $derived(addonSections('brainstorm-head'));
</script>

{#snippet planCards(status: Exclude<InboxSection, 'done'>)}
	{#each planInboxes as inbox (inbox.plan)}
		{#if hasCards(inbox, status)}
			<div class="plan-cards" data-plan={inbox.plan}>
				<h3 class="doc-group-head"><a href={planHref(inbox.plan)}>{inbox.title}</a> <span class="tag mono">{inbox.plan}</span></h3>
				<Pending {status} store={planStoreOf(inbox.plan)} />
			</div>
		{/if}
	{/each}
{/snippet}

{#snippet askCards()}
	{#each planInboxes as inbox (inbox.plan)}
		{#if hasAsks(inbox)}
			<div class="plan-cards" data-plan={inbox.plan}>
				<h3 class="doc-group-head"><a href={planHref(inbox.plan)}>{inbox.title}</a> <span class="tag mono">{inbox.plan}</span></h3>
				<Pending status="pending" lane="brainstorm" store={planStoreOf(inbox.plan)} />
			</div>
		{/if}
	{/each}
{/snippet}

<!-- Focusable so #review and the Review chip can move the keyboard here. -->
<div id="review-section" role="region" aria-label="Review" tabindex="-1">
	<section id="brainstorm-section">
		<div class="section-head">
			<button type="button" class="collapse-btn" id="brainstorm-fold" aria-expanded={!brainstorm.collapsed} aria-controls="brainstorm-body" aria-label={brainstorm.collapsed ? 'Show Brainstorm' : 'Fold Brainstorm'} onclick={() => brainstorm.toggleFold()}></button>
			<h2>Brainstorm</h2>
			<span class="count-chip" id="brainstorm-count">{counts.brainstorm}</span>
			<span class="section-note">read only: no work starts</span>
		</div>
		<div id="brainstorm-body" hidden={brainstorm.collapsed}>
		<div id="brainstorm-root"><Pending status="pending" lane="brainstorm" othersShown={planInboxes.some(hasAsks)} /></div>
		{@render askCards()}
		{#if askShown > ASK_PREVIEW}
			<button type="button" class="filter-btn" id="brainstorm-show-all" onclick={() => (brainstorm.showAll = !brainstorm.showAll)}>{brainstorm.showAll ? `Show the first ${ASK_PREVIEW}` : `Show all ${askShown}`}</button>
		{/if}
		<AskComposer idPrefix="brainstorm" box={brainstorm} oneRow>
			{#snippet controls()}
				{#each brainstormHead as Head, index (index)}<Head />{/each}
			{/snippet}
		</AskComposer>
		</div>
	</section>

	<section id="pending-section">
		<div class="section-head">
			<h2>Pending review</h2>
			<span class="count-chip" id="pending-count">{counts.pending}</span>
		</div>
		<div id="pending-root"><Pending status="pending" othersShown={planInboxes.some((inbox) => hasCards(inbox, 'pending'))} /></div>
		{@render planCards('pending')}
	</section>

	<section id="pickup-section">
		<div class="section-head">
			<h2>Ready for pickup</h2>
			<span class="count-chip" id="pickup-count">{counts.pickup}</span>
			{#if counts.pickup > 0}
				<button type="button" class="filter-btn" id="pickup-nudge" disabled={button.disabled || nudge.busy} title={button.title || undefined} onclick={sendNudge}>Tell main session to pick up</button>
			{/if}
			<span class="comment-status" id="pickup-nudge-status" role="status">{nudge.status}</span>
			<span class="comment-status" id="pickup-auto-note">{button.note}</span>
		</div>
		<details class="nudge-screen" id="pickup-nudge-screen" hidden={nudge.screen.length === 0 || counts.pickup === 0}>
			<summary>Main session terminal (last lines)</summary>
			<pre class="chat-screen mono">{nudge.screen.join('\n')}</pre>
		</details>
		<!-- An empty section is its heading only. -->
		<div id="pickup-body" hidden={counts.pickup === 0}>
			<div id="pickup-root"><Pending status="pickup" othersShown={planInboxes.some((inbox) => hasCards(inbox, 'pickup'))} /></div>
			{@render planCards('pickup')}
		</div>
	</section>

	<!-- The in-progress section's border animates while the main session is working on something. -->
	<section id="working-section" data-active={String(counts.working > 0)} hidden={!showWorking(counts)}>
		<div class="section-head">
			<h2>Picked up (in progress)</h2>
			<span class="count-chip" id="working-count">{counts.working}</span>
		</div>
		<div id="working-root"><Pending status="working" othersShown={planInboxes.some((inbox) => hasCards(inbox, 'working'))} /></div>
		{@render planCards('working')}
	</section>

	<section id="archived-section" hidden={!showArchived(counts)}>
		<div class="section-head">
			<button type="button" class="collapse-btn" id="archived-fold" aria-expanded={archiveFold.open} aria-controls="archived-root" aria-label={archiveFold.open ? 'Fold Archived' : 'Show Archived'} onclick={() => (archiveFold.open = !archiveFold.open)}></button>
			<h2>Archived</h2>
			<span class="count-chip" id="archived-count">{counts.archived}</span>
		</div>
		{#if archiveFold.open}<div id="archived-root"><Pending status="done" /></div>{/if}
	</section>
	{@render children?.()}
</div>

<style>
	#brainstorm-section { border-left: 4px solid var(--status-waiting-fg, var(--accent)); }
	#brainstorm-body { display: flex; flex-direction: column; gap: 0.5rem; }
	#brainstorm-body[hidden] { display: none; }
	#brainstorm-section .section-head { justify-content: flex-start; }
	.section-note { color: var(--fg-muted); font-size: 0.75rem; }
</style>
