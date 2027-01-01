// Image attachments on review items: the pure helpers that list, label and resolve them (packages/core/src/storage/attachments.ts).
// The read-only GET route and `pending.ts --attach` run in e2e/review-items/attachments.test.ts.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { ATTACH_MAX_BYTES, attachmentLabel, listAttachments, resolveAttachment } from '@agent-planner/core/storage/attachments.ts';
import { lookupType, statusOf } from '@agent-planner/test-support/results.ts';
import { PNG } from '@agent-planner/test-support/png.ts';

const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-attach-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const ITEM = '20260101-question-attach-me';

describe('helpers', () => {
	test('labels come from the file name; before comes first, then after', () => {
		assert.equal(attachmentLabel('before-old-solid-pills.png'), 'before: old solid pills');
		assert.equal(attachmentLabel('after.png'), 'after');
		assert.equal(attachmentLabel('after_tera_badges.webp'), 'after: tera badges');
		assert.equal(attachmentLabel('screen-2.jpg'), 'screen 2');
		const root = mkdtempSync(path.join(tmp, 'list-'));
		mkdirSync(path.join(root, ITEM));
		for (const name of ['zeta.png', 'after-x.png', 'before-x.png', 'notes.txt', 'evil.svg', '.hidden.png']) writeFileSync(path.join(root, ITEM, name), PNG);
		mkdirSync(path.join(root, 'NOT A VALID ID'));
		writeFileSync(path.join(root, 'NOT A VALID ID', 'a.png'), PNG);
		const listing = listAttachments(root);
		assert.deepEqual(Object.keys(listing), [ITEM]);
		assert.deepEqual(listing[ITEM]?.map((file) => file.name), ['before-x.png', 'after-x.png', 'zeta.png']);
	});

	test('resolveAttachment refuses traversal, wrong types, oversize, symlinks and unknown files', () => {
		const root = mkdtempSync(path.join(tmp, 'resolve-'));
		const secret = path.join(tmp, 'secret.png');
		writeFileSync(secret, PNG);
		mkdirSync(path.join(root, ITEM));
		writeFileSync(path.join(root, ITEM, 'ok.png'), PNG);
		writeFileSync(path.join(root, ITEM, 'big.png'), Buffer.alloc(ATTACH_MAX_BYTES + 1));
		symlinkSync(secret, path.join(root, ITEM, 'link.png'));
		assert.equal(lookupType(resolveAttachment(root, ITEM, 'ok.png')), 'image/png');
		for (const [id, name] of [[ITEM, '../../secret.png'], ['../x', 'ok.png'], [ITEM, 'ok.svg'], [ITEM, 'ok.png/'], [ITEM, 'nope.png'], [ITEM, '.png'], ['', 'ok.png'], [ITEM, undefined]]) {
			assert.equal(statusOf(resolveAttachment(root, id, name)), 404, `${id} ${name}`);
		}
		assert.equal(statusOf(resolveAttachment(root, ITEM, 'big.png')), 413);
		assert.equal(statusOf(resolveAttachment(root, ITEM, 'link.png')), 404, 'a symlink out of the folder is never served');
	});
});
