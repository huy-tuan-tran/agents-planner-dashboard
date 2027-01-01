// Unified documents: the one format for decision docs, reports and explainers, its legacy reading, and which plans see a global doc
// (packages/core/src/storage/docs-core.ts). docs.ts, the payload and comments on docs run in e2e/docs/docs.test.ts.
import assert from 'node:assert/strict';
import { describe, test } from 'bun:test';
import { buildDoc, makeDocId, normalizeTaskRef, parseDoc, parseRelated, visibleToPlan } from '@agent-planner/core/storage/docs-core.ts';
import { defined } from '@agent-planner/test-support/values.ts';

describe('the doc format', () => {
	test('markdown and html docs keep their fields, the file name decides the format, ids sort by time', () => {
		assert.equal(makeDocId({ title: 'Icon sweep: 12 done!', now: new Date('2026-10-13T04:05:00Z') }), '20261013-0405-icon-sweep-12-done');
		const md = defined(parseDoc('20261013-0405-x.md', buildDoc({ title: ' Icon  sweep ', body: '## Result\n\nok', kind: 'report', target: 'task', task: 'alpha:5-9', created: '2026-10-13T04:05:00Z', session: 's-1', trace: 'tr_abcdefgh12' })), 'the parsed doc');
		assert.deepEqual([md.id, md.format, md.title, md.kind, md.target, md.task, md.body, md.legacy], ['20261013-0405-x', 'md', 'Icon sweep', 'report', 'task', 'alpha:5-9', '## Result\n\nok', false]);
		const html = buildDoc({ title: 'Layout -- run', body: '<p>x</p>', format: 'html', kind: 'explainer', target: 'global', related: ['alpha', 'beta', 'alpha', 'Bad Id'] });
		assert.match(html, /^<!--dashboard\ntitle: Layout - run\n/, '"--" cannot end the comment early');
		const parsed = defined(parseDoc('p.html', html, { global: true }), 'the parsed doc');
		assert.deepEqual([parsed.format, parsed.kind, parsed.target, parsed.related, parsed.body], ['html', 'explainer', 'global', ['alpha', 'beta'], '<p>x</p>']);
		assert.throws(() => buildDoc({ title: ' ', body: 'x' }));
		assert.throws(() => buildDoc({ title: 't', body: '  ' }));
		assert.throws(() => buildDoc({ title: 't', body: 'b', kind: 'poem' }));
		assert.throws(() => buildDoc({ title: 't', body: 'b', target: 'task', task: 'nope' }), /<plan>:<task>/);
		assert.equal(parseDoc('../x.md', 'x'), null);
		assert.equal(parseDoc('x.txt', 'x'), null);
	});

	test('a file without the block is a decision doc on its plan, an old report keeps its bare task, a global folder makes it global', () => {
		const legacy = defined(parseDoc('notes.md', '# Notes\n'), 'the parsed doc');
		assert.deepEqual([legacy.title, legacy.kind, legacy.target, legacy.legacy, legacy.body], ['notes', 'decision', 'plan', true, '# Notes\n']);
		assert.equal(parseDoc('notes.md', '# Notes\n', { global: true })?.target, 'global');
		const oldReport = defined(parseDoc('20261013-0700-x.md', '---\ntitle: Old\ncreated: 2026-10-13T07:00:00Z\ntask: 5-9\n---\n\nbody\n', { plan: 'alpha' }), 'the parsed doc');
		assert.deepEqual([oldReport.target, oldReport.task, oldReport.kind], ['task', 'alpha:5-9', 'decision']);
		assert.equal(normalizeTaskRef('5-9', 'alpha'), 'alpha:5-9');
		assert.equal(normalizeTaskRef('beta:2', 'alpha'), 'beta:2');
		assert.equal(normalizeTaskRef('5-9'), '');
		assert.deepEqual(parseRelated('a-b, c-d,a-b,X'), ['a-b', 'c-d']);
	});

	test('a global doc with no related plans is for every plan, else for the related ones (a sub plan also sees its root plan\'s)', () => {
		assert.equal(visibleToPlan([], 'any'), true);
		assert.equal(visibleToPlan(['alpha'], 'alpha'), true);
		assert.equal(visibleToPlan(['alpha'], 'beta'), false);
		assert.equal(visibleToPlan(['alpha'], 'alpha-sub', 'alpha'), true);
	});
});
