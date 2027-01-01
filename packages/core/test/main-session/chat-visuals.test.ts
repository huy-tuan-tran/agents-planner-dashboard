// A root plan's chat-visuals/ folder (packages/core/src/storage/chat-visuals.ts): which names it may hold, the lookup the server serves by (a
// regular file of the asked kind under its cap, really inside the folder), and `add`'s limits (checked before anything is copied).
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, test } from 'bun:test';
import { CHAT_VISUALS_PER_ADD, CHAT_VISUAL_HTML_MAX_BYTES, CHAT_VISUAL_IMAGE_MAX_BYTES, addChatVisuals, chatVisualKind, chatVisualsDir, resolveChatVisual } from '../../src/storage/chat-visuals.ts';
import { failed } from '@agent-planner/test-support/values.ts';

const tmp = mkdtempSync(path.join(tmpdir(), 'chat-visuals-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

function source(name: string, bytes = 10): string {
	const dir = path.join(tmp, 'source');
	mkdirSync(dir, { recursive: true });
	const file = path.join(dir, name);
	writeFileSync(file, Buffer.alloc(bytes, 65));
	return file;
}

test('a visual is an .html page or a png, jpeg, webp or gif image with a plain name', () => {
	assert.equal(chatVisualKind('flow.html'), 'html');
	assert.equal(chatVisualKind('Load_2.PNG'), 'image');
	for (const name of ['a.jpg', 'a.jpeg', 'a.webp', 'a.gif']) assert.equal(chatVisualKind(name), 'image', name);
	for (const name of ['x.svg', 'x.htm', '.hidden.png', '-x.png', 'a/b.png', '../x.html', `${'a'.repeat(101)}.png`, 'x.png.exe', '']) assert.equal(chatVisualKind(name), null, name);
	assert.equal(chatVisualsDir('/data/plans/alpha'), path.join('/data/plans/alpha', 'chat-visuals'));
});

test('a lookup finds only a regular file of the asked kind, under its cap, really inside the folder', () => {
	const dir = chatVisualsDir(path.join(tmp, 'plan'));
	mkdirSync(dir, { recursive: true });
	writeFileSync(path.join(dir, 'page.html'), '<p>x</p>');
	writeFileSync(path.join(dir, 'shot.png'), 'png');
	writeFileSync(path.join(dir, 'big.html'), Buffer.alloc(CHAT_VISUAL_HTML_MAX_BYTES + 1));
	writeFileSync(path.join(tmp, 'outside.html'), 'secret');
	symlinkSync(path.join(tmp, 'outside.html'), path.join(dir, 'link.html'));
	mkdirSync(path.join(dir, 'folder.html'));
	assert.deepEqual(resolveChatVisual(dir, 'page.html', 'html'), { file: path.join(dir, 'page.html'), size: 8, type: 'text/html; charset=utf-8' });
	assert.deepEqual(resolveChatVisual(dir, 'shot.png', 'image'), { file: path.join(dir, 'shot.png'), size: 3, type: 'image/png' });
	assert.deepEqual(resolveChatVisual(dir, 'shot.png', 'html'), { status: 404, error: 'not found' }, 'an image is never served as a page');
	assert.deepEqual(resolveChatVisual(dir, 'page.html', 'image'), { status: 404, error: 'not found' });
	assert.deepEqual(resolveChatVisual(dir, 'big.html', 'html'), { status: 413, error: 'file too large' });
	for (const name of ['link.html', 'folder.html', 'missing.html', '../outside.html', 42]) assert.deepEqual(resolveChatVisual(dir, name, 'html'), { status: 404, error: 'not found' }, String(name));
});

test('add copies plain names under their caps, at most 8 at once, never replacing a file, and copies nothing when one is refused', () => {
	const dir = chatVisualsDir(path.join(tmp, 'add'));
	const added = addChatVisuals(dir, [source('chart.html'), source('shot.png')]);
	assert.deepEqual(added, { ok: true, names: ['chart.html', 'shot.png'] });
	assert.match(failed(addChatVisuals(dir, [source('new.html'), source('chart.html')])).error, /chat-visuals\/chart\.html already exists/);
	assert.ok(!existsSync(path.join(dir, 'new.html')), 'nothing was copied');
	assert.match(failed(addChatVisuals(dir, [source('page.svg')])).error, /a visual is an \.html, \.png/);
	assert.match(failed(addChatVisuals(dir, [source('huge.html', CHAT_VISUAL_HTML_MAX_BYTES + 1)])).error, /an HTML visual can be at most 512 KB/);
	assert.match(failed(addChatVisuals(dir, [source('huge.png', CHAT_VISUAL_IMAGE_MAX_BYTES + 1)])).error, /an image can be at most 5 MB/);
	assert.match(failed(addChatVisuals(dir, [path.join(tmp, 'nowhere.png')])).error, /not an existing file/);
	const many = Array.from({ length: CHAT_VISUALS_PER_ADD + 1 }, (_, index) => source(`v${index}.png`));
	assert.match(failed(addChatVisuals(dir, many)).error, /at most 8 files per add/);
	assert.match(failed(addChatVisuals(dir, [])).error, /at least one file/);
	assert.deepEqual(readdirSync(dir).sort(), ['chart.html', 'shot.png']);
	assert.equal(addChatVisuals(dir, many.slice(0, CHAT_VISUALS_PER_ADD)).ok, true, 'exactly 8 is fine');
});
