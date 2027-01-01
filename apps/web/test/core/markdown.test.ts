import assert from 'node:assert/strict';
import { test } from 'bun:test';
import { parseInline, parseMarkdown, splitTableRow, summaryOf } from '../../ui/lib/markdown.ts';
import type { InlinePart, MarkdownBlock } from '../../ui/lib/markdown.ts';

const text = (parts: InlinePart[]) => parts.map((part) => part.value).join('');

type BlockOf<Kind extends MarkdownBlock['type']> = Extract<MarkdownBlock, { type: Kind }>;
const isBlockOf = <Kind extends MarkdownBlock['type']>(block: MarkdownBlock | undefined, type: Kind): block is BlockOf<Kind> => block?.type === type;

/** The block, if it is one of this type; a failed test showing what it is otherwise. */
function asBlock<Kind extends MarkdownBlock['type']>(block: MarkdownBlock | undefined, type: Kind): BlockOf<Kind> {
	assert.ok(isBlockOf(block, type), `expected a ${type} block, got ${JSON.stringify(block)}`);
	return block;
}

test('inline code and bold are tokenised, everything else stays text', () => {
	assert.deepEqual(parseInline('a `b` **c** d'), [
		{ type: 'text', value: 'a ' },
		{ type: 'code', value: 'b' },
		{ type: 'text', value: ' ' },
		{ type: 'strong', value: 'c' },
		{ type: 'text', value: ' d' },
	]);
});

test('markup in text is never interpreted: html stays a literal string', () => {
	const block = asBlock(parseMarkdown('<img src=x onerror=alert(1)> **ok**')[0], 'paragraph');
	assert.equal(block.type, 'paragraph');
	assert.equal(block.inline[0]?.type, 'text');
	assert.match(block.inline[0]?.value ?? '', /^<img/);
});

test('splitTableRow trims cells and outer pipes', () => {
	assert.deepEqual(splitTableRow('| a | b |  c|'), ['a', 'b', 'c']);
});

test('table: head, separator, body rows; stops at first non-table line', () => {
	const blocks = parseMarkdown('| H1 | H2 |\n|----|:--:|\n| a | `b` |\n| c | d |\n\nafter');
	assert.equal(blocks.length, 2);
	const [first, after] = blocks;
	const table = asBlock(first, 'table');
	assert.equal(table.type, 'table');
	assert.deepEqual(table.head.map(text), ['H1', 'H2']);
	assert.equal(table.rows.length, 2);
	assert.equal(table.rows[0]?.[1]?.[0]?.type, 'code');
	assert.equal(after?.type, 'paragraph');
});

test('a pipe line without a separator row is a paragraph-ish line, not a table', () => {
	assert.notEqual(parseMarkdown('| not | a table |')[0]?.type, 'table');
});

test('bullet lists group consecutive items with - or *', () => {
	const [first, para] = parseMarkdown('- one\n* two\n  - three\n\ntext');
	const list = asBlock(first, 'list');
	assert.equal(list.type, 'list');
	assert.deepEqual(list.items.map(text), ['one', 'two', 'three']);
	assert.equal(para?.type, 'paragraph');
});

test('headings carry their level; quotes join lines; paragraphs join lines', () => {
	const blocks = parseMarkdown('## Title\n> a\n> b\nline one\nline two');
	assert.deepEqual(blocks.map((block) => block.type), ['heading', 'quote', 'paragraph']);
	assert.equal(asBlock(blocks[0], 'heading').level, 2);
	assert.equal(text(asBlock(blocks[1], 'quote').inline), 'a b');
	assert.equal(text(asBlock(blocks[2], 'paragraph').inline), 'line one line two');
});

test('empty input yields no blocks', () => {
	assert.deepEqual(parseMarkdown(''), []);
});

test('numbered lists become ordered lists, separate from bullet lists and from following paragraphs', () => {
	const blocks = parseMarkdown('## Options\n1. **First** thing `x`\n2. Second thing\n3) Third\nAlso a note.\n- a bullet');
	assert.deepEqual(blocks.map((block) => block.type), ['heading', 'list', 'paragraph', 'list']);
	const numbered = asBlock(blocks[1], 'list');
	assert.equal(numbered.ordered, true);
	assert.deepEqual(numbered.items.map(text), ['First thing x', 'Second thing', 'Third']);
	assert.equal(numbered.items[0]?.[0]?.type, 'strong');
	assert.equal(asBlock(blocks[3], 'list').ordered, false);
});

test('blocks carry 1-based source line ranges', () => {
	const blocks = parseMarkdown('# T\n\npara a\npara b\n\n- x\n- y');
	assert.deepEqual(blocks.map((block) => [block.line, block.endLine]), [[1, 1], [3, 4], [6, 7]]);
});

