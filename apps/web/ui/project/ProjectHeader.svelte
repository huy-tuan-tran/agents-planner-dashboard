<script lang="ts">
	// The project page's header, one row: the link back to the plans, the title, the project's main session chip with the buttons that start, resume
	// or stop it (the plan page's buttons, for the project), the Review chip (the one place that says something waits), the live indicator, and below
	// it the banner for the chat session's cards.
	import { addonSections } from '../addons/installed.ts';
	import { S } from '../lib/state.svelte.ts';
	import { live } from '../lib/live.svelte.ts';
	import { setPlanTitle } from '../activity/activity-state.svelte.ts';
	import { tabCounts } from '../tabs/tab-route.ts';
	import { revealReview } from '../review/review-reveal.svelte.ts';
	import { chatView } from '../chat/chat-state.svelte.ts';
	import { promptBannerText } from '../chat/engine-view.ts';
	import { headerClock, runSessionAction, showMainSessionCards, sessionActions, tickLiveIndicator } from '../header/header-state.svelte.ts';
	import { planLiveIndicator, reviewChipView } from '../header/header-view.ts';
	import { headerChipText, projectHeaderView } from './project-view.ts';
	import { url } from '../lib/base.ts';
	import { inboxCounts } from '../review/review-view.ts';
	import DashboardSwitcher from '../lib/DashboardSwitcher.svelte';

	$effect(() => {
		if (!S.lastReceivedAt && !S.transport && !S.sseConnected) return;
		tickLiveIndicator();
	});
	$effect(() => {
		const timer = setInterval(tickLiveIndicator, 1000);
		return () => clearInterval(timer);
	});

	const view = $derived(projectHeaderView(live.project?.project ?? null, chatView.engine?.available ?? false));
	const waiting = $derived(chatView.prompts.length);
	// Its own items to review and its plans' (their cards are in its Review too).
	const toReview = $derived(tabCounts(live.payload).review + inboxCounts((live.project?.planInboxes ?? []).flatMap((inbox) => inbox.pending)).pending);
	const reviewChip = $derived(reviewChipView(toReview));
	const promptBanner = $derived(promptBannerText(chatView.prompts));
	const indicator = $derived(headerClock.ticked ? planLiveIndicator({ sseConnected: S.sseConnected, lastReceivedAt: S.lastReceivedAt, transport: S.transport, now: headerClock.now }) : { state: 'down', text: 'connecting' });

	$effect(() => {
		if (view) setPlanTitle(`${view.title} - Project - Dashboard`, waiting);
	});

</script>

<header class="header calm-header">
	<a class="back-link" href={url('/')} title="All plans" aria-label="All plans">&larr;</a>
	<h1 id="headline">{S.planMissing ? 'This project does not exist' : (view?.title ?? 'Connecting to dashboard server...')}</h1>
	{#if view?.statusChip}<span class="draft-chip is-done">Done</span>{/if}
	<span class="main-chip" id="main-chip" title={view?.main.text} data-state={view?.main.state ?? 'none'} data-chat={view?.main.chat}>{view ? headerChipText(view.main) : 'No main session registered'}</span>
	<span class="session-actions" id="session-actions">
		{#each view?.sessionButtons ?? [] as button (button.label)}
			<button type="button" class="filter-btn header-session-btn" title={button.title.replace('this plan', 'this project')} disabled={sessionActions.busy} onclick={() => runSessionAction(button)}>{button.short}</button>
		{/each}
		{#if sessionActions.message}
			<span class="comment-status" role="status">{sessionActions.message}</span>
		{/if}
	</span>
	<span class="header-spacer"></span>
	<button type="button" class="review-chip" id="review-chip" data-waiting={String(toReview > 0)} title={reviewChip.title} onclick={() => revealReview()}>{reviewChip.text}</button>
	<span class="live-indicator">
		<span class="live-dot" id="live-dot" data-state={indicator.state}></span>
		<span id="live-text">{indicator.text}</span>
	</span>
	<DashboardSwitcher />
</header>

{#each addonSections('project-header') as AddonSection, index (index)}<AddonSection />{/each}

<div class="attention-banner" id="chat-prompt-banner" role="status" data-waiting={String(waiting > 0)} hidden={waiting === 0}>
	<span class="attention-text">{promptBanner}</span>
	<button type="button" class="attention-open" onclick={showMainSessionCards}>{waiting === 1 ? 'Answer it' : 'Answer them'}</button>
</div>
