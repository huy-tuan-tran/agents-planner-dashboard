// What the Plan document tab keeps between snapshots: which view is shown and whether the box is full height (both remembered by the
// browser), and the actions the toolbar and the source line numbers call. The values themselves are `S.planView`, `S.planExpanded` and
// `S.sourceAnchor` (ui/lib/state.svelte.ts), so a component reads them and updates when an action changes them.

import { S } from '../lib/state.svelte.ts';
import type { PlanView } from '../lib/state.svelte.ts';
import { readStored, writeStored } from '../lib/storage.ts';
import { openComposer } from '../comments/comment-state.svelte.ts';
import { PLAN_EXPAND_KEY, PLAN_VIEW_KEY, sourceClick } from './plan-doc-view.ts';
import { perDashboardKey } from '../lib/base.ts';

// What the browser remembered, read before anything renders.
S.planView = readStored(PLAN_VIEW_KEY) === 'source' ? 'source' : 'rendered';
S.planExpanded = readStored(perDashboardKey(PLAN_EXPAND_KEY)) === 'yes';

/** Switches between the rendered plan and its source lines; an open composer (and a half-made line range) belongs to the old view, so it closes. */
export function setPlanView(view: PlanView): void {
	S.planView = view;
	writeStored(PLAN_VIEW_KEY, view);
	S.sourceAnchor = null;
	if (S.composerKey !== null) S.composerKey = null;
}

export function togglePlanExpanded(): void {
	S.planExpanded = !S.planExpanded;
	writeStored(perDashboardKey(PLAN_EXPAND_KEY), S.planExpanded ? 'yes' : 'no');
}

/** A click on a source line number: comment on that line, or (shift) on the range from the last line clicked. */
export function clickSourceLine(line: number, shift: boolean): void {
	const { key, anchor } = sourceClick(S.sourceAnchor, line, shift);
	S.sourceAnchor = anchor;
	openComposer(key);
}
