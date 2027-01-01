// The comment kit's decisions in the page (apps/web/ui/comments/comment-logic.ts): which comments a filter shows, how a comment button is
// labelled, when Send to agent now is offered, what a comment request carries, the rules for screenshots and the ids of a comment form.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'bun:test';
import type { Comment } from '@agent-planner/core/types/comments.ts';
import type { InboxItem, StatePayload } from '../../ui/lib/types.ts';
import {
	COMPOSER_NOTE,
	directNoteButton,
	IMAGE_LIMIT,
	IMAGE_MAX_BYTES,
	IMAGE_TOO_LARGE,
	acceptsImage,
	admitImage,
	commentButtonAriaLabel,
	commentButtonLabel,
	commentItemClass,
	commentRequestBody,
	commentShotUrl,
	commentsFor,
	directNoteAllowed,
	editProblem,
	fieldId,
	imageCaption,
	imageName,
	imagesHint,
	isCommentFilter,
	matchesFilter,
	newCommentProblem,
	replyAuthorLabel,
	statusPillClass,
} from '../../ui/comments/comment-logic.ts';

const comment = (id: string, doc: string, status: Comment['status'] = 'open'): Comment => ({ id, doc, block: 0, quote: '', text: id, at: '2026-01-01T10:00:00.000Z', status }) as Comment;
const place = { target: 'state:tasks:3', block: 0, quote: 'Ship it' };

test('the filter: all shows everything, open and resolved show only their own', () => {
	assert.equal(matchesFilter({ status: 'open' }, 'all'), true);
	assert.equal(matchesFilter({ status: 'resolved' }, 'all'), true);
	assert.equal(matchesFilter({ status: 'open' }, 'open'), true);
	assert.equal(matchesFilter({ status: 'resolved' }, 'open'), false);
	assert.equal(matchesFilter({ status: 'resolved' }, 'resolved'), true);
	assert.equal(matchesFilter({ status: 'open' }, 'resolved'), false);
});

test('a remembered filter is trusted only when it is one of the three', () => {
	for (const value of ['open', 'resolved', 'all']) assert.equal(isCommentFilter(value), true);
	for (const value of ['', 'OPEN', null, undefined, 3]) assert.equal(isCommentFilter(value), false);
});

test('comments for a prefix: the target starts with it; a payload with no comments has none', () => {
	const payload = { comments: [comment('a', 'state:tasks:1'), comment('b', 'state:findings:0'), comment('c', 'state:tasks:2')] } as StatePayload;
	assert.deepEqual(commentsFor(payload, 'state:tasks:').map((entry) => entry.id), ['a', 'c']);
	assert.deepEqual(commentsFor({} as StatePayload, 'state:tasks:'), []);
});

test('the button says Comment, with the count once there is one, or the caller\'s own label', () => {
	assert.equal(commentButtonLabel(0), 'Comment');
	assert.equal(commentButtonLabel(2), 'Comment (2)');
	assert.equal(commentButtonLabel(0, 'Comment on the whole document'), 'Comment on the whole document');
	assert.equal(commentButtonLabel(3, 'Comment on the whole document'), 'Comment on the whole document (3)');
	assert.equal(commentButtonAriaLabel('Comment (2)', 'Ship it', 'state:tasks:3'), 'Comment (2) on Ship it');
	assert.equal(commentButtonAriaLabel('Comment', '', 'state:tasks:3'), 'Comment on state:tasks:3', 'no quote: the target names the item');
});

const item = (id: string, status: string, shared = false) => ({ id, status, shared }) as unknown as InboxItem;

test('Send to agent now: offered on ordinary targets, never on a global doc or its shared item, on a review item only while pending', () => {
	assert.equal(directNoteAllowed('state:tasks:3', []), true);
	assert.equal(directNoteAllowed('plan:12', []), true);
	assert.equal(directNoteAllowed('global:guide.md', []), false);
	assert.equal(directNoteAllowed('pending:a', [item('a', 'pending')]), true);
	assert.equal(directNoteAllowed('pending:a', [item('a', 'pickup')]), false, 'it left Pending review');
	assert.equal(directNoteAllowed('pending:a', [item('a', 'pending', true)]), false, 'shared by several plans: no one main session to tell');
	assert.equal(directNoteAllowed('pending:gone', [item('a', 'pending')]), false, 'an item the page does not know cannot take a note');
});

