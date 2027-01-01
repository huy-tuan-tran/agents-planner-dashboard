// The Main session chat's decisions in the page (apps/web/ui/chat/chat-view.ts): the status line, when sending is on, how the row list
// follows a reply or a push (id, rev, replaces), how rows group into tool runs and what their fold headers say, diff lines, status labels,
// when the log follows new rows and how many are new below it, and how a send or key result reads.
import assert from 'node:assert/strict';
import { test } from 'bun:test';
import type { ChatReply, ChatRow, ChatStatusRow, ChatTextRow, ChatToolRow } from '../../ui/lib/types.ts';
import { CLIPPED_MARK, backslashNewline, addedRowCount, canSend, isFoldedStatus, chatUrl, clock, diffLines, emptyText, groupRows, highestRev, imageLabel, isIdle, isNearEnd, isSendKey, keyResultText, newBelowLabel, nextRows, rowMeta, runHeader, screenText, sendResultText, showsToolOutput, statusLabel, statusText, toolName, toolTitle } from '../../ui/chat/chat-view.ts';

const AT = '2026-01-01T10:00:00.000Z';
const text = (id: string, rev: number, role: ChatTextRow['role'] = 'assistant', fields: Partial<ChatTextRow> = {}): ChatTextRow => ({ kind: 'text', id, rev, at: AT, role, text: `text ${id}`, clipped: false, images: [], ...fields });
const tool = (id: string, name: string, fields: Partial<ChatToolRow> = {}): ChatToolRow => ({ kind: 'tool', id, rev: 1, at: AT, name, input: '', output: '', isError: false, done: true, orphan: false, clipped: false, editPatch: null, images: [], ...fields });
const status = (fields: Partial<ChatStatusRow>): ChatStatusRow => ({ kind: 'status', id: 's', rev: 1, at: AT, status: 'interrupted', text: '', clipped: false, ...fields });
const ids = (rows: readonly ChatRow[]) => rows.map((row) => `${row.id}@${row.rev}`);

const reply = (fields: Partial<ChatReply> = {}): ChatReply => ({ enabled: true, transport: 'auto', session: '0123abcd', state: 'alive', epoch: 'e1', reset: false, rows: [], prompts: [], engine: { engine: 'terminal', available: false, reason: null, host: null, ended: null, resumeCommand: null }, ...fields });

test('the status line: sending switched off wins, then no session, then alive or quiet', () => {
	assert.match(statusText(reply({ enabled: false })), /DASHBOARD_CHAT=off/);
	assert.match(statusText(reply({ enabled: false, session: null, state: 'none' })), /DASHBOARD_CHAT=off/, 'off is said even with no session');
	assert.equal(statusText(reply({ session: null, state: 'none' })), 'none registered', 'the header chip says it in full');
	assert.equal(statusText(reply()), 'Main session 0123abcd: alive.');
	assert.equal(statusText(reply({ transport: 'tmux' })), 'Main session 0123abcd: alive (terminal: tmux only).', 'a forced transport is named');
	assert.match(statusText(reply({ state: 'stale' })), /^Main session 0123abcd: no recent activity/);
});

test('sending is on only for an alive session on a server that allows it; no session folds the chat away', () => {
	assert.equal(canSend(reply()), true);
	assert.equal(canSend(reply({ enabled: false })), false);
	assert.equal(canSend(reply({ state: 'stale' })), false);
	assert.equal(isIdle(reply()), false);
	assert.equal(isIdle(reply({ session: null, state: 'none' })), true);
	assert.equal(emptyText(reply()), 'No messages yet.');
	assert.equal(emptyText(reply({ session: null })), 'No main session registered.');
});

test('rows follow a reply by id and rev: a reset replaces them, a newer rev updates in place, an older one is ignored, new rows are appended', () => {
	const current = [text('a', 1), text('b', 2)];
	const fresh = [text('x', 1)];
	assert.equal(nextRows(current, { reset: true, rows: fresh }), fresh);
	assert.deepEqual(nextRows(current, { reset: true, rows: [] }), [], 'a reset with nothing empties the log');
	assert.deepEqual(ids(nextRows(current, { reset: false, rows: [text('a', 3), text('c', 4)] })), ['a@3', 'b@2', 'c@4'], 'the update keeps its place');
	assert.equal(nextRows(current, { reset: false, rows: [] }), current, 'no news: the same list, so nothing redraws');
	assert.equal(nextRows(current, { reset: false, rows: [text('a', 1)] }), current, 'a rev the page already has changes nothing');
	assert.equal(highestRev(nextRows(current, { reset: false, rows: [text('c', 7)] })), 7);
	assert.equal(highestRev([]), 0);
});

