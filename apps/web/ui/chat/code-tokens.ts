// Highlighting for the code blocks in a chat reply: a small tokenizer, bundled with the page, that cuts a block's text into tokens the
// component draws as {...} text spans with a class per kind. It never builds markup, so the text of a reply is never interpreted.
//
// Each language is a list of sticky patterns tried in order at every position; the first that matches makes the token, and a position no
// pattern matches is one character of plain text. Every pattern consumes at least one character and none can backtrack badly, so a block is
// tokenized in one linear pass. A language this file does not know comes back as one plain token.

export type CodeTokenKind = 'plain' | 'comment' | 'string' | 'number' | 'keyword' | 'literal' | 'type' | 'function' | 'property' | 'tag' | 'attribute' | 'variable' | 'inserted' | 'deleted' | 'meta';

export interface CodeToken {
	kind: CodeTokenKind;
	text: string;
}

/** What a word means in a language: the identifier pattern classifies each word it matches through these. */
interface Words {
	keywords: ReadonlySet<string>;
	literals: ReadonlySet<string>;
	/** A capitalised word is a type (C-like languages). */
	capitalTypes: boolean;
	/** A word followed by `(` is a call. */
	calls: boolean;
}

type Rule = { kind: CodeTokenKind; pattern: RegExp } | { kind: 'word'; pattern: RegExp };

interface Grammar {
	rules: Rule[];
	words?: Words;
}

const words = (list: string): ReadonlySet<string> => new Set(list.split(' '));
const rule = (kind: CodeTokenKind | 'word', source: string, flags = ''): Rule => ({ kind, pattern: new RegExp(source, `y${flags}`) });

// Shared pieces. A string may be left open at the end of a line (a reply cut short): it then ends there.
const DOUBLE_QUOTED = String.raw`"(?:[^"\\\n]|\\.)*"?`;
const SINGLE_QUOTED = String.raw`'(?:[^'\\\n]|\\.)*'?`;
const NUMBER = String.raw`(?:0[xX][\da-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?|\.\d[\d_]*(?:[eE][+-]?\d+)?)[nNfFlLuU]?\b`;
const IDENTIFIER = String.raw`[A-Za-z_$][\w$]*`;
const LINE_COMMENT = String.raw`//[^\n]*`;
const BLOCK_COMMENT = String.raw`/\*[\s\S]*?(?:\*/|$)`;
const HASH_COMMENT = String.raw`#[^\n]*`;

const C_LIKE_LITERALS = words('true false null undefined nil None True False NaN Infinity this self super');

const JS_KEYWORDS = words(
	'abstract as async await break case catch class const continue debugger declare default delete do else enum export extends finally for from function get if implements import in infer instanceof interface is keyof let namespace new of private protected public readonly return satisfies set static switch throw try type typeof var void while with yield',
);
const GO_KEYWORDS = words('break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var');
const RUST_KEYWORDS = words('as async await break const continue crate dyn else enum extern fn for if impl in let loop match mod move mut pub ref return static struct trait type unsafe use where while');
const C_FAMILY_KEYWORDS = words(
	'abstract auto break case catch char class const continue default delete do double else enum extends extern final finally float for friend goto if implements import inline instanceof int interface long namespace new operator override package private protected public register return short signed sizeof static struct switch template throw throws try typedef typename union unsigned using virtual void volatile while fun val var when object companion data sealed internal lateinit init func let guard defer protocol extension import',
);
const PYTHON_KEYWORDS = words('and as assert async await break class continue def del elif else except finally for from global if import in is lambda match case nonlocal not or pass raise return try while with yield');
const RUBY_KEYWORDS = words('alias and begin break case class def defined do else elsif end ensure for if in module next not or redo rescue retry return then undef unless until when while yield require attr_accessor attr_reader');
const SHELL_KEYWORDS = words('if then else elif fi for while until do done case esac in function return local export readonly unset set shift exit source alias declare');
const SQL_KEYWORDS = words(
	'select from where and or not insert into values update set delete create table index view drop alter add column primary key foreign references join left right inner outer full cross on group by order having limit offset as distinct union all exists in is null like between case when then else end begin commit rollback transaction default unique check returning with asc desc count sum avg min max',
);

const cLike = (keywords: ReadonlySet<string>, extra: Rule[] = []): Grammar => ({
	rules: [rule('comment', LINE_COMMENT), rule('comment', BLOCK_COMMENT), ...extra, rule('string', DOUBLE_QUOTED), rule('string', SINGLE_QUOTED), rule('number', NUMBER), rule('word', IDENTIFIER)],
	words: { keywords, literals: C_LIKE_LITERALS, capitalTypes: true, calls: true },
});

