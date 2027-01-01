// The subagent view's decisions in the page (apps/web/ui/chat/agent-view.ts): which tool rows open a transcript, the request, the stack of
// agents opened one from another, the back button's label, the header, and when the view polls.
import assert from 'node:assert/strict';
import { test } from 'bun:test';
import type { ChatAgentReply, ChatToolRow } from '../../ui/lib/types.ts';
import { AGENT_WAIT_ATTEMPTS, agentMissingText, agentPromptSpeaker, agentStatusText, agentTitle, agentUrl, backLabel, opensAgent, popStep, pushStep, shouldPollAgent, stepOf, type AgentStep } from '../../ui/chat/agent-view.ts';

const AT = '2026-01-01T10:00:00.000Z';
const tool = (id: string, name: string, fields: Partial<ChatToolRow> = {}): ChatToolRow => ({ kind: 'tool', id, rev: 1, at: AT, name, input: '', output: '', isError: false, done: true, orphan: false, clipped: false, editPatch: null, images: [], ...fields });
const meta = (fields: Partial<ChatAgentReply['meta']> = {}): ChatAgentReply['meta'] => ({ agentType: 'Explore', description: 'look around', model: 'm1', finished: false, ...fields });
const step = (toolId: string, label = '', agentId?: string): AgentStep => ({ tool: toolId, agentId, label });

test('only an Agent call (or the older Task name) opens a transcript', () => {
	assert.equal(opensAgent(tool('t1', 'Agent')), true);
	assert.equal(opensAgent(tool('t2', 'Task')), true);
	assert.equal(opensAgent(tool('t3', 'Bash')), false);
	assert.equal(opensAgent(tool('t4', '')), false, 'an orphan result has no name');
});

test('a step is the call id, the agent id when the result named one, and the call text for a label', () => {
	assert.deepEqual(stepOf(tool('toolu_1', 'Agent', { input: 'explore', agentId: 'a0123456789abcdef' })), { tool: 'toolu_1', agentId: 'a0123456789abcdef', label: 'explore' });
	assert.equal(stepOf(tool('toolu_2', 'Agent')).agentId, undefined);
});

test('the request names the page, the call, the agent and peer session when there are some, and encodes every value', () => {
	assert.equal(agentUrl('alpha', step('toolu_1'), 0, ''), '/api/chat-agent?plan=alpha&tool=toolu_1&since=0&epoch=');
	assert.equal(agentUrl('project:apd', step('toolu_1', '', 'a0123456789abcdef'), 7, 'e-1', '11111111-2222-3333-4444-555555555555'), '/api/chat-agent?project=apd&tool=toolu_1&agent=a0123456789abcdef&session=11111111-2222-3333-4444-555555555555&since=7&epoch=e-1');
	assert.equal(agentUrl('alpha', step('a&b=c'), 0, 'x y'), '/api/chat-agent?plan=alpha&tool=a%26b%3Dc&since=0&epoch=x%20y');
});

test('opening onward pushes, Back pops one view, an agent already open is not pushed twice', () => {
	const first = pushStep([], step('t1', 'one'));
	const second = pushStep(first, step('t2', 'two'));
	assert.deepEqual(second.map((open) => open.tool), ['t1', 't2']);
	assert.deepEqual(pushStep(second, step('t2', 'two')).map((open) => open.tool), ['t1', 't2']);
	assert.deepEqual(popStep(second).map((open) => open.tool), ['t1']);
	assert.deepEqual(popStep(popStep(second)), []);
	assert.deepEqual(popStep([]), []);
	assert.equal(second.length, 2, 'the earlier stack is not changed');
});

test('Back says where it goes: the parent agent, or the conversation it started from', () => {
	assert.equal(backLabel([step('t1', 'one')], 'the conversation'), 'Back to the conversation');
	assert.equal(backLabel([step('t1', 'one')], 'review-worker'), 'Back to review-worker');
	assert.equal(backLabel([step('t1', 'one'), step('t2', 'two')], 'the conversation'), 'Back to one');
	assert.equal(backLabel([step('t1', ''), step('t2', 'two')], 'the conversation'), 'Back to the parent agent');
});

test('the title is the agent type and its description, falling back to the call text', () => {
	assert.equal(agentTitle(meta(), step('t1', 'call text')), 'Explore: look around');
	assert.equal(agentTitle(meta({ description: '' }), step('t1', 'call text')), 'Explore: call text');
	assert.equal(agentTitle(null, step('t1', 'call text')), 'call text');
	assert.equal(agentTitle(meta({ agentType: '', description: '' }), undefined), 'Subagent');
});

test('the status says waiting, running with the model, or finished', () => {
	assert.equal(agentStatusText(null, true), 'Waiting for the transcript...');
	assert.equal(agentStatusText(null, false), '');
	assert.equal(agentStatusText(meta(), false), 'running · m1');
	assert.equal(agentStatusText(meta({ finished: true, model: '' }), false), 'finished');
});

test('a missing transcript is waited for, then given up on', () => {
	assert.equal(agentMissingText(1), 'Waiting for the transcript...');
	assert.equal(agentMissingText(AGENT_WAIT_ATTEMPTS - 1), 'Waiting for the transcript...');
	assert.match(agentMissingText(AGENT_WAIT_ATTEMPTS), /No transcript was found/);
});

test('the view polls only while open, unfinished and the page is shown', () => {
	const ask = { open: true, finished: false, hidden: false, missing: 0 };
	assert.equal(shouldPollAgent(ask), true);
	assert.equal(shouldPollAgent({ ...ask, open: false }), false);
	assert.equal(shouldPollAgent({ ...ask, finished: true }), false);
	assert.equal(shouldPollAgent({ ...ask, hidden: true }), false);
	assert.equal(shouldPollAgent({ ...ask, missing: AGENT_WAIT_ATTEMPTS - 1 }), true);
	assert.equal(shouldPollAgent({ ...ask, missing: AGENT_WAIT_ATTEMPTS }), false, 'polling stops once the wait is used up');
});

test("a subagent's prompt is labelled by the agent it ran under, never as the user's", () => {
	const step = (tool: string): AgentStep => ({ tool, agentId: undefined, label: tool });
	assert.equal(agentPromptSpeaker([step('t1')]), 'Prompt from the session');
	assert.equal(agentPromptSpeaker([step('t1'), step('t2')]), 'Prompt from its parent agent');
});
