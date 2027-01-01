// The decisions of a rendered markdown doc (apps/web/ui/docs/doc-blocks.ts): the text a block shows, where each comment sits, which sections fold
// and what the contents list holds.
import assert from 'node:assert/strict';
import { test } from 'bun:test';
import type { Comment } from '@agent-planner/core/types/comments.ts';
import { diffLines } from '../../ui/chat/chat-view.ts';
import { parseMarkdown } from '../../ui/lib/markdown.ts';
import { arrangeComments, assetUrl, blockDomId, blockText, diffFenceHunks, foldKey, isDiffFence, headingTag, isFoldable, isItemLevel, quoteOf, rowQuotes, sectionIndexOf, sectionsOf, showsImage, tocEntries, wholeDocButton } from '../../ui/docs/doc-blocks.ts';
import type { AssetSource } from '../../ui/docs/doc-blocks.ts';

const comment = (fields: Partial<Comment> & { id: string }): Comment => ({ doc: 'a.md', block: 0, quote: '', text: 't', status: 'open', at: '2026-01-01T10:00:00.000Z', ...fields }) as Comment;

const DOC = ['# Title', '', 'First paragraph with `code` and **bold**.', '', '| name | value |', '| --- | --- |', '| one | 1 |', '| two | 2 |', '', '- apple', '- pear', '', '![shot](assets/s.png)', ''].join('\n');
const blocks = parseMarkdown(DOC);
const docAssets: AssetSource = { kind: 'doc', stem: 'a', plan: 'p' };

test('image URLs name the plan that stores the doc, or the shown plan for a review item attachment', () => {
	assert.equal(assetUrl({ kind: 'doc', stem: 'a b', plan: 'other' }, 'x y.png', 'shown'), '/api/assets/other/doc/a%20b/x%20y.png');
	assert.equal(assetUrl({ kind: 'global', stem: 'g' }, 'x.png', 'shown'), '/api/assets/shown/global/g/x.png');
	assert.equal(assetUrl({ kind: 'attachment', stem: 'item' }, 'x.png', 'shown'), '/api/attachments/shown/item/x.png');
});

test('a doc shows assets/ images and a review item attachments/ ones; anything else stays text', () => {
	const image = blocks.find((block) => block.type === 'image');
	assert.ok(image?.type === 'image');
	assert.equal(showsImage(image, docAssets), true);
	assert.equal(showsImage(image, { kind: 'attachment', stem: 'x' }), false, 'an assets/ image in a review item');
	assert.equal(showsImage(image, null), false, 'no source: alt text only');
});

test('the text of a block runs its cells and items together, as the browser reads them back', () => {
	const [heading, paragraph, table, list, image] = blocks;
	assert.equal(blockText(heading!), 'Title');
	assert.equal(blockText(paragraph!), 'First paragraph with code and bold.');
	assert.equal(blockText(table!), 'namevalueone1two2');
	assert.equal(blockText(list!), 'applepear');
	assert.equal(blockText(image!, docAssets), 'shot', 'a shown image reads as its caption');
	assert.equal(blockText(image!, null), 'shot', 'an image left as text shows its alt text in a paragraph');
});

test('a quote is the first 120 characters with whitespace folded', () => {
	assert.equal(quoteOf('  a \n  b\t c '), 'a b c');
	assert.equal(quoteOf('x'.repeat(200)).length, 120);
});

test('a table has a quote per body row and a list one per item; other blocks none', () => {
	assert.deepEqual(rowQuotes(blocks[2]!), ['one1', 'two2']);
	assert.deepEqual(rowQuotes(blocks[3]!), ['apple', 'pear']);
	assert.deepEqual(rowQuotes(blocks[0]!), []);
});

test('headings show two levels smaller, never past h6', () => {
	assert.deepEqual([1, 2, 3, 4, 5, 6].map(headingTag), ['h3', 'h4', 'h5', 'h6', 'h6', 'h6']);
});

test('a block gets an id that names its doc and number', () => {
	assert.equal(blockDomId('20260101-a b.md', 3), 'blk-20260101-a-b-md-3');
});

test('a comment on the whole item: marked whole, or (a review item) unquoted on block 0', () => {
	assert.equal(isItemLevel(comment({ id: '1', whole: true, block: 4 })), true);
	assert.equal(isItemLevel(comment({ id: '1', doc: 'pending:x', block: 0 })), true);
	assert.equal(isItemLevel(comment({ id: '1', doc: 'pending:x', block: 0, quote: 'q' })), false);
	assert.equal(isItemLevel(comment({ id: '1', doc: 'a.md', block: 0 })), false, 'a doc has its own first block');
});

test('the whole-doc button says what it comments on', () => {
	assert.deepEqual(wholeDocButton('a.md'), { key: 'a.md:whole', label: 'Comment on the whole document' });
	assert.equal(wholeDocButton('pending:x').label, 'Comment on this item');
});

