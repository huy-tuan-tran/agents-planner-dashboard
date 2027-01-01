// Reading a detail never takes the Main session chat away: the detail is a non-modal floating panel flush against the left edge, in front of the left column (full width on a narrow screen), the active tab's panel and the chat keep their place,
// and panels are hidden, never unmounted, so the chat's draft, scroll and focus survive opening and closing a detail.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'bun:test';
import { escapeClosesDetail, visiblePanels } from '../../ui/detail/detail-layout.ts';

const webDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (...parts: string[]): string => readFileSync(path.join(webDir, ...parts), 'utf8');

test('with no detail open only the active tab shows; with one, the detail shows beside the active tab, which never changes', () => {
	assert.deepEqual(visiblePanels(false, 'docs'), ['docs']);
	assert.deepEqual(visiblePanels(true, 'main'), ['detail', 'main']);
	assert.deepEqual(visiblePanels(true, 'docs'), ['detail', 'docs'], 'a doc opened from the Docs tab leaves the Docs tab as it was');
	assert.deepEqual(visiblePanels(true, 'plans'), ['detail', 'plans']);
});

test('Escape closes the detail, except in a field, in a dialog, or when another handler used the key', () => {
	const press = (target: { tagName?: string; isContentEditable?: boolean } | null, over: Partial<{ key: string; defaultPrevented: boolean }> = {}, dialog = false): boolean => escapeClosesDetail({ key: 'Escape', defaultPrevented: false, target: target as EventTarget | null, ...over }, dialog);
	assert.equal(press({ tagName: 'DIV' }), true);
	assert.equal(press({ tagName: 'TEXTAREA' }), false, 'the chat box keeps Escape for its hints');
	assert.equal(press({ tagName: 'INPUT' }), false);
	assert.equal(press({ tagName: 'DIV', isContentEditable: true }), false);
	assert.equal(press({ tagName: 'DIV' }, {}, true), false);
	assert.equal(press({ tagName: 'DIV' }, { defaultPrevented: true }), false);
	assert.equal(press({ tagName: 'DIV' }, { key: 'Enter' }), false);
});

test('the draft lives in the chat state and the page hides panels, never swaps them out: the chat section is not inside a detail condition, the detail is the layout\'s first child (the panel in front of the left column) and the panel is in the stylesheet', () => {
	for (const page of ['ProjectPage.svelte', 'PlanPage.svelte']) {
		const source = read('ui', 'pages', page);
		assert.match(source, /<ChatSection \/>/);
		assert.doesNotMatch(source, /\{#if[^}]*detail[^}]*\}/i, `${page} draws every panel all the time`);
		const layout = source.slice(source.indexOf('<div class="layout'));
		assert.ok(layout.indexOf('<DetailPanel />') < layout.indexOf('<main'), `${page}: the detail sits outside main, before it`);
		assert.ok(layout.indexOf('<DetailPanel />') < layout.indexOf('class="left-col"'), `${page}: the detail comes before the left column`);
	}
	const route = read('ui', 'tabs', 'route.svelte.ts');
	assert.match(route, /panel\.hidden = /);
	assert.match(route, /classList\.toggle\('detail-open'/);
	const css = read('public', 'style.css');
	assert.match(css, /body\.detail-open #panel-detail \{ position: fixed; z-index: 40; left: 0; top: 0; bottom: 0;/, 'fixed, flush left, full height');
	assert.match(css, /#panel-detail\[data-state='min'\] #detail-section \{ display: none; \}/, 'minimized folds to the title bar without unmounting');
	assert.match(css, /#panel-detail\[data-state='max'\]/);
	assert.doesNotMatch(css, /body\.detail-open[^{]*\.left-col/, 'the left column stays under it');
	assert.doesNotMatch(css, /body\.detail-open[^{]*\bmain\b/, 'the middle column is left alone');
	assert.doesNotMatch(css, /body\.detail-open \.layout[^{]*\{ grid-template-columns/, 'the columns do not change');
	const panel = read('ui', 'detail', 'DetailPanel.svelte');
	for (const label of ['Minimize', 'Expand', 'Close detail']) assert.ok(panel.includes(label), `the title bar has ${label}`);
});
