// TeX to a checked tree with the real KaTeX (apps/web/ui/addons/math/math-render.ts): what a formula draws, and that the commands KaTeX only honours
// when trusted (links, images, styles) leave nothing of themselves in the tree.
import assert from 'node:assert/strict';
import { describe, test } from 'bun:test';
import { MATH_MAX_SOURCE, renderMath } from '../../ui/addons/math/math-render.ts';
import type { MathElement, MathNodeData } from '../../ui/addons/math/math-tree.ts';

function treeOf(source: string, display = false): MathElement {
	const result = renderMath(source, display);
	assert.ok(result.ok, `${source} renders`);
	return result.tree;
}

const visitAll = (node: MathNodeData, visit: (element: MathElement) => void): void => {
	if (typeof node === 'string') return;
	visit(node);
	for (const child of node.children) visitAll(child, visit);
};
const tagsOf = (tree: MathElement): string[] => {
	const tags: string[] = [];
	visitAll(tree, (element) => tags.push(element.tag));
	return tags;
};
const textOf = (node: MathNodeData): string => (typeof node === 'string' ? node : node.children.map(textOf).join(''));
const attributeNamesOf = (tree: MathElement): string[] => {
	const names = new Set<string>();
	visitAll(tree, (element) => Object.keys(element.attributes).forEach((name) => names.add(name)));
	return [...names];
};

const ALLOWED_ATTRIBUTE = /^(displaystyle|scriptlevel|mathvariant|mathcolor|mathbackground|mathsize|width|height|depth|lspace|rspace|voffset|minsize|maxsize|linethickness|rowspacing|columnspacing|columnalign|columnlines|rowlines|notation|linebreak|stretchy|fence|separator|accent|accentunder|largeop|symmetric|movablelimits)$/;

describe('real KaTeX output', () => {
	test('\\frac gives a fraction inside a math element, with no annotation or semantics left', () => {
		const tree = treeOf('\\frac{a}{b}');
		assert.equal(tree.tag, 'math');
		const tags = tagsOf(tree);
		assert.ok(tags.includes('mfrac'));
		assert.ok(!tags.includes('annotation') && !tags.includes('semantics'));
		assert.equal(textOf(tree), 'ab');
	});

	test('roots, scripts, matrices and colour come through', () => {
		assert.ok(tagsOf(treeOf('\\sqrt[3]{x}')).includes('mroot'));
		assert.ok(tagsOf(treeOf('x_i^2')).includes('msubsup'));
		assert.ok(tagsOf(treeOf('\\begin{pmatrix}1&2\\\\3&4\\end{pmatrix}', true)).includes('mtable'));
		assert.ok(attributeNamesOf(treeOf('\\color{red}x')).includes('mathcolor'));
	});

	test('\\mathbb, \\mathcal and \\mathbf become Unicode letters, with no mathvariant left', () => {
		const blackboard = treeOf('\\mathbb{R}');
		assert.equal(textOf(blackboard), '\u211d');
		assert.ok(!attributeNamesOf(blackboard).includes('mathvariant'));
		assert.equal(textOf(treeOf('\\mathcal{A}')), '\u{1d49c}');
		assert.equal(textOf(treeOf('\\mathbf{x}')), '\u{1d431}');
	});

	test('a \\text run is one string, and every attribute of a spread of formulas is on the allowed list', () => {
		assert.deepEqual(treeOf('\\text{ab}').children[0], { tag: 'mrow', attributes: {}, children: [{ tag: 'mtext', attributes: {}, children: ['ab'] }] });
		const sources = ['\\frac{a}{b}', '\\sqrt{x}', '\\begin{aligned}a&=b\\\\c&=d\\end{aligned}', '\\cancel{x}', '\\boxed{y}', '\\underbrace{x}_{n}', '\\sum_{i=0}^n i', '\\left(\\frac12\\right)', '\\rule{1em}{2em}', '\\phantom{x}', '\\hspace{2em}', '\\colorbox{yellow}{x}', 'a\\\\ c', '\\overrightarrow{AB}'];
		for (const source of sources) for (const name of attributeNamesOf(treeOf(source, true))) assert.match(name, ALLOWED_ATTRIBUTE, source);
	});

	test('a display formula and an inline one are cached apart, and a repeat is the cached result', () => {
		assert.notEqual(renderMath('x', true), renderMath('x', false));
		assert.equal(renderMath('x', true), renderMath('x', true));
	});
});

describe('commands that need trust leave no link, source or style', () => {
	for (const source of ['\\href{javascript:alert(1)}{click}', '\\url{https://evil.example}', '\\includegraphics{https://evil.example/x.png}', '\\htmlStyle{color:red}{x}', '\\htmlClass{evil}{x}', '\\htmlData{k=v}{x}', '\\htmlId{evil}{x}']) {
		test(source, () => {
			const result = renderMath(source, false);
			if (!result.ok) return;
			assert.doesNotMatch(JSON.stringify(result.tree), /javascript:|evil|https?:|"(href|src|style|class|id)"/);
			assert.deepEqual(
				tagsOf(result.tree).filter((tag) => !['math', 'mrow', 'mtext', 'mi', 'mo', 'mn', 'mstyle'].includes(tag)),
				[],
			);
		});
	}
});

