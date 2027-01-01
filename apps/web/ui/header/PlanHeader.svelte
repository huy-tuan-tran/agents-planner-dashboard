<script lang="ts">
	// The plan page's header: the plan bar (status, main session, other plans), the phase, headline and progress with the live indicator,
	// the comment bar, the next action, the attention banner (what waits for your review) and the banner for the chat session's cards.
	import { addonSections } from '../addons/installed.ts';
	import { S, currentPlan } from '../lib/state.svelte.ts';
	import { setCommentFilter } from '../comments/comment-state.svelte.ts';
	import { live } from '../lib/live.svelte.ts';
	import { setPlanTitle } from '../activity/activity-state.svelte.ts';
	import { chooseTab } from '../tabs/route.svelte.ts';
	import { tabCounts } from '../tabs/tab-route.ts';
	import { revealReview } from '../review/review-reveal.svelte.ts';
	import { chatView } from '../chat/chat-state.svelte.ts';
	import { promptBannerText } from '../chat/engine-view.ts';
	import { countsOf, peerCountText } from '../lib/peer-refs.ts';
	import { chooseVerify, verifyChoiceRequest } from '../task-board/task-board-state.svelte.ts';
	import { verifyRequestView } from '../task-board/verify-view.ts';
	import { changePlanStatus, headerClock, jumpToFirstOpenComment, runSessionAction, showMainSessionCards, sessionActions, statusRequest, takeoverCommand, tickLiveIndicator } from './header-state.svelte.ts';
	import { COMMENT_FILTERS, attentionView, headerView, missingPlanView, openCommentCount, planBarView, planLiveIndicator, reviewChipView } from './header-view.ts';
	import DashboardSwitcher from '../lib/DashboardSwitcher.svelte';

	// The indicator's age moves on every second, and with every snapshot and every change of the connection (it opens, drops, recovers).
	// Nothing has reported before the first of those: the indicator says "connecting" until then.
	$effect(() => {
		if (!S.lastReceivedAt && !S.transport && !S.sseConnected) return;
		tickLiveIndicator();
	});
	$effect(() => {
		const timer = setInterval(tickLiveIndicator, 1000);
		return () => clearInterval(timer);
	});

	const bar = $derived(planBarView(S.latestPlans, currentPlan, { chatAvailable: chatView.engine?.available ?? false, projects: S.latestProjects }));
	// The chat engine's cards waiting on you: the tab title and the banner count them. The Review chip counts the items to review.
	const waiting = $derived(chatView.prompts.length);
	const toReview = $derived(tabCounts(live.payload).review);
	const reviewChip = $derived(reviewChipView(toReview));
	// The plan's unfinished peer sessions; the chip opens the Sub chats tab.
	const peerCounts = $derived(countsOf(live.payload?.peers ?? []));
	const promptBanner = $derived(promptBannerText(chatView.prompts));
	const header = $derived(headerView(live.payload));
	const verifyRequest = $derived(live.payload ? verifyRequestView(live.payload) : null);
	// A plan that does not exist (the server answered 404 to the first fetch): the titles say so instead of waiting for a snapshot.
	const missing = $derived(S.planMissing ? missingPlanView(currentPlan) : null);
	const attention = $derived(attentionView(live.payload));
	const openComments = $derived(openCommentCount(live.payload));
	const indicator = $derived(headerClock.ticked ? planLiveIndicator({ sseConnected: S.sseConnected, lastReceivedAt: S.lastReceivedAt, transport: S.transport, now: headerClock.now }) : { state: 'down', text: 'connecting' });
	const command = $derived(takeoverCommand(currentPlan));

	// The browser tab names the plan; the activity feed puts one count in front of it, for the waiting cards and what it saw while hidden.
	$effect(() => {
		if (bar.title === null) return;
		setPlanTitle(bar.title, waiting);
	});

	// A clicked status button stays disabled until the plan's status changes.
	$effect(() => {
		void bar.status;
		statusRequest.pending = null;
	});

	let copied = $state(false);
	function copyAttachCommand(): void {
		navigator.clipboard?.writeText(command).then(
			() => (copied = true),
			() => {},
		);
		setTimeout(() => (copied = false), 1500);
	}

	const openFirstWaiting = (): Promise<void> => revealReview(attention.firstId);
</script>

