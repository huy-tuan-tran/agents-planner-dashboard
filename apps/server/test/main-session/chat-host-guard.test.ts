// The chat session's PreToolUse guard (apps/server/src/addons/chat-engine/chat-host/guard-hook.ts), as the Agent SDK's hook callback; the pure decision it wraps
// is tested in packages/core/test/main-session/dashboard-guard.test.ts. A tool call naming the dashboard's port on a loopback address
// in any spelling, or the chat hosts' sockets, is denied; a tool that runs or connects also may not name the port at all, /dev/tcp, /dev/udp
// or chat-hosts; everything else gets no decision (never `allow`).
import assert from 'node:assert/strict';
import { describe, test } from 'bun:test';
import { guardHook } from '../../src/addons/chat-engine/chat-host/guard-hook.ts';

const target = { port: 4173, socketDir: '/data/.agents/dashboard/.runtime/chat-hosts' };

describe('guardHook', () => {
	test('a denial answers permissionDecision deny with the reason; anything else answers nothing', async () => {
		const hook = guardHook(target);
		const signal = new AbortController().signal;
		const deny = await hook({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'curl localhost:4173/api/chat/send' } }, 'toolu_1', { signal });
		assert.deepEqual(deny, { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'the chat session may not call the dashboard that drives it (port 4173)' } });
		assert.deepEqual(await hook({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'ls' } }, 'toolu_2', { signal }), {}, 'no decision, so the permission prompt still applies');
		assert.deepEqual(await hook({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: 'curl localhost:4173' } }, 'toolu_3', { signal }), {});
	});
});

describe('guardHook with the network view', () => {
	test('its address, its port and its files are denied, read on each call', async () => {
		let address: string | null = null;
		const files = ['/cfg/network-view.json', '/cfg/network-view.token'];
		const hook = guardHook({ ...target, network: () => ({ port: 4174, address, files }) });
		const signal = new AbortController().signal;
		const reasonOf = async (tool_name: string, tool_input: unknown) => {
			const answer = await hook({ hook_event_name: 'PreToolUse', tool_name, tool_input }, 'toolu', { signal });
			return JSON.stringify(answer);
		};
		assert.match(await reasonOf('Bash', { command: 'curl 10.1.1.1:4174' }), /port \(4174\)/, 'the port while off too');
		assert.equal(await reasonOf('Read', { file_path: '/notes/10.1.1.1:4174.md' }), '{}', 'off: no address to name');
		address = '10.1.1.1:4174';
		assert.match(await reasonOf('Read', { file_path: '/notes/10.1.1.1:4174.md' }), /network view \(10\.1\.1\.1:4174\)/, 'on: read again on this call');
		assert.match(await reasonOf('Read', { file_path: '/cfg/network-view.token' }), /may not read \/cfg\/network-view\.token/);
		assert.match(await reasonOf('Bash', { command: 'cat /cfg/network-view.json' }), /may not read/);
		assert.match(await reasonOf('Write', { file_path: '/cfg/network-view.json', content: '{}' }), /may not write under \/cfg\/network-view\.json/);
	});
});
