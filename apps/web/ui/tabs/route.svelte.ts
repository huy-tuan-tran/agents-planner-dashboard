// Which tab the page shows (remembered per browser), which detail page the URL hash opens, and the actions that change them.
//
// The two values live in `S` (ui/lib/state.svelte.ts), which components read (S is reactive, so they update); `tabRoute` reads them from there.
// The panels belong to other sections' components, so showing one is done on their `.tabpanel[data-panel]` wrappers.

import { tick } from 'svelte';
import { S, currentProject } from '../lib/state.svelte.ts';
import { readStored, writeStored } from '../lib/storage.ts';
import type { DetailType, TabName } from '../lib/types.ts';
import { planTabs, projectTabs, hrefFor, isTabName, placeFromHash, routeFromHash, tabHash } from './tab-route.ts';
import { escapeClosesDetail, visiblePanels } from '../detail/detail-layout.ts';
import { revealReview } from '../review/review-reveal.svelte.ts';
import { openCommitView } from '../detail/commit-state.svelte.ts';
import { openChatChanges } from '../chat/changes-state.svelte.ts';
import { addonTabs } from '../addons/installed.ts';
import { openTaskDialog } from '../task-board/task-board-state.svelte.ts';
import { taskKey, taskTarget } from '../task-board/task-board-view.ts';
import { perDashboardKey } from '../lib/base.ts';

/** The page's tabs: a project page has its own (and remembers its own last tab). */
const onTabs = addonTabs().map((tab) => tab.id);
export const pageTabs: readonly TabName[] = currentProject ? projectTabs(onTabs) : planTabs(onTabs);
const TAB_KEY = perDashboardKey(currentProject ? 'dashboard.project-tab' : 'dashboard.tab');
const FIRST_TAB: TabName = 'main';

/** What the tab bar and later components read: the active tab and the open detail page (null when none is open). */
export const tabRoute = {
	get activeTab(): TabName {
		return S.activeTab;
	},
	get route() {
		return S.detail;
	},
};

/** The tab this browser showed last (Main session the first time, or when the remembered tab is gone); the page calls it once as it starts. */
export function restoreTab(): void {
	const stored = readStored(TAB_KEY);
	S.activeTab = isTabName(stored, pageTabs) ? stored : FIRST_TAB;
}

// Shows the panels the page needs now (detail-layout.ts) and hides the others; `detail-open` on the body lets the stylesheet put the detail
// as a floating panel at the bottom-left (full width at the bottom when narrow). Panels are hidden, never unmounted, so the chat keeps its draft, scroll and focus.
function showPanel(): void {
	const shown = visiblePanels(Boolean(S.detail), S.activeTab);
	for (const panel of document.querySelectorAll<HTMLElement>('.tabpanel[data-panel]')) panel.hidden = !shown.includes(panel.dataset.panel ?? '');
	document.body.classList.toggle('detail-open', Boolean(S.detail));
}

/**
 * Selects a tab and shows its panel (an unknown name does nothing) and remembers it. It shows the tab's panel even while a detail hash is
 * open; `focus` moves the keyboard focus to it.
 */
export function showTab(name: string | null | undefined, { focus = false } = {}): void {
	if (!isTabName(name, pageTabs)) return;
	S.activeTab = name;
	writeStored(TAB_KEY, name);
	showPanel();
	if (focus) document.getElementById(`tab-${name}`)?.focus();
}

// #main, #chat and #review are done once applied: dropping them lets the same link work again and keeps a reload on the remembered tab.
// #chats/<peer> stays, since ChatsTab.svelte reads it to scroll to the peer's window.
function dropHash(): void {
	history.replaceState(null, '', location.pathname + location.search);
}

