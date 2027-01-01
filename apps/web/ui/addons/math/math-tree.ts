// The checked tree of a formula. KaTeX's own node tree comes in (anything, as far as this file is concerned) and a plain data tree of allowed
// MathML tags and attributes goes out, which MathTree.svelte draws element by element. Nothing here builds a markup string, and what is not
// on a list below is dropped, so a tree KaTeX never meant to make (or a KaTeX change) cannot put a link, a style, a script or a foreign
// element on the page. Pure, so it is unit tested with hostile trees.

export const MATH_MAX_NODES = 4000;
export const MATH_MAX_DEPTH = 100;
/** \Huge and the like write mathsize relative to the parent, so sizes multiply down the tree: a product outside this range is dropped. */
export const MATH_MIN_SIZE_FACTOR = 0.3;
export const MATH_MAX_SIZE_FACTOR = 5;
/** scriptlevel is tracked down the tree the same way and kept within this range. */
export const MATH_MIN_SCRIPT_LEVEL = -2;
export const MATH_MAX_SCRIPT_LEVEL = 3;
/** The widths of all the spaces of one formula add up to at most this (a row of \hspace{20em} would otherwise widen the page). */
export const MATH_MAX_TOTAL_SPACE_EM = 40;
const MAX_WORDS = 64;

export const MATHML_NS = 'http://www.w3.org/1998/Math/MathML';

const ALLOWED_TAGS = new Set(['math', 'mrow', 'mi', 'mn', 'mo', 'ms', 'mtext', 'mspace', 'msup', 'msub', 'msubsup', 'mfrac', 'msqrt', 'mroot', 'mover', 'munder', 'munderover', 'mtable', 'mtr', 'mtd', 'mstyle', 'mpadded', 'mphantom', 'menclose']);

/** The attributes MathTree.svelte binds, each by name (`display` is not one: Svelte's types do not know it, and MathText.svelte's CSS decides block or inline). `style`, `href`, `src`, `class`, `xlink:href` and `on*` are not here and never pass. */
export interface MathAttributes {
	displaystyle?: string;
	scriptlevel?: string;
	mathvariant?: string;
	mathcolor?: string;
	mathbackground?: string;
	mathsize?: string;
	width?: string;
	height?: string;
	depth?: string;
	lspace?: string;
	rspace?: string;
	voffset?: string;
	minsize?: string;
	maxsize?: string;
	linethickness?: string;
	rowspacing?: string;
	columnspacing?: string;
	columnalign?: string;
	columnlines?: string;
	rowlines?: string;
	notation?: string;
	linebreak?: string;
	stretchy?: string;
	fence?: string;
	separator?: string;
	accent?: string;
	accentunder?: string;
	largeop?: string;
	symmetric?: string;
	movablelimits?: string;
}
type AttributeName = keyof MathAttributes;

export interface MathElement {
	tag: string;
	attributes: MathAttributes;
	children: MathNodeData[];
}
export type MathNodeData = string | MathElement;

/** A tree this file will not draw (too big, too deep, or not shaped like KaTeX's): the formula shows as its source instead. */
export class MathTreeError extends Error {}

// --- attribute values, checked by kind ----------------------------------------------

