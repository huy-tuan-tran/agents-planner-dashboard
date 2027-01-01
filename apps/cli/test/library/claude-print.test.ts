// The shared `claude -p` argv (apps/cli/src/claude-print.ts): the library's own argv is pinned byte for byte in worker.test.ts; here the
// parameters the library does not use (several allowed rules, a settings string) and the fixed flags every caller gets.
import assert from 'node:assert/strict';
import { describe, test } from 'bun:test';
import { claudePrintArgv } from '../../src/claude-print.ts';

const base = { schema: { type: 'object' }, systemPrompt: 'fixed', model: 'sonnet', tools: { list: '' } };

describe('claudePrintArgv', () => {
	test('there is never a --max-budget-usd: no money cap on a call', () => {
		assert.ok(!claudePrintArgv(base).includes('--max-budget-usd'));
	});

	test('the tools come from the caller; no --settings unless given', () => {
		const argv = claudePrintArgv(base);
		assert.deepEqual(argv.slice(argv.indexOf('--tools'), argv.indexOf('--tools') + 2), ['--tools', '']);
		assert.ok(!argv.includes('--allowedTools'));
		assert.ok(!argv.includes('--settings'));
	});

	test('allowed rules become one --allowedTools argument; settings go last as one --settings argument', () => {
		const settings = JSON.stringify({ hooks: {} });
		const argv = claudePrintArgv({ ...base, tools: { list: 'Read,Grep', allowedRules: ['Read', 'Grep'] }, settings });
		assert.deepEqual(argv.slice(argv.indexOf('--tools'), argv.indexOf('--tools') + 4), ['--tools', 'Read,Grep', '--allowedTools', 'Read,Grep']);
		assert.deepEqual(argv.slice(-2), ['--settings', settings]);
	});

	test('every caller keeps the login (never --bare), the safe mode and no session file', () => {
		const argv = claudePrintArgv(base);
		assert.ok(!argv.includes('--bare'));
		for (const flag of ['--safe-mode', '--no-session-persistence', '--strict-mcp-config', '--disable-slash-commands']) assert.ok(argv.includes(flag), flag);
	});
});
