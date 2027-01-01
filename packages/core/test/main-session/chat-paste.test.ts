// Images pasted into the Main session chat (storage/chat-paste.ts): the type is read from the bytes, the name is the content hash, the folder is
// the data folder's, and the line typed into a terminal session is one line with an [image: <absolute path>] token per image.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { PNG } from '@agent-planner/test-support/png.ts';
import { statusOf } from '@agent-planner/test-support/results.ts';
import { CHAT_PASTE_MAX_BYTES, chatPastePath, imageToken, saveChatPaste, sniffChatImage, splitImageTokens, withImageTokens } from '../../src/storage/chat-paste.ts';
import { listAttachments, resolveAttachment } from '../../src/storage/attachments.ts';

const tmp = mkdtempSync(path.join(tmpdir(), 'chat-paste-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe('sniffChatImage', () => {
	test('reads png, jpeg, webp and gif from the first bytes, and nothing else', () => {
		assert.equal(sniffChatImage(PNG), 'image/png');
		assert.equal(sniffChatImage(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0])), 'image/jpeg');
		assert.equal(sniffChatImage(Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP')])), 'image/webp');
		assert.equal(sniffChatImage(Buffer.from('GIF87a....')), 'image/gif');
		assert.equal(sniffChatImage(Buffer.from('GIF89a....')), 'image/gif');
		for (const bytes of ['<svg xmlns="http://www.w3.org/2000/svg"/>', '<html><script>1</script>', 'GIF8x', 'RIFF....WAVE', '']) assert.equal(sniffChatImage(Buffer.from(bytes)), null, bytes);
	});
});

describe('saveChatPaste', () => {
	test('stores the bytes as <hash>.<ext> under chat-paste/, once per content, and refuses a non-image and an oversize one', () => {
		const saved = saveChatPaste(tmp, PNG);
		assert.ok(!('error' in saved));
		assert.match(saved.name, /^[0-9a-f]{32}\.png$/);
		assert.equal(saved.file, path.join(tmp, 'chat-paste', saved.name));
		assert.ok(existsSync(saved.file));
		const again = saveChatPaste(tmp, PNG);
		assert.ok(!('error' in again) && again.name === saved.name);
		assert.equal(readdirSync(path.join(tmp, 'chat-paste')).length, 1, 'the same bytes are one file');
		assert.equal(statusOf(saveChatPaste(tmp, Buffer.from('<svg onload=alert(1)>'))), 415);
		assert.equal(statusOf(saveChatPaste(tmp, Buffer.concat([PNG, Buffer.alloc(CHAT_PASTE_MAX_BYTES)]))), 413);
		assert.equal(readdirSync(path.join(tmp, 'chat-paste')).length, 1, 'a refused image leaves no file');
	});

	test('the stored file is found by its name only, and the attachments route reads it but the review listing does not', () => {
		const saved = saveChatPaste(tmp, PNG);
		assert.ok(!('error' in saved));
		assert.equal(chatPastePath(tmp, saved.name), saved.file);
		for (const name of ['../x.png', `${'a'.repeat(32)}.png`, `${saved.name}/..`, 'x.png', 42, undefined]) assert.equal(chatPastePath(tmp, name), null, String(name));
		assert.equal(resolveAttachment(tmp, 'chat-paste', saved.name).hasOwnProperty('file'), true);
		assert.equal(statusOf(resolveAttachment(tmp, 'chat-paste', 'plain.png')), 404, 'only hash names under chat-paste');
		assert.deepEqual(listAttachments(tmp), {});
	});
});

describe('the line typed into a terminal session', () => {
	test('is the text, then one token per image, on one line', () => {
		assert.equal(imageToken('/data/chat-paste/a.png'), '[image: /data/chat-paste/a.png]');
		assert.equal(withImageTokens('look', ['/d/chat-paste/a.png', '/d/chat-paste/b.jpg']), 'look [image: /d/chat-paste/a.png] [image: /d/chat-paste/b.jpg]');
		assert.equal(withImageTokens('', ['/d/chat-paste/a.png']), '[image: /d/chat-paste/a.png]');
		assert.equal(withImageTokens('just text', []), 'just text');
		assert.ok(!withImageTokens('a', ['/d/chat-paste/a.png', '/d/chat-paste/b.png']).includes('\n'));
	});

	test('splitImageTokens takes the tokens off a row and gives their names back; other brackets stay', () => {
		const a = `${'1'.repeat(32)}.png`;
		const b = `${'2'.repeat(32)}.webp`;
		assert.deepEqual(splitImageTokens(withImageTokens('what is this', [`/data/attachments/chat-paste/${a}`, `/data/attachments/chat-paste/${b}`])), { text: 'what is this', names: [a, b] });
		assert.deepEqual(splitImageTokens(`[image: /d/chat-paste/${a}]`), { text: '', names: [a] });
		const plain = 'see [image: /etc/passwd] and [image: /d/chat-paste/../x.png]';
		assert.deepEqual(splitImageTokens(plain), { text: plain, names: [] }, 'a token that is not a stored name is only text');
	});
});
