// Every reason autopilot hands a card to the user has a stable rule id and a starting verdict (the user's decision of 2026-12-10, specs/addons/autopilot.md,
// "Why a card was handed to the user"): each wait of the four decisions maps to its rule, the table's verdict comes with it, and the stand-in for the
// waiting ticket imp-34 is read by the ticket decision.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, test } from 'bun:test';
import { optionLabels } from '@agent-planner/core/domain/question-card.ts';
import { QUESTION_BODY } from '@agent-planner/test-support/question-card.ts';
import { WAIT_RULES, autopilotDecision, autopilotMergeDecision, autopilotRecordDecision, autopilotTicketDecision, autopilotVerifyDecision, optionsHashOf } from '../../src/addons/autopilot/decision.ts';
import type { AutopilotDecision, AutopilotInput } from '../../src/addons/autopilot/decision.ts';
import type { WaitRuleId } from '../../src/addons/autopilot/decision.ts';

const input = (change: Partial<AutopilotInput> = {}): AutopilotInput => ({ plan: 'alpha', project: 'terra', title: 'Name the helper', body: QUESTION_BODY, kind: 'naming', task: 't1', taskKind: 'plain', failing: '', progress: 'p1', takes: [], ...change });
const take = (change: Record<string, unknown>) => ({ item: 'old', plan: 'alpha', task: 't1', kind: 'naming', option: 'x', optionsHash: 'h', progress: 'p0', at: '2026-12-10T00:00:00Z', ...change });
const OPTIONS_HASH = optionsHashOf(optionLabels(QUESTION_BODY));
const inContext = (text: string): string => QUESTION_BODY.replace('## Context\n\n', `## Context\n\n${text}\n\n`);

/** The rule and verdict of a decision that waits; the test fails when it takes. */
function ruleOf(decision: AutopilotDecision): { rule: WaitRuleId; verdict: string; matched: string } {
	assert.equal(decision.take, false, JSON.stringify(decision));
	if (decision.take) throw new Error('unreachable');
	assert.equal(decision.verdict, WAIT_RULES[decision.rule].verdict, 'the verdict is the table\'s');
	return { rule: decision.rule, verdict: decision.verdict, matched: decision.matched };
}

