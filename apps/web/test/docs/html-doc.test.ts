// What the sandboxed frame of an HTML doc is told, with no DOM: the CSP, which CSS survives, which image sources count.
import assert from 'node:assert/strict';
import { test } from 'bun:test';
import { HTML_ASSET_RE, HTML_DATA_IMAGE_RE, htmlFrameCsp, stripImports } from '../../ui/docs/html-doc.ts';

test('the frame CSP allows nothing but inline styles and images from this server or data: URIs', () => {
	const csp = htmlFrameCsp('http://127.0.0.1:4173');
	assert.equal(csp, "default-src 'none'; img-src http://127.0.0.1:4173 data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'");
	assert.doesNotMatch(csp, /script-src|unsafe-eval|connect-src/);
});

test('CSS keeps no @import and loads nothing but data: images', () => {
	assert.equal(stripImports('@import url(https://x.test/a.css); p { color: red }'), ' p { color: red }');
	assert.equal(stripImports('@import "a.css"\n;b{}'), 'b{}', 'an @import up to its semicolon goes');
	assert.equal(stripImports('div { background: url(https://x.test/a.png) }'), 'div { background: none }');
	assert.equal(stripImports("div { background: url( '/api/x' ) }"), 'div { background: none }');
	assert.equal(stripImports('div { background: url(data:image/png;base64,AAAA) }'), 'div { background: url(data:image/png;base64,AAAA) }', 'a data: image stays');
	assert.equal(stripImports('div { background: url(data:text/html,hi) }'), 'div { background: none }', 'only data:image/');
});

test('an image source counts when it is a bare assets/ file name or a base64 data: image', () => {
	assert.ok(HTML_ASSET_RE.test('assets/shot-1.png'));
	assert.ok(HTML_ASSET_RE.test('assets/A.JPEG'));
	for (const bad of ['assets/../x.png', 'assets/sub/x.png', 'http://x.test/assets/x.png', '/assets/x.png', 'assets/x.svg', 'assets/.png', 'attachments/x.png']) assert.ok(!HTML_ASSET_RE.test(bad), bad);
	assert.equal(HTML_ASSET_RE.exec('assets/shot-1.png')?.[1], 'shot-1.png');
	assert.ok(HTML_DATA_IMAGE_RE.test('data:image/png;base64,iVBORw0KGgo='));
	for (const bad of ['data:image/svg+xml;base64,AAAA', 'data:text/html;base64,AAAA', 'data:image/png,AAAA', 'data:image/png;base64,AA AA', 'javascript:alert(1)']) assert.ok(!HTML_DATA_IMAGE_RE.test(bad), bad);
});