test('a final row drops the streaming draft it replaces', () => {
	const current = [text('a', 1), text('draft-1', 2, 'assistant', { text: 'Hel' })];
	const next = nextRows(current, { reset: false, rows: [text('final', 3, 'assistant', { replaces: 'draft-1' })] });
	assert.deepEqual(ids(next), ['a@1', 'final@3']);
	assert.deepEqual(ids(nextRows(current, { reset: false, rows: [text('draft-1', 4, 'assistant', { text: 'Hello' })] })), ['a@1', 'draft-1@4'], 'a growing draft updates in place');
});

test('tool rows in a row fold into one run keyed by its first tool; any other row ends the run', () => {
	const items = groupRows([text('p', 1, 'user'), tool('t1', 'Bash'), tool('t2', 'Edit'), text('r', 4), tool('t3', 'Read')]);
	assert.deepEqual(
		items.map((item) => (item.type === 'tools' ? `tools:${item.key}:${item.tools.length}` : `row:${item.key}`)),
		['row:p', 'tools:t1:2', 'row:r', 'tools:t3:1'],
	);
});

test('a run header counts each kind of tool, then how many failed and whether one still runs', () => {
	assert.equal(runHeader([tool('1', 'Bash'), tool('2', 'Bash'), tool('3', 'Bash'), tool('4', 'Edit'), tool('5', 'Write')], true), 'Ran 3 commands · Edited 2 files');
	assert.equal(runHeader([tool('1', 'Read')], true), 'Read 1 file');
	assert.equal(runHeader([tool('1', 'Grep'), tool('2', 'Glob')], true), 'Searched 2 times');
	assert.equal(runHeader([tool('1', 'Agent')], true), 'Ran 1 agent');
	assert.equal(runHeader([tool('1', 'Skill'), tool('2', 'Skill'), tool('3', 'SendMessage')], true), 'Used Skill ×2 · Used SendMessage', 'other tools are counted by name');
	assert.equal(runHeader([tool('1', 'Bash', { isError: true }), tool('2', 'Bash', { done: false })], true), 'Ran 2 commands · 1 failed · running');
	assert.equal(runHeader([tool('1', 'Bash', { done: false })], false), 'Ran 1 command', 'a call cut off before later rows (an interrupt) is not running');
	assert.equal(runHeader([tool('1', '', { orphan: true })], true), 'Used Tool result');
	assert.equal(toolName(tool('1', '', { orphan: true })), 'Tool result', 'a result whose call was never seen');
	assert.equal(toolName(tool('1', 'mcp__plugin_chrome-devtools-mcp_chrome-devtools__navigate_page')), 'Chrome: navigate page', 'an MCP tool: the server shortened, underscores to spaces');
	assert.equal(toolName(tool('1', 'mcp__claude_ai_Google_Sheets__get_values')), 'Google Sheets: get values');
	assert.equal(toolName(tool('1', 'mcp__claude-artifacts__read_artifact')), 'Claude artifacts: read artifact');
	assert.equal(toolName(tool('1', 'mcp__easel__chart')), 'Easel: chart');
	assert.equal(toolName(tool('1', 'mcp__plugin_Notion_notion__search')), 'Notion: search');
	assert.equal(toolName(tool('1', 'mcp__odd')), 'mcp__odd', 'a name that is not server and tool stays as it is');
	for (const name of ['Bash', 'Edit', 'Agent', 'WebFetch', 'mcp_like_name']) assert.equal(toolName(tool('1', name)), name, 'a built-in tool keeps its name');
	assert.equal(toolTitle(tool('1', 'mcp__easel__chart')), 'mcp__easel__chart', 'the raw name stays in the title');
	assert.equal(runHeader([tool('1', 'mcp__easel__chart'), tool('2', 'mcp__easel__chart')], false), 'Used Easel: chart ×2');
});