<header class="header">
	<div class="plan-bar">
		<!-- Back to the plan's project page (a sub plan's: its root plan's project), or to the plans for a plan in no project. -->
		<a class="back-link" id="back-link" href={bar.backLink.href}>{bar.backLink.text}</a>
		<DashboardSwitcher />
		<!-- The parent task on a sub plan; hidden (and empty) on any other plan. -->
		<a class="back-link" id="parent-link" href={bar.parentLink?.href} hidden={!bar.parentLink}>{bar.parentLink?.text ?? ''}</a>
		<span class="draft-chip" class:is-done={bar.statusChip.done} id="plan-draft-chip" hidden={bar.statusChip.hidden}>{bar.statusChip.text}</span>
		<span class="plan-status-actions" id="plan-status-actions">
			{#each bar.statusActions as action (action.label)}
				<button type="button" class="filter-btn" disabled={statusRequest.pending === action.target} onclick={() => changePlanStatus(action.target)}>{action.label}</button>
			{/each}
			{#if verifyRequest}
				<span class="verify-request" id="verify-request" data-kind={verifyRequest.kind}>
					{#if verifyRequest.kind === 'ask'}
						<button type="button" class="filter-btn" id="verify-request-button" disabled={verifyChoiceRequest.busy} onclick={() => chooseVerify('add')}>Verify the result</button>
					{:else}
						<span class="verify-request-text">{verifyRequest.text}</span>
						<button type="button" class="filter-btn" disabled={verifyChoiceRequest.busy} onclick={() => chooseVerify(null)}>Undo</button>
					{/if}
					{#if verifyChoiceRequest.error}<span class="comment-status" role="alert">{verifyChoiceRequest.error}</span>{/if}
				</span>
			{/if}
		</span>
		<button type="button" class="review-chip" id="review-chip" data-waiting={String(toReview > 0)} title={reviewChip.title} onclick={() => revealReview()}>{reviewChip.text}</button>
		<span class="main-chip" id="main-chip" data-state={bar.mainChip.state} data-chat={bar.mainChip.chat}>{bar.mainChip.text}</span>
		<button type="button" class="peers-chip" id="peers-chip" data-waiting={String(peerCounts.waiting > 0)} title="Peer sessions: open the Sub chats tab" hidden={peerCounts.open === 0} onclick={() => chooseTab('chats')}>{peerCountText(peerCounts)}</button>
		<span class="session-actions" id="session-actions">
			{#if bar.sessionButtons}
				{#each bar.sessionButtons as button (button.label)}
					<button type="button" class="filter-btn" title={button.title} disabled={sessionActions.busy} onclick={() => runSessionAction(button)}>{button.label}</button>
				{/each}
				{#if sessionActions.message}
					<span class="comment-status" role="status">{sessionActions.message}</span>
				{/if}
			{/if}
		</span>
		<span class="main-help" id="main-help">
			{#if bar.showCopyAttach}
				<button type="button" class="filter-btn" title={`Run this in a session you already use to make it the main session:\n${command}`} onclick={copyAttachCommand}>{copied ? 'Copied' : 'Copy attach command'}</button>
			{/if}
		</span>
	</div>
	<div class="other-plans" id="other-plans">
		{#each bar.otherPlans as plan, at (plan.id)}
			{#if plan.sameProject && at === 0}<span class="other-plans-label">In this project:</span>{/if}
			{#if !plan.sameProject && at > 0 && bar.otherPlans[at - 1]?.sameProject}<span class="other-plans-label">Other plans:</span>{/if}
			<a class="other-plan" class:in-project={plan.sameProject} href={plan.href}>{plan.text}</a>
		{/each}
	</div>
	<div class="header-top">
		<div class="header-titles">
			<span class="phase-label" id="phase-label">{missing?.phase ?? header.phase}</span>
			<h1 id="headline">{missing?.headline ?? header.headline}</h1>
			<p class="headline" id="headline-sub">{missing?.sub ?? ''}</p>
		</div>
		<div class="live-indicator">
			<span class="live-dot" id="live-dot" data-state={indicator.state}></span>
			<span id="live-text">{indicator.text}</span>
		</div>
	</div>
	<div class="progress-row">
		<div class="progress-track">
			<div class="progress-fill" id="progress-fill" style:width="{header.percent}%"></div>
		</div>
		<span class="progress-label" id="progress-label">{header.progressLabel}</span>
	</div>
	<div class="comment-bar">
		<button type="button" class="open-comments-badge" id="open-comments-badge" data-has-open={openComments > 0 ? 'true' : 'false'} disabled={openComments === 0} onclick={jumpToFirstOpenComment}>Open comments: {openComments}</button>
		<div class="filter-group" role="group" aria-label="Comment filter">
			<span class="filter-label">Show comments</span>
			{#each COMMENT_FILTERS as option (option.filter)}
				<button type="button" class="filter-btn" data-filter={option.filter} aria-pressed={S.commentFilter === option.filter} onclick={() => setCommentFilter(option.filter)}>{option.label}</button>
			{/each}
		</div>
	</div>
	<div class="next-action" id="next-action-row" hidden={!header.nextAction}>
		<span class="next-action-label">Next:</span>
		<span id="next-action-text">{header.nextAction}</span>
	</div>
</header>

{#each addonSections('plan-header') as AddonSection, index (index)}<AddonSection />{/each}

<div class="attention-banner" id="attention-banner" role="status" data-waiting={attention.waiting === null ? undefined : String(attention.waiting)} hidden={attention.waiting !== true}>
	<span class="attention-text" id="attention-text">{attention.text}</span>
	<button type="button" class="attention-open" id="attention-open" data-first={attention.firstId || undefined} onclick={openFirstWaiting}>{attention.openLabel}</button>
</div>

<!-- Shown on every tab while a chat session's card waits on you: Answer it opens the Main session tab at the cards. -->
<div class="attention-banner" id="chat-prompt-banner" role="status" data-waiting={String(waiting > 0)} hidden={waiting === 0}>
	<span class="attention-text">{promptBanner}</span>
	<button type="button" class="attention-open" onclick={showMainSessionCards}>{waiting === 1 ? 'Answer it' : 'Answer them'}</button>
</div>

<style>
	.other-plans-label { font-size: 0.75rem; font-weight: 600; color: var(--fg-muted); align-self: center; }
	.other-plan.in-project { border-color: var(--accent); }
	/* `.next-action { display: flex }` (style.css) outranks the hidden attribute: without this the row's "Next:" label shows with no action. */
	.next-action[hidden] {
		display: none;
	}
	/* The plan's peer sessions: shown at every width (the Review chip hides when the sidebar is beside the main column; the Sub chats tab is in it). */
	.peers-chip { font: inherit; font-size: 0.75rem; font-weight: 600; padding: 0.2rem 0.6rem; border-radius: 999px; border: 1px solid var(--border); background: var(--bg-sunken); color: var(--fg-muted); cursor: pointer; }
	.peers-chip:hover { color: var(--fg); }
	.peers-chip:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
	.peers-chip[data-waiting='true'] { background: var(--status-waiting-bg); border-color: var(--status-waiting-fg); color: var(--status-waiting-fg); }
	.peers-chip[hidden] { display: none; }
</style>
