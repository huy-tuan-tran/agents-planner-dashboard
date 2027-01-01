// What the summary card's data blocks draw, with no DOM (the components only draw what this returns): the timeline's rows in order with its day breaks and
// the latest ten, the width of each progress and change bar, the label of a status chip. The blocks themselves are parsed and checked by
// `@agent-planner/core/domain/summary-blocks.ts`; text from them is drawn as text only.

import type { ChangeBar, ChipStatus, Progress, TimelineEvent } from '@agent-planner/core/domain/summary-blocks.ts';

export const TIMELINE_SHOWN = 10;

export type TimelineRow = { type: 'day'; day: string } | { type: 'event'; event: TimelineEvent; time: string };

export interface TimelineView {
	rows: TimelineRow[];
	/** How many older events are folded away behind "show N earlier". */
	earlier: number;
}

/** The events (oldest first) as rows, a day row before the first event of each day; the latest TIMELINE_SHOWN only, unless `all`. */
export function timelineView(events: readonly TimelineEvent[], all: boolean): TimelineView {
	const earlier = all ? 0 : Math.max(0, events.length - TIMELINE_SHOWN);
	const rows: TimelineRow[] = [];
	let day = '';
	for (const event of events.slice(earlier)) {
		const eventDay = event.at.slice(0, 10);
		if (eventDay !== day) {
			rows.push({ type: 'day', day: eventDay });
			day = eventDay;
		}
		rows.push({ type: 'event', event, time: event.at.slice(11, 16) });
	}
	return { rows, earlier };
}

export const earlierLabel = (earlier: number): string => `show ${earlier} earlier`;

/** A progress bar's filled share, 0 to 100 (an empty plan is 0). */
export const progressPercent = (entry: Progress): number => (entry.total <= 0 ? 0 : Math.round((Math.min(entry.done, entry.total) / entry.total) * 100));

/** The share of the widest change that a bar's added and removed parts take, in percent of the track; the two together never pass 100. */
export function changeWidths(entry: ChangeBar, entries: readonly ChangeBar[]): { added: number; removed: number } {
	const widest = Math.max(1, ...entries.map((other) => other.added + other.removed));
	return { added: Math.round((entry.added / widest) * 100), removed: Math.round((entry.removed / widest) * 100) };
}

export const CHIP_LABELS: Readonly<Record<ChipStatus, string>> = {
	done: 'done',
	running: 'running',
	pending: 'pending',
	'waiting-user': 'waiting for you',
	blocked: 'blocked',
	'needs-rerun': 'needs rerun',
	draft: 'draft',
	other: 'other',
};

/** The CSS class of a status chip: the dashboard's own status colours. */
export const chipClass = (status: ChipStatus): string => `chip-${status === 'waiting-user' || status === 'needs-rerun' ? 'waiting' : status === 'draft' || status === 'other' ? 'pending' : status}`;
