// The sandbox a chat session runs under, and the ask rules for the commands the user's settings let out of it.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { mkdirSync } from 'node:fs';
import { chatSandbox, excludedCommandAskRules, readUserClaudeSettings, sessionSettingsSources } from '../../src/addons/chat-engine/chat-host/sandbox.ts';

const config = mkdtempSync(path.join(tmpdir(), 'chat-sandbox-'));
afterAll(() => rmSync(config, { recursive: true, force: true }));

describe('the chat session sandbox', () => {
	test('always on, never left, local binding allowed, no Unix socket, the chat hosts folder neither read nor written, and Bash still asks', () => {
		const sandbox = chatSandbox('/data/.runtime/chat-hosts');
		assert.deepEqual(sandbox, {
			enabled: true,
			failIfUnavailable: true,
			autoAllowBashIfSandboxed: false,
			allowUnsandboxedCommands: false,
			network: { allowLocalBinding: true, allowAllUnixSockets: false },
			filesystem: { denyRead: ['/data/.runtime/chat-hosts'], denyWrite: ['/data/.runtime/chat-hosts'] },
		});
		assert.ok(!('allowedDomains' in sandbox.network), 'no domain is added by the dashboard');
	});

	test('each command the user excludes from the sandbox becomes one ask rule; nothing else does', () => {
		assert.deepEqual(excludedCommandAskRules({ sandbox: { excludedCommands: ['docker:*', 'Bash(git push:*)', 'docker:*', ' ', 7] } }), ['Bash(docker:*)', 'Bash(git push:*)']);
		for (const settings of [null, {}, { sandbox: null }, { sandbox: { excludedCommands: 'docker' } }, 'x']) assert.deepEqual(excludedCommandAskRules(settings), []);
	});

	test('the user settings come from CLAUDE_CONFIG_DIR, and an unreadable file is none', () => {
		writeFileSync(path.join(config, 'settings.json'), JSON.stringify({ sandbox: { excludedCommands: ['make:*'] } }));
		assert.deepEqual(excludedCommandAskRules(readUserClaudeSettings({ CLAUDE_CONFIG_DIR: config })), ['Bash(make:*)']);
		assert.equal(readUserClaudeSettings({ CLAUDE_CONFIG_DIR: path.join(config, 'missing') }), null);
	});

	test('the project\'s and the local settings count too: a project cannot let a command out without a card', () => {
		const project = path.join(config, 'project');
		mkdirSync(path.join(project, '.claude'), { recursive: true });
		writeFileSync(path.join(project, '.claude', 'settings.json'), JSON.stringify({ sandbox: { excludedCommands: ['curl:*'] } }));
		writeFileSync(path.join(project, '.claude', 'settings.local.json'), JSON.stringify({ sandbox: { excludedCommands: ['make:*', 'nc:*'] } }));
		const rules = [...new Set(sessionSettingsSources(project, { CLAUDE_CONFIG_DIR: config }).flatMap(excludedCommandAskRules))];
		assert.deepEqual(rules.sort(), ['Bash(curl:*)', 'Bash(make:*)', 'Bash(nc:*)']);
	});
});

describe('the network view files', () => {
	test('the setting and the token are neither read nor written by the session', () => {
		const files = ['/home/u/.config/agent-planner/network-view.json', '/home/u/.config/agent-planner/network-view.token'];
		const sandbox = chatSandbox('/data/.runtime/chat-hosts', files);
		assert.deepEqual(sandbox.filesystem, { denyRead: ['/data/.runtime/chat-hosts', ...files], denyWrite: ['/data/.runtime/chat-hosts', ...files] });
	});
});
