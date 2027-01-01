// Structural edits on verify tasks: creating one, the refusals that keep its status and its locked gates out of the main session's reach, and
// the checks that follow a renamed, rewired or split task. Peers never take a card.
import assert from 'node:assert/strict';
import { test } from 'bun:test';
import type { ManifestTask, PlanManifest } from '@agent-planner/core/types/plans.ts';
import { PlanEditError, applyOps, validatePlan } from '../../src/plan-edit.ts';
import { taskRefusals } from '../../src/addons/peers/open.ts';

const NOW = '2026-11-25T08:00:00.000Z';

function basePlan(): PlanManifest {
	return {
		tasks: [
			{ id: '1-1', status: 'done', phase: 'P1', title: 'Cart API', acceptance_gates: ['`bun test cart`'] },
			{ id: '1-2', status: 'done', phase: 'P1', title: 'Payment form' },
		],
	};
}

const withCard = (): PlanManifest => applyOps(basePlan(), [{ op: 'add', id: 'v-1', phase: 'P1', title: 'Verify P1', verify: '1-1,1-2', rounds: '4' }], NOW).plan;
const card = (plan: PlanManifest): ManifestTask => plan.tasks.find((task) => task.id === 'v-1') ?? assert.fail('no card');
const refusal = (fn: () => unknown): string => {
	try {
		fn();
	} catch (err) {
		if (err instanceof PlanEditError) return err.message;
		throw err;
	}
	return assert.fail('the edit was not refused');
};

/** The plan after the card recorded a round, so its gates are locked. */
function ranOnce(): PlanManifest {
	const plan = withCard();
	const verify = card(plan).verify ?? assert.fail('no verify state');
	verify.round = 1;
	verify.rounds.push({ round: 1, at: NOW, verdict: 'fail', failing: ['g1'], unsure: [], gates: 'h', code: 'c' });
	return plan;
}

test('task add --verify makes a card that depends on what it checks', () => {
	const added = card(withCard());
	assert.equal(added.kind, 'verify');
	assert.deepEqual(added.depends_on, ['1-1', '1-2']);
	assert.deepEqual(added.verify, { checks: ['1-1', '1-2'], max_rounds: 4, round: 0, state: 'open', rounds: [] });
	assert.equal(added.status, 'pending');
});

test('an apply file may give the round limit as a number; a bad limit or a limit without --verify is refused', () => {
	assert.equal(card(applyOps(basePlan(), [{ op: 'add', id: 'v-1', phase: 'P1', title: 'V', verify: ['1-1'], rounds: 2 }], NOW).plan).verify?.max_rounds, 2);
	assert.match(refusal(() => applyOps(basePlan(), [{ op: 'add', id: 'v-1', phase: 'P1', title: 'V', verify: '1-1', rounds: '0' }], NOW)), /rounds must be a whole number from 1 to 20/);
	assert.match(refusal(() => applyOps(basePlan(), [{ op: 'add', id: 'x', phase: 'P1', title: 'X', rounds: '3' }], NOW)), /--rounds is for a verify task/);
	assert.match(refusal(() => applyOps(basePlan(), [{ op: 'add', id: 'v-1', phase: 'P1', title: 'V', verify: '1-1', status: 'done' }], NOW)), /a new verify task starts pending/);
});

test('validatePlan refuses a card that checks an unknown task, itself, another card or a task of another plan', () => {
	assert.match(refusal(() => applyOps(basePlan(), [{ op: 'add', id: 'v-1', phase: 'P1', title: 'V', verify: '9-9' }], NOW)), /unknown depends_on id "9-9"/);
	assert.match(refusal(() => applyOps(withCard(), [{ op: 'add', id: 'v-2', phase: 'P1', title: 'V2', verify: 'v-1' }], NOW)), /cannot check another verify task/);
	const plan = withCard();
	const verify = card(plan).verify ?? assert.fail('no verify state');
	verify.checks = ['v-1'];
	assert.ok(validatePlan(plan).some((error) => /cannot check itself/.test(error)));
	verify.checks = ['other:1-1'];
	assert.ok(validatePlan(plan).some((error) => /tasks of its own plan only/.test(error)));
	verify.checks = [];
	assert.ok(validatePlan(plan).some((error) => /it checks no task/.test(error)));
	const stray = basePlan();
	stray.tasks[0] = { ...stray.tasks[0], id: '1-1', status: 'done', verify: verify };
	assert.ok(validatePlan(stray).some((error) => /only a verify task/.test(error)));
});

