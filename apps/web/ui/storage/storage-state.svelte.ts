// What the Projects & storage card keeps: the last GET /api/storage reply. The server answers from its cache at once and measures in the background,
// so the card asks again every 2 s while a measurement runs (or none has ended) and every 30 s otherwise; Refresh asks for a new one (?refresh=1).
// Nothing here writes: both requests are reads.

import { url } from '../lib/base.ts';
import type { StorageResponse } from '../lib/types.ts';

const MEASURING_EVERY_MS = 2000;
const IDLE_EVERY_MS = 30_000;

class StorageState {
	reply = $state.raw<StorageResponse | null>(null);
	/** True when the last request failed: the card keeps the last reply and says so. */
	failed = $state(false);
}

export const storage = new StorageState();

let timer: ReturnType<typeof setTimeout> | undefined;
let users = 0;

async function read(refresh: boolean): Promise<void> {
	try {
		const res = await fetch(url(`/api/storage${refresh ? '?refresh=1' : ''}`));
		if (!res.ok) throw new Error(String(res.status));
		storage.reply = (await res.json()) as StorageResponse;
		storage.failed = false;
	} catch {
		storage.failed = true;
	}
}

function schedule(): void {
	if (users === 0) return;
	const measuring = storage.reply === null || storage.reply.state === 'measuring';
	timer = setTimeout(() => {
		void read(false).then(schedule);
	}, measuring ? MEASURING_EVERY_MS : IDLE_EVERY_MS);
}

/** The card mounted: reads now and keeps reading; the returned function stops it (the last card to leave stops the timer). */
export function startStorage(): () => void {
	users += 1;
	if (users === 1) void read(false).then(schedule);
	return () => {
		users -= 1;
		if (users === 0 && timer) clearTimeout(timer);
	};
}

/** The Refresh button: asks the server to measure again, then reads quickly until it is done. */
export async function refreshStorage(): Promise<void> {
	await read(true);
	if (timer) clearTimeout(timer);
	schedule();
}
