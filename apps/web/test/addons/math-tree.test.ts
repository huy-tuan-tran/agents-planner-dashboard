// The walker (apps/web/ui/addons/math/math-tree.ts) with hostile trees: only allowed tags and attributes of the right kind come out, whatever goes in.
import assert from 'node:assert/strict';
import { describe, test } from 'bun:test';
import { MATH_MAX_DEPTH, MATH_MAX_NODES, MAX_LENGTH_EM, MathTreeError, mathTreeOf, mathVariantText } from '../../ui/addons/math/math-tree.ts';
import type { MathElement, MathNodeData } from '../../ui/addons/math/math-tree.ts';

// KaTeX's node shapes, by hand.
const el = (type: string, children: unknown[] = [], attributes: Record<string, unknown> = {}) => ({ type, attributes, children, classes: [] });
const text = (value: string) => ({ text: value });
const wrap = (...inside: unknown[]) => ({ children: [el('math', inside, { xmlns: 'http://www.w3.org/1998/Math/MathML' })], attributes: {}, classes: ['katex'] });

const flatten = (node: MathNodeData): string => (typeof node === 'string' ? node : JSON.stringify(node));

describe('what is kept', () => {
	test('the math element of the wrapping span, with its allowed tags, text and attributes', () => {
		const tree = mathTreeOf(wrap(el('mfrac', [el('mi', [text('a')]), el('mi', [text('b')])], { linethickness: '0.04em' })));
		assert.deepEqual(tree, { tag: 'math', attributes: {}, children: [{ tag: 'mfrac', attributes: { linethickness: '0.04em' }, children: [{ tag: 'mi', attributes: {}, children: ['a'] }, { tag: 'mi', attributes: {}, children: ['b'] }] }] });
	});

	test('an unwrapped math element is accepted too', () => {
		assert.equal(mathTreeOf(el('math', [el('mn', [text('1')])])).tag, 'math');
	});

	test('semantics keeps its first child and drops the annotation', () => {
		const tree = mathTreeOf(wrap(el('semantics', [el('mrow', [el('mi', [text('x')])]), el('annotation', [text('\\x')], { encoding: 'application/x-tex' })])));
		assert.deepEqual(tree.children, [{ tag: 'mrow', attributes: {}, children: [{ tag: 'mi', attributes: {}, children: ['x'] }] }]);
		assert.doesNotMatch(JSON.stringify(tree), /annotation|encoding|\\x/);
	});

	test('text nodes of a run join, and a space node is a character or an mspace', () => {
		const tree = mathTreeOf(wrap(el('mtext', [text('h'), text('i')]), { width: 0.5, character: null }, { width: 0.1667, character: ' ' }));
		assert.deepEqual(tree.children, [{ tag: 'mtext', attributes: {}, children: ['hi'] }, { tag: 'mspace', attributes: { width: '0.5em' }, children: [] }, ' ']);
	});
});

