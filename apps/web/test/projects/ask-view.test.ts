// The Brainstorm session in the Brainstorm panel: its header control's words (apps/web/ui/addons/chat-engine/ask-view.ts) and what the page sends it and
// says about the asks it answers (apps/web/ui/review/ask-answer-view.ts).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, test } from 'bun:test';
import { askRunning, askStatusLine } from '../../ui/addons/chat-engine/ask-view.ts';
import { askAddedStatus, answeringLabel, answeringOf, askReadMs, relayBody, relayWanted, type AskAnswering } from '../../ui/review/ask-answer-view.ts';
import { parseMarkdown } from '../../ui/lib/markdown.ts';
import type { ChatHostStatus } from '../../ui/lib/types.ts';

const status = (state: ChatHostStatus['state'], reason?: string): ChatHostStatus => ({ state, ...(reason && { reason }) }) as ChatHostStatus;
const startable = { available: true, reason: null };
const ui = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'ui');

describe('the header control', () => {
	test('says what the session does, or why it cannot start', () => {
		assert.equal(askStatusLine(null), 'Brainstorm session: loading...');
		assert.equal(askStatusLine({ status: status('working'), startable }), 'Brainstorm session: answering...');
		assert.equal(askStatusLine({ status: status('idle'), startable }), 'Brainstorm session: ready');
		assert.equal(askStatusLine({ status: null, startable }), 'Brainstorm session: not running (an ask starts it)');
		assert.equal(askStatusLine({ status: null, startable: { available: false, reason: 'the chat engine is off' } }), 'Brainstorm session cannot start: the chat engine is off');
		assert.equal(askStatusLine({ status: status('crashed', 'claude exited with code 3'), startable }), 'Brainstorm session stopped: claude exited with code 3');
		assert.equal(askRunning(status('stopped')), false);
		assert.equal(askRunning(status('idle')), true);
	});
});

describe('asking the session', () => {
	test('the request names the card and the follow-up comment, never text; the session is asked only with the add-on on', () => {
		assert.deepEqual(relayBody({ project: 'apd' }, 'ask-1'), { project: 'apd', id: 'ask-1' });
		assert.deepEqual(relayBody({ plan: 'alpha' }, 'ask-1', 'c_1'), { plan: 'alpha', id: 'ask-1', comment: 'c_1' });
		assert.equal(relayWanted(true), true);
		assert.equal(relayWanted(false), false, 'add-on off: no session input, the main session answers as before');
	});

	test('a card shows answering while the session works and why when it could not', () => {
		const jobs: AskAnswering[] = [{ id: 'a', plan: 'project:apd', comment: '', state: 'answering', error: '' }, { id: 'b', plan: 'project:apd', comment: '', state: 'failed', error: 'the Brainstorm session stopped before it answered' }];
		assert.equal(answeringOf(jobs, 'c'), undefined);
		assert.deepEqual(answeringLabel(jobs[0] as AskAnswering).tag, 'answering...');
		const failed = answeringLabel(answeringOf(jobs, 'b') as AskAnswering);
		assert.deepEqual([failed.tag, failed.tone], ['not answered', 'failed']);
		assert.match(failed.title, /main session can still answer/);
		assert.ok(askReadMs(jobs, true) < askReadMs([jobs[1] as AskAnswering], true), 'reads faster while it works');
	});

	test('the Brainstorm box says what happened to the ask', () => {
		assert.match(askAddedStatus({ relayed: false, error: '' }), /A session answers it read only/);
		assert.match(askAddedStatus({ relayed: true, error: '' }), /Brainstorm session is answering/);
		assert.match(askAddedStatus({ relayed: true, error: 'the Agent SDK is not installed' }), /could not take it \(the Agent SDK is not installed\).*main session can still answer/);
	});
});

describe('the answer is the session reply, shown as text', () => {
	test('markup in a reply stays text: no html element comes out of the Markdown reader, and no raw html is inserted', () => {
		const reply = '## Answer 1 (2026-12-08T10:00:00.000Z, session abcd1234)\n\n<img src=x onerror=alert(1)> and <script>alert(2)</script> and [x](javascript:alert(3))';
		const blocks = parseMarkdown(reply);
		const text = JSON.stringify(blocks);
		assert.match(text, /<img src=x onerror=alert\(1\)>/, 'kept as characters');
		for (const block of blocks) assert.ok(['heading', 'paragraph', 'list', 'table', 'image', 'code', 'math', 'quote'].includes(block.type), block.type);
		for (const file of ['review/Pending.svelte', 'detail/DetailPanel.svelte', 'review/ReviewSection.svelte']) assert.doesNotMatch(readFileSync(path.join(ui, file), 'utf8'), /\{@html/, file);
	});
});

describe('where the control is', () => {
	test('the centre Ask panel is gone and the control is a section of the Brainstorm heading', () => {
		assert.throws(() => readFileSync(path.join(ui, 'addons/chat-engine/AskPanel.svelte'), 'utf8'));
		assert.match(readFileSync(path.join(ui, 'addons/chat-engine/register.ts'), 'utf8'), /registerSection\('chat-engine', 'brainstorm-head', AskSessionBar\)/);
		assert.match(readFileSync(path.join(ui, 'review/ReviewSection.svelte'), 'utf8'), /addonSections\('brainstorm-head'\)/);
	});
});
