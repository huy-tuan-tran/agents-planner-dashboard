// What the chat draws from a prompt or a tool result's image (apps/web/ui/chat/chat-content.ts): the only image addresses the chat ever loads
// (checked data: URLs and the chat-images route), and the size of an image whose bytes are in the reply, read from its header. The reply's
// visuals (`::visual` lines, visual fences, their frames) are the chat-visuals add-on's: apps/web/test/addons/chat-visuals.test.ts.
import assert from 'node:assert/strict';
import { test } from 'bun:test';
import { chatImageSize, chatImageSrc } from '../../ui/chat/chat-content.ts';

test('an image loads only from a checked data: URL or the chat-images route', () => {
	assert.equal(chatImageSrc({ kind: 'block', image: { mediaType: 'image/png', bytes: 9, data: 'iVBORw0KGgo=' } }), 'data:image/png;base64,iVBORw0KGgo=');
	assert.equal(chatImageSrc({ kind: 'block', image: { mediaType: 'image/png', bytes: 9 } }), null, 'no bytes in this reply');
	assert.equal(chatImageSrc({ kind: 'block', image: { mediaType: 'image/svg+xml', bytes: 9, data: 'PHN2Zz4=' } }), null, 'never an SVG data: URL');
	assert.equal(chatImageSrc({ kind: 'block', image: { mediaType: 'image/png', bytes: 9, data: 'x";alert(1)//' } }), null);
	assert.equal(chatImageSrc({ kind: 'block', image: { mediaType: 'text/html', bytes: 9, data: 'PGI+' } }), null);
	assert.equal(chatImageSrc({ kind: 'file', plan: 'my-plan', file: 'load.png' }), '/api/chat-images/my-plan/load.png');
	assert.equal(chatImageSrc({ kind: 'file', plan: 'my-plan', file: 'page.html' }), null, 'an HTML page is never an image');
	assert.equal(chatImageSrc({ kind: 'file', plan: 'my-plan', file: '../x.png' }), null);
	assert.equal(chatImageSrc({ kind: 'file', plan: '', file: 'x.png' }), null);
});

// The first bytes of an image of each type, as far as its size: what the header readers look at, and nothing an encoder needs besides.
const uint32 = (value: number) => [value >>> 24, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff];
const littleEndian = (value: number, length: number) => Array.from({ length }, (_, index) => (value >>> (8 * index)) & 0xff);
const pngHeader = (width: number, height: number) => [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, ...Buffer.from('IHDR'), ...uint32(width), ...uint32(height), 8, 6, 0, 0, 0];
const gifHeader = (width: number, height: number) => [...Buffer.from('GIF89a'), ...littleEndian(width, 2), ...littleEndian(height, 2), 0, 0, 0];
const webpHeader = (chunk: string, payload: number[]) => [...Buffer.from('RIFF'), 0, 0, 0, 0, ...Buffer.from('WEBP'), ...Buffer.from(chunk), 0, 0, 0, 0, ...payload];
const vp8 = (width: number, height: number) => webpHeader('VP8 ', [0, 0, 0, 0x9d, 0x01, 0x2a, ...littleEndian(width, 2), ...littleEndian(height, 2)]);
const vp8l = (width: number, height: number) => {
	const bits = (width - 1) + (height - 1) * 0x4000;
	return webpHeader('VP8L', [0x2f, ...littleEndian(bits % 0x1000000, 3), Math.floor(bits / 0x1000000)]);
};
const vp8x = (width: number, height: number) => webpHeader('VP8X', [0x10, 0, 0, 0, ...littleEndian(width - 1, 3), ...littleEndian(height - 1, 3)]);
// SOI, an APP0 segment, a fill byte, an APP1 segment, then a progressive frame (SOF2): length, precision, height, width.
const jpegHeader = (width: number, height: number) => [0xff, 0xd8, 0xff, 0xe0, 0, 6, 1, 2, 3, 4, 0xff, 0xff, 0xe1, 0, 4, 9, 9, 0xff, 0xc2, 0, 11, 8, height >> 8, height & 0xff, width >> 8, width & 0xff, 3];