const JAVASCRIPT = cLike(JS_KEYWORDS, [rule('string', String.raw`\x60(?:[^\x60\\]|\\[\s\S])*\x60?`), rule('meta', String.raw`@[A-Za-z_]\w*`)]);
const GO = cLike(GO_KEYWORDS, [rule('string', String.raw`\x60[^\x60]*\x60?`)]);
const RUST = cLike(RUST_KEYWORDS, [rule('meta', String.raw`#!?\[[^\]\n]*\]?`), rule('meta', String.raw`[A-Za-z_]\w*!`)]);
const C_FAMILY = cLike(C_FAMILY_KEYWORDS, [rule('meta', String.raw`#\s*[A-Za-z]+[^\n]*`), rule('meta', String.raw`@[A-Za-z_]\w*`)]);

const PYTHON: Grammar = {
	rules: [
		rule('comment', HASH_COMMENT),
		rule('string', String.raw`[rRbBuUfF]{0,2}"""[\s\S]*?(?:"""|$)`),
		rule('string', String.raw`[rRbBuUfF]{0,2}'''[\s\S]*?(?:'''|$)`),
		rule('string', `[rRbBuUfF]{0,2}${DOUBLE_QUOTED}`),
		rule('string', `[rRbBuUfF]{0,2}${SINGLE_QUOTED}`),
		rule('meta', String.raw`@[A-Za-z_][\w.]*`),
		rule('number', NUMBER),
		rule('word', IDENTIFIER),
	],
	words: { keywords: PYTHON_KEYWORDS, literals: C_LIKE_LITERALS, capitalTypes: true, calls: true },
};

const RUBY: Grammar = {
	rules: [rule('comment', HASH_COMMENT), rule('string', DOUBLE_QUOTED), rule('string', SINGLE_QUOTED), rule('literal', String.raw`:[A-Za-z_]\w*[?!]?`), rule('variable', String.raw`@{1,2}[A-Za-z_]\w*`), rule('number', NUMBER), rule('word', String.raw`[A-Za-z_]\w*[?!]?`)],
	words: { keywords: RUBY_KEYWORDS, literals: C_LIKE_LITERALS, capitalTypes: true, calls: true },
};

const SHELL: Grammar = {
	rules: [
		rule('comment', String.raw`(?:^|(?<=\s))#[^\n]*`, 'm'),
		rule('string', DOUBLE_QUOTED),
		rule('string', SINGLE_QUOTED),
		rule('variable', String.raw`\$(?:\{[^}\n]*\}?|[A-Za-z_]\w*|[0-9@#?*$!-])`),
		rule('attribute', String.raw`(?<![\w-])--?[A-Za-z][\w-]*`),
		rule('number', String.raw`\b\d+\b`),
		rule('word', String.raw`[A-Za-z_][\w.-]*`),
	],
	words: { keywords: SHELL_KEYWORDS, literals: words('true false'), capitalTypes: false, calls: false },
};

const JSON_GRAMMAR: Grammar = {
	rules: [rule('comment', LINE_COMMENT), rule('comment', BLOCK_COMMENT), rule('property', String.raw`"(?:[^"\\\n]|\\.)*"(?=\s*:)`), rule('string', DOUBLE_QUOTED), rule('number', String.raw`-?${NUMBER}`), rule('literal', String.raw`\b(?:true|false|null)\b`)],
};

const YAML: Grammar = {
	rules: [
		rule('comment', String.raw`(?:^|(?<=\s))#[^\n]*`, 'm'),
		rule('property', String.raw`(?<=^[ \t]*(?:-[ \t]+)?)[^\s#:'"][^:\n#]*?(?=:(?:\s|$))`, 'm'),
		rule('string', DOUBLE_QUOTED),
		rule('string', SINGLE_QUOTED),
		rule('meta', String.raw`^(?:---|\.\.\.)$`, 'm'),
		rule('literal', String.raw`\b(?:true|false|null|yes|no|on|off)\b`),
		rule('number', String.raw`-?${NUMBER}`),
	],
};

const TOML: Grammar = {
	rules: [rule('comment', HASH_COMMENT), rule('meta', String.raw`^\s*\[\[?[^\]\n]*\]\]?`, 'm'), rule('property', String.raw`(?<=^\s*)[A-Za-z0-9_.-]+(?=\s*=)`, 'm'), rule('string', DOUBLE_QUOTED), rule('string', SINGLE_QUOTED), rule('literal', String.raw`\b(?:true|false)\b`), rule('number', NUMBER)],
};

const CSS: Grammar = {
	rules: [
		rule('comment', BLOCK_COMMENT),
		rule('string', DOUBLE_QUOTED),
		rule('string', SINGLE_QUOTED),
		rule('meta', String.raw`@[A-Za-z-]+`),
		rule('property', String.raw`--?[A-Za-z][\w-]*(?=\s*:)`),
		rule('property', String.raw`[A-Za-z][\w-]*(?=\s*:[^{};\n]*;)`),
		rule('number', String.raw`-?(?:\d+\.?\d*|\.\d+)(?:%|[A-Za-z]+)?`),
		rule('literal', String.raw`#[\da-fA-F]{3,8}\b`),
		rule('type', String.raw`[.#][A-Za-z_][\w-]*`),
		rule('function', String.raw`[A-Za-z-]+(?=\()`),
	],
};

