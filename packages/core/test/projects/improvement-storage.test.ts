// The storage side of improvement tasks: the one archive an agent may do from pending/ (a ticket decided in chat) and the project that takes proposals.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { createPendingStore } from '@agent-planner/core/storage/pending-store.ts';
import { createProject, improvementsProject, readProject, readProjectHistory, setImprovementsProject } from '@agent-planner/core/storage/projects.ts';

const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-improvement-storage-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const CALLER = { session: 'sess-1', trace: 'tr_abcdefgh1' };

describe('archiveTicketInChat', () => {
	const store = createPendingStore({ root: path.join(tmp, 'items'), useDb: false });

	test('a waiting ticket is archived with the chat outcome and the words as its reason', () => {
		const id = store.addItem({ kind: 'ticket', title: 'Improvement: x', body: '## What\n\nx', improves: ['imp-1'] });
		const result = store.archiveTicketInChat(id, { outcome: 'approved-in-chat', reason: 'approve imp-1 please' });
		assert.equal(result.ok, true);
		const archived = store.readItem(id);
		assert.deepEqual([archived?.status, archived?.outcome, archived?.reason], ['done', 'approved-in-chat', 'approve imp-1 please']);
		assert.equal(existsSync(path.join(store.pendingDir, `${id}.md`)), false);
	});

	test('another kind, another outcome, an item in pickup and a bad id are refused', () => {
		const review = store.addItem({ kind: 'review', title: 'A review', body: 'x' });
		assert.equal(store.archiveTicketInChat(review, { outcome: 'approved-in-chat', reason: 'r' }).ok, false);
		const ticket = store.addItem({ kind: 'ticket', title: 'Improvement: y', body: 'x' });
		for (const outcome of ['resolved', 'discarded', '']) assert.equal(store.archiveTicketInChat(ticket, { outcome, reason: 'r' }).ok, false, outcome);
		assert.equal(store.moveToPickup(ticket).ok, true);
		const inPickup = store.archiveTicketInChat(ticket, { outcome: 'rejected-in-chat', reason: 'r' });
		assert.deepEqual(!inPickup.ok && inPickup.status, 404);
		assert.equal(store.archiveTicketInChat('../x', { outcome: 'approved-in-chat', reason: 'r' }).ok, false);
	});
});

describe('setImprovementsProject', () => {
	test('marks one project, unsets the other, writes a history line each, and is repeatable', () => {
		const base = path.join(tmp, 'projects-base');
		createProject(base, { id: 'apd', title: 'APD', ...CALLER });
		createProject(base, { id: 'other', title: 'Other', ...CALLER });
		assert.equal(improvementsProject(base), '');
		assert.deepEqual(setImprovementsProject(base, 'apd', CALLER), []);
		assert.equal(improvementsProject(base), 'apd');
		assert.deepEqual(setImprovementsProject(base, 'other', CALLER), ['apd']);
		assert.equal(improvementsProject(base), 'other');
		assert.equal(readProject(base, 'apd')?.takesImprovements, undefined);
		assert.deepEqual(setImprovementsProject(base, 'other', CALLER), []);
		assert.equal(readProjectHistory(path.join(base, 'projects', 'apd')).filter((record) => record.change === 'improvements').length, 2);
		assert.throws(() => setImprovementsProject(base, 'missing', CALLER), /unknown project/);
	});
});
