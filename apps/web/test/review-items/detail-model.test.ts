// The detail page as it shows (apps/web/ui/detail/detail-model.ts): the review item or doc a route names, its lines and its neighbours.
import assert from 'node:assert/strict';
import { test } from 'bun:test';
import { formatClock } from '../../ui/lib/format.ts';
import type { InboxItem, ListedDoc } from '../../ui/lib/types.ts';
import { OMITTED_NOTE, detailModel as modelOf, metaLine, notFoundText, outcomeStatus, workingStatus } from '../../ui/detail/detail-model.ts';

const item = (fields: Partial<InboxItem> = {}): InboxItem =>
	({ id: 'r1', status: 'pending', kind: 'review', title: 'Decide X', body: '# Decide X', task: '', trace: '', created: '2026-01-01T10:00:00.000Z', session: '', ...fields }) as InboxItem;

const doc = (fields: Partial<ListedDoc> = {}): ListedDoc =>
	({ name: 'a.md', id: 'a', title: 'A doc', kind: 'decision', format: 'md', target: 'plan', task: '', related: [], created: '2026-01-02T10:00:00.000Z', updatedAt: '2026-01-02T10:00:00.000Z', content: '# A', assetCount: 0, size: 3, storedOn: 'p', trace: '', ...fields }) as ListedDoc;

// The Docs tab lists newest first (`listedDocs`), so the tests do the same.
const stamp = (entry: ListedDoc) => entry.created || entry.updatedAt || '';
const payload = (fields: { pending?: InboxItem[]; docs?: ListedDoc[] }) => ({ pending: fields.pending ?? [], docs: [...(fields.docs ?? [])].sort((a, b) => (stamp(a) < stamp(b) ? 1 : -1)) });
const detailModel = (route: Parameters<typeof modelOf>[0], source: ReturnType<typeof payload>, planId: string, now?: number) => modelOf(route, source, planId, now);

test('a ticket page offers Approve and Reject (decidable) only while the ticket is in Pending review', () => {
	const source = payload({ pending: [item({ id: 't1', kind: 'ticket', improves: ['imp-1'] }), item({ id: 't2', kind: 'ticket', status: 'pickup', improves: ['imp-1'] }), item({ id: 'r2' })] });
	assert.equal(detailModel({ type: 'review', id: 't1' }, source, 'p')?.decidable, true);
	assert.deepEqual(detailModel({ type: 'review', id: 't1' }, source, 'p')?.improves, ['imp-1']);
	assert.equal(detailModel({ type: 'review', id: 't2' }, source, 'p')?.decidable, false);
	assert.equal(detailModel({ type: 'review', id: 'r2' }, source, 'p')?.decidable, false);
});

test('a session summary page: its Summary label, closable until read, and how it ended', () => {
	const source = payload({ pending: [item({ id: 's1', kind: 'summary' }), item({ id: 's2', kind: 'summary', status: 'done', outcome: 'user-read', reason: 'seen' })] });
	const open = detailModel({ type: 'review', id: 's1' }, source, 'p');
	assert.deepEqual([open?.label, open?.summary, open?.closable, open?.decidable], ['Summary', true, true, false]);
	const read = detailModel({ type: 'review', id: 's2' }, source, 'p');
	assert.deepEqual([read?.closable, read?.meta[0]], [false, 'read by you: seen']);
	assert.equal(detailModel({ type: 'review', id: 's1' }, payload({ pending: [item({ id: 's1' })] }), 'p')?.summary, undefined);
});

test('a review item: its label, comment target, attachment images, and neighbours inside its own section', () => {
	const items = [item({ id: 'a' }), item({ id: 'b', kind: 'question' }), item({ id: 'c', kind: 'comments' }), item({ id: 'd', status: 'done' })];
	const model = detailModel({ type: 'review', id: 'b' }, payload({ pending: items }), 'p');
	assert.ok(model);
	assert.equal(model.label, 'Question');
	assert.equal(model.target, 'pending:b');
	assert.deepEqual(model.assets, { kind: 'attachment', stem: 'b' });
	assert.deepEqual([model.prev, model.next], ['a', 'c']);
	assert.equal(model.closable, true);
	assert.deepEqual(model.itemTags?.map((tag) => tag.text), ['question', 'Pending review']);
	assert.equal(detailModel({ type: 'review', id: 'c' }, payload({ pending: items }), 'p')?.label, 'Comment batch');
	assert.deepEqual([detailModel({ type: 'review', id: 'a' }, payload({ pending: items }), 'p')?.prev, detailModel({ type: 'review', id: 'c' }, payload({ pending: items }), 'p')?.next], [null, null]);
});

