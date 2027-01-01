// The diff reader and the commit list parser: both read text a commit or a hand-edited file can fill with anything.
import assert from 'node:assert/strict';
import { describe, test } from 'bun:test';
import { parseCommitRefs } from '@agent-planner/core/domain/commit-refs.ts';
import { parseNumstat, parseUnifiedDiff, unquoteGitPath } from '../../src/code-diff/unified-diff.ts';
import { defined } from '@agent-planner/test-support/values.ts';

const SIMPLE = `diff --git a/src/a.ts b/src/a.ts
index 111..222 100644
--- a/src/a.ts
+++ b/src/a.ts
@@ -1,3 +1,4 @@
 keep
-old
+new
+extra
 tail
@@ -20 +21 @@ function x() {
-gone
+here
`;

describe('parseUnifiedDiff', () => {
	test('a modified file: hunks, counts from the lines read', () => {
		const { files, truncated } = parseUnifiedDiff(SIMPLE);
		assert.equal(truncated, false);
		const file = defined(files[0], 'file');
		assert.deepEqual([file.path, file.oldPath, file.status, file.additions, file.deletions, file.binary], ['src/a.ts', null, 'modified', 3, 2, false]);
		assert.deepEqual(file.hunks.map((hunk) => [hunk.oldStart, hunk.oldLines, hunk.newStart, hunk.newLines]), [[1, 3, 1, 4], [20, 1, 21, 1]]);
		assert.deepEqual(file.hunks[0]?.lines, [' keep', '-old', '+new', '+extra', ' tail']);
	});

	test('added, deleted, renamed and mode-only files', () => {
		const text = `diff --git a/new.ts b/new.ts
new file mode 100644
--- /dev/null
+++ b/new.ts
@@ -0,0 +1,2 @@
+one
+two
diff --git a/dead.ts b/dead.ts
deleted file mode 100644
--- a/dead.ts
+++ /dev/null
@@ -1 +0,0 @@
-bye
diff --git a/from.ts b/to.ts
similarity index 90%
rename from from.ts
rename to to.ts
diff --git a/run.sh b/run.sh
old mode 100644
new mode 100755
`;
		const { files } = parseUnifiedDiff(text);
		assert.deepEqual(files.map((file) => [file.path, file.oldPath, file.status, file.additions, file.deletions]), [['new.ts', null, 'added', 2, 0], ['dead.ts', null, 'deleted', 0, 1], ['to.ts', 'from.ts', 'renamed', 0, 0], ['run.sh', null, 'modified', 0, 0]]);
	});

	test('binary files have a flag and no hunks', () => {
		const { files } = parseUnifiedDiff('diff --git a/x.png b/x.png\nindex 1..2 100644\nBinary files a/x.png and b/x.png differ\ndiff --git a/y.bin b/y.bin\nGIT binary patch\nliteral 3\nKc${NcM3o1V\n\nliteral 0\nHcmV?d00001\n\n');
		assert.deepEqual(files.map((file) => [file.path, file.binary, file.hunks.length]), [['x.png', true, 0], ['y.bin', true, 0]]);
	});

	test('"\\ No newline at end of file" stays with its hunk and is not counted as a change', () => {
		const { files } = parseUnifiedDiff('diff --git a/f b/f\n--- a/f\n+++ b/f\n@@ -1 +1 @@\n-a\n\\ No newline at end of file\n+b\n\\ No newline at end of file\n');
		const file = defined(files[0], 'file');
		assert.deepEqual(file.hunks[0]?.lines, ['-a', '\\ No newline at end of file', '+b', '\\ No newline at end of file']);
		assert.deepEqual([file.additions, file.deletions], [1, 1]);
	});

	test('CRLF line ends are dropped from every line', () => {
		const { files } = parseUnifiedDiff('diff --git a/f b/f\r\n--- a/f\r\n+++ b/f\r\n@@ -1 +1 @@\r\n-a\r\n+b\r\n');
		assert.deepEqual(files[0]?.hunks[0]?.lines, ['-a', '+b']);
		assert.equal(files[0]?.path, 'f');
	});

	test('paths with spaces, quotes and non-ascii characters', () => {
		const { files } = parseUnifiedDiff(`diff --git a/my dir/a b.ts b/my dir/a b.ts
--- a/my dir/a b.ts
+++ b/my dir/a b.ts
@@ -1 +1 @@
-x
+y
diff --git "a/q\\"uote.ts" "b/q\\"uote.ts"
--- "a/q\\"uote.ts"
+++ "b/q\\"uote.ts"
@@ -1 +1 @@
-x
+y
diff --git "a/caf\\303\\251.ts" "b/caf\\303\\251.ts"
--- "a/caf\\303\\251.ts"
+++ "b/caf\\303\\251.ts"
@@ -1 +1 @@
-x
+y
diff --git a/old name.ts b/new name.ts
similarity index 100%
rename from old name.ts
rename to new name.ts
`);
		assert.deepEqual(files.map((file) => [file.path, file.oldPath]), [['my dir/a b.ts', null], ['q"uote.ts', null], ['café.ts', null], ['new name.ts', 'old name.ts']]);
		assert.equal(unquoteGitPath('"tab\\there\\\\"'), 'tab\there\\');
		assert.equal(unquoteGitPath('plain'), 'plain');
	});

	test('a changed line that looks like a header is content, not a new file', () => {
		const { files } = parseUnifiedDiff('diff --git a/f b/f\n--- a/f\n+++ b/f\n@@ -1,2 +1,3 @@\n-diff --git a/evil b/evil\n+--- a/evil\n context\n+++ b/evil\n');
		assert.equal(files.length, 1);
		assert.equal(files[0]?.path, 'f');
		assert.deepEqual(files[0]?.hunks[0]?.lines, ['-diff --git a/evil b/evil', '+--- a/evil', ' context', '+++ b/evil']);
	});

	test('a header that counts too many lines ends at the next header; too few leaves the stray lines out', () => {
		const lies = parseUnifiedDiff('diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -1,99 +1,99 @@\n-x\n+y\ndiff --git a/b b/b\n--- a/b\n+++ b/b\n@@ -1 +1 @@\n-p\n+q\n');
		assert.deepEqual(lies.files.map((file) => [file.path, file.additions, file.hunks[0]?.lines.length]), [['a', 1, 2], ['b', 1, 2]]);
		const short = parseUnifiedDiff('diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -1 +1 @@\n-x\n+y\n+stray\n-stray\n');
		assert.deepEqual([short.files[0]?.additions, short.files[0]?.deletions, short.files[0]?.hunks[0]?.lines], [1, 1, ['-x', '+y']]);
	});

	test('malformed input never throws and yields only what it understood', () => {
		for (const text of ['', '\n\n', 'garbage', 'diff --git', 'diff --git a b', '@@ -1 +1 @@\n-x', 'diff --git a/f b/f\n@@ -x +y @@\n', 'diff --git a/f b/f\n@@ -99999999999999 +1 @@\n-x\n', '\0\0\0', 'diff --git "a/unterminated b/x\n']) {
			const { files } = parseUnifiedDiff(text);
			assert.equal(Array.isArray(files), true, JSON.stringify(text));
		}
		assert.deepEqual(parseUnifiedDiff('@@ -1 +1 @@\n-x\n+y\n').files, [], 'a hunk with no file is dropped');
	});

	test('huge counts in a header allocate nothing', () => {
		const { files } = parseUnifiedDiff('diff --git a/f b/f\n--- a/f\n+++ b/f\n@@ -1,999999999 +1,999999999 @@\n-a\n+b\n');
		assert.equal(files[0]?.hunks[0]?.oldLines, 999999999);
		assert.equal(files[0]?.hunks[0]?.lines.length, 2);
	});

	test('the file and line limits mark the result truncated', () => {
		const many = Array.from({ length: 5 }, (_, i) => `diff --git a/f${i} b/f${i}\n--- a/f${i}\n+++ b/f${i}\n@@ -1 +1 @@\n-a\n+b\n`).join('');
		const byFiles = parseUnifiedDiff(many, { maxFiles: 2, maxLines: 100, maxLineLength: 50 });
		assert.deepEqual([byFiles.files.length, byFiles.truncated], [2, true]);
		const body = Array.from({ length: 50 }, (_, i) => `+line ${i}`).join('\n');
		const byLines = parseUnifiedDiff(`diff --git a/f b/f\n--- a/f\n+++ b/f\n@@ -0,0 +1,50 @@\n${body}\n`, { maxFiles: 10, maxLines: 10, maxLineLength: 50 });
		assert.deepEqual([byLines.files[0]?.hunks[0]?.lines.length, byLines.truncated], [10, true]);
		const long = parseUnifiedDiff(`diff --git a/f b/f\n--- a/f\n+++ b/f\n@@ -0,0 +1 @@\n+${'x'.repeat(500)}\n`, { maxFiles: 10, maxLines: 10, maxLineLength: 50 });
		assert.equal(long.files[0]?.hunks[0]?.lines[0]?.length, 50);
	});

	test('a path of any length is cut', () => {
		const { files } = parseUnifiedDiff(`diff --git a/${'p'.repeat(5000)} b/${'p'.repeat(5000)}\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n+b\n`);
		assert.equal(files[0]?.path.length, 1024);
	});
});

