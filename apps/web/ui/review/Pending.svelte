<script lang="ts">
	import { pageRefOf } from '../lib/page-ref.ts';
	import { OUTCOME_LABEL, outcomeOf } from '../lib/outcome.ts';
	import { isStuck, minutesSince } from '@agent-planner/core/domain/working.ts';
	import { parseMarkdown, summaryOf } from '../lib/markdown.ts';
	import MarkdownBlock from '../docs/MarkdownBlock.svelte';
	import { diagramBlocks } from '../docs/doc-blocks.ts';
	import MathPart from '../docs/MathPart.svelte';
	import type { InlinePart } from '../lib/markdown.ts';
	import CommentEditor from '../comments/CommentEditor.svelte';
	import TraceChip from '../traces/TraceChip.svelte';
	import ImagePicker from '../comments/ImagePicker.svelte';
	import { fieldId } from '../comments/comment-logic.ts';
	import { sendDirectNoteTo } from '../comments/comment-state.svelte.ts';
	import CommentReplies from '../comments/CommentReplies.svelte';
	import DirectNoteLine from '../comments/DirectNoteLine.svelte';
	import { imageDraft } from '../comments/image-draft.svelte.ts';
	import { errorMessage, formatClock } from '../lib/format.ts';
	import { ALREADY_COMPLETE_TEXT, closeButtonDisabled, isAlreadyComplete } from '../detail/detail-close.ts';
	import type { Comment } from '@agent-planner/core/types/comments.ts';
	import type { AttachmentInfo } from '@agent-planner/core/types/docs.ts';
	import type { CloseItemReply, ErrorReply, InboxItem, InboxSection } from '../lib/types.ts';
	import { hrefFor } from '../tabs/tab-route.ts';
	import { askAnswer, askSessionOn, relayAsk } from './ask-answer.svelte.ts';
	import { answeringLabel, answeringOf } from './ask-answer-view.ts';
	import { ASK_EMPTY_TEXT, sendNowTitle, ASK_READ_ONLY_HINT, askArchiveNote, askOwnsTag, readyFirst, askTagPills, resolveAskTags, filterAsksByTags, askNoMatchText, canMoveBackToReview, inList, isAsk, detailCoversPending, openInPanelText, ASK_PREVIEW, askNeedsAnswer, type ListLane } from './review-view.ts';
	import { brainstorm } from './brainstorm-state.svelte.ts';
	import { askRowTags } from './item-tags.ts';
	import AskDeleteControls from './AskDeleteControls.svelte';
	import { askListActions, listFooter } from '../detail/detail-actions.ts';
	import CardFooter from './CardFooter.svelte';
	import TransformAskButton from './TransformAskButton.svelte';
	import SummaryActions from './SummaryActions.svelte';
	import ItemTags from './ItemTags.svelte';
	import AutopilotStopLine from './AutopilotStopLine.svelte';
	import HandoffProgress from '../handoff/HandoffProgress.svelte';
	import { addedByDashboardFrom } from '../handoff/handoff-body.ts';
	import { itemTags, outcomeTag } from './item-tags.ts';
	import { REJECT_CONFIRM_TEXT, approveConfirmText, canComplete, capCompleteGives, isRecommendedOption, isSummary, isTicket, KIND_FILTERS, matchesKindFilter, showKindFilter, SUMMARY_COMPLETE_TEXT, SUMMARY_READ_NOTICE, type KindFilter, ticketPageBase, ticketProjectLink, ticketTaskIds, ticketTaskLinks } from './review-view.ts';
	import { becauseOf, chatDecision, outcomeWords } from './item-outcomes.ts';
	import { itemKind } from './item-kinds.ts';
	import { plural } from '@agent-planner/core/domain/plural.ts';
	import { approveItem, rejectItem } from './ticket-decision.ts';
	import { archiveListOf } from './archive-state.svelte.ts';
	import { type InboxStore, store as pageStore } from './store.svelte.ts';
	import { S, currentPlan, currentProject } from '../lib/state.svelte.ts';
	import { url } from '../lib/base.ts';
	import { live } from '../lib/live.svelte.ts';
	import { improvementOn, takenByAutopilot } from '../addons/installed.ts';
	import { JSON_HEADERS } from '../lib/post.ts';

	// One instance per section ('pending' | 'pickup' | 'working' | 'done'); 'working' shows the pickup items the
	// main session has said it is working on (item.working), 'pickup' only the ones still waiting for it; item UI state lives in the
	// shared store so an item keeps its draft and open/closed state when it changes section.
	// `store`: whose cards these are, the page's own by default; a project page passes each plan's (ui/review/store.svelte.ts), so every request
	// below names that plan.
	// `othersShown`: the list shows other cards under this one (a project page's plans'), so an empty list says nothing.
	// `lane`: 'brainstorm' lists the live asks (kind `ask`, whatever folder) instead of one review section; the review sections skip them.
	let { status, store = pageStore, othersShown = false, lane = 'review' }: { status: InboxSection; store?: InboxStore; othersShown?: boolean; lane?: ListLane } = $props();
	// Which confirm row is open: an item id (move), `close:<id>` or `discard:<id>`.
	let confirming = $state<string | null>(null);
	let errors = $state<Record<string, string>>({});
	let notes = $state<Record<string, string>>({});
	// Images the body shows (`![caption](attachments/<file>)`): click to enlarge.
	let dialogEl = $state<HTMLDialogElement | null>(null);
	let lightbox = $state<{ src: string; label: string } | null>(null);
	let actualSize = $state(false);
	const attachmentsFor = (id: string): AttachmentInfo[] => store.attachments[id] ?? [];
	const attachmentNamed = (id: string, name: string) => attachmentsFor(id).find((file) => file.name === name);
	const attachmentUrl = (id: string, name: string) => url(`/api/attachments/${encodeURIComponent(store.plan)}/${encodeURIComponent(id)}/${encodeURIComponent(name)}`);
	function enlarge(id: string, file: Pick<AttachmentInfo, 'name' | 'label'>) {
		lightbox = { src: attachmentUrl(id, file.name), label: file.label };
		actualSize = false;
		dialogEl?.showModal();
	}
	function enlargeSrc(src: string, label: string) {
		lightbox = { src, label };
		actualSize = false;
		dialogEl?.showModal();
	}
	function closeLightbox(event: MouseEvent) {
		if (dialogEl && event.target === dialogEl) dialogEl.close();
	}

	// The choices autopilot took, from the project page's snapshot (a plan page has none: its cards then show the option the card itself records).
	const autopilotTakes = $derived(live.project?.autopilot?.takes);

	// Archived is a log, not a worklist: newest first, a few at a time, and a short summary instead of the
	// full item (move an item back to review to read or comment on all of it).
	// A ticket's tasks are tasks on its project: on the project page they open its Tasks tab, on a plan of the project they go to that page.
	const ticketBase = $derived(ticketPageBase(Boolean(currentProject), S.latestPlans, currentPlan));
	const projectLink = $derived(ticketProjectLink(ticketBase, S.latestProjects));
	// The archive: the snapshot carries only how many cards are archived; this list reads them all, in chunks, once the section is opened (newest first) and searches the
	// archive index (ui/review/archive-state.svelte.ts, GET /api/archive).
	const archive = $derived(archiveListOf(store.plan));
	$effect(() => {
		if (status === 'done') void archive.sync(store.archived);
	});
	let archiveText = $state('');
	let archiveTimer: ReturnType<typeof setTimeout> | undefined;
	function searchArchive(text: string) {
		archiveText = text;
		clearTimeout(archiveTimer);
		archiveTimer = setTimeout(() => void archive.search(text), 250);
	}
	const titleOf = (id: string) => store.items.find((entry) => entry.id === id)?.title ?? archive.items.find((entry) => entry.id === id)?.title ?? id;
	// P12c: while the detail panel shows a pending card of this list, the card is one line that focuses the panel (reopening it if minimized).
	const openInPanel = (item: InboxItem) => status === 'pending' && lane === 'review' && detailCoversPending(S.detail, [item]);
	function focusPanel() {
		const panel = document.querySelector<HTMLElement>('#panel-detail');
		const title = panel?.querySelector<HTMLElement>('.detail-title-btn');
		if (panel?.dataset.state === 'min') title?.click();
		title?.focus();
	}
	const inSection = (item: InboxItem) => inList(item, status, lane);
	// The kind filter: shown only while this section holds a session summary.
	let kindFilter = $state<KindFilter>('all');
	const inSectionAll = $derived(status === 'done' ? archive.items : store.items.filter(inSection));
	const matching = $derived(inSectionAll.filter((item) => matchesKindFilter(item, kindFilter)));
	const askSaved = $derived(lane === 'brainstorm' ? brainstorm.tagsOf(store.plan) : []);
	const askTags = $derived(lane === 'brainstorm' ? resolveAskTags(matching, askSaved) : []);
	const askPills = $derived(lane === 'brainstorm' ? askTagPills(matching, askTags) : []);
	const ordered = $derived(lane === 'brainstorm' ? readyFirst(filterAsksByTags(matching, askTags)) : matching);
	const shown = $derived(lane === 'brainstorm' && !brainstorm.showAll ? ordered.slice(0, ASK_PREVIEW) : ordered);
	// The caller names the reply type of the route it posts to.
	const post = async <Reply extends ErrorReply = ErrorReply>(url: string, payload: object): Promise<Reply> => {
		const res = await fetch(url, {
			method: 'POST',
			headers: JSON_HEADERS,
			body: JSON.stringify({ ...pageRefOf(store.plan), ...payload }),
		});
		const data: Reply = await res.json().catch(() => ({}));
		if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
		return data;
	};

	async function move(id: string) {
		errors[id] = '';
		const result = await approveItem(store.plan, id);
		if (!result.ok) {
			errors[id] = result.text;
			return;
		}
		if (result.text) store.notices[id] = result.text;
		confirming = null;
	}

	async function discard(id: string) {
		errors[id] = '';
		const result = await rejectItem(store.plan, id);
		if (!result.ok) {
			errors[id] = result.text;
			return;
		}
		confirming = null;
	}

	// Close: the user marks the item complete (Pending review or Picked up). Open comments on it are asked about first (the server answers 409).
	let closeNotes = $state<Record<string, string>>({});
	let openComments = $state<Record<string, number>>({});
	// Items whose Complete request is running or has been answered: the confirm button stays off for them.
	let closing = $state<Record<string, boolean>>({});
	let completedHere = $state<Record<string, boolean>>({});
	async function closeItem(id: string) {
		if (closeButtonDisabled(closing[id] === true, completedHere[id] === true)) return;
		closing[id] = true;
		errors[id] = '';
		try {
			const data = await post<CloseItemReply>(url('/api/pending/move'), { id, to: 'close', note: closeNotes[id] ?? '', closeComments: Boolean(openComments[id]) });
			store.notices[id] = data.read ? SUMMARY_READ_NOTICE : data.notified ? 'Marked complete. The main session was messaged to check it and archive it.' : `Marked complete, but the main session could not be messaged (${data.notifyError}). It will see the item at its next prompt.`;
			completedHere[id] = true;
			confirming = null;
			delete closeNotes[id];
			delete openComments[id];
		} catch (err) {
			const message = errorMessage(err);
			const count = Number(/^(\d+) open comment/.exec(message)?.[1]);
			if (count) openComments[id] = count;
			else if (isAlreadyComplete(null, message)) {
				store.notices[id] = ALREADY_COMPLETE_TEXT;
				completedHere[id] = true;
				confirming = null;
			} else errors[id] = `Not completed: ${message}`;
		} finally {
			closing[id] = false;
		}
	}

	async function moveBack(id: string) {
		errors[id] = '';
		try {
			await post(url('/api/pending/move'), { id, to: 'review' });
			confirming = null;
			store.expanded[id] = true;
		} catch (err) {
			errors[id] = `Not moved back: ${errorMessage(err)}`;
		}
	}

	// Screenshots on a comment: the draft (choose / paste from the clipboard / drop) of each item's comment box. It is the same draft on
	// every call, so it survives the box being drawn again.
	const commentKey = (id: string) => `pending:${id}`;
	const draftFor = (id: string) => imageDraft(commentKey(id), store.plan);
	// Editing a comment: the same editor as on the document pages, in place of the comment.
	let editing = $state<Record<string, boolean>>({});
	const shotUrl = (comment: Comment, name: string) => url(`/api/comment-images/${encodeURIComponent(store.plan)}/${encodeURIComponent(comment.id)}/${encodeURIComponent(name)}`);

	async function comment(id: string, isAskCard = false) {
		const text = (store.drafts[id] ?? '').trim();
		const picker = draftFor(id);
		notes[id] = 'Saving...';
		try {
			await picker.settled();
			if (picker.failed()) throw new Error('a screenshot failed to upload: remove it (x) or try again');
			const images = picker.ids();
			if (!text && images.length === 0) throw new Error('write a comment or attach a screenshot first');
			const saved = await post<ErrorReply & { id?: string }>(url('/api/comments'), { doc: `pending:${id}`, block: 0, quote: '', text, ...(images.length ? { images } : {}) });
			store.drafts[id] = '';
			picker.clear();
			notes[id] = 'Saved.';
			// A follow-up comment on an ask goes to the Brainstorm session too; its reply becomes the next answer.
			if (isAskCard && saved.id && text && askSessionOn()) {
				const refused = await relayAsk(store.plan, id, saved.id);
				notes[id] = refused ? `Saved. The Brainstorm session could not take it (${refused}): the main session can still answer it.` : 'Saved. The Brainstorm session is answering it.';
			}
		} catch (err) {
			notes[id] = `Not saved: ${errorMessage(err)}`;
		}
	}

	// "Send to agent now": the note is typed into the main session right away and saved as a comment (no review item); the answer comes back as a reply under it.
	async function sendDirect(id: string) {
		const text = (store.drafts[id] ?? '').trim();
		notes[id] = '';
		if (await sendDirectNoteTo(store.plan, { target: commentKey(id), block: 0, quote: '' }, text)) store.drafts[id] = '';
	}

	// Items waiting for the agent open by default so what was decided is visible at a glance; once the main
	// session is working on one it folds to its summary like an archived item (the title still opens it).
	const isOpen = (item: InboxItem): boolean => item.status !== 'done' && (store.expanded[item.id] ?? (isAsk(item) || (item.status === 'pickup' && !item.working)));
	// Whether the user answered: any comment on the item (resolved or not) counts. An archived item with
	// none was closed without a reply, which is how an unanswered question gets hidden by mistake.
	const commentCount = (id: string) => store.comments.filter((entry) => entry.doc === `pending:${id}` && entry.kind !== 'changelog').length;
	// A changelog comment (an edit of an ask) is a record: small and muted, below the real comments, oldest first.
	const forItem = (id: string) => store.comments.filter((entry) => entry.doc === `pending:${id}` && entry.kind !== 'changelog');
	const changelogOf = (id: string) => store.comments.filter((entry) => entry.doc === `pending:${id}` && entry.kind === 'changelog').sort((a, b) => a.at.localeCompare(b.at));
	const day = (iso: string | null | undefined) => (iso ? formatClock(iso) : '--');
	// The one left link of a pending card's footer (detail/detail-actions.ts, listFooter).
	const footerLink = (item: InboxItem) => listFooter({ kind: itemKind(item).footerKind, status: 'pending', improvementOn: improvementOn(), canComplete: true }).link;
