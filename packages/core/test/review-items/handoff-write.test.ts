// The handoff card on disk (integrations/handoff-write.ts): created once, moved under a lock with a trace line each, kept across a restart, listed by a
// refresh, moved by nothing else, and archived by its own `done`.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { HANDOFF_FACTS_HEADING } from '@agent-planner/core/integrations/handoff-facts.ts';
import { HANDOFF_TEXT_MAX, advanceHandoffCard, createHandoff, finishHandoff, liveHandoffCard, readHandoffCard, takeHandoff, writeHandoff, type HandoffRef, type HandoffResult } from '@agent-planner/core/integrations/handoff-write.ts';
import { archiveAll } from '@agent-planner/core/storage/archive.ts';
import { projectDir } from '@agent-planner/core/storage/locations.ts';
import { createPendingStore } from '@agent-planner/core/storage/pending-store.ts';
import { createProject } from '@agent-planner/core/storage/projects.ts';
import { writeResumeNote } from '@agent-planner/core/storage/resume-note.ts';
import { updateWorktreeRecords, normalizeWorktreeRecord } from '@agent-planner/core/storage/worktree-records.ts';
import { defined } from '@agent-planner/test-support/values.ts';

const tmp = realpathSync(mkdtempSync(path.join(tmpdir(), 'dashboard-handoff-')));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const OLD = '11111111-aaaa-bbbb-cccc-000000000001';
const NEW = '22222222-aaaa-bbbb-cccc-000000000002';
const daemon = { actor: 'daemon' as const, session: null };
const agent = (session: string) => ({ actor: 'agent' as const, session });

function board(base: string, tasks: { id: string; title: string; status: string; note?: string }[]) {
	writeFileSync(path.join(projectDir(base, 'apd'), 'state.json'), JSON.stringify({ tasks }));
}

function world(name: string) {
	const base = mkdtempSync(path.join(tmp, `${name}-`));
	const stateDir = path.join(base, '.runtime');
	mkdirSync(stateDir, { recursive: true });
	createProject(base, { id: 'apd', title: 'Agent planner', session: 'sess-1', trace: 'tr_abcdefgh1' });
	board(base, [{ id: 'apd-merge', title: 'Merge it', status: 'running', note: 'half way' }, { id: 'apd-wait', title: 'Ask', status: 'waiting-user' }, { id: 'apd-old', title: 'Old', status: 'done' }]);
	const store = () => createPendingStore({ root: projectDir(base, 'apd'), useDb: false });
	return { base, stateDir, store };
}

const ok = (result: HandoffResult) => {
	assert.ok(result.ok, result.ok ? '' : result.error);
	return result;
};

function filed(name: string, kind: 'main' | 'brainstorm' = 'main') {
	const w = world(name);
	const { card } = ok(createHandoff({ base: w.base, project: 'apd', kind, oldSession: OLD }, daemon));
	const ref: HandoffRef = { base: w.base, project: 'apd', id: card.id };
	return { ...w, ref, card };
}

const traceOf = (base: string) => readFileSync(path.join(projectDir(base, 'apd'), 'trace.jsonl'), 'utf8').split('\n').filter((line) => line.includes('handoff.')).map((line) => (JSON.parse(line) as { action: string }).action);

/** Walks a filed card to `taken`. */
function takenOver(ref: HandoffRef, stateDir: string) {
	ok(writeHandoff({ ref, stateDir, text: 'Carry on with the merge.' }, agent(OLD)));
	ok(advanceHandoffCard(ref, { type: 'clear' }, daemon));
	ok(advanceHandoffCard(ref, { type: 'cleared' }, daemon));
	ok(takeHandoff(ref, { session: NEW, note: 'restarting apd-merge' }, agent(NEW)));
}

