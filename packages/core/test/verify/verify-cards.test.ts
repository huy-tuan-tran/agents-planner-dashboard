// The verify task rules plan.ts, the hooks and the server share: the gate list, the gate lock, the loop limit, the results check and what a
// recorded round does to the card and its checked tasks.
import assert from 'node:assert/strict';
import { test } from 'bun:test';
import { questionCardProblems } from '@agent-planner/core/domain/question-card.ts';
import { answerRefusal, cardBrief, cardGates, checkResults, gatesHash, lockedGateTasks, newVerifyCard, recordRound, stopAfterRound, stopBeforeStart, stopQuestionBody, verifiedByLabel } from '@agent-planner/core/domain/verify-cards.ts';
import type { ManifestTask, VerifyCard } from '@agent-planner/core/types/plans.ts';

type Card = ManifestTask & { verify: VerifyCard };

function fixture(): { tasks: ManifestTask[]; card: Card } {
	const card: Card = { id: 'v-1', status: 'pending', title: 'Verify the API', kind: 'verify', depends_on: ['1-1', '1-2'], acceptance_gates: ['the README names the new route'], verify: newVerifyCard(['1-1', '1-2']) };
	const tasks: ManifestTask[] = [
		{ id: '1-1', status: 'done', title: 'Cart API', acceptance_gates: ['`bun test cart` passes'], updatedAt: '2026-11-25T01:00:00.000Z' },
		{ id: '1-2', status: 'done', title: 'Payment form', acceptance_gates: ['`bun run typecheck`', 'the form shows the total'], updatedAt: '2026-11-25T02:00:00.000Z' },
		card,
	];
	return { tasks, card };
}

const pass = (gate: string) => ({ gate, verdict: 'pass' as const, evidence: ['ok'] });

test('cardGates numbers the checked tasks\' gates, then the card\'s own, and finds the backticked command', () => {
	const { tasks, card } = fixture();
	assert.deepEqual(cardGates({ tasks }, card), [
		{ id: 'g1', task: '1-1', text: '`bun test cart` passes', command: 'bun test cart' },
		{ id: 'g2', task: '1-2', text: '`bun run typecheck`', command: 'bun run typecheck' },
		{ id: 'g3', task: '1-2', text: 'the form shows the total', command: null },
		{ id: 'g4', task: 'v-1', text: 'the README names the new route', command: null },
	]);
});

test('gatesHash changes when a gate is reworded or moves to another task', () => {
	const { tasks, card } = fixture();
	const before = gatesHash(cardGates({ tasks }, card));
	const reworded = tasks.map((task) => (task.id === '1-1' ? { ...task, acceptance_gates: ['`bun test` passes'] } : task));
	assert.notEqual(gatesHash(cardGates({ tasks: reworded }, card)), before);
	assert.equal(gatesHash(cardGates({ tasks }, card)), before);
});

test('lockedGateTasks locks a card and its checks only once it recorded a round and is still open', () => {
	const { tasks, card } = fixture();
	assert.equal(lockedGateTasks({ tasks }).size, 0);
	card.verify.round = 1;
	assert.deepEqual([...lockedGateTasks({ tasks })].sort(), [['1-1', 'v-1'], ['1-2', 'v-1'], ['v-1', 'v-1']]);
	card.verify.state = 'passed';
	assert.equal(lockedGateTasks({ tasks }).size, 0);
});

test('checkResults wants exactly one result with evidence per gate', () => {
	const { tasks, card } = fixture();
	const gates = cardGates({ tasks }, card);
	assert.equal(checkResults({ results: gates.map((gate) => pass(gate.id)) }, gates).ok, true);
	assert.equal(checkResults(gates.map((gate) => pass(gate.id)), gates).ok, true, 'the list alone');
	const missing = checkResults({ results: [pass('g1')] }, gates);
	assert.equal(missing.ok, false);
	assert.match(missing.ok ? '' : missing.error, /no result for g2, g3, g4/);
	const bad = checkResults({ results: [...gates.map((gate) => pass(gate.id)), pass('g9'), { gate: 'g1', verdict: 'maybe', evidence: ['x'] }] }, gates);
	assert.match(bad.ok ? '' : bad.error, /unknown gate "g9"/);
	assert.match(bad.ok ? '' : bad.error, /gate g1 has two results|verdict must be/);
	const empty = checkResults({ results: gates.map((gate) => ({ gate: gate.id, verdict: 'pass', evidence: ['  '] })) }, gates);
	assert.match(empty.ok ? '' : empty.error, /evidence is empty/);
	assert.equal(checkResults('nonsense', gates).ok, false);
});

