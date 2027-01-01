// Which listener a request came in on, and the one rule that decides whether the network listener may serve anything at all. The network
// view's own code is the `network-view` add-on (addons/network-view/); this file stays in the core so that the add-on being off can never
// skip a guard: networkViewAllowed (a stored flag, refreshed by the listener's poll) is asked by the HTTP server, the router and the WebSocket upgrade, and an add-on that is
// off means every non-loopback request is refused, as when the user's own `daemon.ts network` switch is off (specs/addons/network-view.md).

import type { IncomingMessage, ServerResponse } from 'node:http';
import { isAddonOnIn } from '@agent-planner/core/domain/addon-switch.ts';
import { isAddonOn } from '@agent-planner/core/domain/addons.ts';
import type { NetworkViewMode } from '@agent-planner/core/integrations/network-view.ts';
import type { DashboardRegistry } from './registry.ts';

/** What admit decided: go on to the router, or the gate has answered (or, for an upgrade, the caller refuses with the status). */
export type Refusal = { ok: false; status: number; message: string };
export type Admission = { ok: true } | Refusal;

/** The gate of one network listener (its own address and token); its failure counts live here, on the listener, never in a module. */
export interface NetworkGate {
	/** The listener's own origin, `http://<ip>:<port>`. */
	origin: string;
	/** Checks a request; on a refusal or the first visit's redirect it has already answered. -> whether to route it. */
	admit(req: IncomingMessage, res: ServerResponse): boolean;
	/** The same checks for a WebSocket upgrade (the cookie only, no redirect). */
	admitUpgrade(req: IncomingMessage): Admission;
}

/** The network view's state as the loopback listener reports it (daemon.ts status): whether it serves, its address (never the token), its mode, and why it does not serve. */
export interface NetworkStatus {
	on: boolean;
	url: string | null;
	mode: NetworkViewMode | null;
	problem: string | null;
}

export const NETWORK_OFF: NetworkStatus = { on: false, url: null, mode: null, problem: null };

/** Which listener a request came in on: the loopback one (with the network view's state, for its page), or the network view's. */
export type Listener = { kind: 'loopback'; networkStatus: () => NetworkStatus } | { kind: 'network'; gate: NetworkGate; mode: NetworkViewMode };

export const LOOPBACK_ONLY: Listener = { kind: 'loopback', networkStatus: () => NETWORK_OFF };

/**
 * The routes served only on loopback: the project's Brainstorm session (routes/ask.ts, `/api/ask/main` included: the project's main session's own way in, never reachable from a device on the LAN), the hard delete of an ask, Turn into a task and Complete session (each types a notice into the main session), and the start of a handoff (it types into a session and ends its conversation; the Complete that runs a failed one again is refused in routes/handoff.ts). Each is also in NETWORK_ROUTES as what it is, and the network
 * listener refuses it in both modes (the default the user's choice of 2026-12-03 left: the Brainstorm session is not offered over the network). In
 * force whether the network-view add-on is on or off.
 */
export const NETWORK_LOCAL_ONLY: readonly string[] = ['/api/ask', '/api/ask/start', '/api/ask/answer', '/api/ask/chat', '/api/ask/save', '/api/ask/control', '/api/ask/main', '/api/brainstorm/delete', '/api/brainstorm/ready', '/api/brainstorm/transform', '/api/data/prune', '/api/handoff/start', '/api/pending/complete-session', '/api/pending/click-proof'];

let verdict = false;

/**
 * The stored verdict: whether the network listener may serve at all. Requests read only this flag (no file is read per request, so
 * unauthenticated LAN traffic cannot stall the server). It starts false and any read error sets it false (fail closed); only
 * refreshNetworkViewVerdict sets it, which the listener's poll (createNetworkView.reload, every 2 s) calls.
 */
export const networkViewAllowed = (): boolean => verdict;

/**
 * Recomputes the verdict: the network-view add-on is on for the process and for every dashboard the machine serves (it is one listener for all
 * of them, so one dashboard that turned it off closes it), read from each dashboard's addons.json. -> the new verdict.
 */
export function refreshNetworkViewVerdict(registry: Pick<DashboardRegistry, 'list'>): boolean {
	try {
		verdict = isAddonOn('network-view') && registry.list().every((ctx) => isAddonOnIn(ctx.dataDir, 'network-view'));
	} catch {
		verdict = false;
	}
	return verdict;
}
