// The summary card's data blocks (packages/core/src/domain/summary-blocks.ts): what the writer builds and the page checks. Every parser is total, every text is
// cut and stripped, and a link target is one of summary-links.ts's own.
import assert from 'node:assert/strict';
import { describe, test } from 'bun:test';
import { FENCES, fieldText, isSummaryFence, parseChanges, parseChips, parseProgress, parseStats, parseTimeline, changesBlock, chipsBlock, progressBlock, statsBlock, timelineBlock } from '@agent-planner/core/domain/summary-blocks.ts';

describe('building and parsing a block', () => {
	test('a timeline block is sorted by time, keeps at most the latest 100, and parses back to the same events', () => {
		const events = [
			{ at: '2026-12-02T10:00:00Z', kind: 'merge' as const, label: 'second', href: '#review/20261202-review-aaa' },
			{ at: '2026-12-01T09:30:00Z', kind: 'decision' as const, label: 'first', href: '' },
		];
		const lines = timelineBlock(events);
		assert.deepEqual(lines, ['```summary-timeline', '2026-12-01T09:30 | decision | first | -', '2026-12-02T10:00 | merge | second | #review/20261202-review-aaa', '```']);
		assert.deepEqual(parseTimeline(lines.slice(1, -1).join('\n')), [{ at: '2026-12-01T09:30', kind: 'decision', label: 'first', href: '' }, { at: '2026-12-02T10:00', kind: 'merge', label: 'second', href: '#review/20261202-review-aaa' }]);
		const many = Array.from({ length: 150 }, (_, n) => ({ at: `2026-12-01T10:${String(n % 60).padStart(2, '0')}:00Z`, kind: 'wait' as const, label: `e${n}`, href: '' }));
		assert.equal(timelineBlock(many).length, 102);
	});

	test('an empty list gives no block at all', () => {
		for (const lines of [timelineBlock([]), statsBlock([]), progressBlock([]), changesBlock([]), chipsBlock([])]) assert.deepEqual(lines, []);
	});

	test('the fences are the five summary-* ones, matched without case or padding', () => {
		assert.equal(FENCES.length, 5);
		assert.equal(isSummaryFence(' Summary-Timeline '), true);
		assert.equal(isSummaryFence('summary-other'), false);
		assert.equal(isSummaryFence('diff'), false);
	});
});

describe('the page checks a block with hostile text', () => {
	test('a timeline line with a bad time, an unknown kind or a missing field is dropped, and equal times keep their order', () => {
		const text = ['not a time | merge | x | -', '2026-13-45T99:99 | merge | bad date | -', '2026-12-01T10:00 | explode | bad kind | -', '2026-12-01T10:00 | merge', '2026-12-01T10:00 | wait | b | -', '2026-12-01T10:00 | wait | a | -', '2026-12-01T10:00:30 | wait | seconds not allowed | -'].join('\n');
		assert.deepEqual(parseTimeline(text).map((event) => event.label), ['b', 'a']);
	});

	test('a link target is only one of the dashboard\'s own routes; a scheme, a host, a path walk or a script becomes no link', () => {
		const targets = ['https://evil.example/x', 'javascript:alert(1)', '//evil.example', '#review/../../etc', '#commit/zzzz', '#review/UPPER', 'data:text/html,<b>', '#code-', '#review/20261201-review-ok'];
		const events = parseTimeline(targets.map((target, n) => `2026-12-01T10:0${n} | wait | l${n} | ${target}`).join('\n'));
		assert.deepEqual(events.map((event) => event.href), ['', '', '', '', '', '', '', '', '#review/20261201-review-ok']);
	});

	test('control characters, bidi marks and html in a label are stripped or left as text, and a label is cut', () => {
		const label = `a\u0000b‮c<img src=x onerror=alert(1)>\u2028d\n${'x'.repeat(400)}`;
		const [event] = parseTimeline(`2026-12-01T10:00 | merge | ${label.replace(/\n/g, ' ')} | -`);
		assert.ok(event);
		assert.doesNotMatch(event.label, /[\u0000-\u001f‮\u2028]/);
		assert.ok(event.label.length <= 200);
		assert.match(event.label, /<img src=x onerror=alert\(1\)>/, 'html is kept as the text it is (the page draws text), never interpreted');
	});

	test('fieldText cannot add a field, a backtick fence or a line', () => {
		assert.equal(fieldText('a | b\n```\nc'), "a / b ''' c");
	});

	test('stats, progress, changes and chips: bad numbers and statuses are dropped or made safe, and sizes are bounded', () => {
		assert.deepEqual(parseStats('Done | 5\n | 3\nOnly label |\n' + Array.from({ length: 20 }, (_, n) => `s${n} | ${n}`).join('\n')).length, 8);
		assert.deepEqual(parseProgress('Plan | 3 | 10\nOver | 12 | 10\nNeg | -1 | 5\nText | a | b\nHuge | 1 | 99999999999\nNo total | 2'), [{ label: 'Plan', done: 3, total: 10 }, { label: 'Over', done: 10, total: 10 }]);
		assert.deepEqual(parseChanges('t | 3 | 1 | #code-alpha-t\nu | 2 | x | -\nv | 1 | 1 | https://evil.example\nw | 0 | 4'), [{ label: 't', added: 3, removed: 1, href: '#code-alpha-t' }, { label: 'v', added: 1, removed: 1, href: '' }, { label: 'w', added: 0, removed: 4, href: '' }]);
		assert.deepEqual(parseChips('a | running\nb | whatever\nc | <script>'), [{ label: 'a', status: 'running' }, { label: 'b', status: 'other' }, { label: 'c', status: 'other' }]);
	});

	test('a block of a million lines is read only up to its limit', () => {
		const text = Array.from({ length: 5000 }, (_, n) => `2026-12-01T10:00 | wait | e${n} | -`).join('\n');
		assert.equal(parseTimeline(text).length, 300);
	});
});