test('checkResults cuts long evidence to 20 lines of 300 characters', () => {
	const { tasks, card } = fixture();
	const gates = cardGates({ tasks }, card);
	const long = { gate: 'g1', verdict: 'pass', evidence: Array.from({ length: 30 }, () => 'x'.repeat(500)) };
	const checked = checkResults({ results: [long, ...gates.slice(1).map((gate) => pass(gate.id))] }, gates);
	assert.equal(checked.ok, true);
	const first = checked.ok ? checked.results[0] : undefined;
	assert.equal(first?.evidence.length, 20);
	assert.equal(first?.evidence[0]?.length, 300);
});

test('a passing round closes the card', () => {
	const { tasks, card } = fixture();
	const gates = cardGates({ tasks }, card);
	const outcome = recordRound(card, gates, gates.map((gate) => pass(gate.id)), { at: 'now', code: 'c1', treeChanged: false });
	assert.equal(outcome.cardStatus, 'done');
	assert.equal(card.verify.state, 'passed');
	assert.equal(card.verify.round, 1);
	assert.equal(outcome.rerun.size, 0);
	assert.equal(outcome.stop, null);
	assert.match(outcome.cardEvidence, /^verify round 1 of 3: 4 pass, 0 fail, 0 unsure/);
	assert.deepEqual(card.verify.last_results?.map((entry) => `${entry.gate} ${entry.verdict}`), ['g1 pass', 'g2 pass', 'g3 pass', 'g4 pass']);
	assert.ok(card.verify.last_results?.every((entry) => entry.text.length > 0), 'each pill carries its gate text');
	assert.equal(verifiedByLabel('v-1', 1), 'v-1 round 1');
});

test('a failing round sends each failing task back once, naming every failing gate, and keeps the card open', () => {
	const { tasks, card } = fixture();
	const gates = cardGates({ tasks }, card);
	const results = [pass('g1'), { gate: 'g2', verdict: 'fail' as const, evidence: ['3 errors'] }, { gate: 'g3', verdict: 'fail' as const, evidence: ['no total shown'] }, { gate: 'g4', verdict: 'fail' as const, evidence: ['route missing'] }];
	const outcome = recordRound(card, gates, results, { at: 'now', code: 'c1', treeChanged: false });
	assert.equal(outcome.cardStatus, 'pending');
	assert.equal(card.verify.state, 'open');
	assert.deepEqual([...outcome.rerun.keys()], ['1-2'], 'the card\'s own failing gate sends no task back');
	assert.match(outcome.rerun.get('1-2') ?? '', /^failed verification \(card v-1, round 1 of 3\): g2 .*3 errors; g3 .*no total shown/);
	assert.deepEqual(card.verify.rounds[0]?.failing, ['g2', 'g3', 'g4']);
});

test('a round whose code changed while it ran counts as unsure', () => {
	const { tasks, card } = fixture();
	const gates = cardGates({ tasks }, card);
	const outcome = recordRound(card, gates, gates.map((gate) => pass(gate.id)), { at: 'now', code: 'c2', treeChanged: true });
	assert.equal(outcome.round.verdict, 'unsure');
	assert.equal(outcome.cardStatus, 'pending');
	assert.match(outcome.round.note ?? '', /changed while the round ran/);
});

test('the card stops and asks the user at the round limit', () => {
	const { tasks, card } = fixture();
	card.verify.max_rounds = 2;
	const gates = cardGates({ tasks }, card);
	const failAll = gates.map((gate) => ({ gate: gate.id, verdict: 'fail' as const, evidence: ['no'] }));
	assert.equal(recordRound(card, gates, failAll, { at: 't1', code: 'a', treeChanged: false }).stop, null);
	const second = recordRound(card, gates, failAll, { at: 't2', code: 'b', treeChanged: false });
	assert.equal(second.cardStatus, 'waiting-user');
	assert.equal(card.verify.state, 'waiting-user');
	assert.match(second.stop ?? '', /round 2 of 2 failed/);
});

test('two unsure rounds in a row stop the card, an unsure round after a reset does not pair with the old one', () => {
	const { tasks, card } = fixture();
	const gates = cardGates({ tasks }, card);
	const unsure = gates.map((gate) => ({ gate: gate.id, verdict: 'unsure' as const, evidence: ['not allowed to run it'] }));
	assert.equal(recordRound(card, gates, unsure, { at: 't1', code: 'a', treeChanged: false }).stop, null);
	assert.match(recordRound(card, gates, unsure, { at: 't2', code: 'b', treeChanged: false }).stop ?? '', /two rounds in a row could not check every gate/);
	card.verify.round = 0;
	card.verify.state = 'open';
	assert.equal(recordRound(card, gates, unsure, { at: 't3', code: 'c', treeChanged: false }).stop, null);
});

