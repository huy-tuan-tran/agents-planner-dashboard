// The harness blocks inside a prompt (apps/web/ui/chat/notice-parse.ts, notice-view.ts): each wrapper is cut out as a typed segment, tolerant
// of unknown, nested and unclosed tags and bounded in size; a row draws the "You" bubble only for the user's own words.
import assert from 'node:assert/strict';
import { test } from 'bun:test';
import type { ChatTextRow } from '../../ui/lib/types.ts';
import { NOTICE_MAX_INPUT, NOTICE_MAX_SEGMENTS, durationLabel, parseNotices, type NoticeSegment, type TaskNotice } from '../../ui/chat/notice-parse.ts';
import { handbackTitle, hasUserWords, hookLabel, isLong, rowSegments, taskDetails, taskIcon, taskMeta, taskTitle, userWords } from '../../ui/chat/notice-view.ts';

const row = (text: string, role: ChatTextRow['role'] = 'user'): ChatTextRow => ({ kind: 'text', id: 'r', rev: 1, at: '2026-01-01T10:00:00.000Z', role, text, clipped: false, images: [] });
const only = <Kind extends NoticeSegment['kind']>(segments: NoticeSegment[], kind: Kind): Extract<NoticeSegment, { kind: Kind }> => {
	assert.equal(segments.length, 1, JSON.stringify(segments));
	const [segment] = segments;
	assert.equal(segment?.kind, kind);
	return segment as Extract<NoticeSegment, { kind: Kind }>;
};

const TASK = '<task-notification>\n<task-id>abc12345def</task-id>\n<status>completed</status>\n<summary>Agent "build" finished</summary>\n<result>All 12 files built.</result>\n<usage>total_tokens: 900\nduration_ms: 83000</usage>\n<worktree>/tmp/wt</worktree>\n</task-notification>';

test('a task notification: status, summary, id, duration, and the folded result, usage and worktree', () => {
	const task = only(parseNotices(TASK), 'task');
	assert.equal(task.status, 'completed');
	assert.equal(task.taskId, 'abc12345def');
	assert.equal(task.durationMs, 83000);
	assert.equal(taskIcon(task), '✓');
	assert.equal(taskTitle(task), 'Agent "build" finished');
	assert.equal(taskMeta(task), 'task abc12345 · completed · 1m 23s');
	assert.deepEqual(taskDetails(task).map((section) => section.label), ['Result', 'Usage', 'Worktree']);
	assert.equal(durationLabel(850), '850 ms');
	assert.equal(durationLabel(12_300), '12 s');
});

test('a failed and a running task get their own icons', () => {
	assert.equal(taskIcon(only(parseNotices('<task-notification><status>failed</status><summary>x</summary></task-notification>'), 'task')), '✗');
	assert.equal(taskIcon(only(parseNotices('<task-notification><status>running</status><summary>x</summary></task-notification>'), 'task')), '…');
});

test('a security review notification is a warning, its findings folded', () => {
	const task = only(parseNotices('<task-notification><status>completed</status><summary>Background security review found: Agent/Subprocess Permission Bypass (high) in apps/server/src/addons/chat-engine/chat-host/host.ts\nmore detail</summary></task-notification>'), 'task');
	assert.equal(task.security, true);
	assert.equal(taskIcon(task), '⚠');
	assert.match(taskTitle(task), /^Background security review found/);
	assert.deepEqual(taskDetails(task), [{ label: 'Findings', text: 'more detail' }]);
});

test('a system reminder, an agent hand-back, a system notification', () => {
	assert.equal(only(parseNotices('<system-reminder>\nthe date is today\n</system-reminder>'), 'reminder').text, 'the date is today');
	const back = only(parseNotices('<agent-message from="a1b2c3d4e5f6">\n## Done\nbody\n</agent-message>'), 'agent-message');
	assert.equal(back.from, 'a1b2c3d4e5f6');
	assert.equal(back.body, '## Done\nbody');
	assert.equal(handbackTitle(back.from), 'Report from subagent a1b2c3d4');
	assert.equal(only(parseNotices('[SYSTEM NOTIFICATION - NOT USER INPUT]\nsomething happened'), 'system-notification').text, 'something happened');
});

