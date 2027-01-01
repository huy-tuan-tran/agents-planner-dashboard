// The record a card carries when autopilot handed it to the user (specs/addons/autopilot.md, "Why a card was handed to the user"): the front matter fields,
// the verdict that settles a needs-check, the words the page and the CLI share, and the summary lines.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { REQUEST_LABEL, autopilotStopLine, handedCounts, handedLines, handedOverLine, parseTracedWait, proposeCommandFor, ruleSuffix } from '@agent-planner/core/domain/autopilot-wait.ts';
import { createPendingStore } from '@agent-planner/core/storage/pending-store.ts';
import { defined } from '@agent-planner/test-support/values.ts';

const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-autopilot-wait-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const fresh = (name: string) => {
	const store = createPendingStore({ root: path.join(tmp, name), dbPath: '', useDb: false });
	const id = store.addItem({ kind: 'question', title: 'Name the helper', body: 'x\n', trace: 'tr_testtrace01' });
	return { store, id, file: path.join(tmp, name, 'pending', `${id}.md`) };
};

describe('the store writes the record into the card', () => {
	test('reason, time, rule, verdict and the matched text are in the front matter and read back; the title is unchanged', () => {
		const { store, id, file } = fresh('fields');
		assert.equal(store.recordWaited(id, 'the word "network" is on the stop list', new Date('2026-12-10T08:00:00Z'), { rule: 'stop-word-soft', verdict: 'needs-check', matched: 'network' }), true);
		const raw = readFileSync(file, 'utf8');
		assert.match(raw, /\nautopilotWaited: the word "network" is on the stop list\nautopilotWaitedAt: 2026-12-10T08:00:00.000Z\nautopilotWaitedRule: stop-word-soft\nautopilotWaitedVerdict: needs-check\nautopilotWaitedMatched: network\n/);
		const card = defined(store.readItem(id), 'card');
		assert.deepEqual([card.title, card.autopilotWaitedRule, card.autopilotWaitedVerdict, card.autopilotWaitedMatched], ['Name the helper', 'stop-word-soft', 'needs-check', 'network']);
	});

	test('a hostile rule or verdict cannot add a line to the front matter', () => {
		const { store, id, file } = fresh('hostile');
		store.recordWaited(id, 'why', new Date(), { rule: 'stop-kind\nkind: summary', verdict: 'necessary\nedited: x', matched: 'a\nb' });
		const raw = readFileSync(file, 'utf8');
		assert.match(raw, /\nautopilotWaitedRule: stop-kindkindsummary\nautopilotWaitedVerdict: necessaryeditedx\nautopilotWaitedMatched: a b\n/);
		assert.equal(defined(store.readItem(id), 'card').kind, 'question');
	});

	test('a card recorded without a rule (an older card) still reads', () => {
		const { store, id } = fresh('old');
		store.recordWaited(id, 'kind direction is on the stop list');
		const card = defined(store.readItem(id), 'card');
		assert.equal(card.autopilotWaitedRule, undefined);
		assert.equal(autopilotStopLine(card), 'Autopilot stopped: kind direction is on the stop list');
	});
});

