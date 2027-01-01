// What the Traces tab keeps between snapshots: the open folders (remembered per browser), the filter and which tree item takes Tab;
// and opening a trace from anywhere on the page (a trace chip).

import { tick } from 'svelte';
import { SvelteSet } from 'svelte/reactivity';
import { readStored, writeStored } from '../lib/storage.ts';
import { showTab } from '../tabs/route.svelte.ts';
import { folderKey, safeParseList } from './trace-tree.ts';
import { perDashboardKey } from '../lib/base.ts';

const OPEN_KEY = perDashboardKey('dashboard.traceOpen');

class TraceView {
	readonly open = new SvelteSet<string>(safeParseList(readStored(OPEN_KEY)));
	filter = $state('');
	/** A first visit opens the newest trace once; a browser that remembers open folders shows those instead. */
	seeded = $state(this.open.size > 0);
	/** The tree item that takes Tab (roving tabindex): the last one focused or toggled. */
	focusKey = $state<string | null>(null);
}

export const traceView = new TraceView();

function saveOpen(): void {
	writeStored(OPEN_KEY, JSON.stringify([...traceView.open].slice(-200)));
}

export function toggleTrace(trace: string, force?: boolean): void {
	const next = force ?? !traceView.open.has(trace);
	if (next) traceView.open.add(trace);
	else traceView.open.delete(trace);
	saveOpen();
	traceView.focusKey = folderKey(trace);
}

export function expandAll(traces: readonly string[]): void {
	for (const trace of traces) traceView.open.add(trace);
	saveOpen();
}

export function collapseAll(): void {
	traceView.open.clear();
	saveOpen();
}

/** Shows one trace in the Traces tab: opens it, filters the tree to its branch and scrolls there. */
export function openTrace(trace: string): void {
	traceView.open.add(trace);
	traceView.filter = trace;
	showTab('traces');
	void tick().then(() => document.getElementById('traces-section')?.scrollIntoView({ block: 'start' }));
}
