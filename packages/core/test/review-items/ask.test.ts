// Brainstorm asks in the core: the state an ask is in, the store's append-only answer, the baseline, the archive moves and the Move to Brainstorm
// conversion, and the read-only guard's lookup (specs/core/data-and-inbox.md, "Brainstorm").
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { ASK_CLOSED_OUTCOME, ASK_TRANSFORM_MARKER_MS, askTransformMarker, askTransformTask, ASK_TRANSFORMED_OUTCOME, answerBlock, askEndLabel, clipToBytes, frameReply, askState, askTitle, isPlanWriteAction, questionOf } from '../../src/domain/ask.ts';
import { askRoots, planWriteOnTrace, readOnlyAskOn } from '../../src/domain/ask-guard.ts';
import { appendTraceEvent } from '../../src/domain/trace.ts';
import { askCardProblems } from '../../src/domain/question-card.ts';
import { createPendingStore } from '../../src/storage/pending-store.ts';
import { createPlan } from '../../src/storage/plans.ts';
import { defined } from '@agent-planner/test-support/values.ts';

const base = mkdtempSync(path.join(tmpdir(), 'core-ask-'));
afterAll(() => rmSync(base, { recursive: true, force: true }));
const newStore = (id: string) => {
	const dir = createPlan(base, { id, title: id });
	return { dir, store: createPendingStore({ root: dir, useDb: false }) };
};
const answer = (number: number, text: string) => answerBlock({ number, at: '2026-12-08T10:00:00.000Z', session: 'abcdef12-1111', text });

describe('the pure rules', () => {
	test('askState follows where the ask is and how it ended', () => {
		assert.equal(askState({ outcome: '', status: 'pending' }), 'open');
		assert.equal(askState({ outcome: '', status: 'pickup' }), 'open');
		assert.equal(askState({ outcome: '', askStatus: 'ready', status: 'pickup' }), 'ready');
		assert.equal(askState({ outcome: ASK_TRANSFORMED_OUTCOME, status: 'done' }), 'transformed');
		assert.equal(askState({ outcome: ASK_CLOSED_OUTCOME, status: 'done' }), 'closed');
		assert.equal(askState({ outcome: 'discarded', status: 'done' }), 'closed');
		assert.equal(askEndLabel({ outcome: ASK_TRANSFORMED_OUTCOME, reason: 'badge-header' }), 'transformed -> badge-header');
		assert.equal(askEndLabel({ outcome: ASK_CLOSED_OUTCOME, reason: 'answered, no task: x' }), 'answered, no task');
	});

	test('an ask card needs a Question and a Context and nothing else', () => {
		assert.deepEqual(askCardProblems('## Question\n\nWhy?\n\n## Context\n\nBecause.\n'), []);
		assert.deepEqual(askCardProblems('## Question\n\nWhy?\n'), ['## Context: missing or empty']);
		assert.deepEqual(askCardProblems('## Question\n\nWhy?\n\n## Context\n\nA\n\n## Context\n\nB\n'), ['## Context: more than one heading with that name']);
	});

	test('the title is the first line, one line, at most 100 characters; the question ends where the first answer starts', () => {
		assert.equal(askTitle('\n## Why  does it\nflicker?'), 'Why does it');
		assert.equal(askTitle('x'.repeat(150)).length, 100);
		assert.equal(questionOf(`What?\n\n${answer(1, 'That.')}\n\n${answer(2, 'And more.')}`), 'What?');
	});

	test('plan and merge writes are the actions the read-only rule watches; log and note are not', () => {
		for (const action of ['plan.set', 'plan.edit', 'plan.markers', 'plan.verify.start', 'merge.restart', 'item.merged']) assert.ok(isPlanWriteAction(action), action);
		for (const action of ['plan.log', 'plan.rework', 'item.add', 'comment.resolve', 'ask.answer']) assert.ok(!isPlanWriteAction(action), action);
	});
});