test('comments go to their block, table row or list item, the whole item or the orphans', () => {
	const arranged = arrangeComments('a.md', blocks, [
		comment({ id: 'w', whole: true }),
		comment({ id: 'b1', block: 1 }),
		comment({ id: 'moved', block: 9, quote: 'First paragraph with code and bold.' }),
		comment({ id: 'prefix', block: 9, quote: 'First paragraph with code' }),
		comment({ id: 'r2', block: 2, row: 1 }),
		comment({ id: 'l1', block: 3, row: 0 }),
		comment({ id: 'gone', block: 1, quote: 'text that was removed' }),
		comment({ id: 'badrow', block: 2, row: 7 }),
		comment({ id: 'other', doc: 'b.md', block: 1 }),
	]);
	const ids = (list: Comment[]) => list.map((entry) => entry.id);
	assert.deepEqual(ids(arranged.whole), ['w']);
	assert.deepEqual(ids(arranged.byBlock[1]!), ['b1', 'moved', 'prefix'], 'unquoted by number, quoted by text');
	assert.deepEqual(ids(arranged.byRow[2]![1]!), ['r2']);
	assert.deepEqual(ids(arranged.byRow[3]![0]!), ['l1']);
	assert.deepEqual(ids(arranged.orphans), ['gone', 'badrow']);
	assert.deepEqual(ids(arranged.allByBlock[2]!), ['r2', 'badrow'], 'a block counts its row comments, even one whose row is gone');
});

test('a quoted comment never matches a block with no text', () => {
	const empty = parseMarkdown('# \n\nbody');
	const arranged = arrangeComments('a.md', empty, [comment({ id: 'q', block: 5, quote: 'x' })]);
	assert.deepEqual(arranged.orphans.map((entry) => entry.id), ['q']);
});

const LONG = ['# T', '', ...Array.from({ length: 4 }, (_, n) => [`## S${n}`, '', `body ${n}`, '', ...(n === 1 ? ['### Sub', ''] : [])]).flat()].join('\n');

test('## headings start sections that run to the next one', () => {
	const long = parseMarkdown(LONG);
	const sections = sectionsOf(long);
	assert.deepEqual(sections.map((section) => section.title), ['S0', 'S1', 'S2', 'S3']);
	assert.equal(sections[0]?.start, 1);
	assert.equal(sections[0]?.end, sections[1]?.start);
	assert.equal(sections[3]?.end, long.length);
	assert.equal(sectionIndexOf(sections, 0), -1, 'the title is in no section');
	assert.equal(sectionIndexOf(sections, sections[2]!.start + 1), 2);
});

test('folding is offered for four sections, or two in a long doc', () => {
	assert.equal(isFoldable(3, 50), false);
	assert.equal(isFoldable(4, 5), true);
	assert.equal(isFoldable(2, 120), false);
	assert.equal(isFoldable(2, 121), true);
	assert.equal(isFoldable(1, 500), false);
});

test('a fold key names the doc and the section', () => {
	assert.equal(foldKey('a.md', 2), 'a.md#2');
});

test('the contents list holds the ## and ### headings, with the open comments of a ## section', () => {
	const long = parseMarkdown(LONG);
	const sections = sectionsOf(long);
	const allByBlock = long.map((_, index) => (index === sections[1]!.start + 1 ? [comment({ id: 'o' }), comment({ id: 'r', status: 'resolved' })] : []));
	const entries = tocEntries(long, sections, allByBlock);
	assert.deepEqual(entries.map((entry) => [entry.level, entry.text, entry.section, entry.open]), [[2, 'S0', 0, 0], [2, 'S1', 1, 1], [3, 'Sub', 1, 0], [2, 'S2', 2, 0], [2, 'S3', 3, 0]]);
});

test('blockText of a formula is its TeX source, inline or as a block', () => {
	const [paragraph, display] = parseMarkdown('The area is $\\pi r^2$ here.\n\n$$\n\\int_0^1 x\\,dx\n$$');
	assert.equal(blockText(paragraph!), 'The area is \\pi r^2 here.');
	assert.equal(blockText(display!), '\\int_0^1 x\\,dx');
});

test('a diff fence is drawn by the diff viewer: + added, - removed, @@ rows muted, a line with no marker is context, no header row of its own', () => {
	assert.equal(isDiffFence('diff'), true);
	assert.equal(isDiffFence('Patch'), true);
	assert.equal(isDiffFence('ts'), false);
	assert.equal(isDiffFence(''), false);
	const text = ['@@ -1,2 +1,2 @@', '-old', '+new', ' same', '\\ No newline', '@@ cut: more lines in the full diff @@'].join('\n');
	assert.deepEqual(diffLines(diffFenceHunks(text)), [
		{ kind: 'hunk', text: '@@ -1,2 +1,2 @@' },
		{ kind: 'del', text: 'old' },
		{ kind: 'add', text: 'new' },
		{ kind: 'same', text: 'same' },
		{ kind: 'same', text: '\\ No newline' },
		{ kind: 'hunk', text: '@@ cut: more lines in the full diff @@' },
	]);
});
