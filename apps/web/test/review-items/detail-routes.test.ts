// The detail page's deep links are in the page: #review/<id>, #docs/<name> and the old #reports/<id>, and the panel they open.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'bun:test';
import { fileURLToPath } from 'node:url';

const webDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

test('the detail page routes are in the page: hash deep links for reviews, reports and docs', () => {
	assert.match(readFileSync(path.join(webDir, 'ui', 'tabs', 'tab-route.ts'), 'utf8'), /\^#\(reports\|docs\|review\)/);
	assert.match(readFileSync(path.join(webDir, 'ui', 'detail', 'DetailPanel.svelte'), 'utf8'), /id="panel-detail"/);
	assert.match(readFileSync(path.join(webDir, 'ui', 'pages', 'PlanPage.svelte'), 'utf8'), /<DetailPanel \/>/, 'the plan page shows the detail panel');
});
