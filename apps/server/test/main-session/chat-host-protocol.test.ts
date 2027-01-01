// The chat host's socket protocol and its server-side mirror (apps/server/src/addons/chat-engine/chat-host/protocol.ts, client.ts), and the checks a start runs
// before `claude` (apps/server/src/addons/chat-engine/chat-host/sdk.ts): the switches, the pinned SDK, the CLI version.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, test } from 'bun:test';
import { ChatRowMirror } from '../../src/addons/chat-engine/chat-host/client.ts';
import { JsonLineReader, chatHostPaths, chatSendAction, chatSendDetail, chatSendPreview, followReportedMode, readChatHostRecord, slashCommandOf } from '../../src/addons/chat-engine/chat-host/protocol.ts';
import { checkClaude, claudeCommand, compareVersions, engineSwitch, loadAgentSdk } from '../../src/addons/chat-engine/chat-host/sdk.ts';
import type { ChatTextRow } from '../../src/types.ts';
import { failed, succeeded } from '@agent-planner/test-support/values.ts';

const tmp = mkdtempSync(path.join(tmpdir(), 'chat-host-protocol-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const FAKE_CLAUDE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', 'packages', 'test-support', 'fake-claude-cli.mjs');
const text = (id: string, rev: number, replaces?: string): ChatTextRow => ({ kind: 'text', id, rev, at: '', role: 'assistant', text: id, clipped: false, images: [], ...(replaces && { replaces }) });

describe('JsonLineReader', () => {
	test('values split across chunks come out whole, blank and non-JSON lines are skipped', () => {
		const reader = new JsonLineReader(1024);
		assert.deepEqual(reader.push('{"a":1}\n{"b":'), [{ a: 1 }]);
		assert.deepEqual(reader.push('2}\n\nnot json\n[3]\n'), [{ b: 2 }, [3]]);
	});

	test('a line longer than the cap throws, so the caller drops the peer', () => {
		const reader = new JsonLineReader(16);
		assert.throws(() => reader.push('x'.repeat(40)), /size cap/);
	});
});

describe('ChatRowMirror', () => {
	test('keeps the host\'s revs, drops a draft its final replaces, and starts over on a new epoch', () => {
		const mirror = new ChatRowMirror();
		mirror.apply('e1', true, [text('a', 1), text('draft:m:0', 2)]);
		mirror.apply('e1', false, [text('final', 4, 'draft:m:0')]);
		assert.deepEqual(mirror.rows().map((row) => row.id), ['a', 'final']);
		assert.equal(mirror.rev, 4);
		assert.deepEqual(mirror.since(1).map((row) => row.id), ['final']);
		mirror.apply('e2', false, [text('b', 1)]);
		assert.equal(mirror.epoch, 'e2');
		assert.deepEqual(mirror.rows().map((row) => row.id), ['b'], 'another host run: the old rows go');
	});
});

describe('readChatHostRecord', () => {
	test('reads what the host wrote and fills a bad mode or state with the safe default; a missing file is null', () => {
		const stateDir = path.join(tmp, 'records');
		const { dir, record } = chatHostPaths(stateDir, 'plan:alpha');
		mkdirSync(dir, { recursive: true });
		assert.equal(readChatHostRecord(stateDir, { kind: 'plan', id: 'alpha' }), null);
		writeFileSync(record, JSON.stringify({ pid: 12, sessionId: 's', epoch: 'e', mode: 'bypassPermissions', model: 'fake', state: 'nonsense', reason: 'why', updatedAt: 'now' }));
		assert.deepEqual(readChatHostRecord(stateDir, { kind: 'plan', id: 'alpha' }), { pid: 12, owner: 'plan:alpha', sessionId: 's', epoch: 'e', mode: 'default', model: 'fake', state: 'stopped', reason: 'why', updatedAt: 'now' });
	});

	test('a host is keyed by its owner; a plan host from before owners (chat-hosts/<plan>.json) is still read, the owner\'s own record first', () => {
		const stateDir = path.join(tmp, 'owners');
		assert.deepEqual(chatHostPaths(stateDir, 'project:apd'), { dir: path.join(stateDir, 'chat-hosts'), record: path.join(stateDir, 'chat-hosts', 'project:apd.json'), socket: path.join(stateDir, 'chat-hosts', 'project:apd.sock'), log: path.join(stateDir, 'chat-hosts', 'project:apd.log'), lock: path.join(stateDir, 'chat-hosts', '.project:apd.lock') });
		const { dir, record: legacyRecord } = chatHostPaths(stateDir, 'beta');
		mkdirSync(dir, { recursive: true });
		writeFileSync(legacyRecord, JSON.stringify({ pid: 7, plan: 'beta', sessionId: 'old', epoch: 'e1', mode: 'plan', model: null, state: 'idle', updatedAt: 'then' }));
		assert.equal(readChatHostRecord(stateDir, { kind: 'plan', id: 'beta' })?.sessionId, 'old', 'the legacy record of plan beta');
		assert.equal(readChatHostRecord(stateDir, { kind: 'plan', id: 'beta' })?.owner, 'plan:beta');
		assert.equal(readChatHostRecord(stateDir, { kind: 'project', id: 'beta' }), null, 'a project never had a legacy host');
		writeFileSync(chatHostPaths(stateDir, 'plan:beta').record, JSON.stringify({ pid: 8, owner: 'plan:beta', sessionId: 'new', epoch: 'e2', mode: 'default', model: null, state: 'working', updatedAt: 'now' }));
		assert.equal(readChatHostRecord(stateDir, { kind: 'plan', id: 'beta' })?.sessionId, 'new', 'the owner\'s own record wins');
		writeFileSync(chatHostPaths(stateDir, 'project:apd').record, JSON.stringify({ pid: 9, owner: 'project:apd', sessionId: 'proj', epoch: 'e3', mode: 'default', model: null, state: 'idle', updatedAt: 'now' }));
		assert.equal(readChatHostRecord(stateDir, { kind: 'project', id: 'apd' })?.sessionId, 'proj');
	});
});

describe('followReportedMode', () => {
	test('a mode claude reports becomes the host\'s when the page may set it; bypassPermissions or dontAsk is only reported; a non-name changes nothing', () => {
		const inPlan = { mode: 'plan' as const, reportedMode: null };
		assert.deepEqual(followReportedMode(inPlan, 'default'), { mode: 'default', reportedMode: null }, 'a plan approval leaves plan mode');
		assert.deepEqual(followReportedMode({ mode: 'default', reportedMode: null }, 'plan'), { mode: 'plan', reportedMode: null }, 'Claude entering plan mode itself');
		assert.deepEqual(followReportedMode(inPlan, 'bypassPermissions'), { mode: 'plan', reportedMode: 'bypassPermissions' }, 'never set, only reported');
		assert.deepEqual(followReportedMode({ mode: 'plan', reportedMode: 'dontAsk' }, 'acceptEdits'), { mode: 'acceptEdits', reportedMode: null }, 'a settable mode clears the report');
		for (const notAMode of [undefined, null, 3, '', 'two words', '<b>x</b>', 'x'.repeat(41)]) assert.equal(followReportedMode(inPlan, notAMode), inPlan, String(notAMode));
	});
});

describe('the chat.send trace line', () => {
	test('the detail keeps the route\'s format: the session, the first 60 characters on one line, the images, the outcome', () => {
		const session = '0123abcd-0000-4000-8000-000000000000';
		assert.equal(chatSendDetail(session, chatSendPreview('first line\nsecond line', 0), 'delivered'), '-> chat session 0123abcd: "first line second line" (delivered)');
		assert.equal(chatSendDetail(session, chatSendPreview('look', 2), 'queued'), '-> chat session 0123abcd: "look (+2 images)" (queued)');
		assert.equal(chatSendPreview(`${'x'.repeat(61)}`, 1), `${'x'.repeat(60)}... (+1 image)`);
		assert.equal(chatSendPreview('sent across a restart\n\n[your message id m_abcdefghi1]', 0), 'sent across a restart', 'the route\'s id line is not quoted');
		assert.equal(chatSendDetail(session, 'y'.repeat(300), 'failed').length, 190);
		assert.deepEqual([chatSendAction('delivered'), chatSendAction('queued'), chatSendAction('failed')], ['chat.send', 'chat.send', 'chat.send.failed']);
		assert.deepEqual([slashCommandOf('  /compact keep it short'), slashCommandOf('not /compact'), slashCommandOf('/')], ['/compact', null, null]);
	});
});

describe('start checks', () => {
	test('the engine runs only with DASHBOARD_HEADLESS=on, and DASHBOARD_CHAT=off still wins', () => {
		assert.match(failed(engineSwitch({})).reason, /DASHBOARD_HEADLESS=on/);
		assert.match(failed(engineSwitch({ DASHBOARD_HEADLESS: 'on', DASHBOARD_CHAT: 'off' })).reason, /DASHBOARD_CHAT=off/);
		succeeded(engineSwitch({ DASHBOARD_HEADLESS: 'on' }));
	});

	test('versions compare part by part', () => {
		assert.equal(compareVersions('2.1.328', '2.1.328'), 0);
		assert.equal(compareVersions('2.1.329', '2.1.328'), 1);
		assert.equal(compareVersions('2.1.40', '2.1.328'), -1);
		assert.equal(compareVersions('3.0.0', '2.9.999'), 1);
	});

	test('a script path runs through this runtime, a program name as itself', () => {
		assert.deepEqual(claudeCommand({ DASHBOARD_CLAUDE_BIN: '/x/fake.mjs' }), [process.execPath, '/x/fake.mjs']);
		assert.deepEqual(claudeCommand({}), ['claude']);
	});

	test('an SDK that is not installed, or not the pinned version, turns the engine off with the reason', async () => {
		const home = path.join(tmp, 'home');
		mkdirSync(path.join(home, 'apps', 'server'), { recursive: true });
		writeFileSync(path.join(home, 'apps', 'server', 'package.json'), JSON.stringify({ chatEngineDependencies: { '@anthropic-ai/claude-agent-sdk': '0.3.328' } }));
		const notInstalled = failed(await loadAgentSdk(home)).reason;
		assert.ok(notInstalled.startsWith('the Agent SDK is not installed (it is installed without saving, so a fresh node_modules or `bun install --force` leaves it out)'), notInstalled);
		assert.ok(notInstalled.endsWith(`: run DASHBOARD_HEADLESS=on bun ${path.join(home, 'apps', 'cli', 'daemon.ts')} up`), 'it names the one install command');
		const sdkDir = path.join(home, 'node_modules', '@anthropic-ai', 'claude-agent-sdk');
		mkdirSync(sdkDir, { recursive: true });
		writeFileSync(path.join(sdkDir, 'package.json'), JSON.stringify({ version: '0.3.300', main: 'sdk.mjs' }));
		assert.match(failed(await loadAgentSdk(home)).reason, /installed Agent SDK is 0\.3\.300, the dashboard needs 0\.3\.328/);
		writeFileSync(path.join(sdkDir, 'package.json'), JSON.stringify({ version: '0.3.328', main: 'sdk.mjs' }));
		writeFileSync(path.join(sdkDir, 'sdk.mjs'), 'export const notQuery = 1;\n');
		assert.match(failed(await loadAgentSdk(home)).reason, /has no query\(\)/);
		writeFileSync(path.join(home, 'apps', 'server', 'package.json'), '{}');
		assert.match(failed(await loadAgentSdk(home)).reason, /pins no Agent SDK version/);
	});

	test('`claude --version` below the minimum refuses; at or above it passes', async () => {
		const config = path.join(tmp, 'claude-config');
		mkdirSync(config, { recursive: true });
		const env = { PATH: process.env.PATH, HOME: process.env.HOME, CLAUDE_CONFIG_DIR: config, DASHBOARD_CLAUDE_BIN: FAKE_CLAUDE };
		assert.equal(succeeded(await checkClaude(env, '2.1.328')).value, '2.1.328');
		writeFileSync(path.join(config, 'fake-claude.json'), JSON.stringify({ version: '2.1.300' }));
		assert.match(failed(await checkClaude(env, '2.1.328')).reason, /claude 2\.1\.300 is older than 2\.1\.328/);
		assert.match(failed(await checkClaude({ ...env, DASHBOARD_CLAUDE_BIN: path.join(tmp, 'no-such-claude') }, '2.1.328')).reason, /--version` failed/);
	});
});