test('stopBeforeStart stops on unchanged code and gates after a failed round, unless the user allowed it', () => {
	const { tasks, card } = fixture();
	const gates = cardGates({ tasks }, card);
	const failAll = gates.map((gate) => ({ gate: gate.id, verdict: 'fail' as const, evidence: ['no'] }));
	recordRound(card, gates, failAll, { at: 't1', code: 'same', treeChanged: false });
	const current = { gates: gatesHash(gates), code: 'same' };
	assert.match(stopBeforeStart(card.verify, current) ?? '', /nothing changed since round 1/);
	assert.equal(stopBeforeStart(card.verify, { ...current, code: 'fixed' }), null);
	assert.equal(stopBeforeStart(card.verify, { ...current, gates: 'other' }), null);
	assert.equal(stopBeforeStart(card.verify, { ...current, code: null }), null, 'outside git only the round limit applies');
	card.verify.allow_unchanged = true;
	assert.equal(stopBeforeStart(card.verify, current), null);
	card.verify.round = card.verify.max_rounds;
	assert.match(stopBeforeStart(card.verify, { ...current, code: 'fixed' }) ?? '', /used all 3 rounds/);
});

test('stopAfterRound is null for a card with no rounds or a passing last round', () => {
	const card = newVerifyCard(['a']);
	assert.equal(stopAfterRound(card), null);
	card.round = 3;
	card.rounds.push({ round: 3, at: 't', verdict: 'pass', failing: [], unsure: [], gates: 'g', code: null });
	assert.equal(stopAfterRound(card), null);
});

test('the brief lists every gate with how to check it, and the question gives the four answers as commands', () => {
	const { tasks, card } = fixture();
	const gates = cardGates({ tasks }, card);
	const brief = cardBrief({ planId: 'p', card, gates, tasks, resultsCommand: 'plan.ts verify v-1 --results <file.json>' });
	assert.match(brief, /round 1 of 3/);
	assert.match(brief, /g1 \[task 1-1\] `bun test cart` passes\n {2}Run `bun test cart`/);
	assert.match(brief, /g3 \[task 1-2\] the form shows the total\n {2}Judge it by reading/);
	assert.match(brief, /You do not fix anything/);
	assert.match(brief, /"gate": "g4"/);
	card.verify.round = 3;
	card.verify.rounds.push({ round: 3, at: 't', verdict: 'fail', failing: ['g2'], unsure: [], gates: 'g', code: null });
	const body = stopQuestionBody({ card, reason: 'round 3 of 3 failed', gates, command: (answer) => `verify v-1 ${answer} --item Q` });
	assert.match(body, /^## Question\nVerify task v-1 \(Verify the API\) stopped: round 3 of 3 failed\./);
	for (const answer of ['--rounds +1', "--accept '<why>'", '--reset', "--stop '<why>'"]) assert.ok(body.includes(`verify v-1 ${answer} --item Q`), answer);
	assert.match(body, /\*\*One more round \(recommended\)\*\*/);
	assert.deepEqual(questionCardProblems(body), [], 'the stop question has the shape every question card has');
	assert.match(body, /## How to answer\n\n\*\*Complete\*\* picks the recommended option/);
	assert.match(body, /\| 3 \| fail \| g2 \| - \|/);
	assert.match(body, /- g2 \[task 1-2\] `bun run typecheck`/);
});

test('the main session carries out only the answer the user\'s own words name', () => {
	assert.equal(answerRefusal('', 'rounds', '+1'), null, 'no note is the default: one more round');
	assert.match(answerRefusal('', 'accept', undefined) ?? '', /no note, which picks its default/);
	assert.match(answerRefusal('', 'rounds', '+3') ?? '', /default: one more round/);
	assert.equal(answerRefusal('ok, accept it as it is', 'accept', undefined), null);
	assert.equal(answerRefusal('give it two more rounds', 'rounds', '+2'), null);
	assert.equal(answerRefusal('the gates are wrong, change them', 'reset', undefined), null);
	assert.equal(answerRefusal('Stop verifying this', 'stop', undefined), null);
	assert.match(answerRefusal('one more round please', 'accept', undefined) ?? '', /does not name "accept"/);
	assert.match(answerRefusal('do not accept, try again', 'accept', undefined) ?? '', /names more than one option \(accept, rounds\)/);
});