test('an archived item is read-only and cannot be marked complete; one the user completed cannot be completed twice', () => {
	const done = detailModel({ type: 'review', id: 'd' }, payload({ pending: [item({ id: 'd', status: 'done' })] }), 'p');
	assert.equal(done?.options.readOnly, true);
	assert.equal(done?.closable, false);
	assert.equal(done?.itemTags?.[1]?.text, 'Archived');
	const waiting = detailModel({ type: 'review', id: 'w' }, payload({ pending: [item({ id: 'w', status: 'pickup', outcome: 'user-complete' })] }), 'p');
	assert.equal(waiting?.closable, false);
	const open = detailModel({ type: 'review', id: 'o' }, payload({ pending: [item({ id: 'o', status: 'pickup' })] }), 'p');
	assert.equal(open?.closable, true);
	assert.equal(open?.options.readOnly, false);
});

test('a ticket is labelled Ticket, lists the tasks it improves and has no Mark complete', () => {
	const items = [item({ id: 't', kind: 'ticket', improves: ['imp-1', 'imp-2'] }), item({ id: 'p', kind: 'ticket', status: 'pickup' })];
	const model = detailModel({ type: 'review', id: 't' }, payload({ pending: items }), 'p');
	assert.equal(model?.label, 'Ticket');
	assert.equal(model?.closable, false);
	assert.deepEqual(model?.itemTags?.map((tag) => tag.text), ['Ticket', 'Pending review']);
	assert.deepEqual(model?.improves, ['imp-1', 'imp-2']);
	assert.equal(detailModel({ type: 'review', id: 'p' }, payload({ pending: items }), 'p')?.closable, false);
});

test('picked-up items are their own section, apart from ready-for-pickup ones', () => {
	const working = { at: '2026-01-01T11:00:00.000Z', lastActivityAt: '2026-01-01T11:00:00.000Z' } as InboxItem['working'];
	const items = [item({ id: 'a', status: 'pickup' }), item({ id: 'b', status: 'pickup', working }), item({ id: 'c', status: 'pickup', working })];
	const model = detailModel({ type: 'review', id: 'b' }, payload({ pending: items }), 'p');
	assert.equal(model?.itemTags?.[1]?.text, 'Picked up (in progress)');
	assert.deepEqual([model?.prev, model?.next], [null, 'c']);
	assert.equal(detailModel({ type: 'review', id: 'a' }, payload({ pending: items }), 'p')?.itemTags?.[1]?.text, 'Ready for pickup');
});

test('follow-ups link both ways, and a follow-up that replaced the item says so', () => {
	const items = [item({ id: 'a', outcome: 'superseded', reason: 'b' }), item({ id: 'b', follows: 'a', title: 'Second try' }), item({ id: 'c', follows: 'a', title: 'Third' })];
	assert.deepEqual(detailModel({ type: 'review', id: 'a' }, payload({ pending: items }), 'p')?.links, [
		{ label: 'Superseded by', id: 'b', title: 'Second try' },
		{ label: 'Follow-up', id: 'c', title: 'Third' },
	]);
	assert.deepEqual(detailModel({ type: 'review', id: 'b' }, payload({ pending: items }), 'p')?.links, [{ label: 'Follows up', id: 'a', title: 'Decide X' }]);
	assert.deepEqual(detailModel({ type: 'review', id: 'x' }, payload({ pending: [item({ id: 'x', follows: 'gone' })] }), 'p')?.links, [{ label: 'Follows up', id: 'gone', title: 'gone' }]);
});

test('how an item ended, in words', () => {
	assert.equal(outcomeStatus(item()), '');
	assert.equal(outcomeStatus(item({ outcome: 'user-complete', reason: 'ok' })), 'completed by you: ok, waiting for the main session to archive it');
	assert.equal(outcomeStatus(item({ outcome: 'user-complete' })), 'completed by you, waiting for the main session to archive it');
	assert.equal(outcomeStatus(item({ outcome: 'user-closed', reason: 'ok' })), 'completed by you: ok');
	assert.equal(outcomeStatus(item({ outcome: 'withdrawn', reason: 'wrong plan' })), 'withdrawn by creator: wrong plan');
	assert.equal(outcomeStatus(item({ outcome: 'discarded' })), 'discarded by you');
	assert.equal(outcomeStatus(item({ outcome: 'superseded' })), 'superseded by a follow-up review');
	assert.equal(outcomeStatus(item({ outcome: 'closed', reason: 'done' })), 'completed by the main session: done');
	assert.equal(outcomeStatus(item({ outcome: 'resolved', reason: 'fixed' })), 'resolved by the main session: fixed');
	assert.equal(outcomeStatus(item({ outcome: 'rejected', reason: 'no' })), 'rejected by the main session: no');
	assert.equal(outcomeStatus(item({ outcome: 'answered-in-chat', reason: 'ship it behind a flag' })), 'answered by you in chat: "ship it behind a flag"');
});

