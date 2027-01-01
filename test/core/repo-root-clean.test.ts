// A worker's temp file or screenshot left in the repo root reads as a real file (imp-37):
// temp files belong in the scratchpad, never the repo.
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'bun:test';

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

test('no untracked .tmp-* file or screenshot sits in the repo root', () => {
	const status = Bun.spawnSync(['git', 'status', '--porcelain', '--untracked-files=normal'], { cwd: repoRoot });
	assert.equal(status.exitCode, 0, status.stderr.toString());
	const stray = status.stdout
		.toString()
		.split('\n')
		.filter((line) => line.startsWith('?? '))
		.map((line) => line.slice(3).replace(/^"|"$/g, ''))
		.filter((file) => !file.includes('/') && (file.startsWith('.tmp-') || /\.(png|jpe?g)$/i.test(file)));
	assert.deepEqual(stray, [], 'move these to the scratchpad or $TMPDIR, never the repo root');
});
