// The handoff card's state machine (domain/handoff.ts): which step follows which, where a retry resumes, what is still not picked up, and who may run
// each command. No I/O.
import assert from 'node:assert/strict';
import { describe, test } from 'bun:test';
import { HANDOFF_LIVE_STEPS, advanceHandoff, handoffCallerRefusal, handoffNotPickedUp, resumeStepOf } from '@agent-planner/core/domain/handoff.ts';
import type { Handoff, HandoffEvent, HandoffState } from '@agent-planner/core/types/handoff.ts';

const OLD = '11111111-aaaa-bbbb-cccc-000000000001';
const NEW = '22222222-aaaa-bbbb-cccc-000000000002';

const run = (events: HandoffEvent[], from: HandoffState = { step: 'requested' }): HandoffState =>
	events.reduce((state, event) => {
		const next = advanceHandoff(state, event);
		assert.ok(next.ok, `${event.type} from ${state.step}: ${next.ok ? '' : next.error}`);
		return next.state;
	}, from);

const handoff = (state: HandoffState, extra: Partial<Handoff> = {}): Handoff => ({ kind: 'main', oldSession: OLD, newSession: '', state, stepAt: '', note: '', textSource: '', tasks: [], ...extra });

describe('the steps', () => {
	test('the whole way, one step at a time', () => {
		assert.deepEqual(run([{ type: 'ask' }, { type: 'write' }, { type: 'clear' }, { type: 'cleared' }, { type: 'take' }, { type: 'finish' }]), { step: 'done' });
	});

	test('the old session may write before the dashboard recorded that it asked', () => {
		assert.deepEqual(run([{ type: 'write' }]), { step: 'written' });
	});

	test('an event that already happened changes nothing, so no step runs twice', () => {
		const repeats: [HandoffState, HandoffEvent][] = [
			[{ step: 'writing' }, { type: 'ask' }],
			[{ step: 'written' }, { type: 'write' }],
			[{ step: 'clearing' }, { type: 'clear' }],
			[{ step: 'starting' }, { type: 'cleared' }],
			[{ step: 'taken' }, { type: 'take' }],
			[{ step: 'done' }, { type: 'finish' }],
			[{ step: 'failed', failedStep: 'writing', why: 'x' }, { type: 'fail', step: 'writing', why: 'y' }],
		];
		for (const [state, event] of repeats) {
			const next = advanceHandoff(state, event);
			assert.ok(next.ok, `${event.type} at ${state.step}`);
			assert.deepEqual([next.changed, next.state], [false, state]);
		}
	});

	test('a step out of order is refused', () => {
		const refused: [HandoffState, HandoffEvent][] = [
			[{ step: 'requested' }, { type: 'clear' }],
			[{ step: 'writing' }, { type: 'clear' }],
			[{ step: 'written' }, { type: 'cleared' }],
			[{ step: 'written' }, { type: 'take' }],
			[{ step: 'clearing' }, { type: 'write' }],
			[{ step: 'starting' }, { type: 'finish' }],
			[{ step: 'done' }, { type: 'take' }],
			[{ step: 'done' }, { type: 'fail', step: 'taken', why: 'x' }],
			[{ step: 'taken' }, { type: 'retry' }],
			[{ step: 'failed', failedStep: 'writing', why: 'x' }, { type: 'write' }],
			[{ step: 'failed', failedStep: 'clearing', why: 'x' }, { type: 'take' }],
		];
		for (const [state, event] of refused) assert.equal(advanceHandoff(state, event).ok, false, `${event.type} at ${state.step}`);
	});

	test('a failure names its step: the current one, or another one before the old conversation is ended', () => {
		for (const step of HANDOFF_LIVE_STEPS) assert.deepEqual(run([{ type: 'fail', step, why: ' it\n broke ' }], { step }), { step: 'failed', failedStep: step, why: 'it broke' });
		assert.deepEqual(run([{ type: 'fail', step: 'writing', why: 'x' }]), { step: 'failed', failedStep: 'writing', why: 'x' });
		assert.equal(advanceHandoff({ step: 'clearing' }, { type: 'fail', step: 'writing', why: 'x' }).ok, false);
		assert.equal(advanceHandoff({ step: 'writing' }, { type: 'fail', step: 'starting', why: 'x' }).ok, false);
		assert.equal(advanceHandoff({ step: 'writing' }, { type: 'fail', step: 'writing', why: '  ' }).ok, false);
	});

	test('a retry resumes where it is safe to do the thing again', () => {
		assert.deepEqual(HANDOFF_LIVE_STEPS.map(resumeStepOf), ['requested', 'requested', 'written', 'written', 'starting', 'taken']);
		assert.deepEqual(run([{ type: 'retry' }], { step: 'failed', failedStep: 'clearing', why: 'x' }), { step: 'written' });
	});

	test('a text that may be out of date sends the handoff back to ask the old session; a retry past the text does too while that session is there', () => {
		for (const step of ['written', 'clearing'] as const) {
			assert.deepEqual(run([{ type: 'reask' }], { step }), { step: 'requested' });
			assert.deepEqual(run([{ type: 'retry', ask: true }], { step: 'failed', failedStep: step, why: 'x' }), { step: 'requested' });
		}
		assert.equal(advanceHandoff({ step: 'starting' }, { type: 'reask' }).ok, false, 'an ended conversation is not asked');
		assert.deepEqual(run([{ type: 'retry', ask: true }], { step: 'failed', failedStep: 'starting', why: 'x' }), { step: 'starting' });
	});

	test('an exact failure loses to whatever moved the card meanwhile', () => {
		assert.equal(advanceHandoff({ step: 'written' }, { type: 'fail', step: 'writing', why: 'x', exact: true }).ok, false);
		assert.equal(advanceHandoff({ step: 'taken' }, { type: 'fail', step: 'starting', why: 'x', exact: true }).ok, false);
		assert.ok(advanceHandoff({ step: 'writing' }, { type: 'fail', step: 'writing', why: 'x', exact: true }).ok);
	});

	test('a new session that confirms after its time ran out still took over', () => {
		assert.deepEqual(run([{ type: 'take' }], { step: 'failed', failedStep: 'starting', why: 'no answer in 3 minutes' }), { step: 'taken' });
	});
});