test('an Edit shows its diff instead of its one-line output, unless it failed', () => {
	const patch = [{ oldStart: 3, oldLines: 2, newStart: 3, newLines: 2, lines: [' same', '-old', '+new'] }];
	assert.equal(showsToolOutput(tool('1', 'Edit', { output: 'The file was updated.', editPatch: patch })), false);
	assert.equal(showsToolOutput(tool('1', 'Edit', { output: 'String not found', editPatch: patch, isError: true })), true);
	assert.equal(showsToolOutput(tool('1', 'Bash', { output: 'a.txt' })), true);
	assert.equal(showsToolOutput(tool('1', 'Bash', { output: '  ' })), false, 'empty output shows nothing');
	assert.deepEqual(diffLines(patch), [
		{ kind: 'hunk', text: '@@ -3,2 +3,2 @@' },
		{ kind: 'same', text: 'same' },
		{ kind: 'del', text: 'old' },
		{ kind: 'add', text: 'new' },
	]);
});

test('a command row is named by its command line and folds its output', () => {
	assert.equal(statusLabel(status({ status: 'command', command: '/context', text: 'Context usage' })), '/context');
	assert.equal(statusLabel(status({ status: 'command', command: '', text: 'x' })), 'Command output');
	assert.equal(isFoldedStatus(status({ status: 'command', command: '/context', text: 'Context usage' })), true);
	assert.equal(isFoldedStatus(status({ status: 'command', command: '/clear', text: '' })), false, 'no output, nothing to fold');
});

test('status labels: a usage limit says when it resets, a Dashboard check is named, the rest say their own text', () => {
	const resetsAt = Date.parse('2026-01-01T14:00:00Z') / 1000;
	assert.match(statusLabel(status({ status: 'usage-limit', text: "You've hit your limit", resetsAt })), /^Usage limit reached, resets \S/);
	assert.equal(statusLabel(status({ status: 'usage-limit', text: "You've hit your limit" })), 'Usage limit reached', 'no reset time known');
	assert.equal(statusLabel(status({ status: 'dashboard-check', text: '[dashboard sync: plan "demo"]' })), 'Dashboard check');
	assert.equal(statusLabel(status({ status: 'peer-message', text: '<agent-message from="x">hi</agent-message>' })), 'Message from another session');
	assert.deepEqual(
		(['dashboard-check', 'peer-message', 'usage-limit', 'api-error', 'interrupted', 'compacted'] as const).map((kind) => isFoldedStatus(status({ status: kind }))),
		[true, true, false, false, false, false],
		'only a Dashboard check and a peer message fold their text',
	);
	assert.equal(statusLabel(status({ status: 'api-error', text: 'API Error: Connection lost.' })), 'API Error: Connection lost.');
	assert.equal(statusLabel(status({ status: 'api-error', text: '', apiErrorStatus: 529 })), 'API error 529');
	assert.equal(statusLabel(status({ status: 'interrupted', text: 'Request interrupted by user' })), 'Request interrupted by user');
});

test('a row header names who spoke and when; a bad timestamp leaves the time out; images are named, never shown', () => {
	assert.ok(rowMeta(text('1', 1, 'user')).startsWith('You or a session  '));
	assert.ok(rowMeta(text('1', 1)).startsWith('Main session  '));
	assert.notEqual(clock(AT), '');
	assert.equal(clock('not a date'), '');
	assert.equal(rowMeta(text('1', 1, 'assistant', { at: 'not a date' })), 'Main session  ');
	assert.equal(imageLabel({ mediaType: 'image/png', bytes: 2048 }), 'Image (image/png, 2 KB)');
	assert.equal(imageLabel({ mediaType: 'image/jpeg', bytes: 3 * 1024 * 1024 }), 'Image (image/jpeg, 3.0 MB)');
	assert.equal(imageLabel({ mediaType: 'image/png', bytes: 9 }), 'Image (image/png, 1 KB)');
	assert.equal(CLIPPED_MARK, '(clipped)');
});

test('the log follows new rows only while it is scrolled to within 80 px of its end', () => {
	assert.equal(isNearEnd({ scrollHeight: 1000, scrollTop: 721, clientHeight: 200 }), true);
	assert.equal(isNearEnd({ scrollHeight: 1000, scrollTop: 720, clientHeight: 200 }), false);
	assert.equal(isNearEnd({ scrollHeight: 0, scrollTop: 0, clientHeight: 0 }), true, 'a hidden or empty log follows');
});