</script>

{#snippet answering(id: string)}
	{@const job = answeringOf(askAnswer.jobs, id)}
	{#if job}
		{@const label = answeringLabel(job)}
		<span class="answer-tag ask-answering is-{label.tone}" data-ask-answering={job.state} role="status" title={label.title}>{label.tag}</span>
	{/if}
{/snippet}

{#snippet askActions(item: InboxItem)}
	<AskDeleteControls page={store.plan} {item} plan={askListActions(item)} />
	<TransformAskButton page={store.plan} id={item.id} requested={item.askTransformRequested} askStatus={item.askStatus} plan={askListActions(item)} />
{/snippet}

{#snippet inline(parts: InlinePart[])}
	{#each parts as part}{#if part.type === 'math'}<MathPart source={part.value} display={part.display ?? false} />{:else if part.type === 'code'}<code>{part.value}</code>{:else if part.type === 'strong'}<strong>{part.value}</strong>{:else}{part.value}{/if}{/each}
{/snippet}

<dialog class="lightbox" class:is-actual={actualSize} bind:this={dialogEl} onclick={closeLightbox} aria-label={lightbox ? `Enlarged: ${lightbox.label}` : 'Enlarged image'}>
	{#if lightbox}
		<figure>
			<img src={lightbox.src} alt={lightbox.label} />
			<figcaption class="mono">{lightbox.label} (Esc or click outside to close)</figcaption>
		</figure>
		<button type="button" class="comment-cancel" aria-pressed={actualSize} onclick={() => (actualSize = !actualSize)}>{actualSize ? 'Fit to window' : 'Actual size'}</button>
		<button type="button" class="comment-cancel" onclick={() => dialogEl?.close()}>Close</button>
	{/if}
</dialog>

<div class="pending">
	<!-- The one quiet link on the left of a pending card's footer (the summary card's To pickup is the model): Open to decide for a ticket, Move to pickup for the rest. -->
	{#snippet pendingLink(item: InboxItem)}
		{#if confirming === item.id || confirming === `close:${item.id}` || confirming === `discard:${item.id}`}
			<!-- a confirm step is open: no link -->
		{:else if footerLink(item) === 'open-to-decide' || footerLink(item) === 'open'}
			<a class="quiet-link" href={hrefFor('review', item.id)} title={improvementOn() ? "Open the whole ticket with its tasks' context, then decide" : 'Open the ticket (the improvement add-on is off, so it cannot be approved or rejected)'}>{improvementOn() ? 'Open to decide' : 'Open'}</a>
		{:else if item.kind === 'summary' || item.kind === 'handoff'}
			<!-- the summary card keeps its own footer (SummaryActions); a handoff card has none -->
		{:else}
			<button type="button" class="link-button" aria-label="Move to pickup" title="Move to pickup: the main session picks it up with your comments" onclick={() => (confirming = item.id)}>To pickup</button>
		{/if}
	{/snippet}

	{#snippet closeBox(item: InboxItem)}
	<span class="confirm-text">{openComments[item.id] ? `${plural(openComments[item.id]!, 'open comment')} on this item will be completed with it. ` : ''}{isSummary(item) ? SUMMARY_COMPLETE_TEXT : 'Mark this item complete? It moves to Ready for pickup marked complete and the main session is sent one message to check it and archive it.'}{capCompleteGives(item) ? ` ${capCompleteGives(item)}.` : ''}</span>
	<input class="close-note" type="text" maxlength="200" placeholder="Optional note (one line)" aria-label="Optional note for completing {item.title}" bind:value={closeNotes[item.id]} />
	<button type="button" class="comment-send" disabled={closeButtonDisabled(closing[item.id] === true, completedHere[item.id] === true)} onclick={() => closeItem(item.id)}>{openComments[item.id] ? 'Yes, complete it and its comments' : 'Yes, complete it'}</button>
	<button type="button" class="comment-cancel" onclick={() => { confirming = null; delete openComments[item.id]; }}>Cancel</button>
{/snippet}

	{#if showKindFilter(inSectionAll)}
		<div class="kind-filter" role="group" aria-label="Filter by kind">
			{#each KIND_FILTERS as option (option.id)}
				<button type="button" class="filter-btn" aria-pressed={kindFilter === option.id} onclick={() => (kindFilter = option.id)}>{option.label}</button>
			{/each}
		</div>
	{/if}

	{#if status === 'done'}
		<input type="search" class="archive-search" aria-label="Search the archive" placeholder="Search the archive (title, id, kind, task, trace, outcome)" value={archiveText} oninput={(event) => searchArchive(event.currentTarget.value)} />
	{/if}

	{#if lane === 'brainstorm' && askPills.length > 0}
		<div class="kind-filter ask-tags" role="group" aria-label="Filter cards by tag">
			{#each askPills as pill (pill.state)}
				<button type="button" class="filter-btn" aria-pressed={askTags.includes(pill.state)} onclick={() => brainstorm.toggleTag(store.plan, askTags, pill.state)}>{pill.label} <span class="mono">{pill.count}</span></button>
			{/each}
		</div>
	{/if}

	{#if lane === 'brainstorm' && matching.length > 0 && ordered.length === 0}
		<div class="empty-state ask-tags-empty">{askNoMatchText(askSaved, askTags)}{#each askPills.filter((pill) => !askTags.includes(pill.state)) as pill (pill.state)} <button type="button" class="link-btn" onclick={() => brainstorm.setTags(store.plan, [pill.state])}>{pill.label}</button>{/each} <button type="button" class="link-btn" onclick={() => brainstorm.setTags(store.plan, [])}>Clear</button></div>
	{:else if shown.length === 0 && !othersShown}
		<div class="empty-state">{lane === 'brainstorm' ? ASK_EMPTY_TEXT : status === 'pending' ? 'Nothing waiting for your review.' : status === 'pickup' ? 'Nothing waiting for the main session. Items you move from Pending review wait here.' : status === 'working' ? 'Nothing is being worked on. The main session lists an item here when it starts on it.' : 'Nothing archived yet. The main session archives an item after acting on it.'}</div>
	{/if}

	{#each shown as item (item.id)}
		{#if lane === 'brainstorm'}
			<!-- One line: the Ask tag (and its state when it is not Open), the title cut to the line (the whole title in the tooltip) and Open. The actions (Delete and Turn into a task,
			with their own confirms) sit in the ... menu under the row, over what follows, so the row never grows; a delete the Brainstorm session requested waits for the user's click, so its
			Keep and Confirm delete show under the row until answered. The body, the answers and the read-only hint are on the item's own page (Open). -->
			<article class="item ask-row" data-item-id={item.id} tabindex="-1">
				<div class="ask-row-line">
					<ItemTags tags={askRowTags(itemTags(item, { size: 'compact' }))} />
					{@render answering(item.id)}
					<span class="item-title is-static ask-row-title" title={item.title}>{item.title}</span>
					<a class="quiet-link open-detail" href={`#review/${encodeURIComponent(item.id)}`} title="Open this ask on its own page: the question, the answers, how to turn it into a task">Open</a>
					{#if !askNeedsAnswer(item)}
						<details class="ask-menu">
							<summary aria-label="Actions for this ask" title="Delete, Turn into a task">&#8943;</summary>
							<div class="ask-menu-pop" role="group" aria-label="Actions">{@render askActions(item)}</div>
						</details>
					{/if}
				</div>
				{#if askNeedsAnswer(item)}<div class="ask-row-decision">{@render askActions(item)}</div>{/if}
			</article>
		{:else if openInPanel(item)}
			<!-- P12c: the card the detail panel shows is one line here, so it is not drawn twice and Pending review keeps its count. -->
			<article class="item open-in-panel" data-item-id={item.id}>
				<button type="button" class="link-btn open-in-panel-btn" title={item.title} onclick={focusPanel}>{openInPanelText(item.title)}</button>
			</article>
		{:else}
		<article class="item" data-item-id={item.id} tabindex="-1">
			<header class="item-head">
				<ItemTags tags={itemTags(item, { size: 'compact', taken: takenByAutopilot(item, autopilotTakes), decision: chatDecision(item), comments: commentCount(item.id) })} />
				{#if isTicket(item)}
					<span class="mono ticket-tasks" title="The improvement tasks this ticket asks about">
						{#each ticketTaskLinks(ticketTaskIds(item), ticketBase) as link, at (link.id)}
							{#if at > 0},{' '}{/if}{#if link.href !== null}<a href={link.href} title="Open this task on the project's Tasks tab">{link.id}</a>{:else}{link.id}{/if}
						{/each}
					</span>
					{#if projectLink}<a class="ticket-project" href={projectLink.href}>{projectLink.text}</a>{/if}
				{/if}
				{#if isAsk(item)}{@render answering(item.id)}{/if}
				{#if item.status === 'done'}
					<span class="item-title is-static">{item.title}</span>
				{:else}
				<button type="button" class="item-title" aria-expanded={isOpen(item)} onclick={() => (store.expanded[item.id] = !isOpen(item))}>
					{item.title}
				</button>
				{/if}
				<a class="comment-open open-detail" href={`#review/${encodeURIComponent(item.id)}`} title="Open this item on its own page (full body, images, comments, previous / next). Clicking the title shows or hides the body here.">Open</a>
				{#if item.edited}<span class="edited-mark mono" title="The session that created this item changed it">edited {day(item.edited)}</span>{/if}
				<span class="item-time mono" title={item.trace ? `trace ${item.trace}${item.session ? ` · session ${item.session.slice(0, 8)}` : ''}${item.from ? ` · from ${item.from}` : ''} (open the item to see its workflow in Traces)` : ''}>{item.status === 'done' ? `archived ${day(item.archivedAt ?? item.movedAt ?? item.created)}` : item.movedAt && item.status === 'pickup' ? `moved ${day(item.movedAt)}` : day(item.created)}</span>
			</header>

			<AutopilotStopLine {item} />

			{#if item.kind === 'handoff'}<HandoffProgress {item} />{/if}

			<DirectNoteLine target={commentKey(item.id)} />

			{#if item.status === 'done' || !isOpen(item)}
				<p class="archived-summary">{summaryOf(item.body)}</p>
			{/if}

			{#if isOpen(item)}
				{@const completeGives = capCompleteGives(item)}
				{@const bodyBlocks = parseMarkdown(item.body)}
				{@const diagrams = diagramBlocks(bodyBlocks)}
				{@const addedFrom = item.kind === 'handoff' ? addedByDashboardFrom(bodyBlocks) : -1}
				<div class="item-body doc-body">
					{#each bodyBlocks as block, blockIndex}
						<div class={['body-block', addedFrom >= 0 && blockIndex >= addedFrom && 'handoff-added']}>
						{#if block.type === 'heading'}
							<h5>{@render inline(block.inline)}</h5>
						{:else if block.type === 'list'}
							{#if block.ordered}
								<ol>{#each block.items as parts}<li>{@render inline(parts)}</li>{/each}</ol>
							{:else}
								<ul>{#each block.items as parts}<li>{@render inline(parts)}{#if completeGives && isRecommendedOption(parts)} <span class="cap-gives" title="What Complete with no note gives: the round count this option names (plans.ts cap --item)">{completeGives}</span>{/if}</li>{/each}</ul>
							{/if}
						{:else if block.type === 'table'}
							<div class="doc-table-wrap"><table class="doc-table">
								<thead><tr>{#each block.head as cell}<th>{#each cell as part}{part.value}{/each}</th>{/each}</tr></thead>
								<tbody>{#each block.rows as row}<tr>{#each row as cell}<td>{#each cell as part}{#if part.type === 'math'}<MathPart source={part.value} display={part.display ?? false} />{:else if part.type === 'code'}<code>{part.value}</code>{:else}{part.value}{/if}{/each}</td>{/each}</tr>{/each}</tbody>
							</table></div>
						{:else if block.type === 'image'}
							{@const shown = block.source === 'attachments' ? attachmentNamed(item.id, block.file) : null}
							{#if shown}
								<figure class="inline-image">
									<button type="button" class="attachment-open" aria-label="Enlarge {block.alt || shown.label}" onclick={() => enlarge(item.id, { ...shown, label: block.alt || shown.label })}>
										<img src={attachmentUrl(item.id, shown.name)} alt={block.alt || shown.label} loading="lazy" />
									</button>
									{#if block.alt}<figcaption>{block.alt}</figcaption>{/if}
								</figure>
							{:else}
								<p class="mono">(image not found: {block.file})</p>
							{/if}
						{:else if block.type === 'code'}
							<MarkdownBlock {block} diagram={diagrams.has(blockIndex)} />
						{:else if block.type === 'math'}
							<MathPart source={block.source} display={true} />
						{:else if block.type === 'quote'}
							<blockquote>{@render inline(block.inline)}</blockquote>
						{:else}
							<p>{@render inline(block.inline)}</p>
						{/if}
						</div>
					{/each}
				</div>

				{#if isAsk(item) && item.status !== 'done'}
					<p class="ask-hint" data-ask-hint>{ASK_READ_ONLY_HINT}</p>
					<CardFooter>
						<AskDeleteControls page={store.plan} {item} plan={askListActions(item)} />
						<TransformAskButton page={store.plan} id={item.id} requested={item.askTransformRequested} askStatus={item.askStatus} plan={askListActions(item)} />
					</CardFooter>
				{/if}

				{#if changelogOf(item.id).length}
					<ul class="comment-list changelog-list" data-changelog>
						{#each changelogOf(item.id) as entry (entry.id)}
							<li class="comment changelog" data-comment-id={entry.id}><span class="comment-time mono">{day(entry.at)}</span> <span class="changelog-text">{entry.text}</span> <span class="changelog-by mono">{entry.by || ''}</span> {#if entry.trace}<TraceChip trace={entry.trace} />{/if}</li>
						{/each}
					</ul>
				{/if}

				{#if forItem(item.id).length}
					<ul class="comment-list">
						{#each forItem(item.id) as entry (entry.id)}
							{#if editing[entry.id]}
							<li class="comment is-editing" data-comment-id={entry.id}><div><CommentEditor plan={store.plan} comment={entry} onDone={() => { editing[entry.id] = false; }} /></div></li>
							{:else}
							<li class="comment is-{entry.status}" data-comment-id={entry.id}>
								<div class="comment-head"><span class="pill status-{entry.status === 'open' ? 'waiting' : 'done'}" data-outcome={outcomeOf(entry)}>{entry.kind === 'direct' ? 'sent to agent' : OUTCOME_LABEL[outcomeOf(entry)]}</span><span class="comment-time mono">{day(entry.at)}</span>{#if entry.edited}<span class="comment-edited mono" title="You changed this comment">edited {day(entry.edited)}</span>{/if}{#if entry.status === 'open' && item.status !== 'done'}<button type="button" class="comment-cancel comment-edit-open" aria-label="Edit this comment" onclick={() => (editing[entry.id] = true)}>Edit</button>{/if}</div>
								{#if entry.text}<p class="comment-text">{entry.text}</p>{/if}
								{#if entry.images?.length}
									<div class="comment-shots">
										{#each entry.images as name}
											<button type="button" class="attachment-open comment-shot" aria-label="Enlarge the screenshot" onclick={() => enlargeSrc(shotUrl(entry, name), `Screenshot on a comment (${day(entry.at)})`)}>
												<img src={shotUrl(entry, name)} alt="Screenshot attached to the comment" loading="lazy" />
											</button>
										{/each}
									</div>
								{/if}
								{#if entry.evidence?.length}<details class="comment-evidence"><summary>Evidence ({entry.evidence.length})</summary><ul>{#each entry.evidence as line}<li class="mono">{line}</li>{/each}</ul></details>{/if}
								{#if entry.resolution || entry.followItem}<p class="comment-resolution" data-outcome={outcomeOf(entry)}>{entry.resolution ?? ''}{#if entry.followItem}<a class="comment-followup-link" href="#review/{entry.followItem}">Open linked item →</a>{/if}</p>{/if}
								<CommentReplies comment={entry} />
							</li>
							{/if}
						{/each}
					</ul>
				{/if}

				{#if item.status !== 'done'}
				<div class="comment-composer">
					<textarea class="comment-input" id={fieldId(commentKey(item.id), 'text')} name="comment" rows="2" maxlength="2000" aria-label="Answer or comment on {item.title}" placeholder="Your answer or comment for the coordinator" bind:value={store.drafts[item.id]} onpaste={draftFor(item.id).onPaste} ondragover={draftFor(item.id).onDragOver} ondrop={draftFor(item.id).onDrop}></textarea>
					<div class="comment-picker"><ImagePicker draft={draftFor(item.id)} /></div>
					<div class="comment-actions">
						<button type="button" class="comment-send" onclick={() => comment(item.id, isAsk(item))}>Add comment</button>
						{#if item.status === 'pending'}
							{#if !isAsk(item)}
								<button type="button" class="comment-direct" title={sendNowTitle(item)} onclick={() => sendDirect(item.id)}>Send to agent now</button>
							{:else if askSessionOn()}
								<button type="button" class="comment-direct" id={`send-brainstorm-${item.id}`} title={sendNowTitle(item)} onclick={() => sendDirect(item.id)}>Send to Brainstorm</button>
							{/if}
						{/if}
						<span class="comment-status" role="status">{notes[item.id] ?? ''}</span>
					</div>
					<DirectNoteLine target={commentKey(item.id)} />
				</div>
				{/if}
			{/if}

			{#if item.status === 'done'}
				<CardFooter>
					{#snippet link()}{#if confirming !== item.id && canMoveBackToReview(item)}<button type="button" class="link-button" onclick={() => (confirming = item.id)}>Move back to review</button>{/if}{/snippet}
					{#if askOwnsTag(item)}
						<span class="pickup-note">{askArchiveNote(item)}</span>
					{:else if item.outcome === 'superseded'}
						<span class="pickup-note">Superseded by <a class="comment-followup-link" href="#review/{item.reason}">{titleOf(item.reason)}</a>: the main session moved on to a follow-up review. Move it back to review to bring it back.</span>
					{:else if item.outcome === 'user-read' || item.outcome === 'session-completed' || item.outcome === 'merged'}
						<ItemTags tags={[outcomeTag(item)!]} />
					{:else if takenByAutopilot(item, autopilotTakes)}
						<span class="pickup-note">{takenByAutopilot(item, autopilotTakes)?.note}</span>
					{:else if chatDecision(item)}
						<span class="pickup-note">{chatDecision(item)?.note}</span>
					{:else}
						{@const archived = outcomeWords(item.outcome).archived}
						<span class="pickup-note">{archived ? archived.note(item.reason, becauseOf(item.reason)) : commentCount(item.id) > 0 ? 'Archived by the main session after your comment.' : 'Archived with no comment from you. If this was a question you have not answered, move it back.'}{archived && !archived.tail ? '' : ' Archived items take no comments: move it back to review first.'}</span>
					{/if}
					{#if confirming === item.id}
						<span class="confirm-text">Move back to review? It returns to Pending review so you can answer it.</span>
						<button type="button" class="comment-cancel" onclick={() => (confirming = null)}>Cancel</button>
						<button type="button" class="comment-send" onclick={() => moveBack(item.id)}>Yes, move it back</button>
					{/if}
					<span class="comment-status" role="alert">{errors[item.id] ?? ''}</span>
				</CardFooter>
			{/if}

			{#if item.status === 'pickup'}
				<CardFooter>
					{#snippet link()}{#if confirming !== `close:${item.id}` && confirming !== item.id}<button type="button" class="link-button" onclick={() => (confirming = item.id)}>Move back to review</button>{/if}{/snippet}
					{#if item.outcome === 'user-complete'}
						<span class="pickup-note">Completed by you{item.reason ? `: ${item.reason}` : ''}. The main session checks it and archives it.</span>
					{:else if item.working}
						<span class="pickup-note">Picked up {day(item.working.at)}{item.working.session ? ` by ${item.working.session.slice(0, 8)}` : ''}{item.working.note ? `: ${item.working.note}` : ''}{#if isStuck(item.working)} <strong class="stuck-note">No activity for {minutesSince(item.working.lastActivityAt || item.working.at)} min: is it stuck?</strong>{/if}</span>
					{/if}
					{#if confirming === `close:${item.id}`}
						{@render closeBox(item)}
					{:else if confirming === item.id}
						<span class="confirm-text">Move back to review? It returns to Pending review.</span>
						<button type="button" class="comment-cancel" onclick={() => (confirming = null)}>Cancel</button>
						<button type="button" class="comment-send" onclick={() => moveBack(item.id)}>Yes, move it back</button>
					{:else if canComplete(item)}
						<button type="button" class="comment-send" title="Approved, nothing more to do: the main session is told to archive it" onclick={() => (confirming = `close:${item.id}`)}>Complete</button>
					{/if}
					<span class="comment-status" role="alert">{errors[item.id] || store.notices[item.id] || ''}</span>
				</CardFooter>
			{/if}

			{#if item.status === 'pending'}
				<CardFooter>
					{#snippet link()}{@render pendingLink(item)}{/snippet}
					{#if confirming === `close:${item.id}`}
						{@render closeBox(item)}
					{:else if confirming === `discard:${item.id}` && isTicket(item)}
						<span class="confirm-text">{REJECT_CONFIRM_TEXT}</span>
						<button type="button" class="comment-cancel" onclick={() => (confirming = null)}>Cancel</button>
						<button type="button" class="comment-send" onclick={() => discard(item.id)}>Yes, reject</button>
					{:else if confirming === item.id && isTicket(item)}
						<span class="confirm-text">{approveConfirmText(ticketTaskIds(item))}</span>
						<button type="button" class="comment-cancel" onclick={() => (confirming = null)}>Cancel</button>
						<button type="button" class="comment-send" onclick={() => move(item.id)}>Yes, approve</button>
					{:else if item.kind === 'handoff'}
						<!-- A handoff closes itself: nothing to click. -->
					{:else if isTicket(item) && !improvementOn()}
						<!-- The improvement add-on is off: the ticket stays readable, and no click decides it. -->
					{:else if isTicket(item)}
						<button type="button" class="comment-cancel" onclick={() => (confirming = `discard:${item.id}`)}>Reject</button>
						<button type="button" class="comment-send" onclick={() => (confirming = item.id)}>Approve</button>
					{:else if confirming === `discard:${item.id}`}
						<span class="confirm-text">Discard this item? It goes to Archived as discarded and never reaches the main session{item.kind === 'comments' ? '; its comments are closed' : ''}.</span>
						<button type="button" class="comment-cancel" onclick={() => (confirming = null)}>Cancel</button>
						<button type="button" class="comment-send" onclick={() => discard(item.id)}>Yes, discard it</button>
					{:else if confirming === item.id}
						<span class="confirm-text">Move to pickup? The file leaves pending/ for pickup/.</span>
						<button type="button" class="comment-cancel" onclick={() => (confirming = null)}>Cancel</button>
						<button type="button" class="comment-send" onclick={() => move(item.id)}>Yes, move it</button>
					{:else if isSummary(item)}
						<SummaryActions page={store.plan} id={item.id} requested={item.completeSessionRequested}>
							{#snippet quiet()}
								<button type="button" class="link-button" aria-label="Move to pickup" title="Move to pickup" onclick={() => (confirming = item.id)}>To pickup</button>
							{/snippet}
						</SummaryActions>
					{:else}
						<button type="button" class="comment-cancel" onclick={() => (confirming = `discard:${item.id}`)}>Discard</button>
						<button type="button" class="comment-send" title="Approved, nothing to change: the main session is told to check and archive it" onclick={() => (confirming = `close:${item.id}`)}>Complete</button>
					{/if}
					<span class="comment-status" role="alert">{errors[item.id] ?? ''}</span>
				</CardFooter>
			{/if}
		</article>
		{/if}
	{/each}
	{#if status === 'done' && archive.error}
		<div class="comment-status" role="alert">{archive.error}</div>
	{/if}
</div>

<style>
	/* The ask row: one line, the actions in a menu under it (see the markup). */
	.ask-row { position: relative; padding: 0.35rem 0.5rem; }
	.ask-row-line { display: flex; align-items: center; gap: 0.4rem; flex-wrap: nowrap; min-width: 0; }
	.ask-row-line :global(.pill), .ask-row-line :global(.answer-tag) { flex: none; }
	.ask-row-line .ask-row-title { flex: 1 1 auto; order: 0; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; overflow-wrap: normal; }
	.ask-row-line .open-detail { flex: none; }
	.ask-menu > summary { list-style: none; cursor: pointer; padding: 0 0.4rem; border-radius: 6px; color: var(--fg-muted); line-height: 1.4; user-select: none; }
	.ask-menu > summary::-webkit-details-marker { display: none; }
	.ask-menu > summary:hover, .ask-menu[open] > summary { background: var(--bg-raised); color: var(--fg); }
	.ask-menu > summary:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
	.ask-menu-pop { position: absolute; right: 0; top: 100%; z-index: 20; display: flex; flex-wrap: wrap; align-items: center; gap: 0.4rem; width: min(100%, 24rem); box-sizing: border-box; padding: 0.5rem 0.6rem; margin-top: 2px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-raised); box-shadow: 0 6px 18px rgb(0 0 0 / 0.18); }
	.ask-menu-pop :global(.ask-delete), .ask-menu-pop :global(.transform-ask), .ask-row-decision :global(.ask-delete), .ask-row-decision :global(.transform-ask) { margin-top: 0; }
	.ask-row-decision { display: flex; flex-wrap: wrap; align-items: center; gap: 0.4rem; margin-top: 0.4rem; }
	.pending { display: flex; flex-direction: column; gap: 0.6rem; }
	/* Every line on a card wraps, a long path or sha included, so the card never makes the Review sidebar scroll sideways (code blocks scroll inside themselves). */
	.item { border: 1px solid var(--border); border-radius: 8px; padding: 0.6rem 0.75rem; background: var(--bg-sunken); min-width: 0; overflow-wrap: anywhere; }
	.item-head { display: flex; align-items: center; gap: 0.6rem; flex-wrap: wrap; }
	/* The badges (kind, answered, trace, date) share the first row; the title gets a full row of its own, so a long one is never squeezed between them. */
	.item-title { font: inherit; font-weight: 600; text-align: left; background: none; border: none; padding: 0; color: var(--fg); cursor: pointer; flex: 1 1 100%; order: 2; min-width: 0; overflow-wrap: anywhere; }
	.item-title:hover { text-decoration: underline; }
	.item-time { color: var(--fg-faint); font-size: 0.75rem; margin-left: auto; }
	.edited-mark { color: var(--status-waiting-fg); font-size: 0.72rem; }
	.open-detail { text-decoration: none; display: inline-block; font-size: 0.8rem; }
	.item-body { margin-top: 0.6rem; }
	.item-actions { display: flex; align-items: center; gap: 0.5rem; flex-wrap: wrap; margin-top: 0.6rem; }
	.attachment { margin: 0; min-width: 0; }
	.attachment-open { display: block; width: 100%; padding: 0; border: 1px solid var(--border); border-radius: 6px; background: var(--bg-raised); cursor: zoom-in; overflow: hidden; }
	.attachment-open img { display: block; width: 100%; height: auto; }
	.attachment-open:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
	.lightbox { max-width: min(96vw, 1500px); max-height: 94vh; padding: 0.75rem; border: 1px solid var(--border); border-radius: 10px; background: var(--bg-raised); color: var(--fg); }
	.lightbox::backdrop { background: rgb(0 0 0 / 0.6); }
	.lightbox img { display: block; max-width: 100%; max-height: 80vh; margin: 0 auto; }
	.lightbox.is-actual { overflow: auto; }
	.lightbox.is-actual img { max-width: none; max-height: none; margin: 0; }
	.inline-image { margin: 0.6rem 0; max-width: 46rem; }
	.inline-image figcaption { margin-top: 0.25rem; font-size: 0.8rem; color: var(--fg-muted); }
	.lightbox figcaption { margin: 0.5rem 0; font-size: 0.8rem; color: var(--fg-muted); }
	.cap-gives { font-size: 0.75rem; font-weight: 600; padding: 0.05rem 0.45rem; border-radius: 999px; background: var(--status-waiting-bg); color: var(--status-waiting-fg); }
	.item-title.is-static { cursor: default; }
	.item-title.is-static:hover { text-decoration: none; }
	.archive-search { width: 100%; box-sizing: border-box; margin: 0 0 0.5rem; padding: 0.3rem 0.5rem; font: inherit; font-size: 0.8rem; }
	.archived-summary { margin: 0.4rem 0 0; font-size: 0.82rem; color: var(--fg-muted); overflow-wrap: anywhere; }
	.more { align-self: flex-start; }
	.ask-answering.is-working { color: var(--status-waiting-fg, var(--accent)); animation: ask-pulse 1.2s ease-in-out infinite; }
	.ask-answering.is-failed { color: var(--fg-muted); }
	@keyframes ask-pulse { 50% { opacity: 0.45; } }
	@media (prefers-reduced-motion: reduce) { .ask-answering.is-working { animation: none; } }
	.ask-hint { margin: 0.5rem 0 0; font-size: 0.8rem; color: var(--fg-muted); }
	.ticket-tasks { font-size: 0.8rem; color: var(--fg-muted); }
	.pickup-note { font-size: 0.8rem; color: var(--fg-muted); flex-basis: 100%; }
	.confirm-text { font-size: 0.8rem; color: var(--status-waiting-fg); }
	.close-note { flex: 1 1 14rem; min-width: 0; padding: 0.3rem 0.5rem; border: 1px solid var(--border); border-radius: 6px; background: var(--bg); color: var(--fg); font: inherit; font-size: 0.85rem; }
	.changelog { font-size: 0.8rem; color: var(--muted, #6b7280); }
	.changelog-by { opacity: 0.7; }
	.comment-list { list-style: none; padding: 0; margin: 0.6rem 0 0; display: flex; flex-direction: column; gap: 0.4rem; }
	.comment { border: 1px solid var(--border); border-radius: 8px; padding: 0.4rem 0.6rem; background: var(--bg-raised); }
	.comment.is-resolved { opacity: 0.75; }
	.comment-head { display: flex; gap: 0.5rem; align-items: center; }
	.comment-time { color: var(--fg-faint); font-size: 0.75rem; }
	.comment-text, .comment-resolution { margin: 0.25rem 0 0; white-space: pre-wrap; overflow-wrap: anywhere; }
	.comment-resolution { color: var(--status-done-fg); }
	.comment-composer { display: flex; flex-direction: column; gap: 0.4rem; margin-top: 0.6rem; }
	.comment-input { font: inherit; width: 100%; box-sizing: border-box; padding: 0.5rem; border: 1px solid var(--border); border-radius: 6px; background: var(--bg-raised); color: var(--fg); resize: vertical; }
	.comment-actions { display: flex; gap: 0.5rem; align-items: center; flex-wrap: wrap; }
	.comment-send, .comment-cancel { font: inherit; font-size: 0.8rem; padding: 0.25rem 0.6rem; border: 1px solid var(--border); border-radius: 6px; background: var(--bg-sunken); color: var(--fg-muted); cursor: pointer; }
	.comment-send { background: var(--accent); border-color: var(--accent); color: var(--accent-fg); }
	.comment-status { color: var(--fg-muted); font-size: 0.75rem; }
	button:focus-visible, textarea:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
	.item-body :global(*) { max-width: 100%; }
</style>
