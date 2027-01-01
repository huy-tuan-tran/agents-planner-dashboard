// The Docs tab as it shows (apps/web/ui/docs/docs-list.ts): its filters and each doc's row.
import assert from 'node:assert/strict';
import { test } from 'bun:test';
import type { Comment } from '@agent-planner/core/types/comments.ts';
import { formatClock } from '../../ui/lib/format.ts';
import type { ListedDoc } from '../../ui/lib/types.ts';
import { DOC_FILTERS, countComments, docRowView, emptyDocsText, filterNamed, followsChip, metaLine } from '../../ui/docs/docs-list.ts';

const doc = (fields: Partial<ListedDoc> = {}): ListedDoc =>
	({ name: 'a.md', id: 'a', title: 'A doc', kind: 'decision', format: 'md', target: 'plan', task: '', related: [], created: '2026-01-01T10:00:00.000Z', updatedAt: '2026-01-02T10:00:00.000Z', content: '# A doc\n\nFirst words of it.', assetCount: 0, size: 10, storedOn: 'p', ...fields }) as ListedDoc;

const comment = (id: string, docName: string, status: Comment['status'] = 'open'): Comment => ({ id, doc: docName, block: 0, quote: '', text: 't', status, at: '2026-01-01T10:00:00.000Z' }) as Comment;

test('the filters keep the docs of their kind, and an unknown name shows all', () => {
	const docs = [doc({ name: 'p.md' }), doc({ name: 't.md', target: 'task', task: 'p:1-1' }), doc({ name: 'g.md', target: 'global' }), doc({ name: 'r.md', kind: 'report' })];
	const names = (filter: string) => docs.filter(filterNamed(filter).keeps).map((entry) => entry.name);
	assert.deepEqual(DOC_FILTERS.map((filter) => filter.name), ['all', 'plan', 'task', 'global', 'project', 'report']);
	assert.deepEqual(names('all'), ['p.md', 't.md', 'g.md', 'r.md']);
	assert.deepEqual(names('plan'), ['p.md', 'r.md']);
	assert.deepEqual(names('task'), ['t.md']);
	assert.deepEqual(names('global'), ['g.md']);
	assert.deepEqual(names('report'), ['r.md']);
	assert.deepEqual(names('nonsense'), names('all'));
});

test('what a doc follows: its task (without this plan), global, or nothing', () => {
	assert.equal(followsChip(doc({ target: 'task', task: 'p:3-2' }), 'p'), 'task 3-2');
	assert.equal(followsChip(doc({ target: 'task', task: 'sub:1-1' }), 'p'), 'task sub:1-1', 'a task of another plan keeps its plan');
	assert.equal(followsChip(doc({ target: 'global', related: ['x'] }), 'p'), 'global');
	assert.equal(followsChip(doc({ target: 'global', related: [] }), 'p'), 'global, all plans');
	assert.equal(followsChip(doc(), 'p'), '');
});

test('comments of a target are counted, open ones apart', () => {
	const all = [comment('1', 'a.md'), comment('2', 'a.md', 'resolved'), comment('3', 'b.md')];
	assert.deepEqual(countComments(all, 'a.md'), { total: 2, open: 1 });
	assert.deepEqual(countComments(all, 'c.md'), { total: 0, open: 0 });
});

test('the meta line joins dates and counts, singular and plural, leaving out what is empty', () => {
	assert.equal(metaLine(['Jan 1', ''], 0, 0), 'Jan 1');
	assert.equal(metaLine(['Jan 1', 'edited Jan 2'], 1, 1), 'Jan 1 · edited Jan 2 · 1 comment · 1 image');
	assert.equal(metaLine(['Jan 1'], 3, 2), 'Jan 1 · 3 comments · 2 images');
});

test('a row: title, tags, counts, dates and summary', () => {
	const now = Date.parse('2026-01-03T10:00:00.000Z');
	const row = docRowView(doc({ kind: 'report', format: 'md', target: 'task', task: 'p:2-1', assetCount: 2, edited: '2026-01-02T12:00:00.000Z' }), 'a.md', [comment('1', 'a.md'), comment('2', 'a.md', 'resolved')], 'p', now);
	assert.equal(row.key, 'docs:a.md');
	assert.equal(row.id, 'a.md');
	assert.equal(row.title, 'A doc');
	assert.deepEqual(row.tags, ['md', 'report', 'task 2-1'], 'a decision doc has no kind tag');
	assert.equal(row.openComments, 1);
	assert.equal(row.meta, `${formatClock('2026-01-01T10:00:00.000Z')} · edited ${formatClock('2026-01-02T12:00:00.000Z')} · 2 comments · 2 images`);
	assert.match(row.summary, /First words of it/);
	assert.deepEqual(row.assets, { kind: 'doc', stem: 'a', plan: 'p' });
});

test('a row: a global doc is keyed and shown from its global folder; an undated one says when it was edited', () => {
	const now = Date.parse('2026-01-02T10:05:00.000Z');
	const row = docRowView(doc({ target: 'global', created: '', related: [] }), 'global:a.md', [comment('1', 'global:a.md')], 'p', now);
	assert.equal(row.key, 'docs:global:a.md');
	assert.equal(row.openComments, 1, 'its comments carry the global: key');
	assert.equal(row.meta.startsWith('edited 5m ago'), true);
	assert.equal(row.assets.kind, 'global');
	assert.deepEqual(row.tags, ['md', 'global, all plans']);
});

test('a row: an HTML page and a body left out of the live view say so instead of a summary', () => {
	assert.equal(docRowView(doc({ format: 'html', content: '<p>x</p>' }), 'a.md', [], 'p', 0).summary, 'HTML page');
	assert.match(docRowView(doc({ bodyOmitted: true, content: '' }), 'a.md', [], 'p', 0).summary, /^Not included in the live view/);
	assert.deepEqual(docRowView(doc({ format: 'html' }), 'a.md', [], 'p', 0).tags, ['html']);
});

test('the empty Docs tab names the command that stores a doc', () => {
	assert.match(emptyDocsText('bun "/home/apps/cli/docs.ts" --plan launch'), /^No docs yet\. The main session stores them with: bun "\/home\/apps\/cli\/docs\.ts" --plan launch add --title "\.\.\." --body-file <path>/);
});