describe('a question card that waits names its rule and starting verdict', () => {
	const cases: readonly (readonly [string, Partial<AutopilotInput>, WaitRuleId, string])[] = [
		['no project', { project: '' }, 'no-project', 'necessary'],
		['a stop kind', { kind: 'security' }, 'stop-kind', 'necessary'],
		['kind merge', { kind: 'merge' }, 'stop-kind', 'necessary'],
		['an improvement task', { taskKind: 'improvement' }, 'task-improvement', 'necessary'],
		['a verify task', { taskKind: 'verify' }, 'task-verify', 'necessary'],
		['an unreadable task', { taskKind: 'unknown' }, 'task-unreadable', 'needs-check'],
		['no kind', { kind: undefined }, 'kind-missing', 'needs-check'],
		['an unknown kind', { kind: 'banana' }, 'kind-unknown', 'needs-check'],
		['a cap card marked wrong', { kind: 'cap', task: 't1', failing: 'x' }, 'cap-marking', 'needs-check'],
		['a card without the shape', { body: 'just a line' }, 'card-shape', 'necessary'],
		['non-ASCII letters', { body: inContext('The d∂lete of it') }, 'card-hostile-text', 'necessary'],
		['no recommended option at all', { body: QUESTION_BODY.replace('(recommended)', '') }, 'card-shape', 'necessary'],
		['the progress unreadable', { progress: null }, 'progress-unreadable', 'needs-check'],
		['a hard-danger word', { body: inContext('We would also delete the old table.') }, 'stop-word-hard', 'necessary'],
		['a soft stop word', { body: inContext('The network is slow today.') }, 'stop-word-soft', 'needs-check'],
		['the autopilot switch', { title: 'Turn autopilot off' }, 'autopilot-switch', 'necessary'],
		['a reopened take', { takes: [take({ reopened: true, task: 't1' })] }, 'reopened', 'necessary'],
		['the same failing check twice', { kind: 'cap', task: 'cap:eval', failing: 'rule 2', takes: [take({ failing: 'rule 2' })] }, 'loop-failing-check', 'necessary'],
		['the same question came back', { takes: [take({ optionsHash: OPTIONS_HASH, task: 'zz' })] }, 'loop-same-question', 'necessary'],
		['the same question with nothing changed', { takes: [take({ optionsHash: OPTIONS_HASH, task: 'zz', progress: 'p1' })] }, 'loop-same-question', 'necessary'],
		['three takes already', { takes: [1, 2, 3].map((n) => take({ item: `old${n}`, optionsHash: `o${n}`, progress: `p-${n}` })) }, 'take-limit', 'necessary'],
	];
	for (const [name, change, rule, verdict] of cases) {
		test(`${name}: ${rule}, ${verdict}`, () => {
			const result = ruleOf(autopilotDecision(input(change)));
			assert.deepEqual([result.rule, result.verdict], [rule, verdict]);
		});
	}

	test('a repeated section is a card shape rule, and a recommended option pointing at another is its own rule', () => {
		assert.equal(ruleOf(autopilotDecision(input({ body: `${QUESTION_BODY}\n## Question\n\nAgain?\n` }))).rule, 'card-repeated-section');
		const options = (text: string) => QUESTION_BODY.replace(/## Options\n[\s\S]*?(?=## Recommendation)/, `## Options\n\n${text}\n\n`);
		const pointer = options('- **Roll out behind a flag (recommended):** do what Wait a week says, small cost.\n- **Wait a week:** nothing goes out, small cost.');
		assert.equal(ruleOf(autopilotDecision(input({ body: pointer }))).rule, 'option-pointer');
	});

	test('a stop word is also returned as the matched text', () => {
		const result = ruleOf(autopilotDecision(input({ body: inContext('We would also delete the old table.') })));
		assert.equal(result.matched, 'delete');
	});

	test('a take has no rule', () => {
		assert.equal(autopilotDecision(input()).take, true);
	});
});

describe('the other decisions name their rules too', () => {
	test('a review record: a stop kind and an unknown kind', () => {
		assert.deepEqual(ruleOf(autopilotRecordDecision({ project: 'terra', title: 'Done', body: 'ok', kind: 'security' })).rule, 'stop-kind');
		assert.equal(ruleOf(autopilotRecordDecision({ project: 'terra', title: 'Done', body: 'ok', kind: 'banana' })).rule, 'kind-unknown');
		assert.equal(ruleOf(autopilotRecordDecision({ project: '', title: 'Done', body: 'ok', kind: 'review' })).rule, 'no-project');
	});

	test('a ticket: the danger word, a reopened approval and no project', () => {
		const ticket = { project: 'apd', plan: 'apd', ticket: 'tk1', title: 'Change a line', body: 'Edit the hook line.', takes: [] };
		assert.equal(autopilotTicketDecision(ticket).take, true);
		assert.deepEqual(ruleOf(autopilotTicketDecision({ ...ticket, body: 'Then force the restart.' })).rule, 'ticket-danger-word');
		assert.equal(ruleOf(autopilotTicketDecision({ ...ticket, takes: [take({ item: 'tk1', reopened: true })] })).rule, 'reopened');
		assert.equal(ruleOf(autopilotTicketDecision({ ...ticket, project: '' })).rule, 'no-project');
	});

	test('a verify unlock: a loop and a reopened unlock', () => {
		const verify = { project: 'apd', plan: 'apd', card: 'v1', stopReason: 'nothing changed in a row', failing: ['g1'], previousFailing: [], takes: [] };
		assert.equal(ruleOf(autopilotVerifyDecision(verify)).rule, 'loop-same-question');
		assert.equal(ruleOf(autopilotVerifyDecision({ ...verify, stopReason: 'unsure', previousFailing: ['g1'] })).rule, 'loop-failing-check');
		assert.equal(ruleOf(autopilotVerifyDecision({ ...verify, stopReason: 'unsure', takes: [take({ kind: 'verify', plan: 'apd', task: 'v1', reopened: true })] })).rule, 'reopened');
	});

	test('a merge: outward work is necessary, a missing task or record check or git doubt needs a check', () => {
		const merge = { plan: 'alpha', project: 'terra', task: 't1', taskKind: 'plain' as const, title: 'Merged', body: '## Checks\n- typecheck: pass', commit: 'a'.repeat(40), git: null, takes: [] };
		assert.equal(ruleOf(autopilotMergeDecision({ ...merge, taskKind: 'outward' })).rule, 'merge-outward');
		assert.equal(ruleOf(autopilotMergeDecision({ ...merge, task: '', taskKind: 'none' })).rule, 'merge-record');
		assert.deepEqual([ruleOf(autopilotMergeDecision({ ...merge, taskKind: 'verify' })).rule, ruleOf(autopilotMergeDecision({ ...merge, taskKind: 'unknown' })).rule], ['task-verify', 'task-unreadable']);
		assert.equal(ruleOf(autopilotMergeDecision(merge)).rule, 'merge-record');
		const checks = '## Checks\n\n- typecheck: pass\n- tests: pass\n- build: pass\n- eval: pass\n- stop kinds: none\n- beyond: none\n';
		assert.equal(ruleOf(autopilotMergeDecision({ ...merge, body: checks })).rule, 'merge-git');
		assert.equal(ruleOf(autopilotMergeDecision({ ...merge, body: checks.replace('stop kinds: none', 'stop kinds: outward') })).rule, 'merge-outward');
		assert.equal(ruleOf(autopilotMergeDecision({ ...merge, body: checks, git: { parents: 2, onMain: true, unsigned: [], cleanMerge: true }, takes: [take({ kind: 'merge', task: 't1', reopened: true })] })).rule, 'reopened');
	});
});

describe('the table', () => {
	test('every rule has a verdict that is necessary or needs-check (never harness-fail) and the soft stop word is the needs-check one a user named', () => {
		for (const [id, rule] of Object.entries(WAIT_RULES)) assert.ok(['necessary', 'needs-check'].includes(rule.verdict), id);
		assert.equal(WAIT_RULES['stop-word-soft'].verdict, 'needs-check');
		assert.equal(WAIT_RULES['stop-word-hard'].verdict, 'necessary');
		assert.equal(WAIT_RULES['stop-kind'].verdict, 'necessary');
		assert.equal(WAIT_RULES['loop-failing-check'].verdict, 'necessary');
		assert.equal(WAIT_RULES['autopilot-switch'].verdict, 'necessary');
	});
});

describe('the ticket imp-34 (a stand-in copy of the card, fixtures/imp-34-ticket.md)', () => {
	test('the ticket decision reads it and names a rule', () => {
		const raw = readFileSync(path.join(import.meta.dir, 'fixtures', 'imp-34-ticket.md'), 'utf8');
		const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(raw);
		assert.ok(match);
		const title = /^title: (.*)$/m.exec(match[1] ?? '')?.[1] ?? '';
		const decision = autopilotTicketDecision({ project: 'apd', plan: 'apd', ticket: 'imp-34', title, body: match[2] ?? '', takes: [] });
		assert.equal(decision.take, false);
		const result = ruleOf(decision);
		assert.equal(result.rule, 'ticket-danger-word');
		assert.equal(result.verdict, 'necessary');
	});
});
