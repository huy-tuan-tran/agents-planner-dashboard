// Session id + trace id for every dashboard command, so one workflow can be followed end to end. The rules (set by the user) and how a trace
// is read back: specs/core/plans-and-sessions.md, "Session id and trace id". Events are appended to <plan folder>/trace.jsonl by the CLIs and,
// for the user's own actions in the browser, by the server.

import { AsyncLocalStorage } from 'node:async_hooks';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { parseItem } from '../storage/pending-core.ts';
import { objectFields } from '../storage/json-fields.ts';
import type { Caller, PickupTrace, TraceEvent, TraceEventInput, TraceGroup, TraceNode } from '../types/trace.ts';
import { appendLogLine, logFiles } from '../storage/log-roll.ts';

export const TRACE_ID_RE = /^tr_[a-z0-9]{8,24}$/;
export const SESSION_RE = /^[A-Za-z0-9._:-]{1,64}$/;
export const TRACE_FILE = 'trace.jsonl';
export const TRACE_FILE_MAX_BYTES = 2 * 1024 * 1024;
/** The hard ceiling: even the user's consent events stop here (4 times the cap), so no writer can fill the disk. */
export const TRACE_FILE_CEILING_BYTES = 4 * TRACE_FILE_MAX_BYTES;
/** The actions that prove the user's consent and are read by a gate: they are written up to the ceiling, never dropped at the cap. Request-driven events (network.request) are not among them. */
const CONSENT_ACTIONS: ReadonlySet<string> = new Set(['ask.transform.request', 'complete-session.request', 'plan.verify-choice']);
const DETAIL_MAX = 200;

export function newTraceId(now: number = Date.now()): string {
	return `tr_${now.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

/** Strips `--session <id>` and `--trace <id|new>` from args; session falls back to the env. */
export function parseCaller(args: readonly string[], env: NodeJS.ProcessEnv = process.env): Caller {
	const rest: string[] = [];
	let session: string | undefined;
	let trace: string | undefined;
	let from: string | undefined;
	let unrelated = false;
	let root = false;
	for (let i = 0; i < args.length; i += 1) {
		const arg = args[i];
		if (arg === '--session') session = args[++i];
		else if (arg === '--trace') trace = args[++i];
		else if (arg === '--from') from = args[++i];
		else if (arg === '--unrelated') unrelated = true;
		else if (arg === '--root') root = true;
		else if (arg !== undefined) rest.push(arg);
	}
	return { args: rest, session: session ?? (env.CLAUDE_CODE_SESSION_ID || undefined), trace, from, unrelated, root };
}

/** Items waiting in pickup/ that carry a trace: follow-up work must reuse one of these traces. */
export function waitingPickupTraces(rootDir: string): PickupTrace[] {
	const found: PickupTrace[] = [];
	try {
		const dir = path.join(rootDir, 'pickup');
		for (const name of readdirSync(dir).filter((entry) => entry.endsWith('.md')).sort()) {
			const item = parseItem(name.slice(0, -3), readFileSync(path.join(dir, name), 'utf8'));
			if (item?.trace) found.push({ id: item.id, trace: item.trace, title: item.title });
		}
	} catch {
		// no pickup folder
	}
	return found;
}

/**
 * Parent trace for a NEW review: --from <trace> wins; --root means no parent; otherwise it is
 * the trace of the one pickup item being followed up, and ambiguous when several are waiting.
 */
export function resolveParent({ from, root, pickup }: { from?: string | undefined; root?: boolean; pickup: readonly PickupTrace[] }): string {
	if (from !== undefined) {
		if (!TRACE_ID_RE.test(from)) throw new Error('invalid --from: expected a trace id like tr_abc12345');
		return from;
	}
	if (root || pickup.length === 0) return '';
	const traces = [...new Set(pickup.map((item) => item.trace))];
	const [onlyTrace] = traces;
	if (traces.length === 1 && onlyTrace !== undefined) return onlyTrace;
	const lines = pickup.map((item) => `  - ${item.trace}  (${item.id}: ${item.title})`).join('\n');
	throw new Error(`several pickup items are waiting: say which work this review follows up with --from <trace>, or --root if it is not a follow-up:\n${lines}`);
}

/** `--trace new` while pickup items wait means starting a workflow instead of following up. */
export function checkFollowUp({ explicit, unrelated, pickup }: { explicit: string | undefined; unrelated?: boolean; pickup: readonly PickupTrace[] }): void {
	if (explicit !== 'new' || unrelated || pickup.length === 0) return;
	const lines = pickup.map((item) => `  - ${item.trace}  (${item.id}: ${item.title})`).join('\n');
	throw new Error(`pickup item(s) are waiting, and follow-up work reuses the pickup item's trace. Pass --trace <one of these>:\n${lines}\nIf this work is unrelated to them, add --unrelated.`);
}

