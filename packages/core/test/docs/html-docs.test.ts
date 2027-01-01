// HTML as a format for docs: the leading comment that holds its fields, and the file name deciding the format
// (packages/core/src/storage/docs-core.ts). The CLIs and the payload run in e2e/docs/html-docs.test.ts.
import assert from 'node:assert/strict';
import { test } from 'bun:test';
import { buildDoc, checkDocName, docFormat, docStem, parseDoc } from '@agent-planner/core/storage/docs-core.ts';
import { defined } from '@agent-planner/test-support/values.ts';

const PAGE = '<!doctype html><html><head><title>t</title><style>h1{color:red}</style></head><body><h1>Result</h1><p>All <b>12</b> done.</p><img src="assets/a.png" alt="a"></body></html>';

test('an HTML doc keeps its fields in a leading comment, and the file name decides the format', () => {
	const raw = buildDoc({ title: 'Layout -- run', body: PAGE, created: '2026-10-13T07:00:00Z', session: 's-1', trace: 'tr_abcdefgh12', kind: 'report', target: 'task', task: 'alpha:5-9', format: 'html' });
	assert.match(raw, /^<!--dashboard\ntitle: Layout - run\n/, '"--" cannot end the comment early');
	const parsed = defined(parseDoc('20261013-0700-layout.html', raw), 'the parsed doc');
	assert.deepEqual([parsed.id, parsed.format, parsed.title, parsed.task, parsed.trace], ['20261013-0700-layout', 'html', 'Layout - run', 'alpha:5-9', 'tr_abcdefgh12']);
	assert.equal(parsed.body, PAGE);
	assert.equal(parseDoc('20261013-0700-layout.md', raw)?.legacy, true, 'a markdown name without front matter is a plain doc: its text is the body');
	assert.equal(parseDoc('20261013-0700-layout.html', '---\ntitle: x\n---\nbody')?.legacy, true, 'an html name without the comment is a plain page');
	assert.deepEqual([docFormat('x.html'), docFormat('x.md'), docStem('x.html'), docStem('x.md')], ['html', 'md', 'x', 'x']);
	assert.equal(checkDocName('x.html'), null);
	assert.match(checkDocName('x.htm') ?? 'accepted', /\.md or \.html/);
});
