// Where the Now strip sits and what it reads (ui/pages/ProjectPage.svelte, ui/project/NowStrip.svelte, apps/web/public/style.css): first in the
// project page's left column, above the Sessions sidebar, from the snapshot that sidebar reads, with no poller of its own, fitting the narrow
// column. A layout is not computed in a unit test, so this pins the rules; the browser check is in apd-now-left's report.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'bun:test';

const web = path.join(import.meta.dir, '..', '..');
const read = (...parts: string[]) => readFileSync(path.join(web, ...parts), 'utf8');
const css = read('public', 'style.css');
const rule = (selector: string) => css.split('\n').find((line) => line.startsWith(`${selector} {`)) ?? '';
const wide = css.slice(css.lastIndexOf('@media (min-width: 1360px)', css.indexOf('.left-col { display: flex')));
const wideRule = (selector: string) => wide.split('\n').find((line) => line.trim().startsWith(`${selector} {`)) ?? '';
const strip = read('ui', 'project', 'NowStrip.svelte');
const page = read('ui', 'pages', 'ProjectPage.svelte');

test('it is the first thing in the project page\'s left column, above the Sessions sidebar, and no longer in the main column', () => {
	assert.match(page, /<div class="left-col"[^>]*><PhoneSummary bind:open=\{phoneOpen\} \/><NowStrip \/><SessionNav \/><StorageCard \/><\/div>/);
	assert.match(page, /<main>\s*<ProjectHeader \/>/, 'the main column starts with the header');
	assert.equal(page.match(/<NowStrip \/>/g)?.length, 1);
});

test('where the left column folds (below 1360px) it still shows first, before the folded Sessions line', () => {
	assert.match(rule('.left-col'), /display: contents/);
	assert.match(rule('.now-strip'), /order: -2/);
	assert.match(rule('.session-nav'), /order: -1/);
});

test('from 1360px it keeps its height in the sticky column and Sessions takes the height left, its list scrolling inside', () => {
	assert.match(wideRule('.now-strip'), /flex: 0 1 auto; min-height: 0; overflow-y: auto/);
	assert.match(wideRule('.left-col > .now-strip + .session-nav'), /flex: 1 1 auto; max-height: none; min-height: 0/);
});

test('it reads the project snapshot the Sessions sidebar and the tabs read, and asks the server for nothing', () => {
	assert.match(strip, /live\.project \? nowStrip\(\{ project: live\.project\.project, map: live\.project\.map, tasks: live\.project\.tasks, peers: live\.project\.peers, pending: live\.project\.pending, planInboxes: live\.project\.planInboxes, now \}\)/);
	assert.doesNotMatch(strip, /fetch\(|EventSource|WebSocket|startConnection/);
	assert.equal(strip.match(/setInterval\(/g)?.length, 1, 'one clock, for "12m ago"');
	assert.doesNotMatch(strip, /<button\b/, 'it only links');
});

test('it fits the narrow column: each list scrolls past 12rem, and a long title, its line and its step wrap instead of scrolling sideways', () => {
	assert.match(rule('.now-list'), /max-height: 12rem; overflow-y: auto/);
	for (const selector of ['.now-title', '.now-meta', '.now-step']) {
		assert.match(rule(selector), /min-width: 0; overflow-wrap: anywhere/, selector);
		assert.doesNotMatch(rule(selector), /white-space: nowrap|text-overflow/, selector);
	}
	assert.match(rule('.now-strip'), /min-width: 0; overflow-x: hidden/);
	assert.match(strip, /class="now-title" href=\{row\.href\} title=\{row\.title\}/, 'the whole title is in its tooltip');
});

test('its heading is only the summary, with no word "Now" before it', () => {
	assert.match(strip, /<h2 class="now-head">\{strip\.runningText\}<\/h2>/);
	assert.match(strip, /aria-label="What runs now"/, 'what waits on you shows once, in Pending review');
	assert.doesNotMatch(strip, /<h2[^>]*>\s*Now\b/);
	assert.doesNotMatch(strip, /aria-label="Now:/);
});

test('its two parts stack: what runs, then what waits on you', () => {
	assert.match(rule('.now-strip'), /flex-direction: column/);
	assert.match(rule('.now-part'), /min-width: 0/);
	assert.doesNotMatch(rule('.now-part'), /flex: 1 1 18rem/);
});

test('P2a and P12c: a running title is cut to 2 lines, and Pending review is never hidden, the card open in the panel is one line', () => {
	assert.match(css, /\.now-title \{ display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2;/);
	assert.doesNotMatch(css, /covered-by-detail/);
	assert.match(css, /\.item\.open-in-panel \{/);
	assert.doesNotMatch(css, /body\.detail-open #pending-section/);
});
