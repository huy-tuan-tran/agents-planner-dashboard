// CheckContext readers take `{ by: 'main' | 'subagents' | 'all' }` (imp-18): stream.ts keeps each call's parent_tool_use_id, so a check can tell
// the main session's own calls from a subagent's.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, test } from 'bun:test';
import { createCheckContext } from '../../../src/addons/harness-eval/check-context.ts';
import { parseStream } from '../../../src/addons/harness-eval/stream.ts';

const root = mkdtempSync(path.join(tmpdir(), 'he-by-caller-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const toolUse = (id: string, name: string, input: object, parent: string | null) =>
	JSON.stringify({ type: 'assistant', parent_tool_use_id: parent, message: { content: [{ type: 'tool_use', id, name, input }] } });

const stream = [
	toolUse('t1', 'Agent', { description: 'worker', prompt: 'go' }, null),
	toolUse('t2', 'Write', { file_path: '/p/sub.md', content: 'x' }, 't1'),
	toolUse('t3', 'Bash', { command: 'bun apps/cli/plan.ts task add' }, null),
	toolUse('t4', 'Write', { file_path: '/p/main.md', content: 'y' }, null),
	toolUse('t5', 'Bash', { command: 'bun apps/cli/pending.ts add' }, 't1'),
].join('\n');

const context = () => createCheckContext({ dataDir: root, transcript: parseStream(stream).transcript });
const paths = (by?: 'main' | 'subagents' | 'all') => context().fileWrites(by ? { by } : undefined).map((write) => write.path);

test('stream keeps parent_tool_use_id: null for the main session, the launching call id for a subagent', () => {
	const calls = parseStream(stream).transcript.toolCalls;
	assert.deepEqual(calls.map((call) => call.parentToolUseId), [null, 't1', null, null, 't1']);
});

test('fileWrites: by main sees the main session, by subagents the subagent, the default all', () => {
	assert.deepEqual(paths('main'), ['/p/main.md']);
	assert.deepEqual(paths('subagents'), ['/p/sub.md']);
	assert.deepEqual(paths('all'), ['/p/sub.md', '/p/main.md']);
	assert.deepEqual(paths(), ['/p/sub.md', '/p/main.md']);
});

test('commands, cliCalls and agentCalls take the same option', () => {
	const ctx = context();
	const tools = (by?: 'main' | 'subagents' | 'all') => ctx.commands(by ? { by } : undefined).map((segment) => segment.argv[1]);
	assert.deepEqual(tools('main'), ['apps/cli/plan.ts']);
	assert.deepEqual(tools('subagents'), ['apps/cli/pending.ts']);
	assert.equal(tools().length, 2);
	assert.equal(ctx.cliCalls('plan', undefined, { by: 'subagents' }).length, 0);
	assert.equal(ctx.cliCalls('pending', undefined, { by: 'subagents' }).length, 1);
	assert.equal(ctx.cliCalls('pending').length, 1);
	assert.equal(ctx.agentCalls({ by: 'main' }).length, 1);
	assert.equal(ctx.agentCalls({ by: 'subagents' }).length, 0);
	assert.equal(ctx.agentCalls().length, 1);
});
