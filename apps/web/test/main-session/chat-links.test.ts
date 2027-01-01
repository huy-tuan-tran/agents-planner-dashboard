// The links a chat reply gets (apps/web/ui/chat/chat-links.ts) and the #changes hash that opens the chat's Changes view.
import assert from 'node:assert/strict';
import { describe, test } from 'bun:test';
import { linkBlock, linkInline } from '../../ui/chat/chat-links.ts';
import { parseMarkdown } from '../../ui/lib/markdown.ts';
import type { InlinePart } from '../../ui/lib/markdown.ts';
import { placeFromHash } from '../../ui/tabs/tab-route.ts';

const ids = new Set(['20260101-review-cart-fix']);
const text = (value: string) => linkInline([{ type: 'text', value }], ids).map((part) => (part.href ? `[${part.value}](${part.href})` : part.value)).join('');

describe('linkInline', () => {
	test('a sha and an item id of this page become hash links; other text is untouched', () => {
		assert.equal(text('Fixed in 4fee93b and 89961e4a.'), 'Fixed in [4fee93b](#changes/4fee93b) and [89961e4a](#changes/89961e4a).');
		assert.equal(text('See 20260101-review-cart-fix now'), 'See [20260101-review-cart-fix](#review/20260101-review-cart-fix) now');
		assert.equal(text('no ids here: 20260101-review-unknown'), 'no ids here: 20260101-review-unknown');
	});

	test('words and numbers that only look like hex are not shas', () => {
		for (const plain of ['deadbeef', 'defaced', '12345678', '20260101', 'abcdefabcdef', 'the facade was decaffed', '0123456789012345678901234567890123456789012']) assert.equal(text(plain), plain, plain);
		assert.equal(text('a1b2c3d4e5'), '[a1b2c3d4e5](#changes/a1b2c3d4e5)');
	});

	test('a code span that is exactly a sha is linked whole; strong text is left alone', () => {
		assert.deepEqual(linkInline([{ type: 'code', value: '4fee93b' }, { type: 'code', value: 'git show 4fee93b' }, { type: 'strong', value: '4fee93b' }], ids), [{ type: 'code', value: '4fee93b', href: '#changes/4fee93b' }, { type: 'code', value: 'git show 4fee93b' }, { type: 'strong', value: '4fee93b' }]);
	});

	test('every link is a hash link built from the matched text only', () => {
		const hostile = 'javascript:alert(1) 4fee93b "><a href=//evil.example> 20260101-review-cart-fix';
		const hrefs = linkInline([{ type: 'text', value: hostile }], ids).flatMap((part) => (part.href ? [part.href] : []));
		assert.deepEqual(hrefs, ['#changes/4fee93b', '#review/20260101-review-cart-fix']);
		for (const href of hrefs) assert.match(href, /^#(changes|review)\/[0-9a-z-]+$/);
	});
});

describe('math', () => {
	test('a formula is left untouched: a sha or item id inside its source is not linked', () => {
		const math: InlinePart = { type: 'math', value: 'x_{4fee93b} 20260101-review-cart-fix' };
		assert.deepEqual(linkInline([math, { type: 'text', value: ' see 4fee93b' }], ids), [math, { type: 'text', value: ' see ' }, { type: 'text', value: '4fee93b', href: '#changes/4fee93b' }]);
	});

	test('a math block and the math parts of a paragraph pass through linkBlock', () => {
		const [block] = parseMarkdown('$$\\frac{4fee93b}{2}$$');
		assert.ok(block && linkBlock(block, ids) === block);
		const [paragraph] = parseMarkdown('so $4fee93b$ is 4fee93b');
		assert.ok(paragraph?.type === 'paragraph');
		const linked = linkBlock(paragraph, ids);
		assert.ok(linked.type === 'paragraph');
		assert.deepEqual(linked.inline.map((part) => [part.type, part.value, part.href]), [['text', 'so ', undefined], ['math', '4fee93b', undefined], ['text', ' is ', undefined], ['text', '4fee93b', '#changes/4fee93b']]);
	});
});

describe('linkBlock', () => {
	test('prose blocks are linked, code blocks are not', () => {
		const blocks = parseMarkdown('Committed 4fee93b.\n\n- see 20260101-review-cart-fix\n\n```\n4fee93b\n```\n').map((block) => linkBlock(block, ids));
		const [paragraph, list, code] = blocks;
		assert.equal(paragraph?.type === 'paragraph' && paragraph.inline.some((part) => part.href === '#changes/4fee93b'), true);
		assert.equal(list?.type === 'list' && list.items[0]?.some((part) => part.href === '#review/20260101-review-cart-fix'), true);
		assert.equal(code?.type === 'code' && code.inline.every((part) => !part.href), true);
	});
});

describe('the #changes hash', () => {
	test('opens the chat Changes view, at a commit when it names one', () => {
		assert.deepEqual(placeFromHash('#changes'), { kind: 'changes', sha: null });
		assert.deepEqual(placeFromHash('#changes/4fee93b'), { kind: 'changes', sha: '4fee93b' });
		for (const other of ['#changes/', '#changes/XYZ', '#changes/4fee93b/more', '#changes/abc', '#changes/--output=x', '#changesx']) assert.equal(placeFromHash(other), null, other);
	});
});

describe('a link the Markdown reader already made', () => {
	test('a chat reply link to a dashboard route keeps its href through linkInline, text and code labels alike, and the text around it is still linked', () => {
		const sha = 'a'.repeat(40);
		const block = linkBlock(parseMarkdown(`See [the card](#review/20260101-review-cart-fix), [\`file\`](#commit/${sha}/a.ts) and 4fee93b.`)[0] as ReturnType<typeof parseMarkdown>[number], ids);
		const parts = block.type === 'paragraph' ? block.inline : [];
		assert.deepEqual(parts.filter((part) => part.href).map((part) => [part.type, part.value, part.href]), [
			['text', 'the card', '#review/20260101-review-cart-fix'],
			['code', 'file', `#commit/${sha}/a.ts`],
			['text', '4fee93b', '#changes/4fee93b'],
		]);
	});
});
