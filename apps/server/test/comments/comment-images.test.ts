// Screenshots on comments: content sniffing, saving uploads, claiming them into a comment and resolving them (apps/server/src/comment-images.ts).
// The routes and what the main session gets to see run in e2e/comments/comment-images.test.ts.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { claimUploads, resolveCommentImage, saveUpload, sniffImage } from '../../src/comment-images.ts';
import { PNG } from '@agent-planner/test-support/png.ts';
import type { HttpError } from '@agent-planner/core/types/results.ts';
import { lookupType, statusOf } from '@agent-planner/test-support/results.ts';

const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-comment-images-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(32)]);
// saveUpload answers with the upload or an HttpError (status and error).
const uploadId = (result: { id: string } | HttpError) => {
	assert.ok('id' in result, `expected an upload, got ${JSON.stringify(result)}`);
	return result.id;
};
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 '), Buffer.alloc(16)]);

describe('lib/comment-images', () => {
	test('sniffing trusts the bytes, not the label', () => {
		assert.deepEqual([sniffImage(PNG), sniffImage(JPG), sniffImage(WEBP)], ['image/png', 'image/jpeg', 'image/webp']);
		for (const bad of [Buffer.from('<svg onload=alert(1)>'), Buffer.from('GIF89a'), Buffer.alloc(0), Buffer.from('%PDF-1.4')]) assert.equal(sniffImage(bad), null);
	});
	test('save, claim all-or-nothing, resolve by generated names only', () => {
		const dir = path.join(tmp, 'lib');
		assert.equal(statusOf(saveUpload(dir, Buffer.from('<svg/>'), 'image/png')), 415, 'a png label on svg bytes');
		assert.equal(statusOf(saveUpload(dir, PNG, 'image/gif')), 415);
		assert.equal(statusOf(saveUpload(dir, Buffer.alloc(5 * 1024 * 1024 + 1, 0), 'image/png')), 415);
		const a = uploadId(saveUpload(dir, PNG, 'image/png'));
		const b = uploadId(saveUpload(dir, JPG, 'image/jpeg'));
		assert.equal(statusOf(claimUploads(dir, [a, 'u_nonexistent00000'], 'c_abc123def')), 400, 'one unknown id: nothing is claimed');
		assert.ok(existsSync(path.join(dir, '_uploads', `${a}.png`)));
		assert.deepEqual(claimUploads(dir, [a, b], 'c_abc123def'), { names: ['1.png', '2.jpg'] });
		assert.deepEqual(readdirSync(path.join(dir, 'c_abc123def')).sort(), ['1.png', '2.jpg']);
		assert.equal(statusOf(claimUploads(dir, [a], 'c_other1234')), 400, 'an upload is claimed once');
		assert.equal(statusOf(claimUploads(dir, Array(5).fill(a), 'c_toomany12')), 400, 'at most 4 per comment');
		assert.equal(statusOf(claimUploads(dir, ['../x'], 'c_badid1234')), 400);
		assert.equal(statusOf(claimUploads(dir, [], '../etc')), 400);
		assert.equal(lookupType(resolveCommentImage(dir, 'c_abc123def', '1.png')), 'image/png');
		for (const [id, name] of [['c_abc123def', '../1.png'], ['../lib', '1.png'], ['c_abc123def', '1.svg'], ['c_abc123def', '0.png'], ['c_abc123def', '10.png'], ['c_nope123456', '1.png']]) assert.equal(statusOf(resolveCommentImage(dir, id, name)), 404, `${id}/${name}`);
		writeFileSync(path.join(tmp, 'secret.png'), PNG);
		symlinkSync(path.join(tmp, 'secret.png'), path.join(dir, 'c_abc123def', '3.png'));
		assert.equal(statusOf(resolveCommentImage(dir, 'c_abc123def', '3.png')), 404, 'a symlink is refused');
	});
});
