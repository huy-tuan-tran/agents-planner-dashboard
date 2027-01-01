// "Picked up (in progress)": the main session says `pending.ts pickup <id> --note ...`, the item stays in
// pickup/ but is shown separately, is not counted as waiting, and is not nudged or reminded about again.
import assert from 'node:assert/strict';
import { test } from 'bun:test';
import { workingByItem } from '@agent-planner/core/domain/working.ts';
import type { TraceEvent } from '@agent-planner/core/types/trace.ts';

const ev = (action: string, id: string, extra: Partial<TraceEvent> = {}): TraceEvent => ({ at: '2026-10-13T05:00:00Z', trace: 'tr_x', plan: null, actor: 'agent', session: undefined, action, target: `pending:${id}`, ...extra });
// trace.jsonl is a log any process appends to: a line that is not an item event, or not an event at all, must be skipped.
const junk = [{ action: 'item.picked-up', target: 'plan:x' }, null, {}] as unknown as TraceEvent[];

test('workingByItem: a pickup signal lasts until the item is moved, sent round again or archived', () => {
	const events = [ev('item.pickup', 'a'), ev('item.picked-up', 'a', { detail: 'first note', session: 's1' }), ev('item.picked-up', 'a', { detail: 'newer note', session: 's1' }), ev('item.pickup', 'b'), ev('item.picked-up', 'b'), ev('item.done', 'b'), ev('item.picked-up', 'c'), ev('item.review', 'c'), ev('comment.add', 'a')];
	const working = workingByItem(events);
	assert.deepEqual([...working.keys()], ['a']);
	assert.equal(working.get('a')?.note, 'newer note', 'running it again changes the note');
	assert.ok(!workingByItem([...events, ev('item.pickup', 'a')]).has('a'), 'moved back to review and to pickup again: it needs a fresh signal');
	assert.equal(workingByItem(junk).size, 0, 'junk is ignored');
});
