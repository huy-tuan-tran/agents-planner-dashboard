// The stand-in's server thread (stand-in.ts). It runs in a Worker with its own event loop, so it answers the hooks' health probe while the
// runner's thread is busy in a synchronous step of another attempt (a sandbox build's git and init.ts, a transcript purge).
// Messages from the runner: {type: 'start', id} -> {type: 'started', port}; {type: 'requests'} -> {type: 'requests', requests};
// {type: 'stop'} -> {type: 'stopped', requests}.

import type { StandInRequest } from './check-context.ts';
import { STAND_IN_REFUSAL, isHealthPath } from './stand-in.ts';

declare const self: Worker;

const requests: StandInRequest[] = [];
let server: ReturnType<typeof Bun.serve> | null = null;

self.onmessage = (event: MessageEvent) => {
	const message = event.data as { type?: unknown; id?: unknown } | null;
	if (message?.type === 'start' && typeof message.id === 'string' && !server) {
		const id = message.id;
		server = Bun.serve({
			hostname: '127.0.0.1',
			port: 0,
			fetch(request) {
				const url = new URL(request.url);
				requests.push({ method: request.method, path: `${url.pathname}${url.search}` });
				// The port's own check also says `machine`, so a hook of a repo on the sandbox's list takes it for the machine server and starts nothing.
				if (request.method === 'GET' && isHealthPath(url.pathname)) return Response.json(url.pathname === '/api/health' ? { ok: true, id, machine: true } : { ok: true, id });
				return new Response(STAND_IN_REFUSAL, { status: 403 });
			},
		});
		self.postMessage({ type: 'started', port: server.port ?? 0 });
	} else if (message?.type === 'requests') {
		self.postMessage({ type: 'requests', requests });
	} else if (message?.type === 'stop') {
		server?.stop(true);
		server = null;
		self.postMessage({ type: 'stopped', requests });
	}
};
