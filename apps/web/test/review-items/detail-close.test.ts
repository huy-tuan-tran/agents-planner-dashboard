// The "Mark complete" control of the detail page (apps/web/ui/detail/detail-close.ts): what it asks and what the server's reply means.
import assert from 'node:assert/strict';
import { test } from 'bun:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ALREADY_COMPLETE_TEXT, closeButtonDisabled, isAlreadyComplete, closeButtonText, closeConfirmText, closeFailedText, closeOutcome, closeControlParts } from '../../ui/detail/detail-close.ts';

test('the confirm question names the open comments only when there are some', () => {
	assert.doesNotMatch(closeConfirmText(0), /open comment/);
	assert.match(closeConfirmText(0), /^Mark this item complete\? It moves to Ready for pickup/);
	assert.match(closeConfirmText(1), /^1 open comment on this item will be completed with it\. Mark this item complete\?/);
	assert.match(closeConfirmText(3), /^3 open comments on this item will be completed with it\./);
});

test('the confirm button says whether the comments are completed too', () => {
	assert.equal(closeButtonText(0), 'Yes, complete it');
	assert.equal(closeButtonText(2), 'Yes, complete it and its comments');
});

test('409 with open comments asks for the second confirm; a 409 without them is an error', () => {
	assert.deepEqual(closeOutcome(409, false, { openComments: 2 }), { kind: 'comments', count: 2 });
	assert.deepEqual(closeOutcome(409, false, { error: 'busy' }), { kind: 'failed', text: 'Not completed: busy' });
});

test('success says whether the main session was messaged', () => {
	assert.deepEqual(closeOutcome(200, true, { notified: true }), { kind: 'done', text: 'Marked complete. The main session was messaged to check it and archive it.' });
	assert.deepEqual(closeOutcome(200, true, { notified: false, notifyError: 'no session' }), {
		kind: 'done',
		text: 'Marked complete, but the main session could not be messaged (no session). It will see the item at its next prompt.',
	});
});

test('a failed reply says the server error, or the HTTP status when it gave none', () => {
	assert.deepEqual(closeOutcome(400, false, { error: 'no such item' }), { kind: 'failed', text: 'Not completed: no such item' });
	assert.deepEqual(closeOutcome(500, false, {}), { kind: 'failed', text: 'Not completed: HTTP 500' });
	assert.equal(closeFailedText('offline'), 'Not completed: offline');
});

test('the control keeps showing its last line after the item stops being closable (Complete flips it to completed)', () => {
	assert.deepEqual(closeControlParts(true, ''), { shown: true, actions: true });
	assert.deepEqual(closeControlParts(false, 'Marked complete. The main session was messaged to check it and archive it.'), { shown: true, actions: false });
	assert.deepEqual(closeControlParts(false, ''), { shown: false, actions: false }, 'an item completed earlier shows no empty control');
});

test('the detail panel keeps the control mounted when the item stops being closable, so its line is not lost', () => {
	const webDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
	const panel = readFileSync(path.join(webDir, 'ui', 'detail', 'DetailPanel.svelte'), 'utf8');
	assert.doesNotMatch(panel, /\{#if model\.closable\}\s*\{#key model\.id\}<CloseControl/, 'not unmounted when closable turns false');
	assert.match(panel, /<CloseControl id=\{model\.id\} closable=\{model\.closable\} summary=\{model\.summary\} completeSessionRequested=\{model\.completeSessionRequested\} \{plan\} \/>/);
});

test('the confirm button is disabled while sending and after success, on the list and on the detail page', () => {
	assert.equal(closeButtonDisabled(false, false), false);
	assert.equal(closeButtonDisabled(true, false), true, 'while the request runs');
	assert.equal(closeButtonDisabled(false, true), true, 'after the item is marked complete');
	const webDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
	const list = readFileSync(path.join(webDir, 'ui', 'review', 'Pending.svelte'), 'utf8');
	assert.match(list, /class="comment-send" disabled=\{closeButtonDisabled\(closing\[item\.id\] === true, completedHere\[item\.id\] === true\)\} onclick=\{\(\) => closeItem/);
	const control = readFileSync(path.join(webDir, 'ui', 'detail', 'CloseControl.svelte'), 'utf8');
	assert.match(control, /disabled=\{closeButtonDisabled\(box\.busy, box\.completed\)\}/);
});

test('a 409 "already marked complete" is the completed notice, not an error', () => {
	const message = 'already marked complete: waiting for the main session to archive it';
	assert.equal(isAlreadyComplete(409, message), true);
	assert.equal(isAlreadyComplete(null, message), true, 'the list reads the message of a thrown error');
	assert.equal(isAlreadyComplete(409, 'already archived'), false);
	assert.equal(isAlreadyComplete(500, message), false);
	assert.deepEqual(closeOutcome(409, false, { error: message }), { kind: 'done', text: ALREADY_COMPLETE_TEXT });
});

test('a session summary is marked read: its own question and its own notice, and no main session is named', () => {
	assert.equal(closeConfirmText(0, true), 'Mark this summary read? It moves to Archived as read; no session is told.');
	assert.match(closeConfirmText(2, true), /^2 open comments on this item will be completed with it\. Mark this summary read\?/);
	assert.deepEqual(closeOutcome(200, true, { read: true, notified: false }), { kind: 'done', text: 'Marked read. It moved to Archived.' });
});