test('an image is a block of its own, only as `![alt](assets/<bare file name>)`; anything else stays plain text', () => {
	const blocks = parseMarkdown('Intro\n![Home screen](assets/before-home.png)\n![x](https://evil.example/x.png)\n![y](assets/../x.png)\n![z](assets/sub/z.png)\n![w](assets/a b.png)\n![svg](assets/x.svg)\n\n  ![ok](assets/after.JPG)  ');
	assert.deepEqual(blocks.map((block) => block.type), ['paragraph', 'image', 'paragraph', 'image']);
	const image = asBlock(blocks[1], 'image');
	assert.deepEqual([image.file, image.alt, asBlock(blocks[3], 'image').file], ['before-home.png', 'Home screen', 'after.JPG']);
	assert.equal(asBlock(blocks[2], 'paragraph').inline.map((part) => part.value).join(''), '![x](https://evil.example/x.png) ![y](assets/../x.png) ![z](assets/sub/z.png) ![w](assets/a b.png) ![svg](assets/x.svg)', 'rejected lines are kept as text, never dropped');
	assert.equal(image.inline[0]?.value, 'Home screen', 'readers that only know text blocks still show the alt text');
});

test('an image under attachments/ is a review item image; assets/ and attachments/ are told apart', () => {
	const blocks = parseMarkdown('![A](attachments/before-a.png)\n![B](assets/b.png)\n![C](other/c.png)\n![D](attachments/../d.png)');
	assert.deepEqual(blocks.map((block) => (block.type === 'image' ? [block.type, block.source, block.file] : [block.type, '', ''])), [['image', 'attachments', 'before-a.png'], ['image', 'assets', 'b.png'], ['paragraph', '', '']]);
});

test('summaryOf: the Summary section, else the first paragraph, plain and bounded', () => {
	assert.equal(summaryOf('# T\n\nIntro line.\n\n## Summary\n\nThe **verdict** is `ok`.\nSecond line.\n\n## More\n\nx'), 'The verdict is ok. Second line.');
	assert.equal(summaryOf('# T\n\nFirst para.\n\nSecond para.'), 'First para.');
	assert.equal(summaryOf(''), '(no summary)');
	assert.equal(summaryOf(`## Summary\n\n${'word '.repeat(100)}`).length, 240);
	assert.ok(summaryOf(`## Summary\n\n${'word '.repeat(100)}`, 50).endsWith('...'));
});

test('fenced code blocks stay verbatim, even with markdown-looking lines inside', () => {
	const blocks = parseMarkdown(['Before', '```', '┌── box ──┐', '- not a list', '| not | a table |', '# not a heading', '└──────┘', '```', 'After', '~~~js', 'unterminated', 'tail'].join('\n'));
	assert.deepEqual(blocks.map((block) => block.type), ['paragraph', 'code', 'paragraph', 'code']);
	const fenced = asBlock(blocks[1], 'code');
	assert.equal(fenced.text, '┌── box ──┐\n- not a list\n| not | a table |\n# not a heading\n└──────┘');
	assert.deepEqual([fenced.line, fenced.endLine], [2, 8]);
	const unterminated = asBlock(blocks[3], 'code');
	assert.equal(unterminated.lang, 'js');
	assert.equal(unterminated.text, 'unterminated\ntail');
});

test('HTML comment markers are not content, and line numbers still count them', () => {
	const blocks = parseMarkdown(['Intro', '<!-- plan:phase:Phase 5 -->', '| # | Task |', '|---|---|', '| 1 | a |', '<!-- /plan:phase -->', '<!--', 'multi', '-->', 'After'].join('\n'));
	assert.deepEqual(blocks.map((block) => block.type), ['paragraph', 'table', 'paragraph']);
	assert.deepEqual([blocks[1]?.line, blocks[1]?.endLine, blocks[2]?.line], [3, 5, 10]);
});

test('inline code: a command with <id>, double backticks, and a pipe inside a table cell', () => {
	assert.deepEqual(parseInline('Run `claude --resume <id>` now').map((part) => [part.type, part.value]), [['text', 'Run '], ['code', 'claude --resume <id>'], ['text', ' now']]);
	assert.deepEqual(parseInline('Use ``a ` b`` or **bold**').map((part) => [part.type, part.value]), [['text', 'Use '], ['code', 'a ` b'], ['text', ' or '], ['strong', 'bold']]);
	const table = asBlock(parseMarkdown('| cmd | note |\n|---|---|\n| `a | b` | ok |')[0], 'table');
	assert.deepEqual(table.rows[0]?.map((cell) => cell.map((part) => [part.type, part.value])), [[['code', 'a | b']], [['text', 'ok']]]);
});

