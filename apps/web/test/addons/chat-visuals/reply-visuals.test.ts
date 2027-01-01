// The chat-visuals add-on on the page (specs/addons/chat-visuals.md): `::visual` lines and visual fences cut out of a reply in place
// (apps/web/ui/chat/chat-content.ts), at most 8 per reply, nothing inside another fence; the frames' addresses, messages and sizes
// (apps/web/ui/addons/chat-visuals/visual-frames.ts); and with the add-on off, a reply that is all markdown and no renderer handed out.
import assert from 'node:assert/strict';
import { afterEach, test } from 'bun:test';
import type { Component } from 'svelte';
import { overrideAddonForTests } from '@agent-planner/core/domain/addons.ts';
import { CHAT_VISUAL_FILE_RE } from '@agent-planner/core/storage/chat-visuals.ts';
import { MAX_VISUALS_PER_REPLY, VISUAL_FILE_RE, parseVisualLine, replyParts, visualsSkippedText } from '../../../ui/chat/chat-content.ts';
import type { VisualReplyPart } from '../../../ui/chat/chat-content.ts';
import { FENCE_TITLES, FRAME_MAX_HEIGHT, FRAME_MESSAGES, FRAME_MIN_HEIGHT, frameMessage, scriptedFrameSrc, staticFrameHeight, staticVisualSource, svgAspectRatio } from '../../../ui/addons/chat-visuals/visual-frames.ts';
import { clearRegistryForTests, registerRenderer, rendererFor } from '../../../ui/addons/registry.ts';
import { parseMarkdown } from '../../../ui/lib/markdown.ts';

afterEach(() => {
	overrideAddonForTests('chat-visuals', null);
	clearRegistryForTests();
});

test('a ::visual line names an image or an HTML page of the plan, with an optional title; anything else stays text', () => {
	assert.deepEqual(parseVisualLine('::visual{file="chart.png" title="Weekly load"}'), { file: 'chart.png', title: 'Weekly load', type: 'image' });
	assert.deepEqual(parseVisualLine('  ::visual{title="Flow" file="flow-2.html"}  '), { file: 'flow-2.html', title: 'Flow', type: 'html' });
	assert.deepEqual(parseVisualLine('::visual{file="shot.JPEG"}'), { file: 'shot.JPEG', title: '', type: 'image' });
	for (const line of ['::visual{file="../secret.png"}', '::visual{file="a/b.png"}', '::visual{file="x.svg"}', '::visual{file=".hidden.png"}', '::visual{file="x.png"} trailing', 'see ::visual{file="x.png"}', '::visual{}', '::visual{file=x.png}']) {
		assert.equal(parseVisualLine(line), null, line);
	}
});

test('a reply is cut into markdown, visual files and visual fences, in order; other fences stay markdown', () => {
	const reply = ['Here is the chart:', '::visual{file="load.png" title="Load"}', 'And the flow:', '```mermaid', 'graph TD; A-->B', '```', '```ts', 'const x = 1;', '```', '```svg', '<svg></svg>', '```', '```html preview', '<p>mock</p>', '```', '```html', '<p>code</p>', '```'].join('\n');
	assert.deepEqual(replyParts(reply), [
		{ kind: 'markdown', text: 'Here is the chart:' },
		{ kind: 'visual-file', file: 'load.png', title: 'Load', type: 'image' },
		{ kind: 'markdown', text: 'And the flow:' },
		{ kind: 'visual-fence', fence: 'mermaid', text: 'graph TD; A-->B' },
		{ kind: 'markdown', text: '```ts\nconst x = 1;\n```' },
		{ kind: 'visual-fence', fence: 'svg', text: '<svg></svg>' },
		{ kind: 'visual-fence', fence: 'html preview', text: '<p>mock</p>' },
		{ kind: 'markdown', text: '```html\n<p>code</p>\n```' },
	]);
	assert.deepEqual(replyParts('plain answer'), [{ kind: 'markdown', text: 'plain answer' }]);
});

test('a ::visual line or a visual fence inside another fence is code, and a fence left open runs to the end', () => {
	const quoted = ['````markdown', '::visual{file="x.png"}', '```mermaid', 'graph TD; A-->B', '```', '````'].join('\n');
	assert.deepEqual(replyParts(quoted), [{ kind: 'markdown', text: quoted }]);
	assert.deepEqual(replyParts('```svg\n<svg>'), [{ kind: 'visual-fence', fence: 'svg', text: '<svg>' }]);
});

test('a reply shows at most 8 visuals; the rest are counted in one note', () => {
	const lines = Array.from({ length: MAX_VISUALS_PER_REPLY + 3 }, (_, index) => `::visual{file="v${index}.png"}`);
	const parts = replyParts(lines.join('\n'));
	assert.equal(parts.filter((part) => part.kind === 'visual-file').length, MAX_VISUALS_PER_REPLY);
	assert.deepEqual(parts.at(-1), { kind: 'visuals-skipped', count: 3 });
	assert.equal(visualsSkippedText(3), '(3 more visuals not shown: a reply shows at most 8)');
	assert.equal(visualsSkippedText(1), '(1 more visual not shown: a reply shows at most 8)');
});

