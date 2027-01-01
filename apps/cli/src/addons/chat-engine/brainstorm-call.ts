// How brainstorm.ts reaches the dashboard server: POST /api/ask/main on loopback, with the same-origin and x-dashboard headers every guarded POST needs. The route
// itself decides who may use it (the project's registered main session); this only finds the server and carries the request.

import http from 'node:http';
import { serverTarget } from '../../server-target.ts';
import type { ServerTarget } from '../../server-target.ts';

export { serverTarget };
export type { ServerTarget };

export interface MainReply {
	status: number;
	body: Record<string, unknown>;
}

/** POST /api/ask/main with `body`; throws a readable error when the server does not answer. `timeoutMs` bounds the whole request. */
export function postMain(target: ServerTarget, body: Record<string, unknown>, timeoutMs: number): Promise<MainReply> {
	const payload = JSON.stringify(body);
	const host = `127.0.0.1:${target.port}`;
	return new Promise((resolve, reject) => {
		const req = http.request(
			{ host: '127.0.0.1', port: target.port, path: `${target.prefix}/api/ask/main`, method: 'POST', timeout: timeoutMs, headers: { host, origin: `http://${host}`, 'x-dashboard': target.header, 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) } },
			(res) => {
				const chunks: Buffer[] = [];
				res.on('data', (chunk: Buffer) => chunks.push(chunk));
				res.on('end', () => {
					const text = Buffer.concat(chunks).toString('utf8');
					try {
						const parsed: unknown = JSON.parse(text);
						resolve({ status: res.statusCode ?? 0, body: parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {} });
					} catch {
						resolve({ status: res.statusCode ?? 0, body: { error: text.slice(0, 200) || 'the server sent no JSON' } });
					}
				});
			},
		);
		req.on('timeout', () => req.destroy(new Error('the dashboard server took too long to answer')));
		req.on('error', (err: NodeJS.ErrnoException) => reject(new Error(err.code === 'ECONNREFUSED' ? `the dashboard server is not running at ${host} (daemon.ts up starts it)` : err.message)));
		req.end(payload);
	});
}

/**
 * The line for a 404 from POST /api/ask/main. The server names which switch is off and that the user turns it on ("the chat engine is off: headless is off (the
 * user turns it on: daemon.ts set headless on)"), so that text is printed as it is. Only an older server, or the router's plain "Not found" for an off add-on,
 * sends no reason, and then the line guesses: never the session's to change, always the user's.
 */
export function notFoundMessage(serverError: string | null): string {
	if (serverError && serverError !== 'Not found') return serverError;
	return 'the dashboard answered 404 with no reason: the chat-engine add-on is off (the user turns it on: addons.ts on chat-engine) or the server is older than brainstorm.ts (restart it)';
}
