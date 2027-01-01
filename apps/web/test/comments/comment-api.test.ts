// The comment kit's requests (apps/web/ui/comments/comment-api.ts), against a fetch double: what each one sends, and how a refusal reads.
import assert from 'node:assert/strict';
import { afterEach, test } from 'bun:test';
import { postComment, postCommentEdit, postDirectNote, uploadImage } from '../../ui/comments/comment-api.ts';

interface Call {
	url: string;
	init: RequestInit;
}

const realFetch = globalThis.fetch;
afterEach(() => {
	globalThis.fetch = realFetch;
});

function answerWith(status: number, body: unknown): Call[] {
	const calls: Call[] = [];
	globalThis.fetch = Object.assign(
		async (url: string | URL | Request, init: RequestInit = {}) => {
			calls.push({ url: String(url), init });
			return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
		},
		{ preconnect: realFetch.preconnect },
	);
	return calls;
}

const place = { target: 'plan:file', block: 4, quote: 'a line' };
const headersOf = (call: Call | undefined): Record<string, string> => ({ ...(call?.init.headers as Record<string, string>) });

test('a comment posts JSON to /api/comments with the dashboard header, its screenshots and its place', async () => {
	const calls = answerWith(200, {});
	await postComment('alpha', { ...place, whole: true }, 'hello', ['u1']);
	assert.equal(calls[0]?.url, '/api/comments');
	assert.equal(calls[0]?.init.method, 'POST');
	assert.equal(headersOf(calls[0])['x-dashboard'], '1');
	assert.equal(headersOf(calls[0])['content-type'], 'application/json');
	assert.deepEqual(JSON.parse(String(calls[0]?.init.body)), { plan: 'alpha', doc: 'plan:file', block: 4, quote: 'a line', text: 'hello', whole: true, images: ['u1'] });
});

test('Send to agent now posts to /api/comments/direct and never carries screenshots', async () => {
	const calls = answerWith(200, {});
	const reply = await postDirectNote('alpha', place, 'now');
	assert.equal(typeof reply, 'object', 'the delivery reply comes back to the page');
	assert.equal(calls[0]?.url, '/api/comments/direct');
	assert.deepEqual(JSON.parse(String(calls[0]?.init.body)), { plan: 'alpha', doc: 'plan:file', block: 4, quote: 'a line', text: 'now' });
});

test('an edit names the comment, what stays and what is new', async () => {
	const calls = answerWith(200, {});
	await postCommentEdit('alpha', 'c1', 'changed', ['1.png'], ['u2']);
	assert.equal(calls[0]?.url, '/api/comments/edit');
	assert.deepEqual(JSON.parse(String(calls[0]?.init.body)), { plan: 'alpha', id: 'c1', text: 'changed', keep: ['1.png'], images: ['u2'] });
});

test('a refusal throws the server\'s own message, or the status when it gave none', async () => {
	answerWith(400, { error: 'text too long' });
	await assert.rejects(postComment('alpha', place, 'x', []), /^Error: text too long$/);
	answerWith(500, 'not json');
	await assert.rejects(postDirectNote('alpha', place, 'x'), /^Error: HTTP 500$/);
	answerWith(403, { error: 'no such comment' });
	await assert.rejects(postCommentEdit('alpha', 'c1', 'x', [], []), /no such comment/);
});

test('an upload sends the raw bytes with the image\'s own type and returns the upload id', async () => {
	const calls = answerWith(200, { id: 'up-1' });
	const file = new File([new Uint8Array([1, 2, 3])], 'a.png', { type: 'image/png' });
	assert.equal(await uploadImage('al pha', file), 'up-1');
	assert.equal(calls[0]?.url, '/api/comment-images?plan=al%20pha', 'the plan is encoded');
	assert.equal(headersOf(calls[0])['content-type'], 'image/png');
	assert.equal(headersOf(calls[0])['x-dashboard'], '1');
	assert.equal(calls[0]?.init.body, file);
});

test('a refused upload throws the server\'s reason', async () => {
	answerWith(415, { error: 'only png, jpeg and webp' });
	await assert.rejects(uploadImage('alpha', new File(['x'], 'a.gif', { type: 'image/gif' })), /only png, jpeg and webp/);
	answerWith(502, 'oops');
	await assert.rejects(uploadImage('alpha', new File(['x'], 'a.png', { type: 'image/png' })), /HTTP 502/);
});
