// The chat engine's part of the page (apps/web/ui/chat/engine-view.ts): the status line and its login text (never the email), the mode
// and model selectors, the `/` hints (terminal-only commands shown but never filled), the image checks, and the alerts for cards that wait
// on you (title count, chip, banner, plan card mark, which cards are new).
import assert from 'node:assert/strict';
import { test } from 'bun:test';
import type { ChatCommandHint, ChatHostStatus, ChatReply } from '../../ui/lib/types.ts';
import { chatSessionCommand, clearUrl, conversationLabel, conversationsUrl, resumeConversationUrl, commandsUrl, hintKindNote, ATTACH_MAX_BYTES, oneAtATime, attachRefusal, attachUrl, currentModel, modelLabel, commandHints, endedStatusText, engineStatusText, filledDraft, isRunningChat, loginText, modeChoices, modelChoices, newPrompts, promptBannerText, runningHost, selectedMode, steppedHint, waitingMark } from '../../ui/chat/engine-view.ts';
import { canSend, sendResultText, statusText } from '../../ui/chat/chat-view.ts';
import { defined } from '@agent-planner/test-support/values.ts';

const host = (fields: Partial<ChatHostStatus> = {}): ChatHostStatus => ({
	owner: 'plan:demo',
	sessionId: '0123abcd-0000-4000-8000-000000000000',
	epoch: 'e1',
	pid: 42,
	state: 'working',
	mode: 'default',
	model: 'opus',
	autoAvailable: true,
	models: [
		{ value: 'opus', displayName: 'Opus', supportsAutoMode: true },
		{ value: 'haiku', displayName: 'Haiku', supportsAutoMode: false },
	],
	commands: [],
	account: { apiProvider: 'firstParty', subscriptionType: 'team' },
	apiKeySource: null,
	costUsd: 0.4231,
	claudeVersion: '2.1.328',
	...fields,
});

const reply = (fields: Partial<ChatReply> = {}): ChatReply => ({ enabled: true, transport: 'auto', session: '0123abcd', state: 'alive', epoch: 'e1', reset: false, rows: [], prompts: [], engine: { engine: 'chat', available: true, reason: null, host: host(), ended: null, resumeCommand: null }, ...fields });

