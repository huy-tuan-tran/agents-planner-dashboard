// The slash commands a chat session refuses as a message (apps/server/src/addons/chat-engine/chat-host/protocol.ts): the ones that need a terminal, and /clear and
// /resume, which the chat box runs itself (routes/chat-host.ts). The server answers 400 before it sends, and the host refuses them too. The resume command and the first message are covered end to end (chat-routes*.ts in e2e/main-session).
import assert from 'node:assert/strict';
import { test } from 'bun:test';
import { BUILT_IN_COMMANDS, CHAT_SESSION_COMMANDS, TERMINAL_ONLY_COMMANDS as CORE_TERMINAL_ONLY, isMenuCommandText } from '@agent-planner/core/domain/slash-commands.ts';
import { TERMINAL_ONLY_COMMANDS, terminalOnlyCommand, terminalOnlyError } from '../../src/addons/chat-engine/chat-host/protocol.ts';

test('the plan\'s terminal-only commands, plus /exit and /quit, are refused; other slash commands and plain text pass', () => {
	assert.deepEqual(TERMINAL_ONLY_COMMANDS, ['config', 'permissions', 'login', 'logout', 'branch', 'rewind', 'mcp', 'exit', 'quit']);
	for (const name of TERMINAL_ONLY_COMMANDS) assert.equal(terminalOnlyCommand(`/${name}`), `/${name}`, name);
	assert.equal(terminalOnlyCommand('  /Config verbose'), '/config', 'leading space and case do not hide it');
	assert.equal(terminalOnlyCommand('/resume abc'), '/resume');
	for (const allowed of ['/compact', '/agent-planner', '/cost', 'please /clear the cache', 'config', '/configure-my-thing', '']) assert.equal(terminalOnlyCommand(allowed), null, allowed);
	assert.equal(terminalOnlyError('/config'), '/config needs a terminal: use Continue in terminal');
});

test('/clear and /resume are run by the chat box, so typed as a message they are still refused, with a reason that says so', () => {
	assert.deepEqual(CHAT_SESSION_COMMANDS, ['clear', 'resume']);
	for (const name of CHAT_SESSION_COMMANDS) assert.ok(!TERMINAL_ONLY_COMMANDS.includes(name), `/${name} is no longer terminal-only`);
	assert.equal(terminalOnlyCommand('/clear'), '/clear');
	assert.equal(terminalOnlyCommand(' /Resume abc'), '/resume');
	assert.equal(terminalOnlyError('/clear'), '/clear is run by the chat box, not sent as a message: send /clear alone from the chat box');
	assert.equal(terminalOnlyError('/resume'), '/resume is run by the chat box, not sent as a message: send /resume alone from the chat box');
});

test('the refused list is the built-in list\'s terminal-only marks, so the server and the page read one list', () => {
	assert.strictEqual(TERMINAL_ONLY_COMMANDS, CORE_TERMINAL_ONLY);
	assert.deepEqual(TERMINAL_ONLY_COMMANDS, BUILT_IN_COMMANDS.filter((command) => command.terminalOnly).map((command) => command.name));
	for (const command of BUILT_IN_COMMANDS.filter((entry) => entry.kind === 'session')) assert.ok(command.terminalOnly || CHAT_SESSION_COMMANDS.includes(command.name), `/${command.name} starts another session id: terminal-only unless the chat box runs it`);
	assert.deepEqual(BUILT_IN_COMMANDS.filter((entry) => entry.kind === 'session').map((command) => command.name), ['clear', 'resume', 'branch'], 'the kinds are unchanged');
	for (const menu of ['/config', '/model', '/status']) assert.ok(isMenuCommandText(menu), `${menu} stays a menu for a terminal session`);
	for (const notMenu of ['/clear', '/resume']) assert.ok(!isMenuCommandText(notMenu), notMenu);
});