/** Throws a message that tells the caller exactly how to fix the command. */
export function requireSession(session: string | undefined): string {
	if (!session) throw new Error('missing session id: run this from your Claude session (it sets $CLAUDE_CODE_SESSION_ID) or pass --session <id>');
	if (!SESSION_RE.test(session)) throw new Error('invalid session id: use letters, digits, . _ : - (max 64 characters)');
	return session;
}

/**
 * Decide the trace of a command. `derived` is the trace of the item/comment the command acts on.
 * - explicit `new`  -> fresh trace (refused when the target already belongs to one)
 * - explicit id     -> must equal `derived` when there is one
 * - none            -> inherit `derived`, else an error asking for --trace
 */
export function resolveTrace({ explicit, derived }: { explicit: string | undefined; derived?: string | null }): string {
	if (explicit === 'new') {
		if (derived) throw new Error(`this already belongs to trace ${derived}: drop --trace new (it is inherited) or pass --trace ${derived}`);
		return newTraceId();
	}
	if (explicit !== undefined) {
		if (!TRACE_ID_RE.test(explicit)) throw new Error('invalid trace id: expected tr_<letters/digits> or "new"');
		if (derived && explicit !== derived) throw new Error(`trace mismatch: the target is in trace ${derived} but --trace ${explicit} was given`);
		return explicit;
	}
	if (derived) return derived;
	throw new Error('missing trace id: pass --trace <id> to continue an existing workflow, or --trace new to start one');
}

// Where the request being served came from, when it was not this machine's loopback: the server runs each write of its network view inside
// withTraceSource, so every line that write appends names the device it came from (specs/core/routes-and-security.md, "The network view").
const traceSource = new AsyncLocalStorage<string>();

/** Runs `work` with every trace line it appends marked `[<source>]` in front of its detail (the network view: `network <address>`). */
export const withTraceSource = <T>(source: string, work: () => T): T => traceSource.run(source, work);

export function appendTraceEvent(rootDir: string, event: TraceEventInput): boolean {
	const file = path.join(rootDir, TRACE_FILE);
	try {
		// The cap stops a runaway writer. The user's consent events (CONSENT_ACTIONS, actor user) are written past it, up to the ceiling: the end-month rule keeps an
		// active trace in the live file until the server's next start, and a dropped autopilot click would switch the user's autopilot off.
		if (existsSync(file)) {
			const size = statSync(file).size;
			const consent = event.actor === 'user' && (event.action.startsWith('autopilot.') || CONSENT_ACTIONS.has(event.action));
			if (size > (consent ? TRACE_FILE_CEILING_BYTES : TRACE_FILE_MAX_BYTES)) return false;
		}
		const source = traceSource.getStore();
		const detail = source === undefined ? event.detail : `[${source}]${event.detail ? ` ${event.detail}` : ''}`;
		const record = { at: new Date().toISOString(), ...event, detail: detail ? String(detail).slice(0, DETAIL_MAX) : undefined };
		// An append never rolls: only the server's start does (storage/trace-roll.ts).
		appendLogLine(file, JSON.stringify(record));
		return true;
	} catch {
		return false; // tracing must never break the command it describes
	}
}