test('Enter sends; Shift+Enter and an Enter that ends an IME composition do not', () => {
	assert.equal(isSendKey({ key: 'Enter', shiftKey: false, isComposing: false }), true);
	assert.equal(isSendKey({ key: 'Enter', shiftKey: true, isComposing: false }), false);
	assert.equal(isSendKey({ key: 'Enter', shiftKey: false, isComposing: true }), false);
	assert.equal(isSendKey({ key: 'a', shiftKey: false, isComposing: false }), false);
});

test('a send, a key or a screen read: the server\'s error, else the HTTP status, else what happened', () => {
	assert.equal(sendResultText({ ok: false, status: 409, data: { error: 'main session not alive' } }), 'Not sent: main session not alive');
	assert.equal(sendResultText({ ok: false, status: 500, data: {} }), 'Not sent: HTTP 500');
	assert.equal(sendResultText({ ok: true, status: 200, data: { state: 'submitted', via: 'orca' } }), 'Delivered: it appears in the main session transcript. (via orca)');
	assert.match(sendResultText({ ok: true, status: 200, data: { state: 'stuck-in-input' } }), /press Enter in that terminal\.$/);
	assert.equal(sendResultText({ ok: true, status: 200, data: { state: 'something-new' } }), 'Sent.', 'an unknown delivery state is still a send');
	assert.equal(keyResultText({ ok: true, status: 200, data: { key: 'escape' } }), 'Sent escape.');
	assert.equal(keyResultText({ ok: false, status: 403, data: {} }), 'Not sent: HTTP 403');
	assert.equal(screenText({ ok: true, status: 200, data: { lines: ['$ ls', 'a  b'] } }), '$ ls\na  b');
	assert.equal(screenText({ ok: false, status: 404, data: { lines: [], error: 'no terminal' } }), '(no terminal)');
});

test('the poll URL carries the plan, where the page left off and the epoch it holds, encoded', () => {
	assert.equal(chatUrl('tera', 12, 'ab cd'), '/api/chat?plan=tera&since=12&epoch=ab%20cd');
	assert.equal(chatUrl('tera', 0, ''), '/api/chat?plan=tera&since=0&epoch=');
});

test('the "N new" count holds rows the reader has not seen; an update or the final row of a draft they saw is not news', () => {
	const seen = [text('a', 1), text('draft', 2, 'assistant')];
	assert.equal(addedRowCount(seen, seen), 0);
	assert.equal(addedRowCount(seen, [text('a', 3), text('draft', 4)]), 0, 'a row with a newer rev is the same row');
	assert.equal(addedRowCount(seen, [...seen, text('b', 3), tool('t', 'Bash')]), 2);
	assert.equal(addedRowCount(seen, [text('a', 1), text('final', 5, 'assistant', { replaces: 'draft' })]), 0, 'the final row replaces a draft already seen');
	assert.equal(addedRowCount([], [text('a', 1)]), 1);
	assert.equal(newBelowLabel(3), '3 new');
});


test('a backslash right before the caret turns Enter into a new line, as in Claude Code', () => {
	const enter = { key: 'Enter', shiftKey: false, isComposing: false };
	assert.deepEqual(backslashNewline(enter, 'one\\', 4, 4), { text: 'one\n', caret: 4 });
	assert.deepEqual(backslashNewline(enter, 'one\\two', 4, 4), { text: 'one\ntwo', caret: 4 });
	assert.equal(backslashNewline(enter, 'one\\two', 7, 7), null, 'the character before the caret is not a backslash');
	assert.equal(backslashNewline(enter, 'one', 3, 3), null);
	assert.equal(backslashNewline(enter, '\\x', 0, 0), null);
	assert.equal(backslashNewline(enter, 'one\\', 2, 4), null, 'a selection keeps the browser behaviour');
	assert.equal(backslashNewline({ ...enter, shiftKey: true }, 'one\\', 4, 4), null);
	assert.equal(backslashNewline({ ...enter, isComposing: true }, 'one\\', 4, 4), null);
	assert.equal(backslashNewline({ ...enter, key: 'a' }, 'one\\', 4, 4), null);
});
