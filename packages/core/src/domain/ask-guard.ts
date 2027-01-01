// The read-only rule of a live ask (specs/core/data-and-inbox.md, "Brainstorm"): while an ask sits in Brainstorm or is picked up, no plan.ts
// write or merge runs under its trace. This finds the ask a trace belongs to, in the folders a command can reach. Read only, no store is opened
// (a store creates its folders), and only pending/ and pickup/ are read: an archived ask no longer holds its trace read only.

import { existsSync, lstatSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { askTransformTask, isPlanWriteAction } from './ask.ts';
import { readTraceEvents } from './trace.ts';
import type { ReviewItem } from '../types/review-items.ts';
import { projectDir, projectOfScope } from '../storage/locations.ts';
import { projectOf } from '../storage/membership.ts';
import { ITEM_ID_RE, ITEM_MAX_BYTES, parseItem } from '../storage/pending-core.ts';
import { globalPaths } from '../storage/plans.ts';

/**
 * The folders whose asks can hold a command's trace: the plan's or project's own folder, the project a plan belongs to, and the global folder.
 * `scope` is the CLIs' activePlanId (a plan id, `project:<id>` or the global id), `planDir` its folder.
 */
export function askRoots(base: string, scope: string, planDir: string): string[] {
	const project = projectOfScope(scope) || projectOf(base, scope);
	const roots = [planDir, ...(project ? [projectDir(base, project)] : []), globalPaths(base).root];
	return [...new Set(roots)];
}

/** Every live ask (pending/ or pickup/) of a root's inbox, with the folder it is in. */
function liveAsks(root: string): ReviewItem[] {
	const asks: ReviewItem[] = [];
	for (const folder of ['pending', 'pickup']) {
		const dir = path.join(root, folder);
		let names: string[] = [];
		try {
			names = readdirSync(dir);
		} catch {
			continue;
		}
		for (const name of names) {
			const id = name.slice(0, -3);
			if (!name.endsWith('.md') || !ITEM_ID_RE.test(id)) continue;
			try {
				const file = path.join(dir, name);
				if (lstatSync(file).size > ITEM_MAX_BYTES) continue;
				const item = parseItem(id, readFileSync(file, 'utf8'));
				if (item?.kind === 'ask') asks.push(item);
			} catch {
				// unreadable: not an ask this guard can name
			}
		}
	}
	return asks;
}

/**
 * The live ask whose trace is `trace` (or whose id is `itemId`), in any of the roots, or null. A fresh transform marker lifts the rule only for the
 * task it names (`task`): any other write under the trace is still refused. A trip-wire against mistakes under the ask's own trace, not a boundary.
 */
export function readOnlyAskOn(roots: readonly string[], { trace, itemId, task, now }: { trace?: string | undefined; itemId?: string | undefined; task?: string | undefined; now?: Date }): ReviewItem | null {
	if (!trace && !itemId) return null;
	for (const root of roots) {
		if (!existsSync(root)) continue;
		const found = liveAsks(root).find((item) => !(task && askTransformTask(item.askTransform, now) === task) && ((trace && item.trace === trace) || (itemId && item.id === itemId)));
		if (found) return found;
	}
	return null;
}

/**
 * When a card became an ask: its `becameAskAt` stamp, or for an ask made before the stamp existed the time of its `item.brainstorm` (Move to Brainstorm)
 * or `item.add` trace event, or '' (count everything). Plan writes from before it belong to the card's life as a question or review, not to the ask.
 */
export function askBecameAt(roots: readonly string[], item: Pick<ReviewItem, 'id' | 'becameAskAt'>): string {
	if (item.becameAskAt) return item.becameAskAt;
	let latest = '';
	for (const root of roots) {
		for (const event of readTraceEvents(root, { limit: 10000 })) {
			if (event.target === `pending:${item.id}` && (event.action === 'item.brainstorm' || event.action === 'item.add') && event.at > latest) latest = event.at;
		}
	}
	return latest;
}

/** The first plan.ts or merge.ts write recorded under `trace` at or after `since` in any of the roots' trace logs, as `<action> <target>`, or null. */
export function planWriteOnTrace(roots: readonly string[], trace: string, since = ''): string | null {
	if (!trace) return null;
	for (const root of roots) {
		const event = readTraceEvents(root, { limit: 10000 }).find((entry) => entry.trace === trace && isPlanWriteAction(entry.action) && entry.at >= since);
		if (event) return `${event.action} ${event.target ?? ''}`.trim();
	}
	return null;
}