test('the status line names the state, mode, model, login type and cost of a running chat session', () => {
	assert.equal(engineStatusText(host()), 'Chat session 0123abcd: working · Default mode · Opus · Claude Team login · $0.42 since start');
	assert.equal(engineStatusText(host({ state: 'waiting', mode: 'acceptEdits', model: null })), 'Chat session 0123abcd: waiting on you · Accept edits · default model · Claude Team login · $0.42 since start');
	assert.equal(statusText(reply()), engineStatusText(host()), 'the chat reads it from the engine part of its reply');
	assert.equal(engineStatusText(host({ mode: 'plan', reportedMode: 'bypassPermissions' })), 'Chat session 0123abcd: working · Bypass permissions · Opus · Claude Team login · $0.42 since start', 'the mode claude reports, as reported');
	assert.match(engineStatusText(host({ reportedMode: 'dontAsk' })), / · Don't ask · /);
	assert.match(engineStatusText(host({ reportedMode: 'futureMode' })), / · futureMode mode · /);
	assert.equal(canSend(reply()), true);
});

test('the login type comes from the provider and subscription; the API key source only when there is one; never an email', () => {
	assert.equal(loginText(host()), 'Claude Team login');
	assert.equal(loginText(host({ account: { apiProvider: 'firstParty', subscriptionType: 'Claude Team' } })), 'Claude Team login', 'a subscription that names the provider');
	assert.equal(loginText(host({ account: { apiProvider: 'bedrock', subscriptionType: null } })), 'Bedrock login');
	assert.equal(loginText(host({ account: { apiProvider: null, subscriptionType: null }, apiKeySource: 'ANTHROPIC_API_KEY' })), 'Claude login (API key from ANTHROPIC_API_KEY)');
	assert.doesNotMatch(engineStatusText(host()), /@/);
});

test('an ended chat session says how it ended; a terminal session keeps its own line', () => {
	const ended = reply({ state: 'stale', engine: { engine: 'chat', available: true, reason: null, host: null, ended: { state: 'taken-over', reason: 'another process holds the session' }, resumeCommand: 'claude --resume 0123' } });
	assert.equal(statusText(ended), 'Chat session 0123abcd: taken over by a terminal (another process holds the session).');
	assert.equal(endedStatusText({ ended: null }, '0123abcd'), 'Chat session 0123abcd: not running.');
	assert.equal(runningHost(ended.engine), null);
	assert.equal(statusText(reply({ engine: { engine: 'terminal', available: true, reason: null, host: null, ended: null, resumeCommand: null } })), 'Main session 0123abcd: alive.');
});

test('the mode selector offers auto only where the model supports it; the model selector keeps the current model listed', () => {
	assert.deepEqual(modeChoices(host()).map((choice) => choice.value), ['default', 'acceptEdits', 'plan', 'auto']);
	assert.deepEqual(modeChoices(host({ autoAvailable: false })).map((choice) => choice.value), ['default', 'acceptEdits', 'plan']);
	assert.deepEqual(modeChoices(host({ autoAvailable: false, mode: 'auto' })).map((choice) => choice.value), ['default', 'acceptEdits', 'plan', 'auto'], 'the current mode stays listed');
	assert.ok(!modeChoices(host()).some((choice) => (choice.value as string) === 'bypassPermissions'));
	assert.deepEqual([selectedMode(host({ mode: 'plan' })), selectedMode(host({ mode: 'plan', reportedMode: 'bypassPermissions' }))], ['plan', ''], 'a reported mode the page may not set selects no offered mode');
	assert.ok(!modeChoices(host({ reportedMode: 'bypassPermissions' })).some((choice) => (choice.value as string) === 'bypassPermissions'), 'and is never offered');
	assert.deepEqual(modelChoices(host()), [{ value: 'opus', label: 'Opus' }, { value: 'haiku', label: 'Haiku' }]);
	assert.deepEqual(modelChoices(host({ model: 'sonnet-old' }))[0], { value: 'sonnet-old', label: 'sonnet-old' });
	const offersDefault = host({ model: null, models: [{ value: 'default', displayName: 'Default (recommended)', supportsAutoMode: true }] });
	assert.equal(currentModel(offersDefault), 'default', 'no model set: the session\'s own default choice');
	assert.equal(modelLabel(offersDefault), 'Default (recommended)');
	assert.equal(currentModel(host({ model: null })), null);
});

test('`/` hints: only while a command name is typed, by prefix, terminal-only commands last and marked; a hint fills, never sends', () => {
	const commands: ChatCommandHint[] = [
		{ name: 'clear', description: 'Clear the conversation', argumentHint: '' },
		{ name: 'compact', description: 'Compact the conversation', argumentHint: '[instructions]' },
		{ name: '/config', description: 'Open settings', argumentHint: '' },
		{ name: 'cost', description: 'Show the cost', argumentHint: '' },
		{ name: 'review', description: 'Review a PR', argumentHint: '' },
	];
	assert.deepEqual(commandHints('/c', commands).map((hint) => [hint.command, hint.terminalOnly]), [['/clear', false], ['/compact', false], ['/cost', false], ['/config', true]], '/clear runs in the chat box; /config needs a terminal');
	assert.deepEqual(commandHints('/', commands).length, 5);
	assert.deepEqual(commandHints('/CO', commands).map((hint) => hint.command), ['/compact', '/cost', '/config']);
	assert.deepEqual(commandHints('/compact now', commands), [], 'arguments typed: the hints close');
	assert.deepEqual(commandHints('hello /c', commands), []);
	assert.deepEqual(commandHints('', commands), []);
	const compact = commandHints('/comp', commands)[0];
	assert.ok(compact);
	assert.equal(filledDraft(compact), '/compact ');
	assert.equal(steppedHint(0, -1, 3), 2);
	assert.equal(steppedHint(2, 1, 3), 0);
	assert.equal(steppedHint(0, 1, 0), 0);
});

test('uploads run one at a time: the second starts only after the first settled, even when the first failed', async () => {
	const events: string[] = [];
	const releases: (() => void)[] = [];
	const upload = oneAtATime(async (name: string) => {
		events.push(`start ${name}`);
		await new Promise<void>((resolve) => releases.push(resolve));
		events.push(`end ${name}`);
		if (name === 'a') throw new Error('a failed');
	});
	const first = upload('a');
	const second = upload('b');
	await new Promise((resolve) => setTimeout(resolve, 0));
	assert.deepEqual(events, ['start a'], 'b waits while a is in flight');
	defined(releases[0], 'a started')();
	await assert.rejects(first, /a failed/);
	await new Promise((resolve) => setTimeout(resolve, 0));
	assert.deepEqual(events, ['start a', 'end a', 'start b']);
	defined(releases[1], 'b started')();
	await second;
	assert.deepEqual(events, ['start a', 'end a', 'start b', 'end b']);
});

test('an image is attached only as PNG, JPEG, WebP or GIF, at most 3.75 MB (5 MiB of base64), and at most 4 per message', () => {
	assert.equal(attachRefusal({ type: 'image/png', size: 100 }, 0), null);
	assert.match(attachRefusal({ type: 'image/svg+xml', size: 100 }, 0) ?? '', /only PNG, JPEG, WebP or GIF/);
	assert.equal(ATTACH_MAX_BYTES, 3_932_160);
	assert.equal(attachRefusal({ type: 'image/jpeg', size: ATTACH_MAX_BYTES }, 0), null);
	assert.match(attachRefusal({ type: 'image/jpeg', size: ATTACH_MAX_BYTES + 1 }, 0) ?? '', /at most 3\.75 MB/);
	assert.match(attachRefusal({ type: 'image/webp', size: 100 }, 4) ?? '', /at most 4 images/);
});

test('an upload names the images the composer still holds, so the server forgets a removed one', () => {
	assert.equal(attachUrl('alpha', []), '/api/chat/attach?plan=alpha&keep=');
	assert.equal(attachUrl('my plan', ['0123456789abcdef', 'fedcba9876543210']), '/api/chat/attach?plan=my%20plan&keep=0123456789abcdef,fedcba9876543210');
});

test('a chat message reads delivered or queued', () => {
	assert.equal(sendResultText({ ok: true, status: 200, data: { state: 'delivered', via: 'chat' } }), 'Delivered: the chat session took it. (via chat)');
	assert.equal(sendResultText({ ok: true, status: 200, data: { state: 'queued', via: 'chat' } }), 'Queued: the chat session takes it after its current turn. (via chat)');
	assert.equal(sendResultText({ ok: true, status: 200, data: { state: 'queued', via: 'orca' } }), 'Queued: the main session is busy and takes it after its current step. (via orca)', 'a busy terminal session queues it too');
});

test('alerts: the banner says what the waiting cards ask, the plan card marks a waiting session', () => {
	assert.equal(promptBannerText([]), '');
	assert.equal(promptBannerText([{ kind: 'approval' }, { kind: 'approval' }, { kind: 'question' }, { kind: 'plan' }]), 'The main session waits on you: 2 tool calls to approve, 1 question, 1 plan to approve');
	assert.equal(waitingMark({ chatState: 'waiting' }), 'waiting on you');
	assert.equal(waitingMark({ chatState: 'working' }), '');
	assert.equal(waitingMark({}), '');
});

test('only a card not seen before is new (a desktop notification each); a running chat session is one whose host runs', () => {
	assert.deepEqual(newPrompts(new Set(['a']), [{ id: 'a' }, { id: 'b' }]).map((prompt) => prompt.id), ['b']);
	assert.deepEqual(newPrompts(new Set(['a', 'b']), [{ id: 'a' }]), []);
	assert.equal(isRunningChat({ state: 'alive', chatState: 'idle' }), true);
	assert.equal(isRunningChat({ state: 'alive', chatState: 'waiting' }), true);
	assert.equal(isRunningChat({ state: 'stale', chatState: 'stopped' }), false);
	assert.equal(isRunningChat({ state: 'alive' }), false, 'a terminal session');
});

test('a terminal session\'s `/` hints: keyed like the chat session\'s, nothing terminal-only, each keeps its kind, the list is fetched through url()', () => {
	const commands: ChatCommandHint[] = [
		{ name: 'model', description: 'Choose the model', argumentHint: '', kind: 'menu' },
		{ name: 'config', description: 'Open the settings', argumentHint: '', kind: 'menu' },
		{ name: 'cost', description: 'Show the cost', argumentHint: '', kind: 'runs' },
		{ name: 'clear', description: 'New conversation', argumentHint: '', kind: 'session' },
	];
	const hints = commandHints('/c', commands, true);
	assert.deepEqual(hints.map((hint) => [hint.command, hint.kind, hint.terminalOnly]), [['/config', 'menu', false], ['/cost', 'runs', false], ['/clear', 'session', false]]);
	assert.deepEqual(commandHints('/mo', commands, true).map((hint) => hint.command), ['/model']);
	assert.deepEqual(commandHints('/model now', commands, true), []);
	assert.equal(commandHints('/con', commands)[0]?.terminalOnly, true, 'a chat session keeps its terminal-only mark');
	assert.equal(commandHints('/cl', commands)[0]?.terminalOnly, false, 'a chat session runs /clear itself');
	assert.match(hintKindNote({ kind: 'menu' }), /finish it in the terminal/);
	assert.equal(hintKindNote({ kind: 'runs' }), '');
	assert.equal(hintKindNote({ kind: null }), '');
	assert.match(commandsUrl('alpha'), /\/api\/chat\/commands\?plan=alpha/);
});

test('/clear and /resume in a chat session\'s box: the page runs them itself (the routes of routes/chat-host.ts), only as the whole message; the picker labels a conversation as text', () => {
	assert.equal(chatSessionCommand('/clear'), 'clear');
	assert.equal(chatSessionCommand('  /Clear \n'), 'clear', 'the space a hint leaves and the case do not hide it');
	assert.equal(chatSessionCommand('/resume'), 'resume');
	for (const other of ['/clear the cache', '/resume abc', 'please /clear', '/compact', '/clearly', '/config', '']) assert.equal(chatSessionCommand(other), null, other);
	assert.match(clearUrl(), /\/api\/chat\/clear$/);
	assert.match(resumeConversationUrl(), /\/api\/chat\/resume-conversation$/);
	assert.match(conversationsUrl('alpha'), /\/api\/chat\/conversations\?plan=alpha$/);
	assert.match(conversationsUrl('project:apd'), /\/api\/chat\/conversations\?project=apd$/);
	const at = '2026-11-30T10:00:00.000Z';
	assert.equal(conversationLabel({ sessionId: '0123abcd-0000-4000-8000-000000000000', firstPrompt: 'Fix the <b>build</b>', at }, null, () => '30 Nov 10:00'), '0123abcd · 30 Nov 10:00 · Fix the <b>build</b>');
	assert.equal(conversationLabel({ sessionId: '0123abcd-0000-4000-8000-000000000000', firstPrompt: '', at }, '0123abcd-0000-4000-8000-000000000000', () => 'x'), '0123abcd · x · (no prompt) · running now');
});
