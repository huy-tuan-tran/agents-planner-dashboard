// findConflictMarkers: the marker lines a merge adds, with file and line; markdown and a bare "=======" are left alone. The strings are built at
// runtime so this repo holds no literal marker line.
import assert from 'node:assert/strict';
import { test } from 'bun:test';
import { conflictMarkerMessage, findConflictMarkers } from '@agent-planner/core/domain/conflict-markers.ts';

const mark = (char: string, count = 7) => char.repeat(count);
const diffOf = (file: string, start: number, lines: string[]) => `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n@@ -1,0 +${start},${lines.length} @@\n${lines.map((line) => `+${line}`).join('\n')}\n`;

test('each of the three marker forms in an added line is found with its file and new line number', () => {
	const diff = diffOf('apps/web/public/style.css', 10, ['a {}', `${mark('|')} parent of 751bd09e (x)`, 'b {}', `${mark('<')} HEAD`, `${mark('>')} branch`]);
	assert.deepEqual(findConflictMarkers(diff).map((marker) => [marker.file, marker.line]), [['apps/web/public/style.css', 11], ['apps/web/public/style.css', 13], ['apps/web/public/style.css', 14]]);
});

test('a bare separator line, a marker in markdown, a marker line that was only removed and a longer rule are not hits', () => {
	assert.deepEqual(findConflictMarkers(diffOf('test/fixture.ts', 1, [mark('='), 'Title', mark('=', 5)])), []);
	assert.deepEqual(findConflictMarkers(diffOf('docs/guide.md', 1, [`${mark('<')} HEAD`])), []);
	assert.deepEqual(findConflictMarkers(`diff --git a/x.ts b/x.ts\n--- a/x.ts\n+++ b/x.ts\n@@ -1,1 +0,0 @@\n-${mark('<')} HEAD\n`), []);
	assert.deepEqual(findConflictMarkers(diffOf('x.ts', 1, [`${mark('<', 8)}x`, ` ${mark('<')} indented`])), []);
});

test('the line number follows each hunk of a file, and a deleted file is skipped', () => {
	const diff = `${diffOf('a.ts', 5, ['one', 'two'])}@@ -20,0 +30,2 @@\n+ok\n+${mark('>')} theirs\n` + `diff --git a/gone.ts b/gone.ts\n--- a/gone.ts\n+++ /dev/null\n@@ -1,1 +0,0 @@\n-x\n`;
	assert.deepEqual(findConflictMarkers(diff).map((marker) => [marker.file, marker.line]), [['a.ts', 31]]);
});

test('the refusal names the file and line and says how to fix it on the branch', () => {
	const markers = findConflictMarkers(diffOf('a.css', 3, [`${mark('|')} parent of abc`]));
	const message = conflictMarkerMessage(markers, 'peer-x');
	assert.match(message, /^conflict marker line in the merge: a\.css:3 reads "\|{7} parent of abc"/);
	assert.match(message, /On peer-x, open a\.css, resolve that conflict by hand .* then run merge\.ts again\./);
});
