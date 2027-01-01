// The trace forest as the Traces tab shows it, built like a file explorer: a trace is a folder (its events are the files inside it,
// follow-up traces are sub-folders). Pure: which traces are roots, which follow-ups sit under each, what a filter keeps, and the labels.

import type { TraceEvent, TraceNode } from '@agent-planner/core/types/trace.ts';
import { SHORT, formatClock } from '../lib/format.ts';
import { plural } from '@agent-planner/core/domain/plural.ts';

export interface TraceTree {
	/** The top-level traces the filter keeps, in the server's order (newest active first). */
	roots: TraceNode[];
	/** The follow-ups of a trace that the filter keeps. */
	followUpsOf(trace: string): TraceNode[];
}

/** `filter` is lowercase, '' for none. A filter keeps the branch around each match: its ancestors and its descendants. */
export function buildTraceTree(traces: readonly TraceNode[], filter: string): TraceTree {
	const byTrace = new Map(traces.map((entry) => [entry.trace, entry]));
	const childrenOf = new Map<string, TraceNode[]>();
	for (const entry of traces) {
		if (entry.depth > 0 && byTrace.has(entry.parent)) {
			const children = childrenOf.get(entry.parent);
			if (children) children.push(entry);
			else childrenOf.set(entry.parent, [entry]);
		}
	}
	const matches = (entry: TraceNode) => entry.trace.toLowerCase().includes(filter) || entry.events.some((event) => [event.session, event.action, event.target, event.detail, event.actor].some((field) => String(field ?? '').toLowerCase().includes(filter)));
	const keep = new Set<string>();
	if (filter) {
		for (const entry of traces) {
			if (!matches(entry)) continue;
			keep.add(entry.trace);
			for (let up = byTrace.get(entry.parent); up && !keep.has(up.trace); up = byTrace.get(up.parent)) keep.add(up.trace);
			const stack = [...(childrenOf.get(entry.trace) ?? [])];
			for (let kid = stack.pop(); kid; kid = stack.pop()) {
				keep.add(kid.trace);
				stack.push(...(childrenOf.get(kid.trace) ?? []));
			}
		}
	}
	const visible = (entry: TraceNode) => !filter || keep.has(entry.trace);
	return {
		roots: traces.filter((entry) => !(entry.depth > 0 && byTrace.has(entry.parent)) && visible(entry)),
		followUpsOf: (trace) => (childrenOf.get(trace) ?? []).filter(visible),
	};
}

// Tree item keys (`data-key`): a folder is `t:<trace>`, an event `e:<trace>:<index>`.
export const folderKey = (trace: string): string => `t:${trace}`;
export const eventKey = (trace: string, index: number): string => `e:${trace}:${index}`;

/** The tree items in the order they show: a folder, then (when open) its events and its follow-ups, depth first. */
export function treeItemKeys(tree: TraceTree, isOpen: (trace: string) => boolean): string[] {
	const keys: string[] = [];
	const walk = (entry: TraceNode) => {
		keys.push(folderKey(entry.trace));
		if (!isOpen(entry.trace)) return;
		entry.events.forEach((_, index) => keys.push(eventKey(entry.trace, index)));
		for (const kid of tree.followUpsOf(entry.trace)) walk(kid);
	};
	for (const root of tree.roots) walk(root);
	return keys;
}

export function actorLabel(event: TraceEvent): string {
	if (event.actor === 'user') return 'you (browser)';
	if (event.actor === 'daemon') return 'dashboard daemon';
	if (event.actor === 'main-session') return `main session ${SHORT(event.session) || '?'}`;
	return `agent ${SHORT(event.session) || '?'}`;
}

/** A folder's line: "3 events · 1 follow-up · <last activity> · <who>". */
export function folderSummary(entry: TraceNode, followUps: number): string {
	const actors = [...new Set(entry.events.map(actorLabel))];
	return `${plural(entry.events.length, 'event')}${followUps ? ` · ${plural(followUps, 'follow-up')}` : ''} · ${formatClock(entry.lastAt)} · ${actors.join(', ')}`;
}

/** The open folders as the browser stored them: a JSON list of strings, anything else reads as none. */
export function safeParseList(raw: string | null): string[] {
	try {
		const list: unknown = JSON.parse(raw ?? '[]');
		return Array.isArray(list) ? list.filter((item): item is string => typeof item === 'string') : [];
	} catch {
		return [];
	}
}

/** The tag of a session summary's `item.add` event (its detail starts `summary: <title>`), or null for any other event: the Traces tab shows it as the item's own tag. */
export const eventKindTag = (event: Pick<TraceEvent, 'action' | 'detail'>): 'summary' | null => (event.action === 'item.add' && (event.detail ?? '').startsWith('summary: ') ? 'summary' : null);