const MARKUP: Grammar = {
	rules: [
		rule('comment', String.raw`<!--[\s\S]*?(?:-->|$)`),
		rule('meta', String.raw`<![A-Za-z][^>]*>?`),
		rule('tag', String.raw`</?[A-Za-z][\w:.-]*`),
		rule('tag', String.raw`/?>`),
		rule('attribute', String.raw`(?<=\s)[A-Za-z_:@][\w:.@-]*(?==)`),
		rule('string', String.raw`"[^"]*"?`),
		rule('string', String.raw`'[^']*'?`),
		rule('literal', String.raw`&[#\w]+;`),
	],
};

const DIFF: Grammar = {
	rules: [rule('meta', String.raw`^(?:@@[^\n]*|diff [^\n]*|index [^\n]*|\+\+\+ [^\n]*|--- [^\n]*)`, 'm'), rule('inserted', String.raw`^\+[^\n]*`, 'm'), rule('deleted', String.raw`^-[^\n]*`, 'm')],
};

const SQL: Grammar = {
	rules: [rule('comment', String.raw`--[^\n]*`), rule('comment', BLOCK_COMMENT), rule('string', SINGLE_QUOTED), rule('property', String.raw`"(?:[^"\n]|"")*"?`), rule('number', NUMBER), rule('word', IDENTIFIER)],
	words: { keywords: SQL_KEYWORDS, literals: words('true false null'), capitalTypes: false, calls: true },
};

const GRAMMARS: Record<string, Grammar> = {
	js: JAVASCRIPT,
	javascript: JAVASCRIPT,
	jsx: JAVASCRIPT,
	mjs: JAVASCRIPT,
	cjs: JAVASCRIPT,
	ts: JAVASCRIPT,
	typescript: JAVASCRIPT,
	tsx: JAVASCRIPT,
	json: JSON_GRAMMAR,
	jsonc: JSON_GRAMMAR,
	json5: JSON_GRAMMAR,
	jsonl: JSON_GRAMMAR,
	sh: SHELL,
	bash: SHELL,
	zsh: SHELL,
	shell: SHELL,
	console: SHELL,
	shellscript: SHELL,
	py: PYTHON,
	python: PYTHON,
	rb: RUBY,
	ruby: RUBY,
	go: GO,
	golang: GO,
	rs: RUST,
	rust: RUST,
	c: C_FAMILY,
	h: C_FAMILY,
	cpp: C_FAMILY,
	'c++': C_FAMILY,
	cs: C_FAMILY,
	csharp: C_FAMILY,
	java: C_FAMILY,
	kotlin: C_FAMILY,
	kt: C_FAMILY,
	swift: C_FAMILY,
	css: CSS,
	scss: CSS,
	less: CSS,
	html: MARKUP,
	xml: MARKUP,
	svg: MARKUP,
	svelte: MARKUP,
	vue: MARKUP,
	yaml: YAML,
	yml: YAML,
	toml: TOML,
	ini: TOML,
	diff: DIFF,
	patch: DIFF,
	sql: SQL,
};

/** The name of the language a fence names, as this tokenizer knows it, or null when it does not (the block is then drawn plain). */
export function codeLanguage(lang: string): string | null {
	const name = lang.trim().toLowerCase();
	return Object.hasOwn(GRAMMARS, name) ? name : null;
}

const FOLLOWED_BY_CALL = /\s*\(/y;

function wordKind(word: string, followedByCall: boolean, known: Words): CodeTokenKind {
	if (known.keywords.has(word)) return 'keyword';
	if (known.literals.has(word)) return 'literal';
	// `new Plan(...)` names a type: a capitalised word is one even when called.
	if (known.capitalTypes && /^[A-Z][a-z0-9]/.test(word)) return 'type';
	if (known.calls && followedByCall) return 'function';
	return 'plain';
}

/** The text of a code block cut into tokens; neighbours of one kind are merged. Joined back, the tokens are the text, character for character. */
export function tokenizeCode(text: string, lang: string): CodeToken[] {
	const name = codeLanguage(lang);
	const grammar = name === null ? undefined : GRAMMARS[name];
	if (!grammar) return text ? [{ kind: 'plain', text }] : [];
	const tokens: CodeToken[] = [];
	const push = (kind: CodeTokenKind, value: string) => {
		const last = tokens.at(-1);
		if (last?.kind === kind) last.text += value;
		else tokens.push({ kind, text: value });
	};
	let at = 0;
	while (at < text.length) {
		let matched = false;
		for (const { kind, pattern } of grammar.rules) {
			pattern.lastIndex = at;
			const found = pattern.exec(text)?.[0];
			if (!found) continue;
			const end = at + found.length;
			FOLLOWED_BY_CALL.lastIndex = end;
			push(kind !== 'word' ? kind : grammar.words ? wordKind(found, FOLLOWED_BY_CALL.test(text), grammar.words) : 'plain', found);
			at = end;
			matched = true;
			break;
		}
		if (!matched) {
			push('plain', text.charAt(at));
			at += 1;
		}
	}
	return tokens;
}