// --- math -----------------------------------------------------------------------

const shape = (parts: InlinePart[]) => parts.map((part) => [part.type, part.value, ...(part.display ? ['display'] : [])]);

test('math: $...$, $$...$$ and \\(...\\) are math parts; the source is kept as written (trimmed)', () => {
	assert.deepEqual(shape(parseInline('Let $x^2$ and $$\\frac{a}{b}$$ and \\(y_1\\) hold')), [['text', 'Let '], ['math', 'x^2'], ['text', ' and '], ['math', '\\frac{a}{b}', 'display'], ['text', ' and '], ['math', 'y_1'], ['text', ' hold']]);
	assert.deepEqual(shape(parseInline('$a$$b$')), [['math', 'a'], ['math', 'b']]);
});

test('math: the pandoc rule keeps prices and plain dollars as text', () => {
	for (const plain of ['It costs $5 and $10 in all', 'Between $5-$10 only', 'a $ b $ c', 'one $ alone', '$ x$', 'cost: $5. Then $10.']) assert.deepEqual(shape(parseInline(plain)), [['text', plain]], plain);
	assert.deepEqual(shape(parseInline('$5 and $x$')), [['text', '$5 and '], ['math', 'x']]);
});

test('math: code spans win, and a $ in one is code', () => {
	assert.deepEqual(shape(parseInline('run `echo $HOME` and `$x$` then $y$')), [['text', 'run '], ['code', 'echo $HOME'], ['text', ' and '], ['code', '$x$'], ['text', ' then '], ['math', 'y']]);
	assert.deepEqual(shape(parseInline('costs $5 and `$HOME` is set')), [['text', 'costs $5 and '], ['code', '$HOME'], ['text', ' is set']]);
});

test('math: \\$ is a plain dollar, joined with the text around it', () => {
	assert.deepEqual(shape(parseInline('pay \\$5 and \\$10')), [['text', 'pay $5 and $10']]);
	assert.deepEqual(shape(parseInline('$a\\$b$ and \\$')), [['math', 'a\\$b'], ['text', ' and $']]);
});

test('math: a body is at most 1000 characters, and an unclosed $ stays text', () => {
	assert.deepEqual(shape(parseInline(`$${'x'.repeat(1000)}$`)).map((part) => part[0]), ['math']);
	assert.deepEqual(shape(parseInline(`$${'x'.repeat(1001)}$`)).map((part) => part[0]), ['text']);
	assert.deepEqual(shape(parseInline('an open $x and more')), [['text', 'an open $x and more']]);
});

test('math: inside **bold** stays text (a known limit)', () => {
	assert.deepEqual(shape(parseInline('**bold $x$ here**')), [['strong', 'bold $x$ here']]);
});

test('math: shell text and prices stay text, real formulas next to punctuation are math', () => {
	for (const plain of ['PATH=$HOME/bin:$PATH', 'echo $HOME/$USER', '$A:$B', 'pay $100/$mo', 'from $5/$10', 'a $b$c d']) assert.deepEqual(shape(parseInline(plain)), [['text', plain]], plain);
	assert.deepEqual(shape(parseInline('so $x$.')), [['text', 'so '], ['math', 'x'], ['text', '.']]);
	assert.deepEqual(shape(parseInline('$a$, $b$')), [['math', 'a'], ['text', ', '], ['math', 'b']]);
	assert.deepEqual(shape(parseInline('($x$)')), [['text', '('], ['math', 'x'], ['text', ')']]);
});

test('table: a | inside a $ or \\( span stays in its cell, and a GFM \\| is a | in the cell', () => {
	assert.deepEqual(splitTableRow('| $|x|$ | $a \\| b$ | \\(|y|\\) | plain \\| pipe | `a | b` |'), ['$|x|$', '$a | b$', '\\(|y|\\)', 'plain | pipe', '`a | b`']);
	const table = asBlock(parseMarkdown('| f | g |\n|---|---|\n| $|x|$ | $a \\| b$ |')[0], 'table');
	assert.deepEqual(table.rows[0]?.map((cell) => shape(cell)), [[['math', '|x|']], [['math', 'a | b']]]);
	assert.deepEqual(splitTableRow('| $5 | $6 |'), ['$5', '$6']);
});

