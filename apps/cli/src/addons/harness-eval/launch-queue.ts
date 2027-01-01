// The launch queue of a run: --jobs attempts at once, and no new launch once an attempt ends on the account's usage limit.
// The attempts left in the queue are returned, so the caller records them as not started and a later run can take them up.

import { usageLimitOf } from './stream.ts';
import type { UsageLimit } from './stream.ts';

export interface QueueResult {
	attempts: number;
	/** The first usage limit an attempt ended on, and the attempt (`<index>`) it ended, or null. */
	limit: (UsageLimit & { index: number }) | null;
	/** The indexes never launched, in queue order: empty when no attempt hit the limit. */
	notStarted: number[];
}

/** Launches attempts 0..count-1, `jobs` at a time, through `launch`, which returns the attempt's failure (or null). Attempts already in flight finish. */
export async function runLaunchQueue(count: number, jobs: number, launch: (index: number) => Promise<string | null>): Promise<QueueResult> {
	let next = 0;
	let limit: QueueResult['limit'] = null;
	const worker = async (): Promise<void> => {
		while (next < count && !limit) {
			const index = next;
			next += 1;
			const hit = usageLimitOf(await launch(index));
			if (hit && !limit) limit = { ...hit, index };
		}
	};
	await Promise.all(Array.from({ length: Math.min(jobs, count) }, () => worker()));
	return { attempts: count, limit, notStarted: Array.from({ length: count - next }, (_, offset) => next + offset) };
}