describe('what is dropped', () => {
	test('tags that are not on the list go with their whole subtree', () => {
		for (const tag of ['script', 'foreignObject', 'a', 'svg', 'img', 'iframe', 'style', 'mglyph', 'annotation-xml', 'maction', '__proto__', 'constructor']) {
			const tree = mathTreeOf(wrap(el(tag, [el('mi', [text('PAYLOAD')])]), el('mi', [text('kept')])));
			assert.deepEqual(tree.children, [{ tag: 'mi', attributes: {}, children: ['kept'] }], tag);
		}
	});

	test('no attribute passes unless it is on the list and its value is of the right kind', () => {
		const hostile = {
			href: 'javascript:alert(1)',
			'xlink:href': 'javascript:alert(1)',
			src: 'https://evil.example/x.png',
			style: 'position:fixed',
			class: 'evil',
			id: 'evil',
			onclick: 'alert(1)',
			onload: 'alert(1)',
			xmlns: 'http://www.w3.org/2000/svg',
			mglyph: 'x',
			mathcolor: 'url(javascript:alert(1))',
			mathbackground: 'red;background:url(x)',
			width: '10px;color:red',
			height: 'calc(100vh)',
			displaystyle: 'maybe',
			scriptlevel: '1e9',
			columnalign: 'center javascript',
			notation: 'box <script>',
			stretchy: '',
			mathvariant: 'bold',
		};
		const tree = mathTreeOf(wrap(el('mstyle', [el('mi', [text('x')])], hostile)));
		const style = tree.children[0];
		assert.ok(style && typeof style !== 'string');
		assert.deepEqual(style.attributes, {});
	});

	test('a value of the right kind passes', () => {
		const tree = mathTreeOf(wrap(el('mstyle', [], { mathcolor: '#cc0000', mathbackground: 'yellow', width: '-0.5em', height: '.5em', displaystyle: 'false', scriptlevel: '-1', columnalign: 'left right center', rowspacing: '0.16em 1em', notation: 'updiagonalstrike box', stretchy: 'true', mathvariant: 'normal' })));
		const style = tree.children[0] as MathElement;
		assert.deepEqual(style.attributes, { mathcolor: '#cc0000', mathbackground: 'yellow', width: '-0.5em', height: '.5em', displaystyle: 'false', scriptlevel: '-1', columnalign: 'left right center', rowspacing: '0.16em 1em', notation: 'updiagonalstrike box', stretchy: 'true', mathvariant: 'normal' });
	});

	test('a length passes only in em or ex within the bound, or as a zero in any unit, so a formula cannot reach over the page', () => {
		const kept = (value: string) => Object.keys((mathTreeOf(wrap(el('mpadded', [], { voffset: value }))).children[0] as MathElement).attributes).length === 1;
		for (const value of ['0px', '0', '0em', '2em', '-1.5ex', `${MAX_LENGTH_EM}em`, `-${MAX_LENGTH_EM}em`]) assert.ok(kept(value), value);
		for (const value of [`${MAX_LENGTH_EM + 0.5}em`, '-999999em', '100px', '-5cm', '1in', '50%', '3']) assert.ok(!kept(value), value);
	});

	test('a non-string attribute value is dropped', () => {
		const tree = mathTreeOf(wrap(el('mstyle', [], { width: 5, mathcolor: { toString: () => 'red' } })));
		assert.deepEqual((tree.children[0] as MathElement).attributes, {});
	});

	test('a markup-looking text stays a text string', () => {
		const tree = mathTreeOf(wrap(el('mtext', [text('<img src=x onerror=alert(1)>')])));
		assert.deepEqual((tree.children[0] as MathElement).children, ['<img src=x onerror=alert(1)>']);
	});
});

describe('shape and caps', () => {
	test('anything that is not KaTeX-shaped throws a MathTreeError', () => {
		for (const bad of [null, undefined, 'string', 5, [], {}, { children: 'no' }, { children: [] }, wrap(null), wrap({ nothing: true }), wrap('text'), { children: [el('mi')] }]) assert.throws(() => mathTreeOf(bad), MathTreeError);
	});

	test(`a tree over ${MATH_MAX_NODES} nodes throws`, () => {
		const many = Array.from({ length: MATH_MAX_NODES }, () => el('mi'));
		assert.throws(() => mathTreeOf(wrap(...many)), MathTreeError);
		const fits = Array.from({ length: MATH_MAX_NODES - 2 }, () => el('mi'));
		assert.equal(mathTreeOf(wrap(...fits)).children.length, MATH_MAX_NODES - 2);
	});

	test(`a tree deeper than ${MATH_MAX_DEPTH} levels throws`, () => {
		const nest = (levels: number): unknown => (levels === 0 ? el('mi', [text('x')]) : el('mrow', [nest(levels - 1)]));
		assert.throws(() => mathTreeOf(wrap(nest(MATH_MAX_DEPTH + 1))), MathTreeError);
		assert.ok(mathTreeOf(wrap(nest(MATH_MAX_DEPTH - 5))));
	});

	test('a cyclic tree ends in the depth cap, not in a hang', () => {
		const loop = el('mrow');
		loop.children.push(loop);
		assert.throws(() => mathTreeOf(wrap(loop)), MathTreeError);
	});
});

describe('mathvariant as Unicode letters', () => {
	test('letters of each style map to the mathematical alphanumerics, and the holes use the Letterlike Symbols', () => {
		assert.equal(mathVariantText('Rx1', 'double-struck'), 'ℝ\u{1d569}\u{1d7d9}');
		assert.equal(mathVariantText('BHe', 'script'), 'ℬℋℯ');
		assert.equal(mathVariantText('CZ', 'fraktur'), 'ℭℨ');
		assert.equal(mathVariantText('h', 'italic'), 'ℎ');
		assert.equal(mathVariantText('aA', 'bold'), '\u{1d41a}\u{1d400}');
		assert.equal(mathVariantText('a', 'monospace'), '\u{1d68a}');
	});

	test('other characters and unknown styles are left alone', () => {
		assert.equal(mathVariantText('α+', 'bold'), 'α+');
		assert.equal(mathVariantText('abc', 'constructor'), 'abc');
		assert.equal(mathVariantText('abc', 'normal'), 'abc');
	});

	test('a variant on an element maps its text and is not left as an attribute; normal stays one', () => {
		const tree = mathTreeOf(wrap(el('mi', [text('R')], { mathvariant: 'double-struck' }), el('mi', [text('d')], { mathvariant: 'normal' })));
		assert.deepEqual(tree.children, [{ tag: 'mi', attributes: {}, children: ['ℝ'] }, { tag: 'mi', attributes: { mathvariant: 'normal' }, children: ['d'] }]);
		assert.equal(flatten(tree.children[0] as MathElement).includes('double-struck'), false);
	});
});

