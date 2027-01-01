// The Traces tab's tree in the page (apps/web/ui/traces/trace-tree.ts): roots and follow-ups, what a filter keeps, the order the items show
// in (the keyboard moves through it), and the labels.
import assert from 'node:assert/strict';
import { test } from 'bun:test';
import { formatClock } from '../../ui/lib/format.ts';
import { actorLabel, buildTraceTree, eventKey, eventKindTag, folderKey, folderSummary, safeParseList, treeItemKeys } from '../../ui/traces/trace-tree.ts';
import type { TraceActor, TraceEvent, TraceNode } from '@agent-planner/core/types/trace.ts';

const AGENT_SESSION = '0123abcd-1111-4222-8333-444455556666';

const event = (trace: string, action: string, actor: TraceActor = 'agent', fields: Partial<TraceEvent> = {}): TraceEvent => ({ trace, at: '2026-01-01T10:00:00.000Z', plan: 'tera', actor, session: actor === 'agent' ? AGENT_SESSION : null, action, target: 'pending:20260101-review-x', ...fields });

const node = (trace: string, events: TraceEvent[], { parent = '', depth = 0 }: { parent?: string; depth?: number } = {}): TraceNode => ({ trace, events, firstAt: '2026-01-01T10:00:00.000Z', lastAt: '2026-01-01T11:00:00.000Z', parent, depth, childCount: 0 });

// tr_root has one follow-up (tr_child), which has its own (tr_grand); tr_other is an unrelated root; tr_orphan names a parent that is not listed.
const traces: TraceNode[] = [
	node('tr_root', [event('tr_root', 'item.add'), event('tr_root', 'item.pickup', 'user')]),
	node('tr_child', [event('tr_child', 'item.add', 'agent', { detail: 'follow-up review' })], { parent: 'tr_root', depth: 1 }),
	node('tr_grand', [event('tr_grand', 'plan.set', 'daemon')], { parent: 'tr_child', depth: 2 }),
	node('tr_other', [event('tr_other', 'comment.add', 'user', { target: 'state:tasks:3-1' })]),
	node('tr_orphan', [event('tr_orphan', 'item.add')], { parent: 'tr_gone', depth: 1 }),
];

const ids = (list: TraceNode[]) => list.map((entry) => entry.trace);

test('without a filter: every trace whose parent is listed sits under it, the rest are roots in the server\'s order', () => {
	const tree = buildTraceTree(traces, '');
	assert.deepEqual(ids(tree.roots), ['tr_root', 'tr_other', 'tr_orphan'], 'a trace whose parent was cut off is a root');
	assert.deepEqual(ids(tree.followUpsOf('tr_root')), ['tr_child']);
	assert.deepEqual(ids(tree.followUpsOf('tr_child')), ['tr_grand']);
	assert.deepEqual(tree.followUpsOf('tr_other'), []);
});

test('a filter keeps the branch around a match: its ancestors and its descendants, and drops the rest', () => {
	const byChild = buildTraceTree(traces, 'follow-up review');
	assert.deepEqual(ids(byChild.roots), ['tr_root'], 'the match is reached from its root');
	assert.deepEqual(ids(byChild.followUpsOf('tr_root')), ['tr_child']);
	assert.deepEqual(ids(byChild.followUpsOf('tr_child')), ['tr_grand'], 'and its follow-ups stay under it');
	assert.deepEqual(ids(buildTraceTree(traces, 'state:tasks:3-1').roots), ['tr_other'], 'an event target matches');
	assert.deepEqual(ids(buildTraceTree(traces, '0123abcd').roots), ['tr_root', 'tr_orphan'], 'a session id matches (tr_root through its child and grandchild too)');
	assert.deepEqual(ids(buildTraceTree(traces, 'tr_orphan').roots), ['tr_orphan'], 'a trace id matches');
	assert.deepEqual(buildTraceTree(traces, 'no such thing').roots, []);
});

test('tree items show depth first: a folder, then (when open) its events, then its follow-ups', () => {
	const tree = buildTraceTree(traces, '');
	const open = new Set(['tr_root', 'tr_child']);
	assert.deepEqual(treeItemKeys(tree, (trace) => open.has(trace)), [
		folderKey('tr_root'),
		eventKey('tr_root', 0),
		eventKey('tr_root', 1),
		folderKey('tr_child'),
		eventKey('tr_child', 0),
		folderKey('tr_grand'),
		folderKey('tr_other'),
		folderKey('tr_orphan'),
	]);
	assert.deepEqual(treeItemKeys(tree, () => false), ['t:tr_root', 't:tr_other', 't:tr_orphan'], 'closed folders hide what is inside them');
});

test('labels: who acted, and a folder\'s summary line', () => {
	assert.equal(actorLabel(event('tr_x', 'a', 'user')), 'you (browser)');
	assert.equal(actorLabel(event('tr_x', 'a', 'daemon')), 'dashboard daemon');
	assert.equal(actorLabel(event('tr_x', 'a')), 'agent 0123abcd');
	assert.equal(actorLabel(event('tr_x', 'a', 'agent', { session: null })), 'agent ?');
	const [root, child] = traces;
	assert.ok(root && child);
	assert.equal(folderSummary(root, 1), `2 events · 1 follow-up · ${formatClock(root.lastAt)} · agent 0123abcd, you (browser)`);
	assert.equal(folderSummary(child, 0), `1 event · ${formatClock(child.lastAt)} · agent 0123abcd`);
});

test('the remembered open folders: a JSON list of strings, anything else reads as none', () => {
	assert.deepEqual(safeParseList('["tr_a", 3, "tr_b"]'), ['tr_a', 'tr_b']);
	assert.deepEqual(safeParseList('{"tr_a": true}'), []);
	assert.deepEqual(safeParseList('not json'), []);
	assert.deepEqual(safeParseList(null), []);
});

test("a session summary's item.add event carries the Summary tag, and no other event does", () => {
	assert.equal(eventKindTag(event('tr_a', 'item.add', 'daemon', { detail: 'summary: Session summary: alpha (paused)' })), 'summary');
	assert.equal(eventKindTag(event('tr_a', 'item.add', 'agent', { detail: 'review: Session summary: alpha' })), null);
	assert.equal(eventKindTag(event('tr_a', 'item.pickup', 'user', { detail: 'summary: x' })), null);
	assert.equal(eventKindTag(event('tr_a', 'item.add')), null);
});