test('a comment request names the plan and the place, and carries an option only when it applies', () => {
	assert.deepEqual(commentRequestBody('alpha', place, 'hello'), { plan: 'alpha', doc: 'state:tasks:3', block: 0, quote: 'Ship it', text: 'hello' });
	assert.deepEqual(commentRequestBody('alpha', { ...place, whole: true }, 'hi'), { plan: 'alpha', doc: 'state:tasks:3', block: 0, quote: 'Ship it', text: 'hi', whole: true });
	assert.equal(commentRequestBody('alpha', { ...place, row: 0 }, 'hi').row, 0, 'row 0 is a row');
	assert.equal('row' in commentRequestBody('alpha', { ...place, row: null }, 'hi'), false);
	assert.equal('whole' in commentRequestBody('alpha', { ...place, whole: false }, 'hi'), false);
	assert.deepEqual(commentRequestBody('alpha', place, 'hi', ['u1', 'u2']).images, ['u1', 'u2']);
	assert.equal('images' in commentRequestBody('alpha', place, 'hi', []), false);
});

test('a screenshot url encodes each part', () => {
	assert.equal(commentShotUrl('alpha', 'c 1', 'a/b.png'), '/api/comment-images/alpha/c%201/a%2Fb.png');
});

test('only png, jpeg and webp are screenshots', () => {
	for (const type of ['image/png', 'image/jpeg', 'image/webp']) assert.equal(acceptsImage(type), true);
	for (const type of ['image/gif', 'image/svg+xml', 'text/plain', '']) assert.equal(acceptsImage(type), false);
});

test('an attached image shows its file name; a pasted one (named image.png, or nothing) is numbered with its real extension', () => {
	assert.equal(imageName('shot.png', 'image/png', 1), 'shot.png');
	assert.equal(imageName('image.png', 'image/jpeg', 2), 'screenshot-2.jpg');
	assert.equal(imageName('', 'image/webp', 3), 'screenshot-3.webp');
	assert.equal(imageName('', 'image/png', 1), 'screenshot-1.png');
});

test('choosing files: other types are skipped, a full comment turns files away, a file over 5 MB is kept but marked failed', () => {
	const png = { name: 'a.png', type: 'image/png', size: 100 };
	assert.deepEqual(admitImage(png, 0), { kind: 'take', name: 'a.png', problem: null });
	assert.deepEqual(admitImage({ ...png, type: 'image/gif' }, 0), { kind: 'skip' });
	assert.deepEqual(admitImage({ ...png, type: 'image/gif' }, IMAGE_LIMIT), { kind: 'skip' }, 'a wrong type is skipped even when full');
	assert.deepEqual(admitImage(png, IMAGE_LIMIT - 1), { kind: 'take', name: 'a.png', problem: null }, 'the last free place');
	assert.deepEqual(admitImage(png, IMAGE_LIMIT), { kind: 'full' });
	assert.deepEqual(admitImage({ ...png, size: IMAGE_MAX_BYTES }, 0), { kind: 'take', name: 'a.png', problem: null }, '5 MB itself is fine');
	assert.deepEqual(admitImage({ ...png, size: IMAGE_MAX_BYTES + 1 }, 0), { kind: 'take', name: 'a.png', problem: IMAGE_TOO_LARGE });
	assert.deepEqual(admitImage({ name: 'image.png', type: 'image/png', size: 1 }, 1), { kind: 'take', name: 'screenshot-2.png', problem: null }, 'a pasted image is numbered by the places taken');
});

test('the hint counts the places left, and says so when there are none', () => {
	assert.match(imagesHint(0), /Paste \(Cmd\/Ctrl\+V\) or drop an image here \(up to 4, 5 MB each\)/);
	assert.match(imagesHint(IMAGE_LIMIT - 1), /^Paste/);
	assert.equal(imagesHint(IMAGE_LIMIT), '4 screenshots attached (the most one comment takes)');
});

test('the line under a thumbnail: progress, the failure, or the name', () => {
	assert.equal(imageCaption({ name: 'a.png', state: 'uploading', error: '' }), 'uploading...');
	assert.equal(imageCaption({ name: 'a.png', state: 'failed', error: 'larger than 5 MB' }), 'failed: larger than 5 MB');
	assert.equal(imageCaption({ name: 'a.png', state: 'ready', error: '' }), 'a.png');
});