test('a picked-up item shows when and why, and a warning after 30 quiet minutes', () => {
	const at = '2026-01-01T11:00:00.000Z';
	const picked = (fields: object) => item({ working: { at, lastActivityAt: at, ...fields } as InboxItem['working'] });
	const start = new Date(at).getTime();
	assert.equal(workingStatus(item(), start), '');
	assert.equal(workingStatus(picked({}), start + 60_000), `picked up ${formatClock(at)}`);
	assert.equal(workingStatus(picked({ note: 'on it' }), start), `picked up ${formatClock(at)}: on it`);
	assert.match(workingStatus(picked({}), start + 31 * 60_000), /no activity for 30\+ min \(stuck\?\)$/);
	assert.doesNotMatch(workingStatus(picked({}), start + 30 * 60_000), /stuck/, 'exactly 30 minutes is still fine');
	assert.doesNotMatch(workingStatus(picked({ lastActivityAt: new Date(start + 29 * 60_000).toISOString() }), start + 40 * 60_000), /stuck/, 'recent activity resets the clock');
});

test('a doc: found by its name, id or key, newest first with neighbours, a task chip without this plan', () => {
	const docs = [doc({ name: 'old.md', id: 'old', created: '2026-01-01T10:00:00.000Z' }), doc({ name: 'mid.md', id: 'mid', target: 'task', task: 'p:2-1', created: '2026-01-02T10:00:00.000Z' }), doc({ name: 'new.md', id: 'new', created: '2026-01-03T10:00:00.000Z' })];
	const model = detailModel({ type: 'docs', id: 'mid.md' }, payload({ docs }), 'p');
	assert.ok(model);
	assert.deepEqual([model.prev, model.next], ['new.md', 'old.md']);
	assert.deepEqual(model.tags, ['md', 'task 2-1', '']);
	assert.deepEqual(model.assets, { kind: 'doc', stem: 'mid', plan: 'p' });
	assert.equal(model.target, 'mid.md');
	assert.equal(detailModel({ type: 'docs', id: 'mid' }, payload({ docs }), 'p')?.id, 'mid.md', 'by id');
	assert.equal(detailModel({ type: 'docs', id: 'mid.md' }, payload({ docs }), 'other')?.tags[1], 'task p:2-1', 'a task of another plan keeps its plan');
});

test('a global doc is keyed global:<name> and says which plans it is for', () => {
	const docs = [doc({ name: 'g.md', id: 'g', target: 'global', related: ['p', 'q'], storedOn: 'global' }), doc({ name: 'h.md', id: 'h', target: 'global', related: [], created: '2026-01-01T10:00:00.000Z' })];
	const model = detailModel({ type: 'docs', id: 'global:g.md' }, payload({ docs }), 'p');
	assert.equal(model?.target, 'global:g.md');
	assert.equal(model?.assets.kind, 'global');
	assert.equal(model?.tags[2], 'global: p, q');
	assert.equal(detailModel({ type: 'docs', id: 'global:h.md' }, payload({ docs }), 'p')?.tags[2], 'global: all plans');
});

test('a doc takes the kind label and format it has, and reports a body the snapshot left out', () => {
	const model = detailModel({ type: 'docs', id: 'r.md' }, payload({ docs: [doc({ name: 'r.md', id: 'r', kind: 'report', format: 'html', bodyOmitted: true })] }), 'p');
	assert.equal(model?.label, 'Report');
	assert.equal(model?.format, 'html');
	assert.equal(model?.omitted, true);
	assert.match(OMITTED_NOTE, /docs\.ts show <id>/);
	assert.equal(detailModel({ type: 'docs', id: 'x.md' }, payload({ docs: [doc({ name: 'x.md', id: 'x', kind: undefined })] }), 'p')?.label, 'Doc');
});

test('a route that names nothing gives no model and a sentence that says what was looked for', () => {
	assert.equal(detailModel({ type: 'review', id: 'gone' }, payload({ pending: [item()] }), 'p'), null);
	assert.equal(detailModel({ type: 'docs', id: 'gone.md' }, payload({ docs: [doc()] }), 'p'), null);
	assert.equal(notFoundText({ type: 'docs', id: 'gone.md' }), 'Nothing found for docs/gone.md. It may have been archived, removed or renamed.');
});

test('the meta line joins only the parts that have something to say', () => {
	const model = detailModel({ type: 'review', id: 'r1' }, payload({ pending: [item({ session: 'abcdef123456' })] }), 'p');
	assert.ok(model);
	assert.equal(metaLine(model), model.meta.filter((part) => part !== '').join(' · '));
	assert.match(metaLine(model), /^created .* · session /);
});

test('an ask page says Ask and Brainstorm with its ask state, never Pending review; a transform request shows in the tags', () => {
	const source = payload({ pending: [item({ id: 'k1', kind: 'ask' }), item({ id: 'k2', kind: 'ask', status: 'pickup', askTransformRequested: '2026-01-02T10:00:00.000Z' } as Partial<InboxItem>), item({ id: 'r9' })] });
	const words = (id: string) => detailModel({ type: 'review', id }, source, 'p')?.itemTags?.map((tag) => tag.text);
	assert.deepEqual(words('k1'), ['Ask', 'Brainstorm', 'Open']);
	assert.deepEqual(words('k2'), ['Ask', 'Ready for pickup', 'Open', 'turn into a task requested']);
	assert.deepEqual(words('r9'), ['review', 'Pending review']);
});
