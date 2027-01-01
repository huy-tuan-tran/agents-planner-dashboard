// A `##` section's fold toggle and its heading are one centred row (apps/web/public/style.css, ui/docs/DocBody.svelte). A layout is not
// computed in a unit test, so this pins the rules that make the row; the browser check is in apd-detail-expanded's report.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'bun:test';

const web = path.join(import.meta.dir, '..', '..');
const css = readFileSync(path.join(web, 'public', 'style.css'), 'utf8');
const rule = (selector: string) => css.split('\n').find((line) => line.startsWith(`${selector} {`)) ?? '';

test('the toggle and the heading share the first grid row, centred, with the heading margin moved onto the row', () => {
	assert.match(rule('.doc-section-head'), /display: grid; grid-template-columns: auto minmax\(0, 1fr\);.*align-items: center; margin-top: 1\.25rem/);
	assert.match(rule('.doc-section-head > .doc-fold + *'), /grid-column: 2; grid-row: 1; margin: 0/);
});

test("the block's comment tools and threads take the full row under it, never a column beside the heading", () => {
	assert.match(rule('.doc-section-head > :not(.doc-fold)'), /grid-column: 1 \/ -1/);
});

test('DocBody puts the toggle first in the section head, right before the heading block', () => {
	const body = readFileSync(path.join(web, 'ui', 'docs', 'DocBody.svelte'), 'utf8');
	assert.match(body, /<button class="doc-fold"[^\n]*<\/button>\s*\{\/if\}\s*<MarkdownBlock /);
});

test("doc headings step down in size from h3 (#) to h6 (####), none smaller than the body text, all bold", () => {
	const sizes = ["h3", "h4", "h5", "h6"].map((tag) => Number(/font-size: ([\d.]+)em; font-weight: 700/.exec(rule(`.doc-body ${tag}`))?.[1]));
	assert.deepEqual(sizes, [1.4, 1.2, 1.05, 1]);
});
