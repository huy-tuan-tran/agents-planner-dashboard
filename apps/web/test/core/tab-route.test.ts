// The tabs' and the deep links' decisions (apps/web/ui/tabs/tab-route.ts): the tabs and their order, what a hash opens (a detail page, a tab or
// the sidebar's Review), which tab a detail page and a comment belong to, the counts and the arrow keys.
import assert from 'node:assert/strict';
import { test } from 'bun:test';
import { PROJECT_TABS, TABS, hrefFor, isTabName, placeFromHash, routeFromHash, tabAfterKey, tabCounts, tabForComment, tabHash, taskHash } from '../../ui/tabs/tab-route.ts';

test('a hash opens a review item or a doc; the old #reports/<id> opens the doc; anything else opens nothing', () => {
	assert.deepEqual(routeFromHash('#review/20260101-question-a'), { type: 'review', id: '20260101-question-a' });
	assert.deepEqual(routeFromHash('#docs/notes.md'), { type: 'docs', id: 'notes.md' });
	assert.deepEqual(routeFromHash('#docs/global%3Ashared.md'), { type: 'docs', id: 'global:shared.md' });
	assert.deepEqual(routeFromHash('#reports/20261013-0700-shots'), { type: 'docs', id: '20261013-0700-shots' }, 'an old report link opens the doc');
	for (const other of ['', '#', '#review', '#review/', '#tasks/1-1', 'review/x', '#docs/%E0%A4%A']) assert.equal(routeFromHash(other), null, JSON.stringify(other));
});

test('hrefFor encodes the id, and routeFromHash reads it back', () => {
	assert.equal(hrefFor('docs', 'global:a b.md'), '#docs/global%3Aa%20b.md');
	for (const [type, id] of [['review', 'x-1'], ['docs', 'global:shared notes.md'], ['docs', 'odd#name?.md']] as const) assert.deepEqual(routeFromHash(hrefFor(type, id)), { type, id });
});

test('#sessions, #main and #chat open the Sessions tab, #chats and #chats/<peer> Sub chats, #review the sidebar; a detail link or anything else is no place', () => {
	assert.deepEqual(placeFromHash('#main'), { kind: 'tab', tab: 'main' });
	assert.deepEqual(placeFromHash('#chat'), { kind: 'tab', tab: 'main' });
	assert.deepEqual(placeFromHash('#sessions'), { kind: 'tab', tab: 'main' });
	assert.deepEqual(placeFromHash('#chats'), { kind: 'tab', tab: 'chats' });
	assert.deepEqual(placeFromHash('#chats/ab12cd34'), { kind: 'tab', tab: 'chats' });
	assert.deepEqual(placeFromHash('#review'), { kind: 'review' });
	for (const other of ['', '#', '#review/x', '#docs/notes.md', '#chats/nothex!', '#tasks/1', '#plans', '#mains']) assert.equal(placeFromHash(other), null, JSON.stringify(other));
});

test('every tab of the page has a hash; a tab the page does not have is no place; #docs (the tab) and #docs/<name> (a doc) stay apart', () => {
	for (const tab of TABS) assert.deepEqual(placeFromHash(`#${tab}`), { kind: 'tab', tab }, tab);
	for (const tab of PROJECT_TABS) assert.deepEqual(placeFromHash(`#${tab}`, PROJECT_TABS), { kind: 'tab', tab }, tab);
	assert.equal(placeFromHash('#plans'), null, 'a plan page has no Plans tab');
	assert.equal(placeFromHash('#map'), null, 'a plan page has no Map tab');
	assert.deepEqual(placeFromHash('#map', PROJECT_TABS), { kind: 'tab', tab: 'map' });
	assert.equal(PROJECT_TABS.indexOf('map'), PROJECT_TABS.indexOf('plans') + 1, 'Map follows Plans');
	assert.equal(tabHash('map'), '#map');
	assert.equal(placeFromHash('#tasks'), null);
	assert.equal(placeFromHash('#overview', PROJECT_TABS), null, 'a project page has no Overview tab');
	assert.equal(placeFromHash('#plan', PROJECT_TABS), null);
	assert.equal(routeFromHash('#docs'), null);
	assert.deepEqual(routeFromHash('#docs/notes.md'), { type: 'docs', id: 'notes.md' });
	assert.equal(placeFromHash('#docs/notes.md', PROJECT_TABS), null);
	assert.equal(tabHash('main'), '');
	assert.equal(tabHash('traces'), '#traces');
});