// A length KaTeX really writes: em or ex (its sizes are already capped by maxSize), `pt` from \colorbox and \raisebox, a zero as `0px`, the
// mpadded pseudo-units (`-1width`, from \mathllap and \mathclap) and `100%` on a table or cell (\tag). A leading `+` is allowed (\xrightarrow).
// Each is bounded, so a reply's formula cannot shift or pad itself over the page around it (a card's buttons, say). Everything else is refused.
const LENGTH_RE = /^([+-]?)(\d{1,6}(?:\.\d{1,6})?|\.\d{1,6})(em|ex|px|pt|pc|mm|cm|in|%|width|height|depth)?$/;
export const MAX_LENGTH_EM = 20;
export const MAX_LENGTH_PT = 40;
export const MAX_PSEUDO_UNIT_MULTIPLE = 2;
export const MAX_PERCENT = 100;
const COLOR_RE = /^(?:#[0-9a-fA-F]{3,8}|[a-zA-Z]{3,30})$/;
const SCRIPT_LEVEL_RE = /^([+-]?)(\d{1,2})$/;

/** Where a length is written: the check depends on it (a percentage only on the width of a table or cell, a pseudo-unit only on mpadded). */
interface LengthPlace {
	attribute: string;
	tag: string;
}

const words = (allowed: ReadonlySet<string>) => (value: string): boolean => {
	const list = value.split(/\s+/);
	return list.length <= MAX_WORDS && list.every((word) => allowed.has(word));
};
function isLength(value: string, place: LengthPlace): boolean {
	const match = LENGTH_RE.exec(value);
	if (!match) return false;
	const size = Number(match[2]);
	if (size === 0) return true;
	const unit = match[3] ?? '';
	if (unit === 'em' || unit === 'ex') return size <= MAX_LENGTH_EM;
	if (unit === 'pt') return size <= MAX_LENGTH_PT;
	if (unit === 'width' || unit === 'height' || unit === 'depth') return place.tag === 'mpadded' && size <= MAX_PSEUDO_UNIT_MULTIPLE;
	if (unit === '%') return match[1] === '' && size <= MAX_PERCENT && place.attribute === 'width' && (place.tag === 'mtable' || place.tag === 'mtd');
	return false;
}
const isLengthList = (value: string, place: LengthPlace): boolean => {
	const list = value.split(/\s+/);
	return list.length <= MAX_WORDS && list.every((entry) => isLength(entry, place));
};
const isBoolean = words(new Set(['true', 'false']));

const ATTRIBUTE_CHECKS: Readonly<Record<AttributeName, (value: string, place: LengthPlace) => boolean>> = {
	displaystyle: isBoolean,
	scriptlevel: (value) => SCRIPT_LEVEL_RE.test(value),
	// Only "normal" is left by the time a value is checked: every other variant became Unicode letters (see mathVariantText).
	mathvariant: (value) => value === 'normal',
	mathcolor: (value) => COLOR_RE.test(value),
	mathbackground: (value) => COLOR_RE.test(value),
	mathsize: isLength,
	width: isLength,
	height: isLength,
	depth: isLength,
	lspace: isLength,
	rspace: isLength,
	voffset: isLength,
	minsize: isLength,
	maxsize: isLength,
	linethickness: (value, place) => isLength(value, place) || value === 'thin' || value === 'medium' || value === 'thick',
	rowspacing: isLengthList,
	columnspacing: isLengthList,
	columnalign: words(new Set(['left', 'center', 'right'])),
	columnlines: words(new Set(['none', 'solid', 'dashed'])),
	rowlines: words(new Set(['none', 'solid', 'dashed'])),
	notation: words(new Set(['longdiv', 'actuarial', 'radical', 'box', 'roundedbox', 'circle', 'left', 'right', 'top', 'bottom', 'updiagonalstrike', 'downdiagonalstrike', 'verticalstrike', 'horizontalstrike', 'madruwb', 'updiagonalarrow', 'phasorangle'])),
	linebreak: words(new Set(['auto', 'newline', 'nobreak', 'goodbreak', 'badbreak'])),
	stretchy: isBoolean,
	fence: isBoolean,
	separator: isBoolean,
	accent: isBoolean,
	accentunder: isBoolean,
	largeop: isBoolean,
	symmetric: isBoolean,
	movablelimits: isBoolean,
};

const isAttributeName = (name: string): name is AttributeName => Object.hasOwn(ATTRIBUTE_CHECKS, name);

// --- mathvariant as Unicode letters --------------------------------------------------
// Chrome honours only mathvariant="normal", so \mathbb{R} and friends would draw as plain italic letters. The Unicode mathematical
// alphanumerics carry the style in the character itself.

interface VariantBlock {
	upper: number;
	lower: number;
	digit?: number;
}
const VARIANT_BLOCKS: Readonly<Record<string, VariantBlock>> = {
	bold: { upper: 0x1d400, lower: 0x1d41a, digit: 0x1d7ce },
	italic: { upper: 0x1d434, lower: 0x1d44e },
	'bold-italic': { upper: 0x1d468, lower: 0x1d482 },
	script: { upper: 0x1d49c, lower: 0x1d4b6 },
	'bold-script': { upper: 0x1d4d0, lower: 0x1d4ea },
	fraktur: { upper: 0x1d504, lower: 0x1d51e },
	'double-struck': { upper: 0x1d538, lower: 0x1d552, digit: 0x1d7d8 },
	'bold-fraktur': { upper: 0x1d56c, lower: 0x1d586 },
	'sans-serif': { upper: 0x1d5a0, lower: 0x1d5ba, digit: 0x1d7e2 },
	'bold-sans-serif': { upper: 0x1d5d4, lower: 0x1d5ee, digit: 0x1d7ec },
	'sans-serif-italic': { upper: 0x1d608, lower: 0x1d622 },
	'sans-serif-bold-italic': { upper: 0x1d63c, lower: 0x1d656 },
	monospace: { upper: 0x1d670, lower: 0x1d68a, digit: 0x1d7f6 },
};
// Letters the Unicode blocks above leave as holes: they live earlier, in the Letterlike Symbols block.
const VARIANT_HOLES: Readonly<Record<string, Readonly<Record<string, string>>>> = {
	italic: { h: 'ℎ' },
	script: { B: 'ℬ', E: 'ℰ', F: 'ℱ', H: 'ℋ', I: 'ℐ', L: 'ℒ', M: 'ℳ', R: 'ℛ', e: 'ℯ', g: 'ℊ', o: 'ℴ' },
	fraktur: { C: 'ℭ', H: 'ℌ', I: 'ℑ', R: 'ℜ', Z: 'ℨ' },
	'double-struck': { C: 'ℂ', H: 'ℍ', N: 'ℕ', P: 'ℙ', Q: 'ℚ', R: 'ℝ', Z: 'ℤ' },
};

/** The text with its ASCII letters (and digits where the style has them) turned into the variant's Unicode letters; other characters stay. */
export function mathVariantText(text: string, variant: string): string {
	const block = Object.hasOwn(VARIANT_BLOCKS, variant) ? VARIANT_BLOCKS[variant] : undefined;
	if (!block) return text;
	const holes = Object.hasOwn(VARIANT_HOLES, variant) ? (VARIANT_HOLES[variant] ?? {}) : {};
	let mapped = '';
	for (const char of text) {
		const code = char.charCodeAt(0);
		const hole = holes[char];
		if (hole) mapped += hole;
		else if (char.length === 1 && code >= 65 && code <= 90) mapped += String.fromCodePoint(block.upper + code - 65);
		else if (char.length === 1 && code >= 97 && code <= 122) mapped += String.fromCodePoint(block.lower + code - 97);
		else if (char.length === 1 && code >= 48 && code <= 57 && block.digit !== undefined) mapped += String.fromCodePoint(block.digit + code - 48);
		else mapped += char;
	}
	return mapped;
}

// --- the walk ----------------------------------------------------------------------

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

/** What a KaTeX tree node is, by its shape: an element (MathNode), a text run (TextNode) or a space (SpaceNode); anything else is not KaTeX's. */
type NodeKind = { kind: 'element'; type: string; attributes: Record<string, unknown>; children: unknown[] } | { kind: 'text'; text: string } | { kind: 'space'; width: number; character: string | null };

function classify(node: unknown): NodeKind {
	if (!isRecord(node)) throw new MathTreeError('a node that is not an object');
	if (typeof node.type === 'string' && Array.isArray(node.children) && isRecord(node.attributes)) return { kind: 'element', type: node.type, attributes: node.attributes, children: node.children };
	if (typeof node.text === 'string' && !('children' in node)) return { kind: 'text', text: node.text };
	if (typeof node.width === 'number' && (typeof node.character === 'string' || node.character === null)) return { kind: 'space', width: node.width, character: node.character };
	throw new MathTreeError('a node of an unknown shape');
}

class Budget {
	nodes = 0;
	spaceEm = 0;
	spend(): void {
		this.nodes += 1;
		if (this.nodes > MATH_MAX_NODES) throw new MathTreeError(`more than ${MATH_MAX_NODES} nodes`);
	}
	/** Whether a space of this many em still fits in the formula's total. */
	takeSpace(em: number): boolean {
		this.spaceEm += Math.abs(em);
		return this.spaceEm <= MATH_MAX_TOTAL_SPACE_EM;
	}
}

/** What a node inherits from the ones above it. */
interface Inherited {
	variant: string | null;
	/** The product of the mathsize factors above. */
	size: number;
	scriptLevel: number;
}

const emOf = (value: string): number | null => (/^[+-]?[\d.]+em$/.test(value) ? Number.parseFloat(value) : null);

function attributesOf(raw: Record<string, unknown>, tag: string, inherited: Inherited, budget: Budget): { attributes: MathAttributes; variant: string | null; size: number; scriptLevel: number } {
	const attributes: MathAttributes = {};
	let variant: string | null = null;
	let size = inherited.size;
	let scriptLevel = inherited.scriptLevel;
	for (const [name, value] of Object.entries(raw)) {
		if (typeof value !== 'string') continue;
		if (name === 'mathvariant') {
			variant = value;
			if (value === 'normal') attributes.mathvariant = value;
		} else if (name === 'mathsize') {
			const factor = emOf(value);
			const product = factor === null ? null : inherited.size * factor;
			if (product !== null && product >= MATH_MIN_SIZE_FACTOR && product <= MATH_MAX_SIZE_FACTOR) {
				attributes.mathsize = value;
				size = product;
			}
		} else if (name === 'scriptlevel') {
			const match = SCRIPT_LEVEL_RE.exec(value);
			if (!match) continue;
			// A signed value is relative to the level above, an unsigned one absolute.
			const level = match[1] === '' ? Number(match[2]) : inherited.scriptLevel + (match[1] === '-' ? -1 : 1) * Number(match[2]);
			if (level >= MATH_MIN_SCRIPT_LEVEL && level <= MATH_MAX_SCRIPT_LEVEL) {
				attributes.scriptlevel = value;
				scriptLevel = level;
			}
		} else if (isAttributeName(name) && ATTRIBUTE_CHECKS[name](value, { attribute: name, tag })) {
			if (tag === 'mspace' && name === 'width' && !budget.takeSpace(emOf(value) ?? 0)) continue;
			attributes[name] = value;
		}
	}
	return { attributes, variant, size, scriptLevel };
}

function walkChildren(raw: readonly unknown[], depth: number, budget: Budget, inherited: Inherited): MathNodeData[] {
	const children: MathNodeData[] = [];
	for (const child of raw) {
		const walked = walk(child, depth + 1, budget, inherited);
		if (walked === null) continue;
		const previous = children.at(-1);
		// KaTeX makes one text node per character of a \text run; one string draws the same.
		if (typeof walked === 'string' && typeof previous === 'string') children[children.length - 1] = previous + walked;
		else children.push(walked);
	}
	return children;
}

function walk(node: unknown, depth: number, budget: Budget, inherited: Inherited): MathNodeData | null {
	if (depth > MATH_MAX_DEPTH) throw new MathTreeError(`deeper than ${MATH_MAX_DEPTH} levels`);
	const shape = classify(node);
	budget.spend();
	if (shape.kind === 'text') return inherited.variant ? mathVariantText(shape.text, inherited.variant) : shape.text;
	if (shape.kind === 'space') {
		if (shape.character !== null) return shape.character;
		const em = Number(shape.width.toFixed(4));
		const width = `${em}em`;
		return { tag: 'mspace', attributes: isLength(width, { attribute: 'width', tag: 'mspace' }) && budget.takeSpace(em) ? { width } : {}, children: [] };
	}
	// The first child of <semantics> is the formula; the rest is the TeX source (<annotation>) and nothing the page needs.
	if (shape.type === 'semantics') return shape.children.length > 0 ? walk(shape.children[0], depth + 1, budget, inherited) : null;
	if (!ALLOWED_TAGS.has(shape.type)) return null;
	const own = attributesOf(shape.attributes, shape.type, inherited, budget);
	const variant = own.variant && Object.hasOwn(VARIANT_BLOCKS, own.variant) ? own.variant : inherited.variant;
	return { tag: shape.type, attributes: own.attributes, children: walkChildren(shape.children, depth, budget, { variant, size: own.size, scriptLevel: own.scriptLevel }) };
}

/** The checked tree of the `<math>` element in a KaTeX tree (the root, or a child of its wrapping span). Throws a MathTreeError for anything unexpected. */
export function mathTreeOf(root: unknown): MathElement {
	if (!isRecord(root) || !Array.isArray(root.children)) throw new MathTreeError('no tree at the root');
	// KaTeX wraps the <math> element in a span; an unwrapped one is accepted too.
	for (const candidate of [root, ...root.children]) {
		if (!isRecord(candidate) || candidate.type !== 'math') continue;
		const tree = walk(candidate, 0, new Budget(), { variant: null, size: 1, scriptLevel: 0 });
		if (tree !== null && typeof tree !== 'string') return tree;
	}
	throw new MathTreeError('no <math> element in the tree');
}