test('a scripted frame loads only an .html visual file of the plan through the chat-visual route, or the fixed mermaid page', () => {
	assert.equal(scriptedFrameSrc({ kind: 'file', plan: 'my-plan', file: 'load chart.html'.replace(' ', '-') }), '/chat-visual/my-plan/load-chart.html');
	assert.equal(scriptedFrameSrc({ kind: 'mermaid', text: 'graph TD; A-->B' }), '/chat-visual/mermaid', 'the diagram never goes in the address');
	for (const file of ['shot.png', '../x.html', 'x.htm', 'a/b.html', '']) assert.equal(scriptedFrameSrc({ kind: 'file', plan: 'my-plan', file }), null, file);
	assert.equal(scriptedFrameSrc({ kind: 'file', plan: '', file: 'x.html' }), null);
});

test('a frame\'s message is read only for its height (clamped) or its ready signal', () => {
	assert.deepEqual(frameMessage({ type: FRAME_MESSAGES.height, height: 321.2 }), { type: 'height', height: 322 });
	assert.deepEqual(frameMessage({ type: FRAME_MESSAGES.height, height: 1e9 }), { type: 'height', height: FRAME_MAX_HEIGHT });
	assert.deepEqual(frameMessage({ type: FRAME_MESSAGES.height, height: -5 }), { type: 'height', height: FRAME_MIN_HEIGHT });
	assert.deepEqual(frameMessage({ type: FRAME_MESSAGES.ready }), { type: 'ready' });
	for (const data of [null, 'chat-visual-height', { type: FRAME_MESSAGES.height, height: '300' }, { type: FRAME_MESSAGES.height, height: Number.NaN }, { type: 'navigate', to: 'x' }]) assert.equal(frameMessage(data), null);
});

test('the page reads visual file names as the CLI and the server do (the frame messages are compared in e2e/main-session/chat-visual.test.ts)', () => {
	assert.equal(VISUAL_FILE_RE.source, CHAT_VISUAL_FILE_RE.source);
	assert.equal(VISUAL_FILE_RE.flags, CHAT_VISUAL_FILE_RE.flags);
});

test('a static visual: an SVG is scaled to the frame and sized by its shape; a page has a fixed height', () => {
	assert.ok(staticVisualSource('svg', '<svg></svg>').startsWith('<style>svg{'));
	assert.equal(staticVisualSource('html preview', '<p>x</p>'), '<p>x</p>');
	assert.equal(svgAspectRatio('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 200"><rect/></svg>'), 0.5);
	assert.equal(svgAspectRatio('<svg width="300px" height="150">'), 0.5);
	assert.equal(svgAspectRatio('<svg viewBox="0,0,100,300" width="10" height="10">'), 3, 'the viewBox wins');
	assert.equal(svgAspectRatio('<svg>'), null);
	assert.equal(svgAspectRatio('no svg here'), null);
	assert.equal(staticFrameHeight(434, 0.5), 226);
	assert.equal(staticFrameHeight(434, null), 260);
	assert.equal(staticFrameHeight(0, 0.5), 260, 'before the frame is measured');
	assert.equal(staticFrameHeight(1000, 100), FRAME_MAX_HEIGHT);
	assert.deepEqual(Object.keys(FENCE_TITLES).sort(), ['html preview', 'mermaid', 'svg']);
});

test('with chat visuals off, a reply is markdown only: a ::visual line stays a line of text and each visual fence a code block', () => {
	const reply = 'Look:\n::visual{file="load.png" title="Load"}\n```html preview\n<p>hi</p>\n```\n```mermaid\ngraph TD; A-->B\n```\n```svg\n<svg></svg>\n```\nDone.';
	assert.deepEqual(replyParts(reply).map((part) => part.kind), ['markdown', 'visual-file', 'visual-fence', 'visual-fence', 'visual-fence', 'markdown']);

	overrideAddonForTests('chat-visuals', false);
	const parts = replyParts(reply);
	assert.deepEqual(parts.map((part) => part.kind), ['markdown']);
	assert.deepEqual(replyParts('  \n'), []);
	const blocks = parseMarkdown(parts[0]?.kind === 'markdown' ? parts[0].text : '');
	// `html preview` is not a language the markdown parser reads, so its fence is cut to `html`; otherwise its closing line would open a block.
	assert.deepEqual(blocks.filter((block) => block.type === 'code').map((block) => (block.type === 'code' ? [block.lang, block.text] : null)), [['html', '<p>hi</p>'], ['mermaid', 'graph TD; A-->B'], ['svg', '<svg></svg>']]);
	assert.equal(blocks.at(-1)?.type, 'paragraph', 'the text after the fences is text again');
	assert.ok(blocks.some((block) => block.type === 'paragraph' && JSON.stringify(block.inline).includes('::visual{file=\\"load.png\\"')), 'the ::visual line is text');
});

test('with chat visuals off, neither of its renderers is handed out, so the reply and the lightbox draw no frame', () => {
	const fakeVisual = (() => {}) as unknown as Component<{ part: VisualReplyPart }>;
	registerRenderer('chat-visual', 'chat-visuals', fakeVisual);
	assert.equal(rendererFor('chat-visual'), fakeVisual);
	overrideAddonForTests('chat-visuals', false);
	assert.equal(rendererFor('chat-visual'), null);
	assert.equal(rendererFor('chat-visual-frame'), null);
});
