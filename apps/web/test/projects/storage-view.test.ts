// The Projects & storage card's view model (ui/storage/storage-view.ts): the compact rows (active before done, biggest first, each with its share), the
// total line, the detail panel of the dashboard and of a project (parts biggest first, repos, growth), the "at least" mark of a capped size, and the
// measuring, updating and out-of-date wording. And that the card is read only (no write route, no delete button) and sits in both pages' left column.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, test } from 'bun:test';
import type { StorageProject, StorageResponse } from '../../ui/lib/types.ts';
import { compactView, detailScopes, detailView, formatBytes, measuredLine, sizeText } from '../../ui/storage/storage-view.ts';

const MB = 1024 * 1024;
const NOW = Date.parse('2026-12-09T12:00:00Z');
const project = (id: string, bytes: number, extra: Partial<StorageProject> = {}): StorageProject => ({ id, title: `Title ${id}`, status: 'active', bytes, files: 3, truncated: false, parts: [], growth: [], repos: [], ...extra });
const reply = (extra: Partial<StorageResponse> = {}): StorageResponse => ({
	state: 'fresh',
	measuredAt: new Date(NOW - 3 * 60_000).toISOString(),
	name: 'shop',
	dashboard: { bytes: 29 * MB, files: 100, truncated: false, parts: [] },
	projects: [project('small', 1 * MB), project('big', 20 * MB), project('old', 30 * MB, { status: 'done' })],
	others: [{ name: 'tera', bytes: 5 * MB, files: 9, truncated: true }],
	canPrune: false,
	...extra,
});

describe('formatBytes and sizeText', () => {
	test('short sizes: a decimal below 10, none from 10, and a floor mark when a walk was capped', () => {
		assert.equal(formatBytes(0), '0 B');
		assert.equal(formatBytes(512), '512 B');
		assert.equal(formatBytes(1536), '1.5 KB');
		assert.equal(formatBytes(29 * MB), '29 MB');
		assert.equal(formatBytes(3 * 1024 * MB), '3.0 GB');
		assert.equal(formatBytes(-5), '0 B');
		assert.equal(sizeText(2 * MB, true), '≥ 2.0 MB');
		assert.equal(sizeText(2 * MB, false), '2.0 MB');
	});
});

describe('compactView', () => {
	test('one row per project: active first, then done, each biggest first, with its share of the dashboard and the project route', () => {
		const view = compactView(reply(), NOW);
		assert.deepEqual(view.rows.map((row) => row.id), ['big', 'small', 'old']);
		assert.equal(view.rows[0]?.sizeText, '20 MB');
		assert.equal(view.rows[0]?.statusText, 'active');
		assert.equal(view.rows[2]?.statusText, 'done (archived)');
		assert.ok(Math.abs((view.rows[0]?.share ?? 0) - 20 / 29) < 1e-9);
		assert.equal(view.rows[2]?.share, 1, 'a share never passes 1');
		assert.match(view.rows[0]?.href ?? '', /\/project\/big$/);
	});

	test('the total line and the other dashboards', () => {
		const view = compactView(reply(), NOW);
		assert.equal(view.totalLine, 'Dashboard 29 MB · 3 projects');
		assert.equal(compactView(reply({ projects: [project('only', 1)] }), NOW).totalLine, 'Dashboard 29 MB · 1 project');
		assert.equal(view.othersTitle, 'Other dashboards (1)');
		assert.deepEqual(view.others, [{ name: 'tera', sizeText: '≥ 5.0 MB' }]);
	});

	test('before the first measurement ends it says measuring and draws no row', () => {
		for (const none of [null, reply({ state: 'measuring', measuredAt: null, projects: [] })]) {
			const view = compactView(none, NOW);
			assert.equal(view.totalLine, 'Measuring…');
			assert.equal(view.measuring, true);
			assert.deepEqual(view.rows, []);
		}
	});

	test('a zero total gives every row a zero share', () => {
		assert.equal(compactView(reply({ dashboard: { bytes: 0, files: 0, truncated: false, parts: [] }, projects: [project('a', 0)] }), NOW).rows[0]?.share, 0);
	});
});

describe('measuredLine', () => {
	test('says how old the numbers are, and when they are being replaced', () => {
		assert.equal(measuredLine(reply(), NOW), 'Measured 3 min ago');
		assert.equal(measuredLine(reply({ measuredAt: new Date(NOW).toISOString() }), NOW), 'Measured just now');
		assert.equal(measuredLine(reply({ measuredAt: new Date(NOW - 2 * 3600_000).toISOString() }), NOW), 'Measured 2 h ago');
		assert.equal(measuredLine(reply({ state: 'measuring' }), NOW), 'Updating…');
		assert.equal(measuredLine(reply({ state: 'stale' }), NOW), 'Out of date, updating…');
		assert.equal(measuredLine(reply({ state: 'measuring', measuredAt: null }), NOW), 'Measuring…');
	});
});