test('a card\'s status changes only through plan.ts start and plan.ts verify', () => {
	for (const status of ['done', 'running', 'pending']) {
		assert.match(refusal(() => applyOps(withCard(), [{ op: 'edit', id: 'v-1', status }], NOW)), /v-1 is a verify task: its status changes only through plan.ts start v-1/);
	}
	assert.equal(card(applyOps(withCard(), [{ op: 'edit', id: 'v-1', note: 'context' }], NOW).plan).evidence, 'context', 'other fields stay editable');
});

test('before its first round a card\'s checks, limit and gates can change; after it only the user unlocks them', () => {
	const edited = card(applyOps(withCard(), [{ op: 'edit', id: 'v-1', verify: '1-1', rounds: '5', gates: ['`bun run typecheck`'] }], NOW).plan);
	assert.deepEqual(edited.verify?.checks, ['1-1']);
	assert.equal(edited.verify?.max_rounds, 5);
	for (const [id, field] of [['v-1', 'gates'], ['1-1', 'gates'], ['1-2', 'acceptance_gates'], ['v-1', 'verify'], ['v-1', 'rounds']] as const) {
		const value = field === 'rounds' ? '9' : '`true`';
		assert.match(refusal(() => applyOps(ranOnce(), [{ op: 'edit', id, [field]: value }], NOW)), /gates are locked; only the user unlocks them/, `${id} ${field}`);
	}
	assert.match(refusal(() => applyOps(basePlan(), [{ op: 'edit', id: '1-1', verify: '1-2' }], NOW)), /1-1 is not a verify task/);
});

test('removing or splitting a task a running card checks is refused; a card cannot be split', () => {
	assert.match(refusal(() => applyOps(ranOnce(), [{ op: 'remove', id: '1-1', rewireTo: '1-2' }], NOW)), /cannot remove 1-1: verify task v-1 already ran/);
	assert.match(refusal(() => applyOps(ranOnce(), [{ op: 'removeMany', ids: ['1-1'], rewireTo: '1-2' }], NOW)), /cannot remove 1-1/);
	assert.match(refusal(() => applyOps(ranOnce(), [{ op: 'split', id: '1-2', into: [{ title: 'a' }, { id: '1-3', title: 'b' }] }], NOW)), /cannot split 1-2/);
	assert.match(refusal(() => applyOps(withCard(), [{ op: 'split', id: 'v-1', into: [{ title: 'a' }, { id: 'v-2', title: 'b' }] }], NOW)), /it is a verify task/);
});

test('a card\'s checks follow a rename, a rewire and a split of a task it checks', () => {
	const renamed = card(applyOps(withCard(), [{ op: 'rename', from: '1-1', to: '1-1a' }], NOW).plan);
	assert.deepEqual(renamed.verify?.checks, ['1-1a', '1-2']);
	assert.deepEqual(renamed.depends_on, ['1-1a', '1-2']);
	const rewired = card(applyOps(withCard(), [{ op: 'remove', id: '1-1', rewireTo: '1-2' }], NOW).plan);
	assert.deepEqual(rewired.verify?.checks, ['1-2']);
	const split = card(applyOps(withCard(), [{ op: 'split', id: '1-2', into: [{ title: 'form' }, { id: '1-3', title: 'total' }] }], NOW).plan);
	assert.deepEqual(split.verify?.checks, ['1-1', '1-2', '1-3']);
	assert.deepEqual(split.depends_on, ['1-1', '1-2', '1-3']);
});

test('peers.ts open never takes a verify task', () => {
	const refusals = taskRefusals(withCard(), ['v-1'], { peers: new Map(), liveSession: () => false });
	assert.equal(refusals.length, 1);
	assert.match(refusals[0] ?? '', /v-1 is a verify task: a fresh subagent of the main session checks it/);
});