const blockSize = (mediaType: string, bytes: number[]) => chatImageSize({ kind: 'block', image: { mediaType, bytes: bytes.length, data: Buffer.from(bytes).toString('base64') } });

test('the size of an image whose bytes are in the reply comes from its png, gif, webp or jpeg header', () => {
	assert.deepEqual(blockSize('image/png', pngHeader(1001, 3)), { width: 1001, height: 3 });
	assert.deepEqual(blockSize('image/gif', gifHeader(640, 480)), { width: 640, height: 480 });
	assert.deepEqual(blockSize('image/webp', vp8(37, 21)), { width: 37, height: 21 }, 'lossy');
	assert.deepEqual(blockSize('image/webp', vp8l(16383, 2)), { width: 16383, height: 2 }, 'lossless');
	assert.deepEqual(blockSize('image/webp', vp8x(20000, 1)), { width: 20000, height: 1 }, 'extended');
	assert.deepEqual(blockSize('image/jpeg', jpegHeader(1920, 1080)), { width: 1920, height: 1080 }, 'past APP segments and a fill byte');
	for (const offset of [0, 1, 2]) {
		const padded = [...pngHeader(5, 7), ...Array.from({ length: offset }, () => 0)];
		assert.deepEqual(blockSize('image/png', padded), { width: 5, height: 7 }, `base64 padding ${offset}`);
	}
});

test('a truncated, malformed or mislabelled header, a zero size or an image without bytes here has no size', () => {
	const truncated: [string, number[]][] = [['image/png', pngHeader(5, 7).slice(0, 23)], ['image/gif', gifHeader(5, 7).slice(0, 9)], ['image/webp', vp8(5, 7).slice(0, 29)], ['image/webp', vp8x(5, 7).slice(0, 26)], ['image/jpeg', jpegHeader(5, 7).slice(0, 24)], ['image/jpeg', jpegHeader(5, 7).slice(0, 12)]];
	for (const [type, bytes] of truncated) assert.equal(blockSize(type, bytes), null, `${type} cut at ${bytes.length} bytes`);
	const malformed: [string, number[]][] = [
		['image/png', [0x88, ...pngHeader(5, 7).slice(1)]],
		['image/png', pngHeader(5, 7).map((byte, index) => (index === 12 ? 0x69 : byte))],
		['image/gif', [...Buffer.from('GIF90a'), 5, 0, 7, 0]],
		['image/webp', webpHeader('VP8 ', [0, 0, 0, 0x9d, 0x01, 0x2b, 5, 0, 7, 0])],
		['image/webp', webpHeader('VP8L', [0x2e, 0, 0, 0, 0])],
		['image/webp', webpHeader('ALPH', [0, 0, 0, 0, 0, 0, 0, 0, 0, 0])],
		['image/jpeg', [0xff, 0xd8, 0xff, 0xda, 0, 4, 0, 0]],
		['image/jpeg', [0xff, 0xd8, 0x00, 0xe0, 0, 4, 0, 0]],
		['image/jpeg', [0xff, 0xd8, 0xff, 0xe0, 0, 1, 0, 0]],
	];
	for (const [type, bytes] of malformed) assert.equal(blockSize(type, bytes), null, `${type}: ${bytes.slice(0, 16).join(' ')}`);
	assert.equal(blockSize('image/jpeg', pngHeader(5, 7)), null, 'png bytes labelled jpeg');
	assert.equal(blockSize('image/svg+xml', pngHeader(5, 7)), null, 'a type the chat never loads');
	assert.equal(blockSize('image/png', pngHeader(0, 7)), null, 'zero width');
	assert.equal(blockSize('image/gif', gifHeader(5, 0)), null, 'zero height');
	assert.equal(chatImageSize({ kind: 'block', image: { mediaType: 'image/png', bytes: 9 } }), null, 'no bytes in this reply');
	assert.equal(chatImageSize({ kind: 'block', image: { mediaType: 'image/png', bytes: 9, data: 'iVBO*w0KGgo=' } }), null, 'not base64');
	assert.equal(chatImageSize({ kind: 'file', plan: 'my-plan', file: 'load.png' }), null, 'a file image: its bytes are not here');
});
