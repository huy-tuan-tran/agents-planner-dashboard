// What a chat session changed, read from raw transcript records (apps/server/src/chat-changes.ts): Edit and Write results merged per file,
// failures skipped, hostile records ignored.
import assert from 'node:assert/strict';
import { describe, test } from 'bun:test';
import { changesFromTranscript } from '../../src/code-diff/chat-changes.ts';

const REPO = [{ name: 'repo', path: '/work/repo' }];
const edit = (filePath: unknown, lines: unknown, extra: Record<string, unknown> = {}) => JSON.stringify({ type: 'user', timestamp: '2026-01-01T00:00:05.000Z', message: { content: [{ type: 'tool_result', tool_use_id: 't' }] }, toolUseResult: { filePath, structuredPatch: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines }], ...extra } });

describe('changesFromTranscript', () => {
	test('edits merge per file in the order first touched; paths inside the repo are shown relative', () => {
		const records = [
			JSON.stringify({ type: 'user', timestamp: '2026-01-01T00:00:00.000Z', message: { content: 'hi' } }),
			edit('/work/repo/src/a.ts', ['-old', '+new']),
			edit('/work/repo/src/b.ts', ['+only']),
			edit('/work/repo/src/a.ts', [' keep', '+more']),
			edit('/elsewhere/c.ts', ['-x']),
		];
		const { files, firstAt } = changesFromTranscript(records, REPO);
		assert.equal(firstAt, '2026-01-01T00:00:00.000Z');
		assert.deepEqual(files.map((file) => [file.path, file.hunks.length, file.additions, file.deletions]), [['src/a.ts', 2, 2, 1], ['src/b.ts', 1, 1, 0], ['/elsewhere/c.ts', 1, 0, 1]]);
	});

	test('a Write that created a file is all added lines; a second Write replaces the first', () => {
		const create = (content: string) => JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result' }] }, toolUseResult: { type: 'create', filePath: '/work/repo/new.ts', content, structuredPatch: [] } });
		const { files } = changesFromTranscript([create('a\nb\n'), create('c\n')], REPO);
		assert.deepEqual(files.map((file) => [file.path, file.status, file.additions, file.hunks.length, file.hunks[0]?.lines]), [['new.ts', 'added', 1, 1, ['+c']]]);
	});

	test('an edit that failed is not a change', () => {
		const failedEdit = JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', is_error: true }] }, toolUseResult: { filePath: '/work/repo/a.ts', structuredPatch: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-x', '+y'] }] } });
		assert.deepEqual(changesFromTranscript([failedEdit], REPO).files, []);
	});

	test('records of the wrong shape are skipped without throwing', () => {
		const hostile = ['', 'not json', '[]', 'null', '42', '{"toolUseResult":"x"}', '{"toolUseResult":{"filePath":5,"structuredPatch":[]}}', '{"toolUseResult":{"filePath":"","structuredPatch":[{"lines":["+a"]}]}}', edit('/work/repo/a.ts', 'not a list'), edit('/work/repo/a.ts', [1, null, {}]), JSON.stringify({ timestamp: 'not a date' })];
		const { files, firstAt } = changesFromTranscript(hostile, REPO);
		assert.equal(firstAt, '2026-01-01T00:00:05.000Z', 'the first record with a valid timestamp');
		assert.deepEqual(files.map((file) => [file.path, file.additions, file.deletions]), [['a.ts', 0, 0]]);
	});

	test('the file and line limits cut the answer and say so', () => {
		const many = Array.from({ length: 5 }, (_, i) => edit(`/work/repo/f${i}.ts`, ['+x']));
		const byFiles = changesFromTranscript(many, REPO, { maxFiles: 2, maxLines: 100, maxLineLength: 10 });
		assert.deepEqual([byFiles.files.length, byFiles.truncated], [2, true]);
		const byLines = changesFromTranscript([edit('/work/repo/a.ts', Array.from({ length: 30 }, () => '+x'))], REPO, { maxFiles: 5, maxLines: 10, maxLineLength: 10 });
		assert.equal(byLines.truncated, true);
		const longLine = changesFromTranscript([edit('/work/repo/a.ts', [`+${'y'.repeat(100)}`])], REPO, { maxFiles: 5, maxLines: 10, maxLineLength: 10 });
		assert.equal(longLine.files[0]?.hunks[0]?.lines[0]?.length, 10);
	});

	test('a session in a project of several repos: files are grouped by the repo that holds them, paths relative to it, a same path in two repos stays two files', () => {
		const repos = [{ name: 'home', path: '/work/home' }, { name: 'fe', path: '/work/fe' }];
		const records = [edit('/work/home/src/a.ts', ['+h']), edit('/work/fe/src/a.ts', ['+f']), edit('/work/fe/b.ts', ['+b']), edit('/work/other/c.ts', ['+c'])];
		const { files } = changesFromTranscript(records, repos);
		assert.deepEqual(files.map((file) => [file.repo, file.path]), [['home', 'src/a.ts'], ['fe', 'src/a.ts'], ['fe', 'b.ts'], [undefined, '/work/other/c.ts']]);
	});

	test('a project with one repo (or none listed) tags no file with a repo', () => {
		assert.equal(changesFromTranscript([edit('/work/repo/a.ts', ['+x'])], REPO).files[0]?.repo, undefined);
	});

	test('the deepest repo wins when one sits inside another', () => {
		const repos = [{ name: 'home', path: '/work/home' }, { name: 'inner', path: '/work/home/packages/inner' }];
		const { files } = changesFromTranscript([edit('/work/home/packages/inner/x.ts', ['+x']), edit('/work/home/y.ts', ['+y'])], repos);
		assert.deepEqual(files.map((file) => [file.repo, file.path]), [['inner', 'x.ts'], ['home', 'y.ts']]);
	});
});
