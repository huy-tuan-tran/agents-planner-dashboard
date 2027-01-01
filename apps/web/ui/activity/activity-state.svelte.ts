// What Live activity keeps between snapshots: the entries seen so far (a snapshot and the pushed events both add to them), the open
// file groups, the rows already flashed, the fold and the desktop alerts choice (both remembered per browser); and, while the tab is
// hidden, the unseen count in the tab title (beside the chat's waiting cards) and the desktop alerts.

import { SvelteSet } from 'svelte/reactivity';
import { readStored, writeStored } from '../lib/storage.ts';
import type { ActivityEntry, FileActivityEntry } from '../lib/types.ts';
import { isFileEvent } from './activity-group.ts';
import { burstAlertBody, burstDelay, noteAlertTitle, tabTitle } from './activity-feed.ts';
import type { AlertPermission } from './activity-feed.ts';

const ALERTS_KEY = 'dashboard.alerts';
const FOLD_KEY = 'dashboard.activity';
const KEPT_ENTRIES = 150;

function currentPermission(): AlertPermission {
	return typeof Notification === 'undefined' ? 'unsupported' : Notification.permission;
}

class ActivityFeed {
	/** Every entry kept, oldest first (by id); replaced whole on each change. */
	entries = $state.raw<ActivityEntry[]>([]);
	now = $state(Date.now());
	collapsed = $state(readStored(FOLD_KEY) !== 'open');
	alertsOn = $state(readStored(ALERTS_KEY) === 'on');
	permission = $state<AlertPermission>(currentPermission());
	/** File groups showing their files, by the group's oldest event id. */
	readonly openGroups = new SvelteSet<number>();
	/** Rows whose flash has played, by their newest event id. */
	readonly flashed = new SvelteSet<number>();
}

export const activityFeed = new ActivityFeed();

const byId = new Map<number, ActivityEntry>();
let baseTitle = 'Plan Dashboard';
let unseen = 0;
let waitingPrompts = 0;
let burst: FileActivityEntry[] = [];
let burstTimer: ReturnType<typeof setTimeout> | null = null;
let lastBurstAt = 0;

function publish(): void {
	activityFeed.entries = [...byId.values()].sort((a, b) => a.id - b.id);
	activityFeed.now = Date.now();
}

function updateTitle(): void {
	document.title = tabTitle(baseTitle, { waiting: waitingPrompts, unseen });
}

function notify(title: string, body: string, tag: string): void {
	if (!activityFeed.alertsOn || typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
	try {
		new Notification(title, { body, tag });
	} catch {
		// some browsers only allow notifications from a service worker: ignore
	}
}

function flushBurst(): void {
	burstTimer = null;
	if (!burst.length || !document.hidden) {
		burst = [];
		return;
	}
	const body = burstAlertBody(burst.map((entry) => entry.path));
	lastBurstAt = Date.now();
	burst = [];
	notify('Main session is editing files', body, 'burst');
}

function onNewEntry(entry: ActivityEntry): void {
	if (!document.hidden) return;
	unseen += 1;
	updateTitle();
	if (isFileEvent(entry)) {
		burst.push(entry);
		if (!burstTimer) burstTimer = setTimeout(flushBurst, burstDelay(Date.now(), lastBurstAt));
	} else {
		notify(noteAlertTitle(entry.kind), entry.text ?? '', `${entry.kind}-${entry.id}`);
	}
}

export function ingestSnapshot(snapshot: readonly ActivityEntry[]): void {
	let added = false;
	for (const entry of snapshot) {
		if (byId.has(entry.id)) continue;
		byId.set(entry.id, entry);
		added = true;
	}
	if (added) publish();
}

export function ingestEvents(batch: readonly ActivityEntry[]): void {
	for (const entry of batch) {
		if (byId.has(entry.id)) continue;
		byId.set(entry.id, entry);
		onNewEntry(entry);
	}
	for (const id of [...byId.keys()].slice(0, Math.max(0, byId.size - KEPT_ENTRIES))) byId.delete(id);
	for (const id of activityFeed.flashed) if (!byId.has(id)) activityFeed.flashed.delete(id);
	publish();
}

/** The plan's name and the count of chat prompt cards waiting on you: the tab title shows both, with the unseen count, as one "(N)". */
export function setPlanTitle(title: string, waiting: number): void {
	baseTitle = title;
	waitingPrompts = waiting;
	updateTitle();
}

export function toggleFold(): void {
	activityFeed.collapsed = !activityFeed.collapsed;
	writeStored(FOLD_KEY, activityFeed.collapsed ? 'closed' : 'open');
}

export function toggleGroup(key: number): void {
	if (activityFeed.openGroups.has(key)) activityFeed.openGroups.delete(key);
	else activityFeed.openGroups.add(key);
}

export function markFlashed(lastId: number): void {
	activityFeed.flashed.add(lastId);
}

function setAlerts(on: boolean): void {
	activityFeed.alertsOn = on;
	writeStored(ALERTS_KEY, on ? 'on' : 'off');
}

export async function toggleAlerts(): Promise<void> {
	if (typeof Notification === 'undefined') return;
	if (activityFeed.alertsOn && Notification.permission === 'granted') setAlerts(false);
	else setAlerts((Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission()) === 'granted');
	activityFeed.permission = Notification.permission;
}

/** Runs while the page is open: the "last change" clock, and a shown tab clears the unseen count. Returns the stop. */
export function startActivity(): () => void {
	activityFeed.permission = currentPermission();
	const onVisibility = () => {
		if (document.hidden) return;
		unseen = 0;
		burst = [];
		updateTitle();
	};
	document.addEventListener('visibilitychange', onVisibility);
	const clock = setInterval(() => {
		activityFeed.now = Date.now();
	}, 1000);
	return () => {
		document.removeEventListener('visibilitychange', onVisibility);
		clearInterval(clock);
	};
}
