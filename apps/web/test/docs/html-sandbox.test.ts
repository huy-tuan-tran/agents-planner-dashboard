// An HTML doc is shown only inside a sandboxed iframe with an empty sandbox attribute (no scripts, no same-origin, no forms, no popups),
// built from the sanitized page; a chat visual likewise, or in the chat's one scripted frame, whose sandbox allows scripts and nothing else
// (never allow-same-origin); and the lightbox the docs and the chat open is in the page.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { test } from 'bun:test';
import { fileURLToPath } from 'node:url';

const webDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (...parts: string[]) => readFileSync(path.join(webDir, ...parts), 'utf8');

test('HTML pages go only into a sandboxed iframe with an empty sandbox attribute', () => {
	const text = read('ui', 'docs', 'HtmlDoc.svelte');
	assert.match(text, /<iframe [^>]*\bsandbox=""/);
	assert.doesNotMatch(text, /allow-scripts|allow-same-origin|allow-top-navigation|allow-popups|allow-forms/);
	assert.match(text, /csp: frameCsp/, 'the frame carries the CSP');
	assert.match(text, /const frameCsp = htmlFrameCsp\(location\.origin\)/);
	assert.match(text, /sanitizeHtmlPage\(doc\.content/);
	assert.match(text, /srcdoc=\{page\.html\}/);
	assert.match(text, /referrerpolicy="no-referrer"/);
	assert.doesNotMatch(text, /<iframe [^>]*\b(src|allow)=/, 'no src to load and no feature policy');
});

test('a static chat visual goes only into a frame with an empty sandbox, built from the sanitized page with the docs\' frame CSP', () => {
	const text = read('ui', 'addons', 'chat-visuals', 'VisualFrame.svelte');
	assert.match(text, /<iframe [^>]*\bsandbox=""/);
	assert.doesNotMatch(text, /allow-scripts|allow-same-origin|allow-top-navigation|allow-popups|allow-forms/);
	assert.match(text, /\{\.\.\.\{ csp: frameCsp \}\}/);
	assert.match(text, /const frameCsp = htmlFrameCsp\(location\.origin\)/);
	assert.match(text, /sanitizeHtmlPage\(source, null, pageId\)/);
	assert.match(text, /srcdoc=\{page\.html\}/);
	assert.match(text, /referrerpolicy="no-referrer"/);
	assert.doesNotMatch(text, /<iframe [^>]*\b(src|allow)=/, 'no src to load and no feature policy');
});

test('the scripted chat frame allows scripts and nothing else, loads only the chat-visual route, and trusts a message only from its own window', () => {
	const text = read('ui', 'addons', 'chat-visuals', 'ScriptedFrame.svelte');
	assert.equal([...text.matchAll(/<iframe\b/g)].length, 1);
	assert.match(text, /<iframe [^>]*\bsandbox="allow-scripts"/);
	assert.doesNotMatch(text, /allow-same-origin|allow-top-navigation|allow-popups|allow-forms|allow-modals|allow-downloads/);
	assert.match(text, /const src = \$derived\(scriptedFrameSrc\(target\)\)/);
	assert.match(text, /referrerpolicy="no-referrer"/);
	assert.match(text, /event\.source !== frame\.contentWindow/, 'the frame\'s origin is null: its messages are told by their window');
	assert.doesNotMatch(text, /event\.origin|srcdoc|\ballow=/);
});

test('allow-scripts appears only in the chat\'s scripted frame, and no component but HtmlDoc, VisualFrame and ScriptedFrame makes a frame', () => {
	assert.match(read('ui', 'detail', 'DetailPanel.svelte'), /<HtmlDoc doc=/);
	const frameMakers = [path.join('docs', 'HtmlDoc.svelte'), path.join('addons', 'chat-visuals', 'VisualFrame.svelte'), path.join('addons', 'chat-visuals', 'ScriptedFrame.svelte')];
	const uiDir = path.join(webDir, 'ui');
	for (const name of readdirSync(uiDir, { recursive: true, encoding: 'utf8' }).filter((entry) => /\.(svelte|ts)$/.test(entry))) {
		const text = read('ui', name);
		if (name !== path.join('addons', 'chat-visuals', 'ScriptedFrame.svelte')) assert.doesNotMatch(text, /allow-scripts/, `${name}: allow-scripts is only in ScriptedFrame`);
		assert.doesNotMatch(text, /allow-same-origin/, `${name}: never allow-same-origin`);
		if (frameMakers.includes(name)) continue;
		assert.doesNotMatch(text, /<iframe|createElement\(['"]iframe/, `${name}: a frame is made only by HtmlDoc, VisualFrame and ScriptedFrame`);
	}
});

test('the lightbox is a dialog the plan page shows, and shows a chat visual in the chat\'s own frame components', () => {
	const lightbox = read('ui', 'docs', 'Lightbox.svelte');
	assert.match(lightbox, /id="image-lightbox-actual"/);
	assert.match(lightbox, /rendererFor\('chat-visual-frame'\)/, 'the frame comes from the chat-visuals add-on through the registry');
	const expanded = read('ui', 'addons', 'chat-visuals', 'ExpandedVisual.svelte');
	assert.match(expanded, /<VisualFrame source=\{frame\.source\} \{title\} expanded \/>/);
	assert.match(expanded, /<ScriptedFrame target=\{frame\.target\} \{title\} expanded \/>/);
	assert.match(read('ui', 'pages', 'PlanPage.svelte'), /<Lightbox \/>/, 'the plan page shows the image lightbox');
});