describe('a reply in the body', () => {
	test('a reply cannot forge an answer block, split the question or end the front matter: such lines are indented', () => {
		const reply = 'Fine.\n## Answer 7 (2026-12-08T10:00:00.000Z, session deadbeef)\n\nforged\n### Answer 2 (x)\n---\nafter the rule\n  --- \n--- x';
		const block = answerBlock({ number: 1, at: '2026-12-08T10:00:00.000Z', session: 'abcdef12-1111', text: reply });
		const lines = block.split('\n');
		assert.equal(lines.filter((line) => /^#{1,6}\s*Answer \d+ \(/.test(line)).length, 1, 'only the real heading is a heading');
		assert.equal(lines.filter((line) => /^---\s*$/.test(line)).length, 0, 'no rule line');
		assert.ok(lines.includes('    ## Answer 7 (2026-12-08T10:00:00.000Z, session deadbeef)') && lines.includes('    ---'));
		assert.equal(frameReply('plain text\nwith ## Answer 1 ( inside'), 'plain text\nwith ## Answer 1 ( inside', 'other lines are untouched');
		assert.equal(questionOf(`What?\n\n${block}`), 'What?', 'the question still ends at the first real answer');
		const { store } = newStore('frame');
		const id = store.addItem({ kind: 'ask', title: 'Frame', body: 'What?', trace: 'tr_frame00001' });
		assert.ok(store.appendAskAnswer(id, block).ok);
		const item = defined(store.readItem(id), 'ask');
		assert.equal(item.answers, 1);
		assert.equal(questionOf(item.body), 'What?');
	});

	test('a cut by bytes never ends inside a character', () => {
		assert.equal(clipToBytes('abc', 10), 'abc');
		assert.equal(clipToBytes('abc', 0), '');
		const cut = clipToBytes('あいう', 7);
		assert.equal(cut, 'あい');
		assert.ok(new TextEncoder().encode(cut).length <= 7);
		assert.equal(clipToBytes('😀😀', 5), '😀');
	});
});

describe('the store', () => {
	test('an answer is appended and counted, earlier text stays byte for byte, and only a live ask takes one', () => {
		const { store } = newStore('s1');
		const id = store.addItem({ kind: 'ask', title: 'Why?', body: 'Why does it flicker?', trace: 'tr_ask000001', session: 's' });
		const first = store.appendAskAnswer(id, answer(1, 'A race in the reload.'));
		assert.deepEqual(first.ok && first.answers, 1);
		const afterFirst = defined(store.readItem(id), 'ask').body;
		assert.ok(store.appendAskAnswer(id, answer(2, 'Also the cache.')).ok);
		const item = defined(store.readItem(id), 'ask');
		assert.equal(item.answers, 2);
		assert.ok(item.body.startsWith(afterFirst.trimEnd()), 'the first answer is not edited');
		assert.equal(askState(item), 'open', 'an answer is content, not a status');
		const moved = store.moveToPickup(id);
		assert.ok(moved.ok);
		assert.ok(store.appendAskAnswer(id, answer(3, 'In pickup too.')).ok);
		const card = store.addItem({ kind: 'question', title: 'A card', body: 'B', trace: 'tr_card00001' });
		const notAsk = store.appendAskAnswer(card, answer(1, 'x'));
		assert.deepEqual([notAsk.ok, notAsk.ok ? 0 : notAsk.status], [false, 404]);
		assert.ok(store.archiveAsk(id, { outcome: ASK_CLOSED_OUTCOME, reason: 'answered, no task' }).ok);
		const late = store.appendAskAnswer(id, answer(4, 'After the archive.'));
		assert.deepEqual([late.ok, late.ok ? 0 : late.status], [false, 409]);
		assert.equal(store.readItem(id)?.answers, 3);
		assert.equal(store.appendAskAnswer('../x', 'x').ok, false);
	});

	test('the baseline is recorded once (the first pickup wins) and the transform marker clears on archive', () => {
		const { store } = newStore('s2');
		const id = store.addItem({ kind: 'ask', title: 'Base', body: 'Q', trace: 'tr_ask000002' });
		assert.ok(store.recordAsk(id, { baseline: 'abc123 def456' }));
		assert.ok(store.recordAsk(id, { baseline: 'zzz000 zzz000' }));
		assert.equal(store.readItem(id)?.askBaseline, 'abc123 def456');
		assert.ok(store.recordAsk(id, { transform: 'task-1' }));
		assert.match(store.readItem(id)?.askTransform ?? '', /^task-1:\d{4}-\d\d-\d\dT/, 'a marker is the task id and a time');
		assert.ok(store.recordAsk(id, { transform: null }));
		assert.equal(store.readItem(id)?.askTransform, undefined);
		assert.ok(store.recordAsk(id, { transform: 'task-2' }));
		const archived = store.archiveAsk(id, { outcome: ASK_TRANSFORMED_OUTCOME, reason: 'task-2' });
		assert.ok(archived.ok);
		const item = defined(store.readItem(id), 'ask');
		assert.deepEqual([item.status, item.outcome, item.reason, item.askTransform, askState(item)], ['done', ASK_TRANSFORMED_OUTCOME, 'task-2', undefined, 'transformed']);
		assert.equal(store.recordAsk(id, { baseline: 'x' }), false, 'an archived ask records nothing');
		assert.equal(store.recordAsk(store.addItem({ kind: 'review', title: 'R', body: 'B' }), { baseline: 'x' }), false, 'not an ask');
	});

	test('Move to Brainstorm converts a waiting question or review in place and refuses everything else', () => {
		const { store, dir } = newStore('s3');
		const question = store.addItem({ kind: 'question', title: 'Card', body: 'Body', trace: 'tr_card00003', session: 'main-s' });
		const converted = store.convertToAsk(question);
		assert.deepEqual(converted.ok && [converted.id, converted.trace], [question, 'tr_card00003']);
		const item = defined(store.readItem(question), 'item');
		assert.deepEqual([item.kind, item.status, item.trace, item.session, item.body.trim()], ['ask', 'pending', 'tr_card00003', 'main-s', 'Body']);
		assert.equal(store.convertToAsk(question).ok, false, 'an ask is not converted again');
		for (const kind of ['ticket', 'summary', 'comments'] as const) {
			const id = store.addItem({ kind, title: `A ${kind}`, body: 'B' });
			const refused = store.convertToAsk(id);
			assert.deepEqual([refused.ok, refused.ok ? 0 : refused.status], [false, 400], kind);
			assert.equal(store.readItem(id)?.kind, kind);
		}
		const picked = store.addItem({ kind: 'review', title: 'Picked', body: 'B' });
		store.moveToPickup(picked);
		const pickedResult = store.convertToAsk(picked);
		assert.deepEqual([pickedResult.ok, pickedResult.ok ? 0 : pickedResult.status], [false, 409]);
		assert.equal(store.convertToAsk('20260101-question-nothing').ok, false);
		assert.ok(dir.length > 0);
	});
});

describe('the transform marker and the edit refusal', () => {
	test('a marker names its task for 2 minutes and then lifts nothing', () => {
		const at = new Date('2026-12-08T10:00:00.000Z');
		const marker = askTransformMarker('task-1', at);
		assert.equal(askTransformTask(marker, new Date(at.getTime() + 1000)), 'task-1');
		assert.equal(askTransformTask(marker, new Date(at.getTime() + ASK_TRANSFORM_MARKER_MS)), null, 'stale');
		assert.equal(askTransformTask('task-1', at), null, 'a bare task id with no time lifts nothing');
		assert.equal(askTransformTask(undefined, at), null);
	});

	test('a fresh marker lifts the guard only for the task it names; a stale one lifts nothing', () => {
		const { dir, store } = newStore('m3');
		const id = store.addItem({ kind: 'ask', title: 'Marked', body: 'Q', trace: 'tr_mark00001' });
		const roots = askRoots(base, 'm3', dir);
		store.recordAsk(id, { transform: 'task-9' });
		assert.equal(readOnlyAskOn(roots, { trace: 'tr_mark00001', task: 'task-9' }), null, 'the named task passes');
		assert.equal(readOnlyAskOn(roots, { trace: 'tr_mark00001', task: 'other-task' })?.id, id, 'another task is refused');
		assert.equal(readOnlyAskOn(roots, { trace: 'tr_mark00001' })?.id, id, 'a write that names no task is refused');
		assert.equal(readOnlyAskOn(roots, { trace: 'tr_mark00001', task: 'task-9', now: new Date(Date.now() + ASK_TRANSFORM_MARKER_MS + 1000) })?.id, id, 'stale marker');
	});

	test('editPending edits an ask in place and stamps it', () => {
		const { store } = newStore('m4');
		const id = store.addItem({ kind: 'ask', title: 'Fixed', body: 'Q', trace: 'tr_edit000001', session: 's1' });
		const result = store.editPending(id, { body: 'changed' });
		assert.equal(result.ok, true);
		const item = store.readItem(id);
		assert.equal(item?.body.trim(), 'changed');
		assert.notEqual(item?.edited, '');
		assert.match(item?.becameAskAt ?? '', /^\d{4}-/, 'an ask records when it became one');
	});
});

describe('the read-only lookup', () => {
	test('a live ask holds its trace read only until it is being transformed or archived', () => {
		const { dir, store } = newStore('g1');
		const id = store.addItem({ kind: 'ask', title: 'Held', body: 'Q', trace: 'tr_hold00001' });
		const roots = askRoots(base, 'g1', dir);
		assert.equal(readOnlyAskOn(roots, { trace: 'tr_hold00001' })?.id, id);
		assert.equal(readOnlyAskOn(roots, { itemId: id })?.id, id, 'also by the item id (merge.ts --follows)');
		assert.equal(readOnlyAskOn(roots, { trace: 'tr_other0001' }), null);
		assert.equal(readOnlyAskOn(roots, {}), null);
		store.moveToPickup(id);
		assert.equal(readOnlyAskOn(roots, { trace: 'tr_hold00001' })?.id, id, 'picked up is still read only');
		store.recordAsk(id, { transform: 'task-9' });
		assert.equal(readOnlyAskOn(roots, { trace: 'tr_hold00001', task: 'task-9' }), null, 'lifted for the task being made');
		store.recordAsk(id, { transform: null });
		store.archiveAsk(id, { outcome: ASK_TRANSFORMED_OUTCOME, reason: 'task-9' });
		assert.equal(readOnlyAskOn(roots, { trace: 'tr_hold00001' }), null, 'lifted once transformed');
	});

	test('a question card holds nothing, and the roots include the plan\'s own folder and the global one', () => {
		const { dir, store } = newStore('g2');
		store.addItem({ kind: 'question', title: 'Card', body: 'Q', trace: 'tr_card00009' });
		const roots = askRoots(base, 'g2', dir);
		assert.ok(roots.includes(dir));
		assert.ok(roots.some((root) => root.endsWith(`${path.sep}global`)));
		assert.equal(readOnlyAskOn(roots, { trace: 'tr_card00009' }), null);
	});

	test('a plan write on a trace is found in the trace log, a log line is not', () => {
		const { dir } = newStore('g3');
		mkdirSync(dir, { recursive: true });
		writeFileSync(path.join(dir, 'trace.jsonl'), '');
		appendTraceEvent(dir, { trace: 'tr_wr000001', plan: 'g3', actor: 'agent', session: 's', action: 'plan.log', target: 'log', detail: 'x' });
		assert.equal(planWriteOnTrace([dir], 'tr_wr000001'), null);
		appendTraceEvent(dir, { trace: 'tr_wr000001', plan: 'g3', actor: 'agent', session: 's', action: 'plan.edit', target: 'plan', detail: 'task add' });
		assert.equal(planWriteOnTrace([dir], 'tr_wr000001'), 'plan.edit plan');
		assert.equal(planWriteOnTrace([dir], 'tr_other0001'), null);
	});
});

describe('the status of an ask: open (default) or ready to task', () => {
	test('every ask is open; ready records who and when; reopen clears it; a no-op changes nothing; the status survives an answer and a move', () => {
		const { store } = newStore(`status-${Math.random().toString(36).slice(2, 8)}`);
		const id = store.addItem({ kind: 'ask', title: 'Status', body: 'q', trace: 'tr_status001', session: 's' });
		assert.equal(askState(defined(store.readItem(id), 'ask')), 'open');
		const first = store.setAskStatus(id, { status: 'ready', by: 'user' });
		assert.ok(first.ok && first.changed);
		const item = defined(store.readItem(id), 'ask');
		assert.deepEqual([askState(item), item.askStatus, item.askStatusBy], ['ready', 'ready', 'user']);
		assert.ok(item.askStatusAt);
		const again = store.setAskStatus(id, { status: 'ready', by: 'other' });
		assert.ok(again.ok && !again.changed);
		assert.equal(defined(store.readItem(id), 'ask').askStatusBy, 'user', 'a repeat keeps who set it');
		assert.ok(store.appendAskAnswer(id, answer(1, 'An answer.')).ok);
		assert.equal(askState(defined(store.readItem(id), 'ask')), 'open', 'an answer changes the card: it goes back to open');
		assert.ok(store.setAskStatus(id, { status: 'ready', by: 'user' }).ok);
		assert.equal(store.editPending(id, { title: 'Status' }).ok, true);
		assert.equal(askState(defined(store.readItem(id), 'ask')), 'ready', 'the same title is no change');
		assert.equal(store.editPending(id, { body: 'a different question' }).ok, true);
		assert.equal(askState(defined(store.readItem(id), 'ask')), 'open', 'an edited body is not what the user marked ready');
		assert.ok(store.setAskStatus(id, { status: 'ready', by: 'user' }).ok);
		assert.equal(store.editPending(id, { title: 'Renamed' }).ok, true);
		assert.equal(askState(defined(store.readItem(id), 'ask')), 'open', 'an edited title too');
		assert.ok(store.setAskStatus(id, { status: 'ready', by: 'user' }).ok);
		const reopened = store.setAskStatus(id, { status: 'open', by: 'main' });
		assert.ok(reopened.ok && reopened.changed);
		const open = defined(store.readItem(id), 'ask');
		assert.deepEqual([askState(open), open.askStatus, open.askStatusBy, open.askStatusAt], ['open', undefined, undefined, undefined]);
		const noop = store.setAskStatus(id, { status: 'open', by: 'main' });
		assert.ok(noop.ok && !noop.changed);
	});

	test('it refuses a card that is not an ask, a missing one, an archived ask and an ask in pickup', () => {
		const { store } = newStore(`status-${Math.random().toString(36).slice(2, 8)}`);
		const question = store.addItem({ kind: 'question', title: 'Q', body: '## Question\nq\n## Context\nc', trace: 'tr_status002', session: 's' });
		const missing = store.setAskStatus('20990101-ask-none', { status: 'ready', by: 'user' });
		assert.deepEqual([missing.ok, missing.ok ? 0 : missing.status], [false, 404]);
		const notAsk = store.setAskStatus(question, { status: 'ready', by: 'user' });
		assert.deepEqual([notAsk.ok, notAsk.ok ? 0 : notAsk.status], [false, 400]);
		const waiting = store.addItem({ kind: 'ask', title: 'Waiting', body: 'q', trace: 'tr_status003', session: 's' });
		assert.ok(store.setAskStatus(waiting, { status: 'ready', by: 'user' }).ok);
		assert.ok(store.requestAskTransform(waiting).ok);
		const inPickup = store.setAskStatus(waiting, { status: 'open', by: 'user' });
		assert.deepEqual([inPickup.ok, inPickup.ok ? 0 : inPickup.status], [false, 409]);
		assert.equal(defined(store.readItem(waiting), 'ask').askStatus, 'ready', 'untouched');
		assert.ok(store.archiveAsk(waiting, { outcome: 'transformed', reason: 't' }).ok);
		assert.equal(store.setAskStatus(waiting, { status: 'open', by: 'user' }).ok, false);
	});
});