describe('creating the card', () => {
	test('it waits in the project inbox at requested, with the running tasks taken down and one trace line', () => {
		const { base, card } = filed('create');
		assert.equal(card.status, 'pending');
		assert.deepEqual([card.handoff.state, card.handoff.oldSession, card.handoff.kind, card.handoff.tasks], [{ step: 'requested' }, OLD, 'main', ['project:apd/apd-merge']]);
		assert.match(card.id, /^\d{8}-handoff-refresh-of-the-main-session-apd$/);
		assert.deepEqual(traceOf(base), ['handoff.create']);
	});

	test('a second click while one is unfinished files nothing; the other kind has its own card', () => {
		const { base, card } = filed('twice');
		const again = ok(createHandoff({ base, project: 'apd', kind: 'main', oldSession: NEW }, daemon));
		assert.deepEqual([again.changed, again.card.id], [false, card.id]);
		assert.notEqual(ok(createHandoff({ base, project: 'apd', kind: 'brainstorm', oldSession: NEW }, daemon)).card.id, card.id);
		assert.equal(liveHandoffCard(base, 'apd', 'main')?.id, card.id);
	});
});

describe('the text and the facts', () => {
	test('the session text comes first, the facts under it say the dashboard added them', () => {
		const { ref, base, stateDir, store } = filed('facts');
		writeResumeNote(stateDir, { kind: 'project', id: 'apd' }, 'next: the merge card');
		const review = store().addItem({ kind: 'review', title: 'Look at this', body: 'b' });
		updateWorktreeRecords(base, () => [defined(normalizeWorktreeRecord({ path: '/tmp/wt-merge', branch: 'apd-merge-1', scope: 'project:apd', ownerTasks: ['apd-merge'] }), 'a record')]);
		// The old session saved its running task before writing: it is still handed over.
		board(base, [{ id: 'apd-merge', title: 'Merge it', status: 'pending', note: 'saved at abc1234' }, { id: 'apd-wait', title: 'Ask', status: 'waiting-user' }]);
		const { card } = ok(writeHandoff({ ref, stateDir, text: '**First step**: merge.\r\n' }, agent(OLD)));
		assert.deepEqual([card.handoff.state.step, card.handoff.textSource], ['written', 'session']);
		assert.ok(card.body.startsWith(`**First step**: merge.\n\n${HANDOFF_FACTS_HEADING}\n\nThe dashboard read this at `));
		assert.match(card.body, /the session did not write it/);
		assert.match(card.body, /### Tasks running\n- none/);
		assert.match(card.body, /### Tasks waiting on the user\n- project apd `apd-wait`: Ask/);
		assert.match(card.body, /### Handed over .*\n- project apd `apd-merge`: Merge it - saved at abc1234 \[now pending\]/);
		assert.ok(card.body.includes(`### Open cards\n- project apd \`${review}\`: Look at this (review)`));
		assert.ok(!card.body.includes(`\`${ref.id}\``), 'the handoff card is not one of its own open cards');
		assert.match(card.body, /project:apd\/apd-merge: branch `apd-merge-1`, worktree `\/tmp\/wt-merge`/);
		assert.match(card.body, /### The last saved note\nnext: the merge card/);
	});

	test('the same text again changes nothing; another text replaces it until the old conversation is ended', () => {
		const { ref, stateDir, base } = filed('again');
		ok(writeHandoff({ ref, stateDir, text: 'one' }, agent(OLD)));
		assert.equal(ok(writeHandoff({ ref, stateDir, text: 'one' }, agent(OLD))).changed, false);
		assert.ok(ok(writeHandoff({ ref, stateDir, text: 'two' }, agent(OLD))).card.body.startsWith('two\n'));
		ok(advanceHandoffCard(ref, { type: 'clear' }, daemon));
		assert.equal(ok(writeHandoff({ ref, stateDir, text: 'two' }, agent(OLD))).changed, false);
		const late = writeHandoff({ ref, stateDir, text: 'three' }, agent(OLD));
		assert.deepEqual([late.ok, late.ok ? 0 : late.status], [false, 409]);
		assert.deepEqual(traceOf(base), ['handoff.create', 'handoff.write', 'handoff.write', 'handoff.clear']);
	});

	test('with nothing from the old session the card holds the facts and the last note, and says so', () => {
		const { ref, stateDir } = filed('fallback');
		const { card } = ok(writeHandoff({ ref, stateDir, text: null }, daemon));
		assert.equal(card.handoff.textSource, 'facts');
		assert.match(card.body, /^## The old session wrote nothing\n/);
		assert.match(card.body, /### The last saved note\nnone saved/);
	});

	test('a session asked again: the same text files it anew, and the facts alone never stand in for its answer', () => {
		const { ref, stateDir } = filed('again');
		ok(writeHandoff({ ref, stateDir, text: 'mine' }, agent(OLD)));
		const again = () => {
			ok(advanceHandoffCard(ref, { type: 'reask' }, daemon));
			ok(advanceHandoffCard(ref, { type: 'ask' }, daemon));
		};
		again();
		const same = ok(writeHandoff({ ref, stateDir, text: 'mine' }, agent(OLD)));
		assert.deepEqual([same.changed, same.card.handoff.state.step], [true, 'written']);
		again();
		const before = readHandoffCard(ref)?.body;
		const refused = writeHandoff({ ref, stateDir, text: null }, daemon);
		assert.deepEqual(refused, { ok: false, status: 409, error: 'the session was asked to bring its text up to date and did not' });
		assert.deepEqual([readHandoffCard(ref)?.body, readHandoffCard(ref)?.handoff.state.step], [before, 'writing']);
	});

	test('the fallback never replaces what the session wrote', () => {
		const { ref, stateDir } = filed('keep');
		ok(writeHandoff({ ref, stateDir, text: 'mine' }, agent(OLD)));
		const after = ok(writeHandoff({ ref, stateDir, text: null }, daemon));
		assert.deepEqual([after.changed, after.card.handoff.textSource], [false, 'session']);
	});

	test('a Brainstorm handoff takes the text and more from its caller, and its facts are the open asks', () => {
		const { ref, stateDir, store } = filed('brain', 'brainstorm');
		const ask = store().addItem({ kind: 'ask', title: 'Which queue', body: 'b' });
		const { card } = ok(writeHandoff({ ref, stateDir, text: 'Topics: queues', addition: '### The last messages\n\n> hello' }, daemon));
		assert.ok(card.body.includes(`### Open ask cards\n- project apd \`${ask}\`: Which queue (ask)`));
		assert.ok(card.body.endsWith('### The last messages\n\n> hello'));
		assert.doesNotMatch(card.body, /### Tasks running/);
	});

	test('an empty or oversized text is refused and nothing changes', () => {
		const { ref, stateDir } = filed('size');
		for (const [text, status] of [['  \n', 400], ['x'.repeat(HANDOFF_TEXT_MAX + 1), 413]] as const) {
			const result = writeHandoff({ ref, stateDir, text }, agent(OLD));
			assert.deepEqual([result.ok, result.ok ? 0 : result.status], [false, status]);
		}
		assert.equal(readHandoffCard(ref)?.handoff.state.step, 'requested');
	});
});

describe('the whole life', () => {
	test('every step is on the card, so a fresh reader (a restarted server) carries on and never takes a step twice', () => {
		const { ref, base, stateDir } = filed('restart');
		ok(advanceHandoffCard(ref, { type: 'ask' }, daemon));
		ok(writeHandoff({ ref, stateDir, text: 'text' }, agent(OLD)));
		assert.equal(ok(advanceHandoffCard(ref, { type: 'clear' }, daemon)).changed, true);
		assert.equal(liveHandoffCard(base, 'apd', 'main')?.handoff.state.step, 'clearing');
		assert.equal(ok(advanceHandoffCard(ref, { type: 'clear' }, daemon)).changed, false, 'the second caller is told not to act');
	});

	test('a failure stays on the card with its reason, and a retry resumes with the text kept', () => {
		const { ref, stateDir } = filed('failed');
		ok(writeHandoff({ ref, stateDir, text: 'text' }, agent(OLD)));
		ok(advanceHandoffCard(ref, { type: 'clear' }, daemon));
		const failed = ok(advanceHandoffCard(ref, { type: 'fail', step: 'clearing', why: 'a permission question is open' }, daemon));
		assert.deepEqual(failed.card.handoff.state, { step: 'failed', failedStep: 'clearing', why: 'a permission question is open' });
		const retried = ok(advanceHandoffCard(ref, { type: 'retry' }, daemon));
		assert.deepEqual(retried.card.handoff.state, { step: 'written' });
		assert.ok(retried.card.body.startsWith('text\n'));
	});

	test('done refuses while a handed-over task is pending, then archives the card as handed-over; a refresh and the archive handle it', () => {
		const { ref, base, stateDir, store } = filed('done');
		board(base, [{ id: 'apd-merge', title: 'Merge it', status: 'pending' }]);
		takenOver(ref, stateDir);
		assert.equal(ok(takeHandoff(ref, { session: NEW, note: 'restarting apd-merge' }, agent(NEW))).changed, false);
		const refused = finishHandoff(ref, agent(NEW));
		assert.equal(refused.ok, false);
		assert.match(refused.ok ? '' : refused.error, /task project:apd\/apd-merge is still pending/);
		assert.deepEqual(store().scan().map((item) => [item.id, item.status, item.handoff?.state.step]), [[ref.id, 'pending', 'taken']]);

		board(base, [{ id: 'apd-merge', title: 'Merge it', status: 'running' }]);
		const done = ok(finishHandoff(ref, agent(NEW)));
		assert.deepEqual([done.card.status, done.card.handoff.state.step, done.card.handoff.note], ['done', 'done', 'restarting apd-merge']);
		assert.equal(ok(finishHandoff(ref, agent(NEW))).changed, false);
		assert.deepEqual(store().scan(), []);
		const [archived] = store().archivePage().items;
		assert.deepEqual([archived?.id, archived?.outcome, archived?.reason, archived?.handoff?.newSession], [ref.id, 'handed-over', 'taken over by 22222222', NEW]);
		assert.equal(liveHandoffCard(base, 'apd', 'main'), null);
		assert.deepEqual(traceOf(base), ['handoff.create', 'handoff.write', 'handoff.clear', 'handoff.cleared', 'handoff.take', 'handoff.done']);
		archiveAll(base, { now: new Date(Date.UTC(2099, 0, 1)) });
		assert.equal(store().readItem(ref.id)?.handoff?.state.step, 'done');
	});

	test('a lock left by a process that died is taken over in seconds, not failed on', () => {
		const { ref } = filed('stale-lock');
		const lock = path.join(projectDir(ref.base, 'apd'), '.handoff.lock');
		mkdirSync(lock);
		const old = new Date(Date.now() - 4000);
		utimesSync(lock, old, old);
		ok(advanceHandoffCard(ref, { type: 'ask' }, daemon));
	});

	test('nothing but the handoff moves an unfinished card; the user may still discard one', () => {
		const { ref, stateDir, store } = filed('closers');
		takenOver(ref, stateDir);
		const inbox = store();
		for (const result of [
			inbox.moveToPickup(ref.id),
			inbox.completeByUser(ref.id),
			inbox.markRead(ref.id),
			inbox.discard(ref.id, { outcome: 'withdrawn', reason: 'x' }),
			inbox.discard(ref.id, { outcome: 'autopilot' }),
			inbox.editPending(ref.id, { body: 'x' }),
			inbox.markDone(ref.id),
			inbox.archiveAs(ref.id, { outcome: 'closed' }),
		]) assert.equal(result.ok, false);
		assert.equal(inbox.readItem(ref.id)?.status, 'pending');
		assert.ok(inbox.discard(ref.id).ok);
		assert.equal(inbox.moveToReview(ref.id).ok, false, 'an archived handoff is only a record');
	});
});