test('#tasks/<id> opens a task of the project on its Tasks tab, and only on a project page', () => {
	assert.deepEqual(placeFromHash('#tasks/imp-1', PROJECT_TABS), { kind: 'task', id: 'imp-1' });
	assert.deepEqual(placeFromHash(taskHash('a b/1'), PROJECT_TABS), { kind: 'task', id: 'a b/1' });
	assert.equal(placeFromHash('#tasks/imp-1'), null);
	assert.equal(placeFromHash('#tasks/%E0%A4%A', PROJECT_TABS), null);
});

test('a comment lives in the tab that shows its target', () => {
	assert.equal(tabForComment('plan:L3', 'overview'), 'plan');
	assert.equal(tabForComment('pending:20260101-question-a', 'docs'), 'docs', 'a review item comment is in the sidebar: the tab stays');
	assert.equal(tabForComment('state:findings:0', 'main'), 'overview');
	assert.equal(tabForComment('notes.md', 'main'), 'docs');
	assert.equal(tabForComment('global:shared.md', 'overview'), 'docs');
	assert.equal(tabForComment('state:tasks:1-1', 'traces'), 'traces', 'a task comment is in the always-visible task board: the tab stays');
});

test('the counts: items waiting in Pending review (the Review chip), open comments on docs and on the plan document (their tab badges)', () => {
	const comment = (doc: string, status: 'open' | 'resolved') => ({ doc, status });
	const item = (status: 'pending' | 'pickup' | 'done') => ({ status });
	const payload = { pending: [item('pending'), item('pending'), item('pickup'), item('done')], comments: [comment('notes.md', 'open'), comment('global:shared.md', 'open'), comment('notes.md', 'resolved'), comment('plan:L2', 'open'), comment('plan:file', 'resolved'), comment('pending:x', 'open'), comment('state:tasks:1', 'open')] };
	assert.deepEqual(tabCounts(payload), { review: 2, docs: 2, plan: 1 });
	assert.deepEqual(tabCounts(null), { review: 0, docs: 0, plan: 0 });
});

test('Main session is the first tab and Review is none; arrow keys move through the tabs and wrap around, Home and End jump', () => {
	assert.deepEqual([...TABS], ['main', 'overview', 'docs', 'plan', 'traces', 'chats']);
	assert.equal(tabAfterKey('ArrowRight', 'main'), 'overview');
	assert.equal(tabAfterKey('ArrowRight', 'traces'), 'chats');
	assert.equal(tabAfterKey('ArrowRight', 'chats'), 'main');
	assert.equal(tabAfterKey('ArrowLeft', 'main'), 'chats');
	assert.equal(tabAfterKey('ArrowLeft', 'docs'), 'overview');
	assert.equal(tabAfterKey('Home', 'plan'), 'main');
	assert.equal(tabAfterKey('End', 'overview'), 'chats');
	for (const key of ['Enter', ' ', 'ArrowUp', 'Tab', 'a']) assert.equal(tabAfterKey(key, 'docs'), null, key);
});

test('only the six tab names are tabs: a remembered Review tab is no longer one', () => {
	for (const name of TABS) assert.ok(isTabName(name));
	for (const other of ['review', 'detail', '', null, undefined, 'Main', 3]) assert.ok(!isTabName(other), String(other));
});

test('a #commit link opens the commit viewer on that commit and file; a malformed one opens nothing', () => {
	const sha = 'c'.repeat(40);
	assert.deepEqual(placeFromHash(`#commit/${sha}`), { kind: 'commit', sha, repo: '', file: '' });
	assert.deepEqual(placeFromHash(`#commit/${sha}@frontend/apps/web/a%20b.ts`), { kind: 'commit', sha, repo: 'frontend', file: 'apps/web/a b.ts' });
	for (const bad of [`#commit/${sha}/../x`, '#commit/zzz', `#commit/${sha}@/x`, '#commit/']) assert.equal(placeFromHash(bad), null, bad);
});