test('hook output and the dashboard and autopilot blocks are hook notices', () => {
	const hook = only(parseNotices('UserPromptSubmit hook success: [dashboard sync x]\nlong'), 'hook');
	assert.equal(hook.name, 'UserPromptSubmit');
	assert.equal(hookLabel(hook.name), 'Hook: UserPromptSubmit');
	assert.equal(only(parseNotices('[dashboard sync 2 items]\n- a\n- b'), 'hook').name, 'Dashboard sync');
	assert.equal(only(parseNotices('AUTOPILOT IS ON for this project.\nrules...'), 'hook').name, 'Autopilot');
});

test('a local command: caveat, name, args and output are one command with ANSI removed', () => {
	const command = only(parseNotices('<local-command-caveat>Caveat: ignore</local-command-caveat>\n<command-name>/context</command-name>\n<command-message>context</command-message>\n<command-args>deep</command-args>\n<local-command-stdout>\u001b[1mUsed\u001b[0m 12%</local-command-stdout>'), 'command');
	assert.equal(command.name, '/context');
	assert.equal(command.args, 'deep');
	assert.equal(command.output, 'Used 12%');
});

test('the user words stay beside the wrappers, in order', () => {
	const segments = parseNotices(`please look\n${TASK}\nand then fix it`);
	assert.deepEqual(segments.map((segment) => segment.kind), ['text', 'task', 'text']);
	const mixed = rowSegments(row(`please look\n${TASK}\nand then fix it`));
	assert.equal(hasUserWords(mixed), true);
	assert.equal(userWords(mixed, 'whole'), 'please look\n\nand then fix it');
});

test('a row of wrappers only is a notice row, not a You bubble; a plain row and a reply are unchanged', () => {
	assert.equal(hasUserWords(rowSegments(row(`${TASK}\n<system-reminder>x</system-reminder>`))), false);
	assert.equal(hasUserWords(rowSegments(row('just my words'))), true);
	assert.deepEqual(rowSegments(row('use <b>bold</b> and a < b')), [{ kind: 'text', text: 'use <b>bold</b> and a < b' }], 'unknown tags stay text');
	assert.deepEqual(rowSegments(row(TASK, 'assistant')), [{ kind: 'text', text: TASK }], 'a reply is its own words');
});

test('unknown tags stay text; unclosed and nested tags are handled', () => {
	assert.deepEqual(parseNotices('<foo>bar</foo> hi'), [{ kind: 'text', text: '<foo>bar</foo> hi' }]);
	const unclosed = parseNotices('before <system-reminder>never closed, runs on');
	assert.deepEqual(unclosed.map((segment) => segment.kind), ['text', 'reminder']);
	assert.equal(only(parseNotices('<system-reminder>a <system-reminder>inner</system-reminder> b</system-reminder>'), 'reminder').text, 'a <system-reminder>inner</system-reminder> b');
	const task = only(parseNotices('<task-notification><summary>s<system-reminder>r</system-reminder></summary><status>done'), 'task');
	assert.equal(task.status, 'completed', 'an unclosed status runs to the end');
});

test('hostile text stays text and the parse is bounded', () => {
	const hostile = only(parseNotices('<system-reminder><script>alert(1)</script><img src=x onerror=1></system-reminder>'), 'reminder');
	assert.equal(hostile.text, '<script>alert(1)</script><img src=x onerror=1>');
	const huge = `<system-reminder>${'x'.repeat(NOTICE_MAX_INPUT * 2)}`;
	const started = performance.now();
	const segments = parseNotices(huge);
	assert.ok(performance.now() - started < 1000);
	assert.ok(segments.every((segment) => segment.kind !== 'reminder' || segment.text.length <= NOTICE_MAX_INPUT));
	const many = parseNotices('<system-reminder>a</system-reminder>'.repeat(NOTICE_MAX_SEGMENTS * 3));
	assert.ok(many.length <= NOTICE_MAX_SEGMENTS + 1, `${many.length} segments`);
	parseNotices('<'.repeat(50_000));
	parseNotices('<task-notification>'.repeat(2_000));
});

test('a body is long past eight lines', () => {
	assert.equal(isLong('a\nb'), false);
	assert.equal(isLong(Array.from({ length: 9 }, () => 'l').join('\n')), true);
});