test('a new comment needs text or a screenshot', () => {
	assert.equal(newCommentProblem('', 0), 'write a comment or attach a screenshot first');
	assert.equal(newCommentProblem('hi', 0), null);
	assert.equal(newCommentProblem('', 1), null, 'a screenshot alone is a comment');
});

test('an edited comment keeps at most 4 screenshots and still needs text or one', () => {
	assert.equal(editProblem('', 0, 0), 'a comment needs text or a screenshot');
	assert.equal(editProblem('', 1, 0), null);
	assert.equal(editProblem('', 0, 1), null);
	assert.equal(editProblem('x', 3, 1), null);
	assert.equal(editProblem('x', 3, 2), 'at most 4 screenshots per comment');
	assert.equal(editProblem('', 5, 0), 'at most 4 screenshots per comment', 'the limit is checked first');
});

test('a comment item looks like its status; an editing one the same whatever the status', () => {
	assert.equal(commentItemClass('open', false), 'comment is-open');
	assert.equal(commentItemClass('resolved', false), 'comment is-resolved');
	assert.equal(commentItemClass('resolved', true), 'comment is-editing');
	assert.equal(statusPillClass('open'), 'pill status-waiting');
	assert.equal(statusPillClass('resolved'), 'pill status-done');
});

test('form field ids hold only id-safe characters and differ per key and part', () => {
	const id = fieldId('plan:file:3-5', 'text');
	assert.match(id, /^comment-text-[A-Za-z0-9_-]+$/);
	assert.notEqual(id, fieldId('plan:file:3-5', 'note'));
	assert.notEqual(id, fieldId('plan:file:3-6', 'text'));
	assert.notEqual(fieldId('doc.md:1:r0', 'text'), fieldId('doc.md:1:r1', 'text'));
});

test('the composer note names both buttons', () => {
	assert.match(COMPOSER_NOTE, /Add comment/);
	assert.match(COMPOSER_NOTE, /Send to agent now/);
});

test('on an ask card the direct-note button says Send to Brainstorm and is off with the add-on off; on other items it is Send to agent now', () => {
	const pending = [{ id: 'a1', kind: 'ask', status: 'pending' }, { id: 'r1', kind: 'review', status: 'pending' }] as never;
	assert.equal(directNoteButton('pending:a1', pending).label, 'Send to Brainstorm');
	assert.match(directNoteButton('pending:a1', pending).title, /never goes to the main session/);
	assert.equal(directNoteButton('pending:r1', pending).label, 'Send to agent now');
	assert.equal(directNoteAllowed('pending:a1', pending, true), true);
	assert.equal(directNoteAllowed('pending:a1', pending, false), false);
	assert.equal(directNoteAllowed('pending:r1', pending, false), true);
});

test('Send to Brainstorm saves a comment and asks /api/ask/answer, and never calls /api/comments/direct; the other kinds still do', () => {
	const state = readFileSync(new URL('../../ui/comments/comment-state.svelte.ts', import.meta.url), 'utf8');
	assert.match(state, /const askPage = askCardPage\(place\.target\);\n\tif \(askPage !== null\) return sendNoteToBrainstorm/, 'an ask card branches before the direct request');
	const brainstormPath = state.slice(state.indexOf('async function sendNoteToBrainstorm'));
	assert.match(brainstormPath, /postComment\(/);
	assert.match(brainstormPath, /relayAsk\(cardPage, place\.target\.slice\('pending:'\.length\), commentId\)/);
	assert.doesNotMatch(brainstormPath, /postDirectNote/, 'never the main session');
	assert.match(state, /const reply = await postDirectNote\(plan, place, text\)/, 'other kinds keep the main-session path');
	const pending = readFileSync(new URL('../../ui/review/Pending.svelte', import.meta.url), 'utf8');
	assert.match(pending, />Send to Brainstorm<\/button>/);
});

test('replyAuthorLabel: the Brainstorm session by name, any other author is the main session', () => {
	assert.equal(replyAuthorLabel('brainstorm'), 'Brainstorm');
	assert.equal(replyAuthorLabel('sess-9'), 'Main session');
});
