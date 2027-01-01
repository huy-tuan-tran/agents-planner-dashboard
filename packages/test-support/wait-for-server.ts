// Wait until a dashboard server answers, instead of every test file repeating the polling loop.
//   origin   'http://127.0.0.1:<port>'
//   path     what to request (default the plan state)
//   ready    optional check on the response, for a server that answers before its data is loaded
import { setTimeout as sleep } from 'node:timers/promises';

export type WaitForServerOptions = {
	path?: string;
	attempts?: number;
	delayMs?: number;
	ready?: (response: Response) => boolean | Promise<boolean>;
};

export async function waitForServer(origin: string, { path = '/api/state', attempts = 60, delayMs = 100, ready = async () => true }: WaitForServerOptions = {}): Promise<void> {
	for (let attempt = 0; attempt < attempts; attempt += 1) {
		try {
			if (await ready(await fetch(`${origin}${path}`))) return;
		} catch {
			// not up yet
		}
		await sleep(delayMs);
	}
	throw new Error('server did not start');
}