describe('detailView', () => {
	const parts = [
		{ key: 'docs' as const, bytes: 1 * MB, files: 1 },
		{ key: 'attachments' as const, bytes: 9 * MB, files: 1200 },
		{ key: 'logs' as const, bytes: 1 * MB, files: 2 },
	];

	test('the dashboard: its parts biggest first (a tie by key), with sizes, file counts and shares', () => {
		const view = detailView(reply({ dashboard: { bytes: 11 * MB, files: 1203, truncated: false, parts } }), 'dashboard', NOW);
		assert.equal(view?.title, 'Dashboard shop');
		assert.equal(view?.totalText, '11 MB');
		assert.equal(view?.filesText, '1,203 files');
		assert.deepEqual(view?.parts.map((part) => [part.label, part.sizeText, part.filesText]), [['Attachments', '9.0 MB', '1,200 files'], ['Docs', '1.0 MB', '1 file'], ['Logs', '1.0 MB', '2 files']]);
		assert.ok(Math.abs((view?.parts[0]?.share ?? 0) - 9 / 11) < 1e-9);
		assert.equal(view?.canPrune, false);
	});

	test('a project: its parts, its repos (checkout and .git, measuring and capped ones) and its growth by month against the biggest month', () => {
		const view = detailView(
			reply({
				projects: [
					project('apd', 10 * MB, {
						parts,
						repos: [
							{ name: 'home', home: true, state: 'ok', checkoutBytes: 40 * MB, gitBytes: 90 * MB, truncated: false },
							{ name: 'api', home: false, state: 'ok', checkoutBytes: 1 * MB, gitBytes: 2 * MB, truncated: true },
							{ name: 'web', home: false, state: 'measuring', checkoutBytes: 0, gitBytes: 0, truncated: false },
							{ name: 'gone', home: false, state: 'missing', checkoutBytes: 0, gitBytes: 0, truncated: false },
						],
						growth: [{ month: '2026-10', attachments: 1 * MB, archive: 1 * MB }, { month: '2026-11', attachments: 3 * MB, archive: 1 * MB }],
					}),
				],
			}),
			'apd',
			NOW,
		);
		assert.deepEqual(view?.repos.map((repo) => [repo.name, repo.home, repo.checkoutText, repo.gitText]), [['home', true, '40 MB', '90 MB'], ['api', false, '≥ 1.0 MB', '≥ 2.0 MB'], ['web', false, 'measuring…', 'measuring…'], ['gone', false, 'not measured', 'not measured']]);
		assert.deepEqual(view?.growth.map((month) => [month.month, month.attachmentsText, month.archiveText, month.share]), [['2026-10', '1.0 MB', '1.0 MB', 0.5], ['2026-11', '3.0 MB', '1.0 MB', 1]]);
	});

	test('no view for an unknown project or before the first measurement; the picker lists the dashboard then the projects in the card order', () => {
		assert.equal(detailView(reply(), 'missing', NOW), null);
		assert.equal(detailView(null, 'dashboard', NOW), null);
		assert.deepEqual(detailScopes(reply()).map((entry) => entry.scope), ['dashboard', 'big', 'small', 'old']);
		assert.deepEqual(detailScopes(null), []);
	});

	test('the prune link is shown only when the server says the lifecycle feature exists', () => {
		assert.equal(detailView(reply({ canPrune: true }), 'dashboard', NOW)?.canPrune, true);
	});
});

describe('the card is read only and in the left column of both pages', () => {
	const web = path.join(import.meta.dir, '..', '..');
	const read = (...parts: string[]) => readFileSync(path.join(web, ...parts), 'utf8');

	test('it reads /api/storage with GET only and has no button that deletes or writes', () => {
		const state = read('ui', 'storage', 'storage-state.svelte.ts');
		assert.match(state, /api\/storage/);
		assert.doesNotMatch(state, /method:\s*'(POST|DELETE|PUT)'/);
		const card = read('ui', 'storage', 'StorageCard.svelte');
		assert.doesNotMatch(card, /<button[^>]*>\s*(Delete|Remove|Prune|Archive)/i);
		assert.doesNotMatch(card, /\{@html/);
	});

	test('the project page and the plan page draw it in their left column', () => {
		assert.match(read('ui', 'pages', 'ProjectPage.svelte'), /<StorageCard \/><\/div>/);
		assert.match(read('ui', 'pages', 'PlanPage.svelte'), /<StorageCard \/><\/div>/);
	});
});
