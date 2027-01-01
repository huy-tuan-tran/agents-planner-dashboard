// The third status of a live ask, `delete-requested` (the user, 2026-12-09: "update the confirm delete state of ask from open status to a request to delete status"):
// the store's transitions, what it blocks, and how it reads back.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { ASK_STATUS_LABEL, askState } from '../../src/domain/ask.ts';
import { createPendingStore } from '../../src/storage/pending-store.ts';
import { createPlan } from '../../src/storage/plans.ts';

const base = mkdtempSync(path.join(tmpdir(), 'core-ask-delete-requested-'));
afterAll(() => rmSync(base, { recursive: true, force: true }));
const fresh = (name: string) => {
	const store = createPendingStore({ root: createPlan(base, { id: name, title: name }), useDb: false });
	const id = store.addItem({ kind: 'ask', title: 'Why is it slow', body: '## Question\n\nWhy?\n\n## Context\n\nBecause.\n', trace: 'tr_x', session: 's' });
	return { store, id };
};

describe('delete requested', () => {
	test('a card requested before the status existed (askDeleteRequested, no askStatus) reads as delete-requested, and Keep returns it to open', () => {
		const { store, id } = fresh('dr-legacy');
		const file = path.join(base, 'plans', 'dr-legacy', 'pending', `${id}.md`);
		const raw = readFileSync(file, 'utf8');
		writeFileSync(file, raw.replace(/\ncreated: /, '\naskDeleteRequested: 2026-12-09T09:41:37.434Z\naskDeleteReason: replaced\ncreated: '));
		const item = store.readItem(id);
		assert.equal(item?.askStatus, 'delete-requested');
		assert.equal(item?.askDeleteRequested, '2026-12-09T09:41:37.434Z');
		assert.ok(store.requestAskDelete(id, '').ok);
		const kept = store.readItem(id);
		assert.equal(kept?.askStatus, undefined);
		assert.equal(kept?.askDeleteRequested, undefined);
	});

	test('a request on an open card makes it delete-requested, with who, when and why; Keep returns it to open', () => {
		const { store, id } = fresh('dr-open');
		assert.ok(store.requestAskDelete(id, 'duplicate of another card', 'ask-session').ok);
		const item = store.readItem(id);
		assert.equal(item?.askStatus, 'delete-requested');
		assert.equal(item?.askStatusBy, 'ask-session');
		assert.ok(item?.askDeleteRequested);
		assert.equal(item?.askDeleteReason, 'duplicate of another card');
		assert.equal(askState({ outcome: '', status: 'pending', askStatus: 'delete-requested' }), 'delete-requested');
		assert.equal(ASK_STATUS_LABEL['delete-requested'], 'Delete requested');
		assert.ok(store.requestAskDelete(id, '').ok);
		const kept = store.readItem(id);
		assert.equal(kept?.askStatus, undefined);
		assert.equal(kept?.askDeleteRequested, undefined);
		assert.equal(askState({ outcome: '', status: 'pending', ...(kept?.askStatus ? { askStatus: kept.askStatus } : {}) }), 'open');
	});

	test('a request on a ready card moves it to delete-requested and Keep returns it to ready', () => {
		const { store, id } = fresh('dr-ready');
		assert.ok(store.setAskStatus(id, { status: 'ready', by: 'user' }).ok);
		assert.ok(store.requestAskDelete(id, 'obsolete').ok);
		assert.equal(store.readItem(id)?.askStatus, 'delete-requested');
		assert.equal(store.readItem(id)?.askDeletePrev, 'ready');
		assert.ok(store.requestAskDelete(id, 'still obsolete').ok, 'a second request keeps the status it had before the first');
		assert.equal(store.readItem(id)?.askDeletePrev, 'ready');
		assert.ok(store.requestAskDelete(id, '').ok);
		assert.equal(store.readItem(id)?.askStatus, 'ready');
		assert.equal(store.readItem(id)?.askDeletePrev, undefined);
	});

	test('a delete-requested card cannot be marked ready or reopened, nor turned into a task, until it is kept', () => {
		const { store, id } = fresh('dr-block');
		store.requestAskDelete(id, 'obsolete');
		const ready = store.setAskStatus(id, { status: 'ready', by: 'user' });
		assert.equal(ready.ok, false);
		assert.match(ready.ok ? '' : ready.error, /delete is requested/);
		assert.equal(store.setAskStatus(id, { status: 'open', by: 'user' }).ok, false);
		const transform = store.requestAskTransform(id);
		assert.equal(transform.ok, false);
		assert.match(transform.ok ? '' : transform.error, /delete is requested/);
		store.requestAskDelete(id, '');
		assert.ok(store.setAskStatus(id, { status: 'ready', by: 'user' }).ok);
		assert.ok(store.requestAskTransform(id).ok);
	});

	test('an edit or an answer keeps the request until Confirm delete, Keep or the user\'s words, and a delete removes it for good', () => {
		const { store, id } = fresh('dr-edit');
		store.requestAskDelete(id, 'obsolete');
		assert.ok(store.editPending(id, { title: 'Why is it so slow' }));
		const item = store.readItem(id);
		assert.equal(item?.askStatus, 'delete-requested');
		assert.equal(item?.askDeleteReason, 'obsolete');
		assert.ok(store.appendAskAnswer(id, '**Answer**\n\nstill obsolete').ok);
		assert.equal(store.readItem(id)?.askStatus, 'delete-requested', 'an answer does not clear it either');
		assert.ok(store.deleteAsk(id).ok);
		assert.equal(store.readItem(id), null);
	});
});