export function readTraceEvents(rootDir: string, { limit = 3000 }: { limit?: number } = {}): TraceEvent[] {
	// The newest `limit` events. A trace lives whole in the file of its last month (storage/trace-roll.ts), so the live file is read first (it also holds
	// older events of traces still active), then the month files newest first, only while a file could still hold an event newer than the limit-th newest
	// found: a month file holds nothing after the end of its month (the constant system traces are split per line by month).
	const live = path.join(rootDir, TRACE_FILE);
	const files = logFiles(live);
	const events: TraceEvent[] = [];
	// A line a stopped roll left in two files (the set-aside file and the live one) is one event: a line seen in an earlier file is skipped.
	const seenBefore = new Set<string>();
	const readInto = (part: string): void => {
		const own = new Set<string>();
		let raw = '';
		try {
			raw = readFileSync(part, 'utf8');
		} catch {
			return;
		}
		for (const line of raw.split('\n')) {
			if (!line.trim()) continue;
			if (seenBefore.has(line)) continue;
			own.add(line);
			try {
				const event: unknown = JSON.parse(line);
				// Lines are written only by appendTraceEvent (CLIs and the server): one with a trace id is a whole event.
				if (typeof objectFields(event)?.trace === 'string') events.push(event as TraceEvent);
			} catch {
				// skip a damaged line
			}
		}
		for (const line of own) seenBefore.add(line);
	};
	const timeOf = (event: TraceEvent): number => (Number.isFinite(Date.parse(event.at)) ? Date.parse(event.at) : 0);
	const rolled = files.filter((part) => part !== live).reverse();
	if (files.includes(live)) readInto(live);
	for (const part of rolled) {
		if (events.length >= limit) {
			const monthName = /(\d{4})-(\d{2})(?:\.jsonl)?$/.exec(path.basename(part));
			const monthEnd = monthName ? Date.UTC(Number(monthName[1]), Number(monthName[2]), 1) : Number.POSITIVE_INFINITY;
			const newest = events.map(timeOf).sort((a, b) => b - a)[limit - 1] ?? 0;
			if (monthEnd <= newest) break;
		}
		readInto(part);
	}
	// Chronological: a stable sort by time, so lines with the same time keep the order they were written in.
	return events.map((event, index) => ({ event, index })).sort((a, b) => timeOf(a.event) - timeOf(b.event) || a.index - b.index).map((entry) => entry.event).slice(-limit);
}

/**
 * Turns grouped traces into a forest in display order: each trace's parent is the `from` of its
 * item.add event (the trace of the work that led to it). Roots are newest-active first, children
 * follow their parent oldest first, each with its depth. A parent that is not in the list (cut
 * off by the size limits) or a cycle makes the trace a root.
 */
export function traceForest(groups: readonly TraceGroup[]): TraceNode[] {
	const parentOf = new Map(groups.map((group) => [group.trace, group.events.find((event) => event.from)?.from ?? '']));
	const inCycle = (id: string) => {
		const seen = new Set([id]);
		for (let current = parentOf.get(id); current && parentOf.has(current); current = parentOf.get(current)) {
			if (seen.has(current)) return true;
			seen.add(current);
		}
		return false;
	};
	const children = new Map<string, TraceGroup[]>();
	const roots: (TraceGroup & { parentMissing: boolean })[] = [];
	for (const group of groups) {
		const parent = parentOf.get(group.trace);
		if (parent && parentOf.has(parent) && !inCycle(group.trace)) {
			const siblings = children.get(parent);
			if (siblings) siblings.push(group);
			else children.set(parent, [group]);
		} else {
			roots.push({ ...group, parentMissing: Boolean(parent) });
		}
	}
	const out: TraceNode[] = [];
	const walk = (group: TraceGroup, depth: number) => {
		const kids = (children.get(group.trace) ?? []).sort((a, b) => (a.firstAt < b.firstAt ? -1 : 1));
		out.push({ ...group, parent: parentOf.get(group.trace) ?? '', depth, childCount: kids.length });
		for (const kid of kids) walk(kid, depth + 1);
	};
	for (const root of roots.sort((a, b) => (a.lastAt < b.lastAt ? 1 : -1))) walk(root, 0);
	return out;
}

/** Events grouped by trace, newest trace first; events stay in time order. */
export function groupTraces(events: readonly TraceEvent[], { maxTraces = 60, maxEvents = 100 }: { maxTraces?: number; maxEvents?: number } = {}): TraceGroup[] {
	const byTrace = new Map<string, { trace: string; events: TraceEvent[] }>();
	for (const event of events) {
		const group = byTrace.get(event.trace);
		if (group) group.events.push(event);
		else byTrace.set(event.trace, { trace: event.trace, events: [event] });
	}
	// Every group holds at least the event that created it, so its first and last events exist.
	return [...byTrace.values()]
		.map((entry) => ({ ...entry, events: entry.events.slice(-maxEvents), firstAt: entry.events[0]?.at ?? '', lastAt: entry.events.at(-1)?.at ?? '' }))
		.sort((a, b) => (a.lastAt < b.lastAt ? 1 : -1))
		.slice(0, maxTraces);
}
