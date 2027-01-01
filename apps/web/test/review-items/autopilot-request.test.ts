// A card autopilot handed to the user says so at the top (the user's request of 2026-12-10, specs/addons/autopilot.md, "Why a card was handed to the user"):
// the tag next to the kind tag, the line under the title, and the attention banner's text. The stored title is never changed.
import assert from 'node:assert/strict';
import { test } from 'bun:test';
import { attentionView } from '../../ui/header/header-view.ts';
import { autopilotRequestLine, isAutopilotRequest, itemTags } from '../../ui/review/item-tags.ts';

const waited = { status: 'pending', kind: 'question', title: 'Name the helper', autopilotWaited: 'the word "network" is on the stop list', autopilotWaitedRule: 'stop-word-soft', autopilotWaitedVerdict: 'needs-check' } as const;
const routine = { status: 'pending', kind: 'question', title: 'Plain card' } as const;

test('the tag sits next to the kind tag, in the attention tone, in the list row and in the header', () => {
	for (const size of ['compact', 'full'] as const) {
		const tags = itemTags(waited as never, { size });
		assert.equal(tags[0]?.role, 'kind');
		assert.deepEqual([tags[1]?.text, tags[1]?.tone, tags[1]?.data?.['data-autopilot-request']], ['Request for you · autopilot', 'unanswered', 'true']);
	}
	assert.equal(itemTags(routine as never).some((tag) => tag.text.startsWith('Request for you')), false);
});

test('the line under the title carries the reason, the rule and the verdict; a card written before the rule shows the reason alone', () => {
	assert.equal(autopilotRequestLine(waited), 'Autopilot stopped: the word "network" is on the stop list (rule: stop-word-soft, needs-check)');
	assert.equal(autopilotRequestLine({ status: 'pending', autopilotWaited: 'kind direction is on the stop list.' }), 'Autopilot stopped: kind direction is on the stop list');
	assert.equal(autopilotRequestLine(routine), null);
});

test('only a card still waiting in Pending review is a request for the user', () => {
	assert.equal(isAutopilotRequest({ ...waited, status: 'pickup' }), false);
	assert.equal(isAutopilotRequest({ ...waited, status: 'done' }), false);
	assert.equal(autopilotRequestLine({ ...waited, status: 'done' }), null);
});

test('the attention banner says so when every waiting card is such a request, counts them when only some are, and opens the first request', () => {
	const item = (id: string, extra: object) => ({ id, status: 'pending', kind: 'question', ...extra });
	const only = attentionView({ pending: [item('a', waited)] } as never);
	assert.equal(only.text, 'Request for you · autopilot: 1 question waiting for your review');
	const mixed = attentionView({ pending: [item('plain', routine), item('req', waited)] } as never);
	assert.equal(mixed.text, '2 questions waiting for your review (1 Request for you · autopilot)');
	assert.equal(mixed.firstId, 'req');
	assert.equal(attentionView({ pending: [item('plain', routine)] } as never).text, '1 question waiting for your review');
});

test('the stored title is never changed: the label is drawn from autopilotWaited', () => {
	assert.equal(waited.title, 'Name the helper');
	assert.equal(itemTags(waited as never).some((tag) => tag.text.includes('Name the helper')), false);
});