describe('what is not picked up', () => {
	const statuses: Record<string, string> = { 'project:apd/a': 'pending', 'project:apd/b': 'running', 'alpha/c': 'waiting-user', 'alpha/d': 'done' };
	const tasks = [...Object.keys(statuses), 'alpha/gone'];
	const statusOf = (ref: string) => statuses[ref];

	test('a handed-over task still pending is named with its fix; running, waiting, done and removed ones are picked up', () => {
		const left = handoffNotPickedUp(handoff({ step: 'taken' }, { tasks }), statusOf);
		assert.equal(left.length, 1);
		assert.match(left[0] ?? '', /^task project:apd\/a is still pending: restart it/);
	});

	test('until the new session confirms, that itself is left', () => {
		assert.match(handoffNotPickedUp(handoff({ step: 'starting' }), statusOf)[0] ?? '', /has not confirmed \(handoff\.ts take\): the handoff is starting/);
		assert.deepEqual(handoffNotPickedUp(handoff({ step: 'taken' }), statusOf), []);
		assert.deepEqual(handoffNotPickedUp(handoff({ step: 'done' }, { tasks }), statusOf), []);
	});
});

describe('who may run a command', () => {
	const main = { session: OLD, mainSession: NEW, project: 'apd' };
	test('write and fail belong to the session being replaced', () => {
		for (const command of ['write', 'fail'] as const) {
			assert.equal(handoffCallerRefusal(command, handoff({ step: 'writing' }), main), null);
			assert.match(handoffCallerRefusal(command, handoff({ step: 'writing' }), { ...main, session: NEW }) ?? '', /only the session being handed over \(11111111\) may/);
		}
	});

	test('take and done belong to the registered main session once it is another one', () => {
		for (const command of ['take', 'done'] as const) {
			assert.equal(handoffCallerRefusal(command, handoff({ step: 'starting' }), { ...main, session: NEW }), null);
			// The replaced session is refused even while the registry still names it.
			assert.match(handoffCallerRefusal(command, handoff({ step: 'starting' }), { session: OLD, mainSession: OLD, project: 'apd' }) ?? '', /you are the session being replaced/);
			assert.match(handoffCallerRefusal(command, handoff({ step: 'starting' }), { ...main, session: '33333333-x' }) ?? '', /registered: 22222222.*--register-main --project apd/);
			assert.match(handoffCallerRefusal(command, handoff({ step: 'starting' }, { kind: 'brainstorm' }), { ...main, session: NEW }) ?? '', /Brainstorm session, which runs no commands/);
		}
	});
});
