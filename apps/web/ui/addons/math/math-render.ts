// TeX to the checked tree (math-tree.ts). KaTeX is a static import, so it is bundled into app.js (the page is one built file, with no
// dynamic import). Only its node tree is used, never its HTML or MathML string: the page never parses markup, and the unit tests run in Bun,
// which has no HTML parser to read a string back.

import katex from 'katex';
import { mathTreeOf } from './math-tree.ts';
import type { MathElement } from './math-tree.ts';

export const MATH_MAX_SOURCE = 2000;
/** KaTeX counts macro expansions, not their size; the node cap catches a big result, so this stays low to keep the work before it small. */
export const MATH_MAX_EXPAND = 20;
const CACHE_LIMIT = 200;

export type MathResult = { ok: true; tree: MathElement } | { ok: false };

// `__renderToDomTree` is KaTeX's internal entry for this (it is what `render` calls before touching the DOM), so its presence and the
// shape of what it returns are checked at run time: a KaTeX change then shows every formula as its source instead of breaking the page.
type RenderToTree = (source: string, options: katex.KatexOptions) => unknown;
const renderToTree = (katex as unknown as { __renderToDomTree?: unknown }).__renderToDomTree;

function treeOf(source: string, display: boolean): MathElement {
	if (typeof renderToTree !== 'function') throw new Error('KaTeX has no __renderToDomTree');
	const options: katex.KatexOptions = {
		output: 'mathml',
		displayMode: display,
		throwOnError: true,
		// Commands that link, load or style (\href, \url, \includegraphics, \htmlStyle...) stay off; \def and \newcommand are local to the call.
		trust: false,
		strict: 'ignore',
		// A fresh object each call: KaTeX writes \gdef definitions into it, and they must not reach the next formula.
		macros: {},
		maxExpand: MATH_MAX_EXPAND,
		maxSize: 20,
	};
	return mathTreeOf((renderToTree as RenderToTree)(source, options));
}

const cache = new Map<string, MathResult>();

/** The formula as a tree, or `{ ok: false }` (the caller shows the source as code) for a TeX error, an over-long source, or a tree over its caps. */
export function renderMath(source: string, display: boolean): MathResult {
	if (source.length === 0 || source.length > MATH_MAX_SOURCE) return { ok: false };
	const key = `${display ? 'display' : 'inline'}:${source}`;
	const cached = cache.get(key);
	if (cached) return cached;
	let result: MathResult;
	try {
		result = { ok: true, tree: treeOf(source, display) };
	} catch {
		result = { ok: false };
	}
	if (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value ?? key);
	cache.set(key, result);
	return result;
}
