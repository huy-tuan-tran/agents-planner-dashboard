// The review items in <data folder>/global/pickup/ that a plan's main session has to look at: the comment batches on global docs the user moved to
// pickup. One item serves every plan that can see its doc, so any one main session may handle it: the first to say so
// (`pending.ts --global pickup <id> --note ...`) holds it, the others are reminded only if it goes quiet (stuck) or is complete and still waits.
// Used by the reminder and the Stop hook (hooks/); the dashboard server has its own view (apps/server/src/shared-view.ts).

import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { groupOf } from '@agent-planner/core/domain/comment-groups.ts';
import { readDocs } from '@agent-planner/core/storage/doc-store.ts';
import { globalPaths } from '@agent-planner/core/storage/plans.ts';
import { parseItem } from '@agent-planner/core/storage/pending-core.ts';
import { readTraceEvents } from '@agent-planner/core/domain/trace.ts';
import { isStuck, workingByItem } from '@agent-planner/core/domain/working.ts';
import type { ReviewItem } from '@agent-planner/core/types/review-items.ts';
import type { WorkingEntry } from '@agent-planner/core/types/trace.ts';

/** A global item in pickup that concerns a plan: the item, its pick-up marker, whether this session made it, and whether to act on it. */
export interface GlobalPickup {
	item: ReviewItem;
	working: WorkingEntry | null;
	mine: boolean;
	needsAction: boolean;
}

/**
 * -> [{ item, working, mine, needsAction }] for the items in global pickup that concern one of `planIds` (a root plan and its sub plans).
 *   working      the pick-up marker ({ at, note, session, trace, lastActivityAt }) or null
 *   mine         true when `sessionId` made it
 *   needsAction  false while another session holds it and it is not stuck
 */
export function globalPickupFor(base: string, planIds: readonly string[], sessionId = ''): GlobalPickup[] {
	const paths = globalPaths(base);
	let names: string[] = [];
	try {
		names = readdirSync(path.join(paths.root, 'pickup')).filter((name) => name.endsWith('.md')).sort();
	} catch {
		return [];
	}
	if (names.length === 0) return [];
	// An item belongs to the doc its group names; an item whose doc is gone concerns every plan (so it is not forgotten).
	const concerns = new Map(readDocs(paths.docsDir, { global: true }).map((doc) => [groupOf(`global:${doc.name}`)?.key, doc.related.length === 0 || doc.related.some((id) => planIds.includes(id))]));
	const working = workingByItem(readTraceEvents(paths.root, { limit: 10000 }));
	const found: GlobalPickup[] = [];
	for (const name of names) {
		const item = parseItem(name.slice(0, -3), readFileSync(path.join(paths.root, 'pickup', name), 'utf8'));
		if (!item || (concerns.has(item.group) && !concerns.get(item.group))) continue;
		const marker = working.get(item.id) ?? null;
		const mine = Boolean(marker && sessionId && marker.session === sessionId);
		const heldByOther = Boolean(marker) && !mine && !isStuck(marker);
		const needsAction = item.outcome === 'user-complete' ? !heldByOther : !marker || isStuck(marker);
		found.push({ item, working: marker, mine, needsAction });
	}
	return found;
}
