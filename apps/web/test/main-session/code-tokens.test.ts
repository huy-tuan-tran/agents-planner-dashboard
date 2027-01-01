// The chat's code highlighting (apps/web/ui/chat/code-tokens.ts): tokens that join back to the exact text, the kinds per language, plain text
// for a language it does not know, and one linear pass even over hostile input.
import assert from 'node:assert/strict';
import { test } from 'bun:test';
import { codeLanguage, tokenizeCode, type CodeToken } from '../../ui/chat/code-tokens.ts';

const kinds = (tokens: readonly CodeToken[], kind: CodeToken['kind']) => tokens.filter((token) => token.kind === kind).map((token) => token.text);
const joined = (tokens: readonly CodeToken[]) => tokens.map((token) => token.text).join('');

const SAMPLES: [string, string][] = [
	['ts', 'export async function load(id: string): Promise<Plan> {\n\t// read it once\n\tconst raw = `plan ${id}`; /* cached */\n\treturn new Plan(raw, 0x1f, 1.5e3, null);\n}'],
	['python', 'def main(argv):\n    """Docs\n    more"""\n    x = f"{argv}"  # note\n    return None\n@cache\nclass Box: pass'],
	['bash', 'export NAME="a b" # set\nif [ -n "$NAME" ]; then echo ${NAME} --flag -x; fi\necho it\'s'],
	['json', '{"name": "x", "n": -12.5e2, "ok": true, "none": null, "list": [1, "two"]}'],
	['yaml', 'name: dashboard # app\nitems:\n  - key: "v"\n    on: yes\n---\n'],
	['css', '.chat-code { color: #fff; --tok: 1px; }\n@media (max-width: 400px) { a:hover { margin: calc(1px + 2%); } }'],
	['html', '<!doctype html>\n<div class="a" data-x=\'1\'>Tom &amp; "Jerry"<br/></div><!-- note -->'],
	['diff', 'diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1,2 +1,2 @@\n-old line\n+new line\n context'],
	['rust', '#[derive(Debug)]\nfn main() { let mut v: Vec<u8> = vec![1, 2]; println!("{}", v.len()); }'],
	['go', 'package main\nfunc main() { s := `raw\nstring`; fmt.Println(s, nil) }'],
	['sql', "SELECT name, count(*) FROM plans WHERE status = 'active' -- live\nGROUP BY name;"],
	['toml', '[package]\nname = "x" # yes\nok = true\n'],
	['', 'no language at all'],
	['brainfuck', '++[>+<-]'],
	['ts', 'const s = "never closed\nconst t = 1; /* never closed either'],
];

test('the tokens of every sample join back to the exact text, and neighbours of one kind are merged', () => {
	for (const [lang, text] of SAMPLES) {
		const tokens = tokenizeCode(text, lang);
		assert.equal(joined(tokens), text, `${lang || '(none)'} round trip`);
		tokens.forEach((token, index) => {
			assert.ok(token.text.length > 0, 'no empty token');
			if (index > 0) assert.notEqual(token.kind, tokens[index - 1]?.kind, `${lang}: two ${token.kind} tokens in a row are one`);
		});
	}
	assert.deepEqual(tokenizeCode('', 'ts'), []);
});

test('TypeScript: keywords, literals, strings and template strings, comments, numbers, calls and types', () => {
	const tokens = tokenizeCode(SAMPLES[0]?.[1] ?? '', 'ts');
	assert.deepEqual(kinds(tokens, 'keyword').map((text) => text.trim()), ['export', 'async', 'function', 'const', 'return', 'new']);
	assert.deepEqual(kinds(tokens, 'comment'), ['// read it once', '/* cached */']);
	assert.deepEqual(kinds(tokens, 'string'), ['`plan ${id}`']);
	assert.deepEqual(kinds(tokens, 'number'), ['0x1f', '1.5e3']);
	assert.deepEqual(kinds(tokens, 'literal'), ['null']);
	assert.deepEqual(kinds(tokens, 'function'), ['load']);
	assert.deepEqual(kinds(tokens, 'type'), ['Promise', 'Plan', 'Plan']);
});

test('a string or block comment left open (a reply cut short) ends at the end of its line or of the block', () => {
	const tokens = tokenizeCode(SAMPLES[14]?.[1] ?? '', 'ts');
	assert.deepEqual(kinds(tokens, 'string'), ['"never closed']);
	assert.deepEqual(kinds(tokens, 'comment'), ['/* never closed either']);
});

test('the other languages mark what a reader looks for', () => {
	const shell = tokenizeCode(SAMPLES[2]?.[1] ?? '', 'bash');
	assert.deepEqual(kinds(shell, 'variable'), ['${NAME}'], '"$NAME" stays inside its string');
	assert.deepEqual(kinds(shell, 'comment'), ['# set']);
	assert.deepEqual(kinds(shell, 'attribute'), ['-n', '--flag', '-x']);
	assert.deepEqual(kinds(shell, 'keyword').map((text) => text.trim()), ['export', 'if', 'then', 'fi']);
	const json = tokenizeCode(SAMPLES[3]?.[1] ?? '', 'json');
	assert.deepEqual(kinds(json, 'property'), ['"name"', '"n"', '"ok"', '"none"', '"list"']);
	assert.deepEqual(kinds(json, 'literal'), ['true', 'null']);
	const python = tokenizeCode(SAMPLES[1]?.[1] ?? '', 'py');
	assert.ok(kinds(python, 'string').includes('"""Docs\n    more"""'), 'a triple-quoted string spans lines');
	assert.deepEqual(kinds(python, 'meta'), ['@cache']);
	const diff = tokenizeCode(SAMPLES[7]?.[1] ?? '', 'diff');
	assert.deepEqual(kinds(diff, 'inserted'), ['+new line']);
	assert.deepEqual(kinds(diff, 'deleted'), ['-old line']);
	const html = tokenizeCode(SAMPLES[6]?.[1] ?? '', 'html');
	assert.deepEqual(kinds(html, 'comment'), ['<!-- note -->']);
	assert.ok(kinds(html, 'attribute').includes('class') && kinds(html, 'attribute').includes('data-x'));
	assert.ok(kinds(html, 'tag').includes('<div'));
});

test('a language it does not know, or none, is one plain token; fence names are matched without case', () => {
	assert.deepEqual(tokenizeCode('no language at all', ''), [{ kind: 'plain', text: 'no language at all' }]);
	assert.deepEqual(tokenizeCode('++[>+<-]', 'brainfuck'), [{ kind: 'plain', text: '++[>+<-]' }]);
	assert.equal(codeLanguage(' TypeScript '), 'typescript');
	assert.equal(codeLanguage('mermaid'), null);
});

test('hostile input stays one linear pass: long runs that almost match a pattern', () => {
	const inputs: [string, string][] = [
		['css', 'a:'.repeat(20000)],
		['ts', '/'.repeat(20000) + '"'.repeat(20000) + '\\'.repeat(20000)],
		['yaml', `${'- '.repeat(10000)}k: v`],
		['html', '<a '.repeat(20000)],
		['python', "'''".repeat(5000)],
	];
	for (const [lang, text] of inputs) {
		const started = performance.now();
		assert.equal(joined(tokenizeCode(text, lang)), text);
		assert.ok(performance.now() - started < 2000, `${lang}: ${Math.round(performance.now() - started)} ms`);
	}
});