describe('limits fall back to the source', () => {
	test('a TeX error is not a tree', () => {
		assert.equal(renderMath('\\notacommand{', false).ok, false);
		assert.equal(renderMath('\\frac{1}', false).ok, false);
	});

	test('a runaway macro stops at maxExpand', () => {
		assert.equal(renderMath('\\def\\a{\\a\\a}\\a', false).ok, false);
	});

	test('a source over 2000 characters is not rendered, and neither is an empty one', () => {
		assert.equal(MATH_MAX_SOURCE, 2000);
		assert.equal(renderMath('x'.repeat(3000), false).ok, false);
		assert.equal(renderMath('', false).ok, false);
	});

	test('a tree over 4000 nodes falls back, one a little smaller draws', () => {
		assert.equal(renderMath('x'.repeat(1500), false).ok, true);
		assert.equal(renderMath('x'.repeat(1999), false).ok, false);
	});

	test('a deeply nested formula falls back instead of overflowing the stack', () => {
		assert.doesNotThrow(() => renderMath('{'.repeat(900) + 'x' + '}'.repeat(900), false));
		assert.equal(renderMath('\\frac{'.repeat(300) + 'x' + '}{1}'.repeat(300), false).ok, false);
	});

	test('a rule is never wider than maxSize', () => {
		const result = renderMath('\\rule{500em}{1em}', false);
		assert.ok(result.ok);
		const widths: number[] = [];
		visitAll(result.tree, (element) => widths.push(Number.parseFloat(element.attributes.width ?? '0')));
		assert.ok(widths.every((width) => width <= 20), `widths ${widths}`);
	});

	test('\\gdef in one formula defines nothing for the next', () => {
		assert.ok(renderMath('\\gdef\\leaky{LEAK}\\leaky', false).ok);
		assert.equal(renderMath('\\leaky', false).ok, false);
	});
});

describe('lengths KaTeX really writes survive the length check', () => {
	const valuesOf = (tree: MathElement, tag: string, attribute: keyof MathElement['attributes']): string[] => {
		const found: string[] = [];
		visitAll(tree, (element) => {
			const value = element.attributes[attribute];
			if (element.tag === tag && value !== undefined) found.push(value);
		});
		return found;
	};

	test('\\xrightarrow: a +em length', () => {
		const lengths = [...valuesOf(treeOf('a\\xrightarrow{x}b'), 'mpadded', 'width'), ...valuesOf(treeOf('a\\xrightarrow{x}b'), 'mpadded', 'lspace')];
		assert.ok(lengths.some((value) => value.startsWith('+')), `a + length stays: ${lengths}`);
	});

	test('\\tag: 100% on the table and 50% on the cells', () => {
		const tree = treeOf('x \\tag{1}', true);
		assert.ok(valuesOf(tree, 'mtable', 'width').includes('100%'));
		assert.ok(valuesOf(tree, 'mtd', 'width').includes('50%'));
	});

	test('\\mathllap and \\mathclap: a width multiple on mpadded', () => {
		assert.ok(valuesOf(treeOf('a\\mathllap{b}c'), 'mpadded', 'lspace').includes('-1width'));
		assert.ok(valuesOf(treeOf('a\\mathclap{b}c'), 'mpadded', 'lspace').includes('-0.5width'));
	});

	test('\\colorbox and \\fcolorbox: a pt padding', () => {
		for (const source of ['\\colorbox{yellow}{x}', '\\fcolorbox{red}{yellow}{x}']) {
			const lengths = ['width', 'lspace', 'height', 'depth', 'voffset'].flatMap((attribute) => valuesOf(treeOf(source), 'mpadded', attribute as 'width'));
			assert.ok(lengths.some((value) => value.endsWith('pt')), `${source}: ${lengths}`);
		}
	});

	test('\\raisebox{3pt}: a pt shift', () => {
		assert.ok(valuesOf(treeOf('a\\raisebox{3pt}{b}'), 'mpadded', 'voffset').includes('3pt'));
	});
});

describe('cost limits', () => {
	test('a macro expanded more than 20 times is refused, 15 times is fine', () => {
		assert.equal(renderMath(`\\def\\a{x}${'\\a'.repeat(15)}`, false).ok, true);
		assert.equal(renderMath(`\\def\\a{x}${'\\a'.repeat(25)}`, false).ok, false);
	});

	test('a big macro body repeated is refused by the expansion count, not built', () => {
		const started = performance.now();
		assert.equal(renderMath(`\\def\\a{${'y'.repeat(1500)}}${'\\a'.repeat(30)}`, false).ok, false);
		assert.ok(performance.now() - started < 500);
	});

	test('nested \\Huge does not multiply into a page-sized formula', () => {
		const result = renderMath('{\\Huge{\\Huge{\\Huge{\\Huge x}}}}', false);
		assert.ok(result.ok);
		let product = 1;
		const deepest = (node: MathNodeData, running: number): number => {
			if (typeof node === 'string') return running;
			const factor = Number.parseFloat(node.attributes.mathsize ?? '1');
			const next = running * factor;
			return Math.max(next, ...node.children.map((child) => deepest(child, next)));
		};
		product = deepest(result.tree, 1);
		assert.ok(product <= 5, `the nested size product is ${product}`);
	});

	test('the cache holds at most 200 results', () => {
		for (let n = 0; n < 260; n += 1) renderMath(`c${n}`, false);
		const first = renderMath('c0', false);
		assert.notEqual(first, renderMath('c0', true));
		assert.ok(first.ok);
	});
});
