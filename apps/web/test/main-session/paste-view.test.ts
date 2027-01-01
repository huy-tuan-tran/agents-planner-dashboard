// The paste handler's rules (apps/web/ui/chat/paste-view.ts): which clipboard entries are images, which fit the message, the upload address and the send's body.
import assert from 'node:assert/strict';
import { describe, test } from 'bun:test';
import { PASTE_MAX_BYTES, PASTE_MAX_COUNT, choosePasted, imageFilesOf, pastedBody, pasteRefusal, previewSrc, storedNameOf } from '../../ui/chat/paste-view.ts';
import { chatImageSrc } from '../../ui/chat/chat-content.ts';

const file = (type: string, size = 1000, name = 'f') => ({ type, size, name });

describe('imageFilesOf', () => {
	test('takes the image files of the clipboard, and no text or other file', () => {
		const png = file('image/png');
		assert.deepEqual(imageFilesOf({ files: [png, file('text/plain'), file('application/pdf')] }), [png]);
		assert.deepEqual(imageFilesOf({ files: [] }), []);
		assert.deepEqual(imageFilesOf(null), []);
		assert.deepEqual(imageFilesOf(undefined), []);
	});

	test('reads file items when `files` is empty, and never counts one paste twice', () => {
		const shot = file('image/png');
		const items = [{ kind: 'string', type: 'text/plain', getAsFile: () => null }, { kind: 'file', type: 'image/png', getAsFile: () => shot }, { kind: 'file', type: 'application/zip', getAsFile: () => file('application/zip') }];
		assert.deepEqual(imageFilesOf({ files: [], items }), [shot]);
		assert.deepEqual(imageFilesOf({ files: [shot], items }), [shot], 'a browser that lists the file in both places attaches it once');
		assert.deepEqual(imageFilesOf({ items: [{ kind: 'file', type: 'image/gif', getAsFile: () => null }] }), []);
	});
});

describe('pasteRefusal and choosePasted', () => {
	test('refuse a type that is not listed, an empty or oversize file and a sixth image', () => {
		assert.equal(pasteRefusal(file('image/png'), 0), null);
		for (const type of ['image/png', 'image/jpeg', 'image/webp', 'image/gif']) assert.equal(pasteRefusal(file(type), 0), null, type);
		assert.match(pasteRefusal(file('image/svg+xml'), 0) ?? '', /only PNG, JPEG, WebP or GIF/);
		assert.match(pasteRefusal(file('image/png', PASTE_MAX_BYTES + 1), 0) ?? '', /at most 5 MB/);
		assert.equal(pasteRefusal(file('image/png', PASTE_MAX_BYTES), 0), null);
		assert.match(pasteRefusal(file('image/png', 0), 0) ?? '', /empty/);
		assert.match(pasteRefusal(file('image/png'), PASTE_MAX_COUNT) ?? '', /at most 5 images/);
	});

	test('keep what fits in order up to the cap and say once why the rest did not', () => {
		const files = [file('image/png', 1, 'a'), file('image/svg+xml', 1, 'b'), file('image/png', 1, 'c'), file('image/svg+xml', 1, 'd'), file('image/jpeg', 1, 'e'), file('image/gif', 1, 'f')];
		const { accepted, refusals } = choosePasted(files, 2);
		assert.deepEqual(accepted.map((one) => one.name), ['a', 'c', 'e']);
		assert.equal(refusals.length, 2, 'the svg reason once, the cap reason once');
		assert.match(refusals.join(' '), /only PNG/);
		assert.match(refusals.join(' '), /at most 5 images/);
	});
});

describe('the upload and the send', () => {
	test('the reply is trusted only as a stored name, the body names them, a thumbnail loads only from a base64 image data: URL', () => {
		assert.equal(previewSrc('data:image/png;base64,iVBORw0KGgo='), 'data:image/png;base64,iVBORw0KGgo=');
		for (const bad of ['javascript:alert(1)', 'data:text/html;base64,PGI+', 'data:image/svg+xml;base64,PHN2Zz4=', 'https://x.example/a.png', 'data:image/png;base64,a b']) assert.equal(previewSrc(bad), null, bad);
		const name = `${'a'.repeat(32)}.png`;
		assert.equal(storedNameOf({ name }), name);
		for (const bad of [{}, { name: '../x.png' }, { name: 5 }, { name: `${'a'.repeat(31)}.png` }, { name: `${name}/x` }]) assert.equal(storedNameOf(bad), null);
		assert.deepEqual(pastedBody([]), {});
		assert.deepEqual(pastedBody([name]), { pasted: [name] });
	});

	test('a pasted image of a row loads only through the attachments route, by a stored name', () => {
		const name = `${'0'.repeat(32)}.webp`;
		assert.match(chatImageSrc({ kind: 'pasted', page: 'tera', name }) ?? '', /\/api\/attachments\/tera\/chat-paste\/0{32}\.webp$/);
		assert.match(chatImageSrc({ kind: 'pasted', page: 'project:p1', name }) ?? '', /\/api\/attachments\/project%3Ap1\/chat-paste\//);
		for (const bad of ['../a.png', 'a.png', `${'0'.repeat(32)}.svg`, `${'0'.repeat(32)}.png?x=1`]) assert.equal(chatImageSrc({ kind: 'pasted', page: 'tera', name: bad }), null, bad);
	});
});
