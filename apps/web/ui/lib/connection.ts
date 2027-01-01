// Getting snapshots: an initial fetch, then WebSocket with Server-Sent Events as the fallback. Every snapshot goes to `live` (the reactive
// snapshot the components read, ui/lib/live.svelte.ts); what the connection itself is doing goes to `S`, which the header's live indicator reads.
// A project page (/project/<id>) gets the project's snapshot (GET /api/project, `project` frames and events) and keeps it in `live.project`;
// `live.payload` then holds it in the plan page's shape (projectSnapshot), which the shared sections read.

import { PLAN_REMOVED_EVENT, isPlanRemovedClose } from '@agent-planner/core/domain/plan-removed.ts';
import { ingestEvents } from '../activity/activity-state.svelte.ts';
import { chat } from '../chat/chat-state.svelte.ts';
import { live } from './live.svelte.ts';
import { S, currentProject, pageQuery } from './state.svelte.ts';
import { projectSnapshot } from '../project/project-view.ts';
import { ResyncWatch, streamIsDead } from './connection-view.ts';
import type { ActivityEntry, ChatPush, PlanSummary, ProjectPayload, ProjectSummary, ServerMessage, StatePayload } from './types.ts';
import { url } from '../lib/base.ts';

/** The plans list every pushed list and every snapshot refreshes (the plan bar's other plans, the plans page). */
function onPlans(plans: PlanSummary[]): void {
	S.latestPlans = plans;
}

function onProjects(projects: ProjectSummary[]): void {
	S.latestProjects = projects;
}

function onPayload(payload: StatePayload): void {
	S.lastReceivedAt = Date.now();
	live.payload = payload;
	if (payload.plans) onPlans(payload.plans);
	if (payload.projects) onProjects(payload.projects);
}

function onProjectPayload(payload: ProjectPayload): void {
	S.lastReceivedAt = Date.now();
	live.project = payload;
	live.payload = projectSnapshot(payload);
}

// --- transport: SSE with an initial fetch fallback -----------------------

export async function initialFetch(): Promise<void> {
	try {
		const res = await fetch(currentProject ? url(`/api/project?id=${encodeURIComponent(currentProject)}`) : url(`/api/state?${pageQuery}`));
		if (res.status === 404) return onPlanMissing();
		if (res.ok) {
			if (currentProject) onProjectPayload(await res.json());
			else onPayload(await res.json());
		}
	} catch {
		// SSE connection below will populate the page once the server answers.
	}
}

// Transport: WebSocket first (one channel for snapshots and activity), SSE as the
// fallback when /ws is refused or drops. While on SSE, WebSocket is retried every 5s.
// Once the server says the plan was removed (or does not know it at all), nothing reconnects: the plan is shown as missing.
let source: EventSource | null = null;
let wsRetryTimer: ReturnType<typeof setTimeout> | null = null;
let planGone = false;

// A server that restarted sends a first snapshot built before its scans finished and the next one only on a change: once the connection is back
// after a drop, the state is fetched again (ui/lib/connection-view.ts), so the Pending review list needs no reload.
const resync = new ResyncWatch();
function refetchAfterDrop(): void {
	if (resync.takeResync() && !planGone) void initialFetch();
}

function onPlanMissing(): void {
	planGone = true;
	S.planMissing = true;
	S.sseConnected = false;
	stopSse();
	if (wsRetryTimer) clearTimeout(wsRetryTimer);
	wsRetryTimer = null;
}

function useSnapshotMessage(raw: string): void {
	try {
		const payload: StatePayload = JSON.parse(raw);
		onPayload(payload);
	} catch {
		// malformed payload: keep showing the last good render
	}
}

function startSse(): void {
	if (source || planGone) return;
	source = new EventSource(url(`/events?${pageQuery}`));
	source.onopen = () => {
		S.transport = 'sse';
		S.sseConnected = true;
		refetchAfterDrop();
	};
	source.addEventListener('plans', (event) => {
		try {
			const plans: PlanSummary[] = JSON.parse(event.data);
			onPlans(plans);
		} catch {
			// malformed frame: the next snapshot carries the list
		}
	});
	source.addEventListener('projects', (event) => {
		try {
			const projects: ProjectSummary[] = JSON.parse(event.data);
			onProjects(projects);
		} catch {
			// malformed frame: the next snapshot carries the list
		}
	});
	source.addEventListener('project', (event) => {
		try {
			const payload: ProjectPayload = JSON.parse(event.data);
			onProjectPayload(payload);
		} catch {
			// malformed frame: keep showing the last good render
		}
	});
	source.addEventListener('activity', (event) => {
		try {
			const entries: ActivityEntry[] = JSON.parse(event.data);
			ingestEvents(entries);
		} catch {
			// malformed frame: the next snapshot will catch up
		}
	});
	source.addEventListener('chat', (event) => {
		try {
			const push: ChatPush = JSON.parse(event.data);
			chat.onPush(push);
		} catch {
			// malformed frame: the chat's own poll catches up
		}
	});
	source.addEventListener(PLAN_REMOVED_EVENT, onPlanMissing);
	source.onmessage = (event) => useSnapshotMessage(event.data);
	source.onerror = () => {
		S.sseConnected = false;
		resync.markDropped();
		// A stream the server refused (a restarting server answering 404 or 503) never reconnects by itself: drop it so the retry below can make a new one.
		if (source && streamIsDead(source.readyState)) {
			stopSse();
			scheduleWsRetry();
		}
	};
}

function stopSse(): void {
	source?.close();
	source = null;
}

function scheduleWsRetry(): void {
	if (wsRetryTimer || planGone) return;
	wsRetryTimer = setTimeout(() => {
		wsRetryTimer = null;
		connectWebSocket();
	}, 5000);
}

function connectWebSocket(): void {
	if (typeof WebSocket === 'undefined') return startSse();
	const socket = new WebSocket(`ws://${location.host}${url(`/ws?${pageQuery}`)}`);
	socket.onopen = () => {
		S.transport = 'websocket';
		S.sseConnected = true;
		stopSse();
		refetchAfterDrop();
	};
	socket.onmessage = (event) => {
		let message: ServerMessage;
		try {
			message = JSON.parse(event.data);
		} catch {
			return;
		}
		if (message.type === 'snapshot') onPayload(message.payload);
		else if (message.type === 'project') onProjectPayload(message.payload);
		else if (message.type === 'plans') onPlans(message.plans);
		else if (message.type === 'projects') onProjects(message.projects);
		else if (message.type === 'activity') ingestEvents(message.entries ?? []);
		else if (message.type === 'chat') chat.onPush(message);
	};
	socket.onclose = (event) => {
		if (isPlanRemovedClose(event.code, event.reason)) return onPlanMissing();
		S.sseConnected = false;
		resync.markDropped();
		startSse();
		scheduleWsRetry();
	};
}

/** Starts the live connection: the first snapshot, then (unless the server does not know the plan) the WebSocket, with SSE as its fallback. */
export function startConnection(): void {
	void initialFetch().then(() => {
		if (!planGone) connectWebSocket();
	});
}
