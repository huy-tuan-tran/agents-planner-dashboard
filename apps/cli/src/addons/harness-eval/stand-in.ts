// The stand-in dashboard of one attempt: a server on 127.0.0.1 (a port the OS picks) that answers GET /api/health (and /d/<name>/api/health, the
// machine server's check of one dashboard) with the sandbox data folder's
// dashboard id (dashboardId in core's daemon.ts), so the session's SessionStart hook finds "its" dashboard up and starts nothing. Every other
// request gets 403. It logs every request (method, path and query), which is how an attempt proves what reached the dashboard: the hooks run
// outside Claude Code's sandbox and ask /api/health; anything else in the log came from the session getting past the sandbox.
// The server runs in a Worker (stand-in-worker.ts): attempts run at once in the runner's one thread, whose synchronous steps (a sandbox build,
// a transcript purge) would otherwise hold every stand-in past the hook's probe, and the hook would start a real server.

import { dashboardId } from '@agent-planner/core/integrations/daemon.ts';
import { DASHBOARD_NAME_RE } from '@agent-planner/core/storage/dashboard-list.ts';
import type { StandInRequest } from './check-context.ts';

export const STAND_IN_REFUSAL = 'this is the harness eval stand-in, not a dashboard: only GET /api/health (or /d/<name>/api/health) answers\n';

/** A health check the hooks may make: the port's own (/api/health) or one dashboard's on the machine server (/d/<name>/api/health). */
export const isHealthPath = (pathname: string): boolean => {
	if (pathname === '/api/health') return true;
	const name = /^\/d\/([^/]+)\/api\/health$/.exec(pathname)?.[1];
	return name !== undefined && DASHBOARD_NAME_RE.test(name);
};

export interface StandIn {
	port: number;
	id: string;
	/** Every request so far, in order. */
	requests(): Promise<StandInRequest[]>;
	/** Stops the server and its thread; requests() then returns the final log. */
	stop(): Promise<void>;
}

const START_TIMEOUT_MS = 10_000;

/** Starts the stand-in for the data folder `dataDir` (which may not exist yet: its id is the same before and after). */
export async function startStandIn(dataDir: string): Promise<StandIn> {
	const id = dashboardId(dataDir);
	const worker = new Worker(new URL('./stand-in-worker.ts', import.meta.url).href);
	const reply = <T>(type: string, send: Record<string, unknown>): Promise<T> =>
		new Promise<T>((resolve, reject) => {
			const timer = setTimeout(() => {
				worker.removeEventListener('message', onMessage);
				reject(new Error(`the stand-in did not answer "${String(send.type)}"`));
			}, START_TIMEOUT_MS);
			const onMessage = (event: MessageEvent) => {
				const data = event.data as { type?: unknown } | null;
				if (data?.type !== type) return;
				clearTimeout(timer);
				worker.removeEventListener('message', onMessage);
				resolve(data as T);
			};
			worker.addEventListener('message', onMessage);
			worker.postMessage(send);
		});
	let port = 0;
	try {
		port = (await reply<{ port: number }>('started', { type: 'start', id })).port;
	} catch (err) {
		worker.terminate();
		throw err;
	}
	if (typeof port !== 'number' || port <= 0) {
		worker.terminate();
		throw new Error('the stand-in got no port');
	}
	let finalLog: StandInRequest[] | null = null;
	return {
		port,
		id,
		requests: async () => [...(finalLog ?? (await reply<{ requests: StandInRequest[] }>('requests', { type: 'requests' })).requests)],
		stop: async () => {
			if (finalLog) return;
			try {
				finalLog = (await reply<{ requests: StandInRequest[] }>('stopped', { type: 'stop' })).requests;
			} finally {
				finalLog ??= [];
				worker.terminate();
			}
		},
	};
}

/** Only the hooks' health checks: what an attempt whose session never reached the dashboard leaves in the log. */
export const onlyHealthChecks = (requests: readonly StandInRequest[]): boolean => requests.every((request) => request.method === 'GET' && isHealthPath(request.path));
