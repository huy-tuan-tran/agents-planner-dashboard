// Session id + trace id (packages/core/src/domain/trace.ts): ids, the caller's flags, the trace rules, events, and the trace tree.
// One workflow followed through the CLIs, the server and the hooks runs in e2e/core/trace.test.ts.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { appendTraceEvent, groupTraces, newTraceId, parseCaller, readTraceEvents, requireSession, resolveParent, resolveTrace, traceForest, TRACE_ID_RE } from '@agent-planner/core/domain/trace.ts';
import type { TraceEvent } from '@agent-planner/core/types/trace.ts';

// appendTraceEvent stamps the time unless the event brings its own (the record spreads the event over `at`): these do, so their order is fixed.
const timed = (event: TraceEvent): TraceEvent => event;

const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-trace-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe('trace helpers', () => {
	test('trace ids are well formed and unique enough', () => {
		const a = newTraceId();
		assert.match(a, TRACE_ID_RE);
		assert.notEqual(a, newTraceId());
	});

	test('parseCaller strips --session/--trace and falls back to the env session', () => {
		const parsed = parseCaller(['one', '--trace', 'new', 'two', '--session', 's-1'], { CLAUDE_CODE_SESSION_ID: 'from-env' });
		assert.deepEqual([parsed.args, parsed.session, parsed.trace], [['one', 'two'], 's-1', 'new']);
		assert.equal(parseCaller([], { CLAUDE_CODE_SESSION_ID: 'from-env' }).session, 'from-env');
		assert.equal(parseCaller([], {}).session, undefined);
	});

	test('requireSession explains the fix; resolveTrace enforces inherit / new / match', () => {
		assert.throws(() => requireSession(undefined), /missing session id.*CLAUDE_CODE_SESSION_ID.*--session/);
		assert.throws(() => requireSession('bad id!'), /invalid session id/);
		assert.equal(requireSession('abc-123'), 'abc-123');
		assert.throws(() => resolveTrace({ explicit: undefined }), /missing trace id.*--trace new/);
		assert.match(resolveTrace({ explicit: 'new' }), TRACE_ID_RE);
		assert.equal(resolveTrace({ explicit: undefined, derived: 'tr_aaaaaaaa11' }), 'tr_aaaaaaaa11');
		assert.equal(resolveTrace({ explicit: 'tr_aaaaaaaa11', derived: 'tr_aaaaaaaa11' }), 'tr_aaaaaaaa11');
		assert.throws(() => resolveTrace({ explicit: 'tr_bbbbbbbb22', derived: 'tr_aaaaaaaa11' }), /mismatch/);
		assert.throws(() => resolveTrace({ explicit: 'new', derived: 'tr_aaaaaaaa11' }), /already belongs/);
		assert.throws(() => resolveTrace({ explicit: 'nope' }), /invalid trace id/);
	});

	test('events append, read back, and group by trace newest first', () => {
		const dir = mkdtempSync(path.join(tmp, 'ev-'));
		assert.deepEqual(readTraceEvents(dir), []);
		appendTraceEvent(dir, timed({ at: '2026-01-01T00:00:01.000Z', trace: 'tr_aaaaaaaa11', plan: null, actor: 'agent', session: 's1', action: 'item.add', target: 'pending:x' }));
		appendTraceEvent(dir, timed({ at: '2026-01-01T00:00:02.000Z', trace: 'tr_bbbbbbbb22', plan: null, actor: 'user', session: null, action: 'comment.add', target: 'plan:file', detail: 'd'.repeat(500) }));
		appendTraceEvent(dir, timed({ at: '2026-01-01T00:00:03.000Z', trace: 'tr_aaaaaaaa11', plan: null, actor: 'user', session: null, action: 'item.pickup', target: 'pending:x' }));
		writeFileSync(path.join(dir, 'trace.jsonl'), `${readFileSync(path.join(dir, 'trace.jsonl'), 'utf8')}not json\n`);
		const events = readTraceEvents(dir);
		assert.equal(events.length, 3);
		assert.equal(events[1]?.detail?.length, 200, 'detail is capped');
		const groups = groupTraces(events);
		assert.deepEqual(groups.map((group) => group.trace), ['tr_aaaaaaaa11', 'tr_bbbbbbbb22'], 'most recently active trace first');
		assert.deepEqual(groups[0]?.events.map((event) => event.action), ['item.add', 'item.pickup']);
	});
});

describe('trace tree', () => {
	const ev = (trace: string, at: number, extra: Partial<TraceEvent> = {}): TraceEvent => ({ trace, at: `2026-01-01T00:00:${String(at).padStart(2, '0')}.000Z`, plan: null, actor: 'agent', session: 's', action: 'item.add', target: 'x', ...extra });

	test('follow-up traces nest under the trace they follow up; roots are newest first; children oldest first', () => {
		const groups = groupTraces([
			ev('tr_root00001', 1),
			ev('tr_child0002', 2, { from: 'tr_root00001' }),
			ev('tr_child0003', 3, { from: 'tr_root00001' }),
			ev('tr_grand0004', 4, { from: 'tr_child0002' }),
			ev('tr_other0005', 9),
		]);
		const forest = traceForest(groups);
		assert.deepEqual(forest.map((node) => [node.trace, node.depth]), [['tr_other0005', 0], ['tr_root00001', 0], ['tr_child0002', 1], ['tr_grand0004', 2], ['tr_child0003', 1]]);
		assert.equal(forest.find((node) => node.trace === 'tr_root00001')?.childCount, 2);
		assert.equal(forest.find((node) => node.trace === 'tr_grand0004')?.parent, 'tr_child0002');
	});

	test('an unknown parent or a cycle never loses a trace: it becomes a root', () => {
		const orphan = traceForest(groupTraces([ev('tr_lonely001', 1, { from: 'tr_gone000009' })]));
		assert.deepEqual([orphan[0]?.depth, orphan[0]?.parentMissing], [0, true]);
		const cycle = traceForest(groupTraces([ev('tr_cycle0001', 1, { from: 'tr_cycle0002' }), ev('tr_cycle0002', 2, { from: 'tr_cycle0001' })]));
		assert.equal(cycle.length, 2);
		assert.ok(cycle.every((node) => node.depth === 0));
	});

	test('resolveParent: --from wins, --root means none, one waiting pickup is the parent, several need a choice', () => {
		const one = [{ id: 'a', trace: 'tr_aaaaaaaa11', title: 'A' }];
		const two = [...one, { id: 'b', trace: 'tr_bbbbbbbb22', title: 'B' }];
		assert.equal(resolveParent({ from: 'tr_zzzzzzzz99', pickup: two }), 'tr_zzzzzzzz99');
		assert.throws(() => resolveParent({ from: 'nope', pickup: [] }), /invalid --from/);
		assert.equal(resolveParent({ root: true, pickup: two }), '');
		assert.equal(resolveParent({ pickup: [] }), '');
		assert.equal(resolveParent({ pickup: one }), 'tr_aaaaaaaa11');
		assert.equal(resolveParent({ pickup: [...one, { id: 'c', trace: 'tr_aaaaaaaa11', title: 'same trace' }] }), 'tr_aaaaaaaa11');
		assert.throws(() => resolveParent({ pickup: two }), /several pickup items.*--from.*--root/s);
	});
});