test('math budget: past 100 spans or 20000 characters of TeX in one document, math stays text', () => {
	const many = Array.from({ length: 150 }, (_, n) => `$x${n}$`).join(' ');
	const parts = asBlock(parseMarkdown(many)[0], 'paragraph').inline;
	assert.equal(parts.filter((part) => part.type === 'math').length, 100);
	assert.ok(text(parts).endsWith('$x149$'));
	const long = Array.from({ length: 30 }, () => `$${'a'.repeat(900)}$`).join('\n\n');
	const blocks = parseMarkdown(long);
	assert.equal(blocks.flatMap((block) => (block.type === 'paragraph' ? block.inline : [])).filter((part) => part.type === 'math').length, 22);
	const display = parseMarkdown(Array.from({ length: 105 }, () => '$$\nx\n$$').join('\n'));
	assert.equal(display.filter((block) => block.type === 'math').length, 100);
	assert.ok(display.slice(100).every((block) => block.type === 'paragraph'));
	assert.equal(parseMarkdown(Array.from({ length: 105 }, () => '```math\nx\n```').join('\n')).filter((block) => block.type === 'code').length, 5);
	// A separate call has its own budget.
	assert.equal(asBlock(parseMarkdown('$x$')[0], 'paragraph').inline[0]?.type, 'math');
});

test('math: a long line of unclosed \\( opens is scanned in linear time', () => {
	const started = performance.now();
	parseInline('\\('.repeat(100000));
	parseInline('\\('.repeat(50000) + '\\)');
	assert.ok(performance.now() - started < 1000, 'no quadratic scan');
	assert.deepEqual(shape(parseInline('\\(\\(x\\)')), [['text', '\\('], ['math', 'x']]);
});

test('math block: a ```math fence, a $$ block and a \\[ block, with the source kept in inline', () => {
	const blocks = parseMarkdown(['Before', '```math', 'a^2 + b^2', '= c^2', '```', '$$', '\\int_0^1 x\\,dx', '$$', '\\[ E = mc^2 \\]', '$$ x $$', 'After'].join('\n'));
	assert.deepEqual(blocks.map((block) => block.type), ['paragraph', 'math', 'math', 'math', 'math', 'paragraph']);
	assert.deepEqual(blocks.slice(1, 5).map((block) => asBlock(block, 'math').source), ['a^2 + b^2\n= c^2', '\\int_0^1 x\\,dx', 'E = mc^2', 'x']);
	const fenced = asBlock(blocks[1], 'math');
	assert.deepEqual(fenced.inline, [{ type: 'text', value: 'a^2 + b^2\n= c^2' }]);
	assert.deepEqual([fenced.line, fenced.endLine], [2, 5]);
	assert.deepEqual([blocks[2]?.line, blocks[2]?.endLine], [6, 8]);
});

test('math block: the paragraph stops at an opener that closes, and a multi-line $$ may close at the end of its last line', () => {
	const blocks = parseMarkdown(['text above', '$$', 'a = b', 'c = d $$', 'text below'].join('\n'));
	assert.deepEqual(blocks.map((block) => block.type), ['paragraph', 'math', 'paragraph']);
	assert.equal(asBlock(blocks[1], 'math').source, 'a = b\nc = d');
});

test('math block: an unclosed opener, a closer past 50 lines, and "$$x$$ and more" stay text', () => {
	const unclosed = parseMarkdown(['$$', 'a = b', '', 'next paragraph'].join('\n'));
	assert.deepEqual(unclosed.map((block) => block.type), ['paragraph', 'paragraph']);
	assert.equal(text(asBlock(unclosed[0], 'paragraph').inline), '$$ a = b');
	const far = parseMarkdown(['$$', ...Array.from({ length: 60 }, (_, n) => `l${n}`), '$$'].join('\n'));
	assert.ok(far.every((block) => block.type !== 'math'));
	const within = parseMarkdown(['$$', ...Array.from({ length: 40 }, (_, n) => `l${n}`), '$$'].join('\n'));
	assert.deepEqual(within.map((block) => block.type), ['math']);
	const trailing = parseMarkdown('$$x$$ is cool');
	assert.deepEqual(trailing.map((block) => block.type), ['paragraph']);
	assert.deepEqual(shape(asBlock(trailing[0], 'paragraph').inline), [['math', 'x', 'display'], ['text', ' is cool']]);
});

test('math block: $$ inside a code fence is code, and a lang other than math is still code', () => {
	const blocks = parseMarkdown(['```', '$$', 'x', '$$', '```', '```mathematica', 'x', '```'].join('\n'));
	assert.deepEqual(blocks.map((block) => block.type), ['code', 'code']);
});

test('a CRLF body reads as the same blocks as an LF one: no heading is dropped', () => {
	const body = '## Beyond the request\n\n- a\n\n## Summary\n\ns\n\n```\ncode\n```\n';
	assert.deepEqual(parseMarkdown(body.replace(/\n/g, '\r\n')), parseMarkdown(body));
});