describe('parseNumstat', () => {
	test('counts, binary files and paths with tabs and spaces', () => {
		const { files } = parseNumstat('3\t1\tsrc/a.ts\0-\t-\timg.png\0' + '0\t2\tmy file.ts\0garbage\0');
		assert.deepEqual(files.map((file) => [file.path, file.additions, file.deletions, file.binary, file.hunks.length]), [['src/a.ts', 3, 1, false, 0], ['img.png', 0, 0, true, 0], ['my file.ts', 0, 2, false, 0]]);
	});

	test('the file limit marks it truncated', () => {
		const text = Array.from({ length: 5 }, (_, i) => `1\t1\tf${i}\0`).join('');
		assert.deepEqual([parseNumstat(text, { maxFiles: 3, maxLines: 1, maxLineLength: 1 }).files.length, parseNumstat(text, { maxFiles: 3, maxLines: 1, maxLineLength: 1 }).truncated], [3, true]);
	});
});

describe('parseCommitRefs', () => {
	test('a list and a range', () => {
		assert.deepEqual(parseCommitRefs('abc1234,abc1234,def5678'), { ok: true, refs: { kind: 'list', shas: ['abc1234', 'def5678'] } });
		assert.deepEqual(parseCommitRefs(' abc1234..def5678 '), { ok: true, refs: { kind: 'range', from: 'abc1234', to: 'def5678' } });
	});

	test('everything else is refused', () => {
		for (const bad of ['', 'abc123', 'ABC1234', 'abc1234...def5678', 'abc1234..', '..def5678', 'abc1234..def5678..abc1234', 'abc1234, def5678', 'HEAD', 'HEAD~1', '--output=/tmp/x', 'abc1234;rm -rf', `${'a'.repeat(41)}`, 'abc1234,', ',abc1234', Array.from({ length: 51 }, (_, i) => (1000000 + i).toString(16).padStart(7, '0')).join(',')]) {
			assert.equal(parseCommitRefs(bad).ok, false, bad);
		}
	});
});
