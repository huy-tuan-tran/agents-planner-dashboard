// Where the Sessions sidebar sits (apps/web/public/style.css, ui/pages/ProjectPage.svelte, ui/pages/PlanPage.svelte) and that it only navigates
// (ui/sessions/SessionNav.svelte). A layout is not computed in a unit test, so this pins the rules that bound it; the browser check (1440px and
// 400px, light and dark, no sideways scroll) is in apd-session-nav's report.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, test } from 'bun:test';

const web = path.join(import.meta.dir, '..', '..');
const read = (...parts: string[]) => readFileSync(path.join(web, ...parts), 'utf8');
const css = read('public', 'style.css');
const wide = css.slice(css.lastIndexOf('@media (min-width: 1360px)', css.indexOf('.left-col { display: flex')));
const rule = (selector: string, from: string = css) => from.split('\n').find((line) => line.trim().startsWith(`${selector} {`)) ?? '';

describe('Sessions sidebar: the left column of both pages', () => {
	test('the plan page puts it first in its left column (above its task board), the project page right under the Now strip', () => {
		assert.match(read('ui', 'pages', 'ProjectPage.svelte'), /<div class="left-col"[^>]*><PhoneSummary bind:open=\{phoneOpen\} \/><NowStrip \/><SessionNav \/><StorageCard \/><\/div>\s*<main>/);
		assert.match(read('ui', 'pages', 'PlanPage.svelte'), /<div class="left-col"><SessionNav \/><TaskBoard \/><StorageCard \/><\/div>\s*<main>/);
	});
	test('from 1360px the column sticks beside the main column, as tall as the window; the project page gets a third column for it', () => {
		assert.match(rule('.left-col', wide), /display: flex; flex-direction: column;.*position: sticky; top: 16px; max-height: calc\(100vh - 32px\)/);
		assert.match(rule('.layout.project-layout'), /grid-template-columns: minmax\(200px, 330px\) minmax\(0, 880px\) var\(--sidebar-width, 380px\)/);
	});
	test('on the plan page the list keeps its height (at most 45% of the window, scrolling inside) and the task board takes the rest', () => {
		assert.match(rule('.session-nav', wide), /flex: none; max-height: 45vh/);
		assert.match(rule('.session-nav-list, .session-nav.is-open .session-nav-list', wide), /overflow-y: auto; min-height: 0/);
		assert.match(rule('.left-col > .sidebar', wide), /position: static; max-height: none; flex: 0 1 auto; min-height: 0/);
	});
	test('below 1360px it comes first and folds: one line until opened, the list hidden; from 1360px the fold button hides and the list shows', () => {
		assert.match(rule('.left-col'), /display: contents/);
		assert.match(rule('.session-nav'), /order: -1; min-width: 0/);
		assert.match(rule('.session-nav-list'), /display: none/);
		assert.match(rule('.session-nav.is-open .session-nav-list'), /display: flex/);
		assert.match(rule('.session-nav-fold', wide), /display: none/);
		assert.match(rule('.session-nav-head', wide), /display: flex/);
	});
	test('a long name wraps: nothing in the list makes the column scroll sideways', () => {
		assert.match(rule('.session-name'), /overflow-wrap: anywhere/);
		assert.match(rule('.session-link'), /minmax\(0, 1fr\)/);
	});
});

describe('Sessions sidebar only navigates', () => {
	const nav = read('ui', 'sessions', 'SessionNav.svelte');
	test('its one button folds the list; every session is a link', () => {
		assert.equal(nav.match(/<button\b/g)?.length, 1);
		assert.match(nav, /<button type="button" class="session-nav-fold" aria-expanded=\{open\}[^>]*onclick=\{\(\) => \(open = !open\)\}>/);
		assert.match(nav, /<a class="session-link" href=\{session\.href\}/);
	});
	test('it reads only GET /api/dashboards, and posts nothing', () => {
		assert.equal(nav.match(/fetch\(/g)?.length, 1);
		assert.match(nav, /fetch\(url\('\/api\/dashboards'\)\)\n/);
		assert.doesNotMatch(nav, /method:|POST|sendKey|nudge/);
	});
});
