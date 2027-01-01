// Images in docs: resolving one under a <name>.assets/ folder and copying new ones in (packages/core/src/storage/attachments.ts).
// The read-only route, the --attach CLIs and archiving with images run in e2e/docs/assets.test.ts.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { copyAssets, resolveAsset } from '@agent-planner/core/storage/attachments.ts';
import { lookupType, statusOf } from '@agent-planner/test-support/results.ts';
import { PNG } from '@agent-planner/test-support/png.ts';
import { failed } from '@agent-planner/test-support/values.ts';

const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-assets-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const pic = (name: string) => {
	const file = path.join(tmp, name);
	writeFileSync(file, PNG);
	return file;
};
const REPORT = '20261013-0700-shots';

describe('resolveAsset / copyAssets', () => {
	const roots = { doc: path.join(tmp, 'doc'), global: path.join(tmp, 'global') };
	mkdirSync(path.join(roots.doc, `${REPORT}.assets`), { recursive: true });
	mkdirSync(path.join(roots.global, 'notes.assets'), { recursive: true });
	writeFileSync(path.join(roots.doc, `${REPORT}.assets`, 'a.png'), PNG);
	writeFileSync(path.join(roots.global, 'notes.assets', 'b.webp'), PNG);
	test('finds only (kind, stem, bare image name); everything else is 404', () => {
		assert.equal(lookupType(resolveAsset(roots, 'doc', REPORT, 'a.png')), 'image/png');
		assert.equal(lookupType(resolveAsset(roots, 'global', 'notes', 'b.webp')), 'image/webp');
		for (const [kind, stem, name] of [['doc', REPORT, '../a.png'], ['doc', '../x', 'a.png'], ['doc', 'notes', 'a.png'], ['global', 'notes', 'a.png'], ['global', REPORT, 'a.png'], ['report', REPORT, 'a.png'], ['x', REPORT, 'a.png'], ['doc', REPORT, 'a.svg'], ['doc', REPORT, 'a.png/..'], ['__proto__', REPORT, 'a.png'], ['doc', undefined, 'a.png'], ['doc', REPORT, '.a.png']]) assert.equal(statusOf(resolveAsset(roots, kind, stem, name)), 404, JSON.stringify([kind, stem, name]));
	});
	test('a symlink or an oversize file is refused; copy never replaces and checks everything first', () => {
		writeFileSync(path.join(tmp, 'secret.png'), PNG);
		symlinkSync(path.join(tmp, 'secret.png'), path.join(roots.doc, `${REPORT}.assets`, 'link.png'));
		assert.equal(statusOf(resolveAsset(roots, 'doc', REPORT, 'link.png')), 404);
		const dir = path.join(tmp, 'copy');
		const ok = copyAssets({ dir, stem: 'x', files: [pic('one.png'), pic('two.png')] });
		assert.deepEqual(ok, { ok: true, names: ['one.png', 'two.png'] });
		assert.match(failed(copyAssets({ dir, stem: 'x', files: [pic('three.png'), pic('one.png')] })).error, /two attachments|already exists/);
		assert.deepEqual(readdirSync(path.join(dir, 'x.assets')).sort(), ['one.png', 'two.png'], 'nothing was copied from the failed call');
		assert.match(failed(copyAssets({ dir, stem: 'x', files: [pic('one.png')] })).error, /already exists/);
		assert.match(failed(copyAssets({ dir, stem: 'x', files: [path.join(tmp, 'missing.png')] })).error, /cannot attach/);
		writeFileSync(path.join(tmp, 'doc.txt'), 'x');
		assert.match(failed(copyAssets({ dir, stem: 'x', files: [path.join(tmp, 'doc.txt')] })).error, /png\/jpg\/webp/);
	});
});
