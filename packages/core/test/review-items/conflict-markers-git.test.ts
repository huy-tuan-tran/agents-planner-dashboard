// findConflictMarkers over the diff a real git prints for names it quotes or decorates: an accent, a space, a quote, a backslash, a tab, a newline.
// The marker strings are built at runtime so this repo holds no literal marker line.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, test } from 'bun:test';
import { CONFLICT_DIFF_ARGS, CONFLICT_DIFF_ENV, conflictMarkerMessage, findConflictMarkers } from '@agent-planner/core/domain/conflict-markers.ts';

const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-markers-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const marker = `${'<'.repeat(7)} HEAD`;

/** A new repo with these files staged, and the markers the merge's own git call finds in them. */
function markersOf(name: string, files: Record<string, string | Uint8Array>, config: readonly string[] = []) {
	const repo = path.join(tmp, name);
	mkdirSync(repo);
	const git = (...args: string[]) => {
		const result = spawnSync('git', args, { cwd: repo, encoding: 'utf8', env: { ...process.env, ...CONFLICT_DIFF_ENV } });
		assert.equal(result.status, 0, result.stderr);
		return result.stdout;
	};
	git('init', '-q');
	for (const setting of config) git('config', ...setting.split('='));
	for (const [file, content] of Object.entries(files)) writeFileSync(path.join(repo, file), content);
	git('add', '-A');
	return findConflictMarkers(git(...CONFLICT_DIFF_ARGS));
}

const names = ['café.ts', 'two words.ts', 'say "hi".ts', 'back\\slash.ts', 'tab\there.ts', 'new\nline.ts', 'é "both" é.ts'];

test('a marker is found in a file whose name git quotes or decorates, and the reported name is the real one', () => {
	const found = markersOf('names', Object.fromEntries(names.map((file) => [file, `a\n${marker}\n`])));
	assert.deepEqual(found.map((entry) => entry.file).sort(), [...names].sort());
	assert.ok(found.every((entry) => entry.line === 2));
});

test('the markdown exemption works on the real path', () => {
	assert.deepEqual(markersOf('markdown', Object.fromEntries(['café.md', 'two words.md', 'say "hi".md', 'tab\there.md'].map((file) => [file, `${marker}\n`]))), []);
});

test('a repo whose diff config drops or changes the a/ and b/ prefixes is still scanned', () => {
	for (const [index, setting] of ['diff.noprefix=true', 'diff.mnemonicPrefix=true'].entries()) {
		assert.deepEqual(markersOf(`config-${index}`, { 'a.ts': `${marker}\n`, 'a.md': `${marker}\n` }, [setting]).map((entry) => entry.file), ['a.ts'], setting);
	}
});

test('an added line that looks like a file header does not end the scan of its file', () => {
	assert.deepEqual(markersOf('header', { 'a.ts': `++ /dev/null\n++ b/notes.md\n${marker}\n` }).map((entry) => [entry.file, entry.line]), [['a.ts', 3]]);
});

test('a name that cannot be read is scanned under the row as written, and a control character is shown escaped', () => {
	const diff = `diff --git x y\n+++ "b/broken\\q.md"\n@@ -0,0 +1 @@\n+${marker}\n`;
	assert.deepEqual(findConflictMarkers(diff).map((entry) => entry.file), ['"b/broken\\q.md"']);
	assert.match(conflictMarkerMessage([{ file: 'new\nline.ts', line: 1, text: marker }], 'peer-x'), /"new\\nline\.ts":1 reads/);
});

test('a file git treats as binary is read: a binary or -diff attribute, a NUL byte, bytes that are not UTF-8, a textconv driver that fails', () => {
	const line = `${marker}\n`;
	const files = {
		'.gitattributes': '*.bin binary\n*.nodiff -diff\n*.conv diff=broken\n',
		'a.bin': line,
		'b.nodiff': line,
		'c.conv': line,
		'nul.ts': `a\0b\n${line}`,
		'latin.ts': Buffer.concat([Buffer.from([0xff, 0xfe, 0x80, 0x0a]), Buffer.from(`${'<'.repeat(7)} \xff\n`, 'latin1')]),
	};
	const found = markersOf('binary', files, ['diff.broken.textconv=false']);
	assert.deepEqual(found.map((entry) => entry.file).sort(), ['a.bin', 'b.nodiff', 'c.conv', 'latin.ts', 'nul.ts']);
});

test('a binary file with no marker line is left out of the output, whatever its size', () => {
	const repo = path.join(tmp, 'noise');
	mkdirSync(repo);
	const git = (...args: string[]) => spawnSync('git', args, { cwd: repo, encoding: 'utf8' }).stdout;
	git('init', '-q');
	writeFileSync(path.join(repo, 'big.png'), new Uint8Array(2_000_000).map((_, index) => (index * 31) % 251));
	git('add', '-A');
	assert.equal(git(...CONFLICT_DIFF_ARGS), '');
});
