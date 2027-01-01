// The `handoff*` front matter lines of a card of kind `handoff` (types/handoff.ts): how they are written and read back.

import type { Handoff, HandoffLiveStep, HandoffState } from '../types/handoff.ts';

const LIVE_STEPS: readonly HandoffLiveStep[] = ['requested', 'writing', 'written', 'clearing', 'starting', 'taken'];
const liveStepOf = (value: string | undefined): HandoffLiveStep | undefined => LIVE_STEPS.find((step) => step === value);

export const HANDOFF_NOTE_MAX = 1000;

const oneLine = (value: string, max: number) => value.replace(/\s+/g, ' ').trim().slice(0, max);
const token = (value: string) => value.replace(/[^A-Za-z0-9._:/-]/g, '').slice(0, 120);

export function handoffLines(handoff: Handoff): string {
	const { state } = handoff;
	const lines: [string, string][] = [
		['handoffKind', handoff.kind],
		['handoffStep', state.step],
		['handoffStepAt', token(handoff.stepAt)],
		['handoffFailedStep', state.step === 'failed' ? state.failedStep : ''],
		['handoffWhy', state.step === 'failed' ? oneLine(state.why, 200) : ''],
		['handoffFrom', token(handoff.oldSession)],
		['handoffTo', token(handoff.newSession)],
		['handoffText', handoff.textSource],
		['handoffNote', oneLine(handoff.note, HANDOFF_NOTE_MAX)],
		['handoffTasks', handoff.tasks.map(token).filter(Boolean).join(',')],
	];
	return lines.filter(([, value]) => value).map(([key, value]) => `${key}: ${value}\n`).join('');
}

function stateOf(fields: Record<string, string | undefined>): HandoffState | null {
	if (fields.handoffStep === 'done') return { step: 'done' };
	if (fields.handoffStep === 'failed') {
		const failedStep = liveStepOf(fields.handoffFailedStep);
		return failedStep ? { step: 'failed', failedStep, why: fields.handoffWhy ?? '' } : null;
	}
	const step = liveStepOf(fields.handoffStep);
	return step ? { step } : null;
}

/** null when the lines do not hold a readable handoff (a hand edit): the card still lists, and no command moves it. */
export function parseHandoff(fields: Record<string, string | undefined>): Handoff | null {
	const state = stateOf(fields);
	const kind = fields.handoffKind;
	if (!state || (kind !== 'main' && kind !== 'brainstorm') || !fields.handoffFrom) return null;
	const textSource = fields.handoffText === 'session' || fields.handoffText === 'facts' ? fields.handoffText : '';
	return { kind, state, oldSession: fields.handoffFrom, newSession: fields.handoffTo ?? '', stepAt: fields.handoffStepAt ?? '', note: fields.handoffNote ?? '', textSource, tasks: (fields.handoffTasks ?? '').split(',').filter(Boolean) };
}
