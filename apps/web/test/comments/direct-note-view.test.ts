// What a card or composer keeps saying about the last Send to agent now (comment/direct-note-view.ts): a sending line, then a lasting one with the
// time and how the note arrived, from this page's own send or, after a reload, from the server's comment.direct trace event of the same target.
import assert from 'node:assert/strict';
import { test } from 'bun:test';
import { directNoteFromTrace, directNoteView, latestDirectNote } from '../../ui/comments/direct-note-view.ts';

const at = (iso: string) => ({ at: iso });
const clock = (iso: string) => iso.slice(11, 16);

test('a note being sent says so, and each delivery state keeps its time and wording', () => {
	assert.deepEqual(directNoteView({ at: '2026-12-01T12:05:00Z', state: 'sending' }, clock), { text: 'Sending...', tone: 'pending' });
	assert.deepEqual(directNoteView({ at: '2026-12-01T12:05:00Z', state: 'submitted' }, clock), { text: '12:05 · Sent: the main session has it (saved as a comment: the reply comes under it).', tone: 'ok' });
	assert.equal(directNoteView({ at: '2026-12-01T12:05:00Z', state: 'queued' }, clock)?.text, '12:05 · Sent: the main session is busy and takes it after its current step (saved as a comment: the reply comes under it).');
	const stuck = directNoteView({ at: '2026-12-01T12:05:00Z', state: 'stuck-in-input' }, clock);
	assert.equal(stuck?.tone, 'warn');
	assert.match(stuck?.text ?? '', /^12:05 · Typed, but it looks stuck in the input box/);
});

test('a failed send names why, and never claims it was saved', () => {
	const view = directNoteView({ at: '2026-12-01T12:05:00Z', state: 'failed', error: 'sending too fast: wait a moment' }, clock);
	assert.deepEqual(view, { text: '12:05 · Not sent: sending too fast: wait a moment', tone: 'error' });
	assert.match(directNoteView({ at: '2026-12-01T12:05:00Z', state: 'failed' }, clock)?.text ?? '', /Not sent: the main session could not be reached/);
});

test('after a reload the last comment.direct event of the same target gives the line', () => {
	const events = [
		{ ...at('2026-12-01T12:00:00Z'), action: 'comment.direct', target: 'pending:a', detail: 'to the main session via orca (queued): old' },
		{ ...at('2026-12-01T12:05:00Z'), action: 'comment.direct', target: 'pending:a', detail: 'to the main session via orca (submitted): Use blue' },
		{ ...at('2026-12-01T12:06:00Z'), action: 'comment.direct', target: 'pending:b', detail: 'to the main session via orca (queued): other card' },
		{ ...at('2026-12-01T12:07:00Z'), action: 'plan.status', target: 'pending:a', detail: 'done' },
	];
	assert.deepEqual(directNoteFromTrace(events, 'pending:a'), { at: '2026-12-01T12:05:00Z', state: 'submitted', via: 'orca' });
	assert.equal(directNoteFromTrace(events, 'pending:zzz'), null);
	const failed = [{ ...at('2026-12-01T12:05:00Z'), action: 'comment.direct.failed', target: 'pending:a', detail: 'to the main session via orca (failed): x' }];
	assert.equal(directNoteFromTrace(failed, 'pending:a')?.state, 'failed');
});

test('an event written before the state was recorded still shows when it was typed, honestly', () => {
	const events = [{ ...at('2026-12-01T12:05:00Z'), action: 'comment.direct', target: 'pending:a', detail: 'to the main session via orca: Use blue' }];
	const record = directNoteFromTrace(events, 'pending:a');
	assert.deepEqual(record, { at: '2026-12-01T12:05:00Z', state: 'unknown', via: 'orca' });
	assert.match(directNoteView(record, clock)?.text ?? '', /^12:05 · Typed into the main session, not confirmed yet/);
});

test('the newest record wins between this page and the trace, and nothing is nothing', () => {
	const fromPage = { at: '2026-12-01T12:09:00Z', state: 'sending' };
	const fromTrace = { at: '2026-12-01T12:05:00Z', state: 'submitted' };
	assert.equal(latestDirectNote(fromPage, fromTrace), fromPage);
	assert.equal(latestDirectNote({ at: '2026-12-01T12:01:00Z', state: 'queued' }, fromTrace), fromTrace);
	assert.equal(latestDirectNote(undefined, fromTrace), fromTrace);
	assert.equal(latestDirectNote(undefined, null), null);
	assert.equal(directNoteView(null, clock), null);
});