describe('lengths, sizes and levels', () => {
	const onePadded = (tag: string, attributes: Record<string, unknown>) => (mathTreeOf(wrap(el(tag, [], attributes))).children[0] as MathElement).attributes;

	test('+em, pt up to 40, a pseudo-unit multiple on mpadded, and a percentage on the width of a table or cell pass', () => {
		assert.deepEqual(onePadded('mpadded', { width: '+0.6em', lspace: '-1width', voffset: '3pt', height: '+5.2pt', depth: '2depth' }), { width: '+0.6em', lspace: '-1width', voffset: '3pt', height: '+5.2pt', depth: '2depth' });
		assert.deepEqual(onePadded('mtable', { width: '100%' }), { width: '100%' });
		assert.deepEqual(onePadded('mtd', { width: '50%' }), { width: '50%' });
	});

	test('everything else is refused: other units, big pt, a wide multiple, % elsewhere or over 100, a pseudo-unit off mpadded', () => {
		assert.deepEqual(onePadded('mpadded', { width: '41pt', lspace: '3width', voffset: '5px', height: '1cm', depth: '50%', rspace: '21em' }), {});
		assert.deepEqual(onePadded('mtable', { width: '101%', height: '50%' }), {});
		assert.deepEqual(onePadded('mtd', { width: '-50%' }), {});
		assert.deepEqual(onePadded('mspace', { width: '50%', height: '1width' }), {});
		assert.deepEqual(onePadded('mpadded', { width: '1000000em' }), {});
	});

	test('nested mathsize multiplies: a product outside 0.3 to 5 drops the attribute, and the running size does not grow from a dropped one', () => {
		const huge = (inner: unknown) => el('mstyle', [inner], { mathsize: '2.488em' });
		const tree = mathTreeOf(wrap(huge(huge(huge(el('mi', [text('x')]))))));
		const level1 = tree.children[0] as MathElement;
		const level2 = level1.children[0] as MathElement;
		const level3 = level2.children[0] as MathElement;
		assert.equal(level1.attributes.mathsize, '2.488em');
		assert.equal(level2.attributes.mathsize, undefined);
		assert.equal(level3.attributes.mathsize, undefined);
		const tiny = mathTreeOf(wrap(el('mstyle', [el('mstyle', [], { mathsize: '0.5em' })], { mathsize: '0.5em' })));
		assert.equal(((tiny.children[0] as MathElement).children[0] as MathElement).attributes.mathsize, undefined);
		assert.equal(onePadded('mstyle', { mathsize: '10em' }).mathsize, undefined);
	});

	test('scriptlevel is tracked as a running level kept within -2 to 3', () => {
		const level = (value: string, inner?: unknown) => el('mstyle', inner ? [inner] : [], { scriptlevel: value });
		assert.equal(onePadded('mstyle', { scriptlevel: '2' }).scriptlevel, '2');
		assert.equal(onePadded('mstyle', { scriptlevel: '9' }).scriptlevel, undefined);
		const tree = mathTreeOf(wrap(level('+2', level('+1', level('+1', level('+1'))))));
		const chain: (string | undefined)[] = [];
		let node: MathNodeData | undefined = tree.children[0];
		while (node && typeof node !== 'string') {
			chain.push(node.attributes.scriptlevel);
			node = node.children[0];
		}
		assert.deepEqual(chain, ['+2', '+1', undefined, undefined]);
	});

	test('the spaces of one formula add up to at most 40em', () => {
		const spaces = Array.from({ length: 5 }, () => el('mspace', [], { width: '20em' }));
		const widths = mathTreeOf(wrap(...spaces)).children.map((space) => (space as MathElement).attributes.width);
		assert.deepEqual(widths, ['20em', '20em', undefined, undefined, undefined]);
	});
});