/** Shows or hides the detail page to match the hash, keeping the tab the item or doc lives under selected. */
export function applyRoute(): void {
	const early = placeFromHash(location.hash, pageTabs);
	if (early?.kind === 'commit') {
		// A summary card's commit or file link: the viewer's dialog opens over the page as it is (the card stays open under it), and the address goes back to the
		// page's own hash, so the same link works again and a reload returns to the card.
		openCommitView({ sha: early.sha, repo: early.repo, file: early.file, item: S.detail?.type === 'review' ? S.detail.id : '' });
		history.replaceState(null, '', `${location.pathname}${location.search}${S.detail ? hrefFor(S.detail.type, S.detail.id) : ''}`);
		return;
	}
	S.detail = routeFromHash(location.hash);
	const place = placeFromHash(location.hash, pageTabs);
	if (place?.kind === 'tab') {
		showTab(place.tab);
		if (place.tab === 'main') dropHash();
		return;
	}
	if (place?.kind === 'ask-session') {
		showTab('main');
		dropHash();
		void tick().then(() => {
			const area = document.getElementById('ask-log-section');
			area?.scrollIntoView({ block: 'start' });
			document.getElementById('ask-log')?.focus();
		});
		return;
	}
	if (place?.kind === 'task') {
		showTab('tasks');
		// The hash settles on #tasks, so the same task link works again after the dialog closes and a reload stays on the tab.
		history.replaceState(null, '', `${location.pathname}${location.search}#tasks`);
		openTaskDialog({ target: taskTarget(place.id), quote: place.id, key: taskKey(place.id), taskId: place.id, mode: 'detail' });
		return;
	}
	if (place?.kind === 'changes') {
		showTab('main');
		openChatChanges(place.sha);
		dropHash();
		return;
	}
	if (place?.kind === 'review') {
		showTab(S.activeTab);
		dropHash();
		void revealReview();
		return;
	}
	if (!document.querySelector('.tabpanel[data-panel="detail"]')) return;
	if (!S.detail) {
		showTab(S.activeTab);
		return;
	}
	showTab(S.activeTab);
	// The panel's section scrolls by itself, from its top; the page stays where it is.
	document.getElementById('detail-section')?.scrollTo({ top: 0 });
	// The item's card in the sidebar opens beside its detail page; a stacked sidebar is not scrolled to, so the detail page stays in view.
	if (S.detail.type === 'review') void revealReview(S.detail.id, { focus: false, pageScroll: false });
}

/**
 * A tab chosen by click or key: leaves a detail page, shows the tab and sets its hash so the address links to it. The hash is replaced, not
 * pushed (like #main, #chat and #review, which are dropped once applied), so clicking through tabs adds no history entries; Back still
 * returns from a detail page, and following a #<tab> link adds the one entry the browser adds for any link.
 */
export function chooseTab(name: string | null | undefined, { focus = false } = {}): void {
	if (!isTabName(name, pageTabs)) return;
	leaveDetail();
	showTab(name, { focus });
	history.replaceState(null, '', `${location.pathname}${location.search}${tabHash(name)}`);
}

/** Leaves the detail page (a tab was clicked): drops the hash, adding one history entry so Back returns to the detail page. */
export function leaveDetail(): void {
	if (!S.detail) return;
	history.pushState(null, '', location.pathname + location.search);
	applyRoute();
}

export function openDetail(type: DetailType, id: string): void {
	location.hash = hrefFor(type, id);
}

/**
 * The tab this browser showed last, then the route: a deep link (#review/..., #docs/...) shows the detail page over the remembered tab,
 * #main or #chat the Main session tab, #chats the Sub chats tab, #review the sidebar's Review.
 */
export function startTabs(): void {
	restoreTab();
	showTab(S.activeTab);
	startRouting();
}

/** Follows the hash from now on (Back, Forward, a link to #review/<id>...) and applies the one the page was opened with. */
export function startRouting(): void {
	window.addEventListener('hashchange', applyRoute);
	window.addEventListener('keydown', (event) => {
		if (S.detail && escapeClosesDetail(event, Boolean(document.querySelector('dialog[open]')))) leaveDetail();
	});
	applyRoute();
}
