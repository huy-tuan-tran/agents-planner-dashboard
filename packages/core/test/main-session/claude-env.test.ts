// Every `claude` the repo starts gets only the allowlisted environment: the login and provider settings pass, the
// identity of the terminal and of the parent Claude session never does.
import assert from 'node:assert/strict';
import { test } from 'bun:test';
import { claudeBinary, claudeEnv, terminalClaudeEnv } from '@agent-planner/core/integrations/claude-env.ts';

const SOURCE = {
	PATH: '/usr/bin', HOME: '/Users/u', USER: 'u', SHELL: '/bin/zsh', LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8', TMPDIR: '/tmp/', AGENT_PLANNER_HOME: '/code',
	AGENT_PLANNER_REGISTRY: '/scratch/dashboards.json',
	CLAUDE_CONFIG_DIR: '/Users/u/.claude', ANTHROPIC_BASE_URL: 'https://example.invalid', CLAUDE_CODE_USE_BEDROCK: '1', AWS_REGION: 'us-east-1',
	ORCA_TERMINAL_HANDLE: 'term_1', ORCA_PANE_KEY: 'k', TMUX: '/tmp/tmux', TMUX_PANE: '%1', HERDR_PANE: 'p', CLAUDECODE: '1',
	CLAUDE_CODE_SESSION_ID: 's', CLAUDE_CODE_ENTRYPOINT: 'cli', CLAUDE_CODE_SSE_PORT: '1234', CLAUDE_PROJECT_DIR: '/repo', AGENT_PLANNER_DATA: '/data', DASHBOARD_PORT: '4173',
};

test('claudeEnv keeps the basics, the login and the provider settings', () => {
	const kept = claudeEnv(SOURCE);
	for (const name of ['PATH', 'HOME', 'USER', 'SHELL', 'LANG', 'LC_ALL', 'TMPDIR', 'AGENT_PLANNER_HOME', 'AGENT_PLANNER_REGISTRY', 'CLAUDE_CONFIG_DIR', 'ANTHROPIC_BASE_URL', 'CLAUDE_CODE_USE_BEDROCK', 'AWS_REGION']) {
		assert.equal(kept[name], SOURCE[name as keyof typeof SOURCE], name);
	}
});

test('claudeEnv drops terminal identity, the parent session and everything not on the list', () => {
	const kept = claudeEnv(SOURCE);
	for (const name of ['ORCA_TERMINAL_HANDLE', 'ORCA_PANE_KEY', 'TMUX', 'TMUX_PANE', 'HERDR_PANE', 'CLAUDECODE', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_SSE_PORT', 'CLAUDE_PROJECT_DIR', 'AGENT_PLANNER_DATA', 'DASHBOARD_PORT']) {
		assert.equal(name in kept, false, name);
	}
});

test('claudeEnv skips unset values', () => {
	assert.deepEqual(claudeEnv({ PATH: undefined, HOME: '/h' }), { HOME: '/h', DASHBOARD_AGENT_DRIVEN: '1' });
});

test('claudeEnv marks every claude the repo starts as agent-driven, and the terminal one is not', () => {
	assert.equal(claudeEnv(SOURCE).DASHBOARD_AGENT_DRIVEN, '1');
	assert.equal('DASHBOARD_AGENT_DRIVEN' in terminalClaudeEnv({ HOME: '/h' }), false, 'a terminal the user types into is not marked');
});

test('claudeBinary reads DASHBOARD_CLAUDE_BIN, else claude on PATH', () => {
	assert.equal(claudeBinary({ DASHBOARD_CLAUDE_BIN: '/fake/claude' }), '/fake/claude');
	assert.equal(claudeBinary({}), 'claude');
	assert.equal(claudeBinary({ DASHBOARD_CLAUDE_BIN: '' }), 'claude');
});

test('terminalClaudeEnv (session.ts) keeps the whole environment but the starter\'s Orca, herdr and tmux identity and its parent session', () => {
	const kept = terminalClaudeEnv({ ...SOURCE, ORCA_AGENT_PANE: 'tab:leaf', ORCA_AGENT_LAUNCH: '1', ORCA_AGENT_HOOK_TOKEN: 't', HERDR_ENV: '1', HERDR_PANE_ID: 'w1:p1', EDITOR: 'nvim', UNSET: undefined });
	for (const name of ['ORCA_TERMINAL_HANDLE', 'ORCA_PANE_KEY', 'ORCA_AGENT_PANE', 'ORCA_AGENT_LAUNCH', 'ORCA_AGENT_HOOK_TOKEN', 'HERDR_ENV', 'HERDR_PANE_ID', 'HERDR_PANE', 'TMUX', 'TMUX_PANE', 'CLAUDECODE', 'CLAUDE_CODE_SESSION_ID', 'UNSET']) {
		assert.equal(name in kept, false, name);
	}
	for (const name of ['PATH', 'HOME', 'EDITOR', 'ANTHROPIC_BASE_URL', 'AGENT_PLANNER_DATA', 'DASHBOARD_PORT']) assert.ok(name in kept, name);
});

test('the delegate marker passes to what a delegated claude runs, and never to a session it starts in a terminal', () => {
	const marked = { HOME: '/h', DASHBOARD_DELEGATED: 'key' };
	assert.equal(claudeEnv(marked).DASHBOARD_DELEGATED, 'key');
	assert.equal('DASHBOARD_DELEGATED' in terminalClaudeEnv(marked), false);
});
