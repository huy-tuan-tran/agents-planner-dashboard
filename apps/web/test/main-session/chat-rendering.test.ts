// The chat draws transcript text, which is untrusted: in apps/web/ui/chat and the chat-visuals add-on's components (apps/web/ui/addons/chat-visuals)
// nothing renders a string as markup, and no attribute that loads, links or styles takes a value from data, except the addresses
// chat-content.ts and visual-frames.ts build and check.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { defined } from '@agent-planner/test-support/values.ts';

const uiDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'ui');
const components = [path.join(uiDir, 'chat'), path.join(uiDir, 'addons', 'chat-visuals')].flatMap((dir) =>
	readdirSync(dir)
		.filter((name) => name.endsWith('.svelte'))
		.map((name): [string, string] => [name, readFileSync(path.join(dir, name), 'utf8').replace(/<style[\s\S]*?<\/style>/g, '')]),
);

// Every way a Svelte template binds data to an attribute: name={...}, name="...{...}...", the {name} shorthand, and style:prop={...}.
const DATA_BOUND = /\b(src|href|xlink:href|style|srcset|srcdoc|action|formaction)\s*=\s*(?:\{|"[^"]*\{|'[^']*\{)|\{(src|href|style|srcset|srcdoc)\}|\bstyle:[\w-]+/g;

// The only data-bound addresses the chat has, each built by a checked function: an image's (a checked data: URL or the chat-images route), a
// static visual's page (made safe by sanitizeHtmlPage) and a scripted visual's address (the chat-visual route). The frames' sandboxes are
// checked in apps/web/test/docs/html-sandbox.test.ts.
const ALLOWED: Readonly<Record<string, { binding: string; builtBy: RegExp }[]>> = {
	'ChatPicture.svelte': [{ binding: 'src={src}', builtBy: /const src = \$derived\(chatImageSrc\(source\)\)/ }],
	'ChipThumb.svelte': [{ binding: 'src={src}', builtBy: /const src = \$derived\(previewSrc\(preview\)\)/ }],
	'VisualFrame.svelte': [{ binding: 'srcdoc={page.html}', builtBy: /const page = \$derived\(sanitizeHtmlPage\(source, null, pageId\)\)/ }],
	'ScriptedFrame.svelte': [{ binding: 'src={src}', builtBy: /const src = \$derived\(scriptedFrameSrc\(target\)\)/ }],
};
// The one spread: the static frame's CSP, which Svelte's iframe type does not know.
const ALLOWED_SPREADS: Readonly<Record<string, string>> = { 'VisualFrame.svelte': '{...{ csp: frameCsp }}' };

test('no chat component binds data to an attribute that loads, links or styles, but the checked image address', () => {
	assert.ok(components.some(([name]) => name === 'PromptCard.svelte'), 'the walk found the chat components');
	assert.ok(components.some(([name]) => name === 'ScriptedFrame.svelte'), 'the walk found the chat-visuals components');
	for (const [name, text] of components) {
		assert.doesNotMatch(text, /\{@html\b/, `${name}: {@html}`);
		const found = [...text.matchAll(DATA_BOUND)].map((match) => text.slice(match.index, text.indexOf('}', match.index) + 1));
		const allowed = ALLOWED[name] ?? [];
		for (const binding of found) assert.ok(allowed.some((entry) => entry.binding === binding), `${name}: ${binding} binds data to an attribute that loads, links or styles`);
		for (const entry of allowed) {
			assert.ok(found.includes(entry.binding), `${name}: the allowed ${entry.binding} is still there (else drop it from ALLOWED)`);
			assert.match(text, entry.builtBy, `${name}: ${entry.binding} comes from its checked builder`);
		}
	}
});

/** The `{...x}` attribute spreads of a template: a `{...` at the top level of a tag, not an object spread inside an attribute's expression. */
function attributeSpreads(markup: string): string[] {
	const found: string[] = [];
	let inTag = false;
	let depth = 0;
	let quote = '';
	let start = -1;
	for (let at = 0; at < markup.length; at += 1) {
		const char = markup.charAt(at);
		if (!inTag) {
			inTag = char === '<' && /[a-zA-Z]/.test(markup.charAt(at + 1));
			continue;
		}
		if (quote) {
			if (char === quote) quote = '';
			continue;
		}
		if (depth === 0 && (char === '"' || char === "'")) quote = char;
		else if (char === '{') {
			if (depth === 0 && /^\{\s*\.\.\./.test(markup.slice(at))) start = at;
			depth += 1;
		} else if (char === '}') {
			depth -= 1;
			if (depth === 0 && start !== -1) {
				found.push(markup.slice(start, at + 1));
				start = -1;
			}
		} else if (char === '>' && depth === 0) inTag = false;
	}
	return found;
}

test('no chat component spreads attributes, which could set any of them, but the static frame\'s CSP', () => {
	for (const [name, text] of components) {
		const spreads = attributeSpreads(text.replace(/<script[\s\S]*?<\/script>/g, ''));
		assert.deepEqual(spreads, ALLOWED_SPREADS[name] ? [ALLOWED_SPREADS[name]] : [], `${name}: attribute spreads`);
	}
	assert.match(defined(components.find(([name]) => name === 'VisualFrame.svelte'), 'VisualFrame')[1], /const frameCsp = htmlFrameCsp\(location\.origin\)/);
});

test('the guard sees every form of binding it bans', () => {
	const samples = ['<img src={url}>', '<a href="/x/{id}">', '<img {src}>', '<div style:height={h}>', "<div style='color: {c}'>", '<iframe srcdoc={page}>'];
	for (const sample of samples) assert.ok([...sample.matchAll(DATA_BOUND)].length > 0, sample);
	assert.equal([...'<img alt={name} loading="lazy">'.matchAll(DATA_BOUND)].length, 0);
	assert.deepEqual(attributeSpreads('<iframe {...{ csp: x }} title={t}></iframe><input oninput={() => (a = { ...b, c: 1 })} />'), ['{...{ csp: x }}']);
});