describe('pending.ts verdict, in the store', () => {
	test('necessary and harness-fail replace the verdict, keep the rule, and record the line, the time and the ticket', () => {
		const { store, id, file } = fresh('verdict');
		store.recordWaited(id, 'a soft word', new Date(), { rule: 'stop-word-soft', verdict: 'needs-check' });
		assert.equal(store.recordVerdict(id, 'harness-fail', 'the word named an add-on, not a danger', { at: new Date('2026-12-10T09:00:00Z') }), true);
		let card = defined(store.readItem(id), 'card');
		assert.deepEqual([card.autopilotWaitedRule, card.autopilotWaitedVerdict, card.autopilotVerdictWhy, card.autopilotVerdictAt, card.autopilotVerdictTicket], ['stop-word-soft', 'harness-fail', 'the word named an add-on, not a danger', '2026-12-10T09:00:00.000Z', undefined]);
		assert.equal(store.recordVerdict(id, 'harness-fail', 'same', { ticket: 'imp-9' }), true);
		card = defined(store.readItem(id), 'card');
		assert.equal(card.autopilotVerdictTicket, 'imp-9');
		assert.match(readFileSync(file, 'utf8'), /\nautopilotVerdictTicket: imp-9\n/);
		assert.equal(store.recordVerdict(id, 'necessary', 'specs/addons/autopilot.md: a stop word'), true);
		assert.equal(defined(store.readItem(id), 'card').autopilotWaitedVerdict, 'necessary');
	});

	test('a card autopilot never handed over has nothing to settle', () => {
		const { store, id } = fresh('none');
		assert.equal(store.recordVerdict(id, 'necessary', 'a rule'), false);
		assert.equal(store.recordVerdict('no-such-card', 'necessary', 'a rule'), false);
	});

	test('a new wait clears an earlier verdict line', () => {
		const { store, id } = fresh('rewait');
		store.recordWaited(id, 'first', new Date(), { rule: 'stop-word-soft', verdict: 'needs-check' });
		store.recordVerdict(id, 'harness-fail', 'because');
		store.recordWaited(id, 'second', new Date(), { rule: 'stop-kind', verdict: 'necessary' });
		const card = defined(store.readItem(id), 'card');
		assert.deepEqual([card.autopilotVerdictWhy, card.autopilotWaitedVerdict], [undefined, 'necessary']);
	});
});

describe('the words the CLI, the page and the summaries share', () => {
	test('the printed line carries rule and verdict, and a needs-check names the step that settles it', () => {
		const necessary = handedOverLine('c1', { reason: 'kind direction is on the stop list', rule: 'stop-kind', verdict: 'necessary', matched: '' }, 'pending.ts');
		assert.equal(necessary, 'c1 waits for the user: kind direction is on the stop list (rule: stop-kind, necessary)');
		const check = handedOverLine('c2', { reason: 'a soft word', rule: 'stop-word-soft', verdict: 'needs-check', matched: 'cap' }, 'bun pending.ts');
		assert.match(check, /\(rule: stop-word-soft, needs-check\)\. NEEDS CHECK: decide it now, bun pending\.ts verdict c2 necessary\|harness-fail --why "<one line>" --trace new/);
	});

	test('the propose command names the card as its source', () => {
		assert.match(proposeCommandFor('bun improve.ts', '20261210-question-x'), /^bun improve\.ts propose --ticket-file <ticket\.md> --cause ".*" --source "20261210-question-x" /);
	});

	test('the label, the suffix and the traced tail', () => {
		assert.equal(REQUEST_LABEL, 'Request for you · autopilot');
		assert.equal(ruleSuffix({ autopilotWaitedRule: 'stop-kind', autopilotWaitedVerdict: 'necessary' }), '(rule: stop-kind, necessary)');
		assert.equal(ruleSuffix({}), '');
		assert.deepEqual(parseTracedWait('a reason (rule: stop-word-soft, needs-check, matched: cap)'), { reason: 'a reason', rule: 'stop-word-soft', verdict: 'needs-check' });
		assert.deepEqual(parseTracedWait('an old reason'), { reason: 'an old reason', rule: '', verdict: '' });
	});

	test('the summary lines count necessary, harness fail with a ticket and open needs-check, and list the open items', () => {
		const entries = [
			{ item: 'a', title: 'One', rule: 'stop-kind', verdict: 'necessary', ticket: '' },
			{ item: 'b', title: 'Two', rule: 'stop-word-soft', verdict: 'harness-fail', ticket: 'imp-9' },
			{ item: 'c', title: 'Three', rule: 'stop-word-soft', verdict: 'harness-fail', ticket: '' },
			{ item: 'd', title: 'Four', rule: 'stop-word-soft', verdict: 'needs-check', ticket: '' },
		];
		assert.deepEqual(handedCounts(entries), { necessary: 1, harnessFailTicketed: 1, harnessFailOpen: 1, needsCheckOpen: 1 });
		const lines = handedLines(entries, (text) => text).join('\n');
		assert.match(lines, /4 cards autopilot handed to you: 1 necessary, 1 harness fail with a ticket, 1 needs-check still open, 1 harness fail with no ticket yet\./);
		assert.match(lines, /Propose a ticket for `c`/);
		assert.match(lines, /Settle `d`/);
		assert.doesNotMatch(lines, /Propose a ticket for `b`/);
		assert.deepEqual(handedLines([], (text) => text), []);
	});
});
