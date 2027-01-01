#!/usr/bin/env bun
// Stand-in for `claude` in tests (DASHBOARD_CLAUDE_BIN points at it). The chat host drives it through the real Agent SDK, so it speaks the
// stream-json protocol the SDK spawns it with: control requests both ways, a replay of each user message, stream events, assistant
// messages, results and session state events. It writes the transcript and ~/.claude/sessions/<pid>.json the way `claude` does.
//
// The child gets only the allowlisted environment (packages/core/src/integrations/claude-env.ts), so a FAKE_* variable would never reach
// it: its behaviour comes from <CLAUDE_CONFIG_DIR>/fake-claude.json and every call is logged to <CLAUDE_CONFIG_DIR>/fake-claude.log
// (one JSON object per line). Settings (all optional):
//   version    what `--version` prints (default 2.1.328)
//   deltaMs    the gap between two stream deltas (default 5)
// The first word of each user message picks what the turn does:
//   (anything else)       a streamed reply "echo: <text>"
//   slow <text>           the same reply, one short delta every 60 ms, so a test can interrupt it mid-stream
//   tool <name> <json>    a tool call: the PreToolUse hooks are asked first, then the call gets its result or the hook's denial
//   ask <name> <json>     a tool call that needs permission: after the hooks, a can_use_tool request (a Bash command comes with rule
//                         suggestions and a title); the answer is logged as `permission`, and an interrupt cancels the request; an
//                         allowed ExitPlanMode leaves plan mode as Claude Code does: the mode becomes default, reported by system/status
//   mode <name>           Claude changes its own mode (EnterPlanMode, or anything else): system/status reports <name>, whatever it is
//   crash                 exits 3 at once, mid-turn
import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { randomUUID } from 'node:crypto';

const argv = process.argv.slice(2);
const configDir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
const logFile = path.join(configDir, 'fake-claude.log');
const log = (entry) => {
	mkdirSync(configDir, { recursive: true });
	appendFileSync(logFile, `${JSON.stringify(entry)}\n`);
};
let settings = {};
try {
	settings = JSON.parse(readFileSync(path.join(configDir, 'fake-claude.json'), 'utf8'));
} catch {
	// no settings: the defaults
}
const VERSION = settings.version || '2.1.328';
const DELTA_MS = Number(settings.deltaMs ?? 5);

if (argv.includes('--version')) {
	log({ version: VERSION });
	console.log(`${VERSION} (Claude Code)`);
	process.exit(0);
}

const flag = (name) => {
	const joined = argv.find((arg) => arg.startsWith(`--${name}=`));
	if (joined) return joined.slice(name.length + 3);
	const at = argv.indexOf(`--${name}`);
	return at === -1 ? undefined : argv[at + 1];
};
const sessionId = flag('session-id') || flag('resume') || randomUUID();
const replayUserMessages = argv.includes('--replay-user-messages');
let permissionMode = flag('permission-mode') || 'default';
let model = flag('model') || 'fake-sonnet';
const cwd = process.cwd();
log({ start: { argv, cwd, pid: process.pid, envNames: Object.keys(process.env).sort(), headless: process.env.DASHBOARD_HEADLESS_SESSION ?? null, emitsState: process.env.CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS ?? null } });

// ~/.claude/sessions/<pid>.json: how the chat host (and Claude Code itself) sees which process holds a session.
const sessionsDir = path.join(configDir, 'sessions');
const sessionFile = path.join(sessionsDir, `${process.pid}.json`);
mkdirSync(sessionsDir, { recursive: true });
writeFileSync(sessionFile, JSON.stringify({ pid: process.pid, sessionId, cwd, startedAt: Date.now(), version: VERSION, kind: 'interactive', entrypoint: process.env.CLAUDE_CODE_ENTRYPOINT || 'cli' }));
process.on('exit', () => rmSync(sessionFile, { force: true }));

const projectDir = path.join(configDir, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'));
const transcript = path.join(projectDir, `${sessionId}.jsonl`);
mkdirSync(projectDir, { recursive: true });
const record = (entry) => appendFileSync(transcript, `${JSON.stringify({ ...entry, sessionId, timestamp: new Date().toISOString(), cwd })}\n`);

const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const emit = (message) => send({ ...message, session_id: sessionId, uuid: message.uuid ?? randomUUID() });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let hookMatchers = {};
let costUsd = 0;
let lastResultAborted = false;
let running = false;
let interrupted = false;
const interruptWaiters = new Set();
const queue = [];
let nextRequest = 0;
const pendingResponses = new Map();

function request(subtype, fields) {
	return requestWithId(subtype, fields).reply;
}

function requestWithId(subtype, fields) {
	const requestId = `fake-${++nextRequest}`;
	send({ type: 'control_request', request_id: requestId, request: { subtype, ...fields } });
	return { requestId, reply: new Promise((resolve) => pendingResponses.set(requestId, resolve)) };
}

function answerControl(message) {
	const { subtype } = message.request;
	log({ control: subtype, request: message.request });
	let response = {};
	if (subtype === 'initialize') {
		hookMatchers = message.request.hooks ?? {};
		response = {
			commands: [
				{ name: 'compact', description: 'Clear conversation history but keep a summary', argumentHint: '<optional instructions>', builtin: true },
				{ name: 'agent-planner', description: 'The dashboard skill', argumentHint: '' },
			],
			agents: [],
			output_style: 'default',
			available_output_styles: ['default'],
			models: [
				{ value: 'default', displayName: 'Default', description: 'The default model', supportsAutoMode: true },
				{ value: 'fake-sonnet', displayName: 'Fake Sonnet', description: 'A test model', supportsAutoMode: true },
				{ value: 'fake-haiku', displayName: 'Fake Haiku', description: 'A test model without auto mode', supportsAutoMode: false },
			],
			account: { email: 'someone@example.com', organization: 'Example Org', subscriptionType: 'Claude Team', apiProvider: 'firstParty' },
			claude_code_version: VERSION,
		};
	} else if (subtype === 'interrupt') {
		interrupted = true;
		for (const wake of interruptWaiters) wake();
		response = { still_queued: [] };
	} else if (subtype === 'set_permission_mode') {
		permissionMode = message.request.mode;
	} else if (subtype === 'set_model') {
		model = message.request.model ?? 'fake-sonnet';
	}
	send({ type: 'control_response', response: { subtype: 'success', request_id: message.request_id, response } });
}

function systemInit() {
	emit({ type: 'system', subtype: 'init', apiKeySource: 'none', claude_code_version: VERSION, cwd, tools: ['Bash', 'Read', 'Edit'], mcp_servers: [], model, permissionMode, slash_commands: ['compact', 'agent-planner'], output_style: 'default', skills: ['agent-planner'], plugins: [] });
}

const sessionState = (state) => emit({ type: 'system', subtype: 'session_state_changed', state });

// What real `claude` sends when its mode changes inside the session, as a plan approval showed (2026-11-23): `status` null, the new mode.
function reportMode(mode) {
	permissionMode = mode;
	emit({ type: 'system', subtype: 'status', status: null, permissionMode });
}

function result(text, aborted) {
	costUsd += 0.01;
	lastResultAborted = aborted;
	const common = { duration_ms: 10, duration_api_ms: 8, num_turns: 1, stop_reason: aborted ? null : 'end_turn', total_cost_usd: costUsd, usage: { input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }, modelUsage: {}, permission_denials: [] };
	if (aborted) emit({ type: 'result', subtype: 'error_during_execution', is_error: true, errors: [], terminal_reason: 'aborted_streaming', ...common });
	else emit({ type: 'result', subtype: 'success', is_error: false, result: text, terminal_reason: 'completed', ...common });
}

// One assistant message streamed as one text block, then written whole. Returns false when an interrupt cut it short.
async function streamText(text, { slow = false } = {}) {
	const messageId = `msg_${randomUUID().slice(0, 12)}`;
	const event = (payload) => emit({ type: 'stream_event', event: payload, parent_tool_use_id: null });
	event({ type: 'message_start', message: { id: messageId, type: 'message', role: 'assistant', model, content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 0 } } });
	event({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
	const step = slow ? 4 : 16;
	for (let at = 0; at < text.length; at += step) {
		if (interrupted) return false;
		event({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: text.slice(at, at + step) } });
		await sleep(slow ? 60 : DELTA_MS);
	}
	if (interrupted) return false;
	event({ type: 'content_block_stop', index: 0 });
	const message = { id: messageId, type: 'message', role: 'assistant', model, content: [{ type: 'text', text }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } };
	const uuid = randomUUID();
	record({ type: 'assistant', uuid, message });
	emit({ type: 'assistant', message, parent_tool_use_id: null, uuid });
	event({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } });
	event({ type: 'message_stop' });
	return true;
}

// The PreToolUse hooks the SDK registered at initialize, asked in order; the first deny wins.
async function preToolUse(toolName, toolInput, toolUseId) {
	for (const matcher of hookMatchers.PreToolUse ?? []) {
		if (matcher.matcher && !new RegExp(`^(?:${matcher.matcher})$`).test(toolName)) continue;
		for (const callbackId of matcher.hookCallbackIds ?? []) {
			const reply = await request('hook_callback', { callback_id: callbackId, input: { hook_event_name: 'PreToolUse', session_id: sessionId, transcript_path: transcript, cwd, permission_mode: permissionMode, tool_name: toolName, tool_input: toolInput, tool_use_id: toolUseId }, tool_use_id: toolUseId });
			const decision = reply?.response?.hookSpecificOutput;
			log({ hook: { tool: toolName, decision: decision?.permissionDecision ?? 'none', reason: decision?.permissionDecisionReason ?? null } });
			if (decision?.permissionDecision === 'deny') return { denied: true, reason: decision.permissionDecisionReason || 'denied by a hook' };
		}
	}
	return { denied: false };
}

async function toolTurn(rest) {
	const space = rest.indexOf(' ');
	const toolName = space === -1 ? rest : rest.slice(0, space);
	let toolInput = {};
	try {
		toolInput = space === -1 ? {} : JSON.parse(rest.slice(space + 1));
	} catch {
		toolInput = { raw: rest.slice(space + 1) };
	}
	const toolUseId = `toolu_${randomUUID().replace(/-/g, '').slice(0, 20)}`;
	const message = { id: `msg_${randomUUID().slice(0, 12)}`, type: 'message', role: 'assistant', model, content: [{ type: 'tool_use', id: toolUseId, name: toolName, input: toolInput }], stop_reason: 'tool_use', usage: { input_tokens: 1, output_tokens: 1 } };
	const uuid = randomUUID();
	record({ type: 'assistant', uuid, message });
	emit({ type: 'assistant', message, parent_tool_use_id: null, uuid });
	const { denied, reason } = await preToolUse(toolName, toolInput, toolUseId);
	const content = [{ type: 'tool_result', tool_use_id: toolUseId, content: denied ? reason : `ran ${toolName}`, is_error: denied }];
	const resultUuid = randomUUID();
	record({ type: 'user', uuid: resultUuid, message: { role: 'user', content } });
	emit({ type: 'user', message: { role: 'user', content }, parent_tool_use_id: null, uuid: resultUuid });
	return streamText(denied ? 'the tool was denied' : 'the tool ran');
}

// What Claude Code suggests for a Bash command: allow its first word, allow Bash bare, deny rm, and a mode change (only the first may be kept).
function suggestionsFor(toolName, toolInput) {
	if (toolName !== 'Bash' || typeof toolInput.command !== 'string') return [];
	const word = toolInput.command.trim().split(/\s+/)[0] || 'true';
	return [
		{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: `${word}:*` }], behavior: 'allow', destination: 'localSettings' },
		{ type: 'addRules', rules: [{ toolName: 'Bash' }], behavior: 'allow', destination: 'localSettings' },
		{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'rm:*' }], behavior: 'deny', destination: 'localSettings' },
		{ type: 'setMode', mode: 'acceptEdits', destination: 'session' },
	];
}

async function askTurn(rest) {
	const space = rest.indexOf(' ');
	const toolName = space === -1 ? rest : rest.slice(0, space);
	let toolInput = {};
	try {
		toolInput = space === -1 ? {} : JSON.parse(rest.slice(space + 1));
	} catch {
		toolInput = { raw: rest.slice(space + 1) };
	}
	const toolUseId = `toolu_${randomUUID().replace(/-/g, '').slice(0, 20)}`;
	const message = { id: `msg_${randomUUID().slice(0, 12)}`, type: 'message', role: 'assistant', model, content: [{ type: 'tool_use', id: toolUseId, name: toolName, input: toolInput }], stop_reason: 'tool_use', usage: { input_tokens: 1, output_tokens: 1 } };
	const uuid = randomUUID();
	record({ type: 'assistant', uuid, message });
	emit({ type: 'assistant', message, parent_tool_use_id: null, uuid });
	const hook = await preToolUse(toolName, toolInput, toolUseId);
	let outcome = hook.denied ? { behavior: 'deny', message: hook.reason } : null;
	if (!outcome) {
		sessionState('requires_action');
		const title = toolName === 'Bash' && typeof toolInput.command === 'string' ? `Claude wants to run ${toolInput.command}` : undefined;
		const asked = requestWithId('can_use_tool', { tool_name: toolName, input: toolInput, permission_suggestions: suggestionsFor(toolName, toolInput), tool_use_id: toolUseId, ...(title && { title }) });
		let wake;
		const cut = new Promise((resolve) => {
			wake = resolve;
			interruptWaiters.add(resolve);
		});
		const reply = await Promise.race([asked.reply, cut]);
		interruptWaiters.delete(wake);
		if (interrupted) {
			send({ type: 'control_cancel_request', request_id: asked.requestId });
			log({ permission: { tool: toolName, cancelled: true } });
			return false;
		}
		const result = reply?.response ?? {};
		log({ permission: { tool: toolName, behavior: result.behavior ?? null, updatedInput: result.updatedInput ?? null, updatedPermissions: result.updatedPermissions ?? null, message: result.message ?? null } });
		outcome = result;
		sessionState('running');
		if (toolName === 'ExitPlanMode' && result.behavior === 'allow' && permissionMode === 'plan') reportMode('default');
	}
	const allowed = outcome.behavior === 'allow';
	const content = [{ type: 'tool_result', tool_use_id: toolUseId, content: allowed ? `ran ${toolName}` : outcome.message || 'denied', is_error: !allowed }];
	const resultUuid = randomUUID();
	record({ type: 'user', uuid: resultUuid, message: { role: 'user', content } });
	emit({ type: 'user', message: { role: 'user', content }, parent_tool_use_id: null, uuid: resultUuid });
	return streamText(allowed ? 'the tool ran' : 'the tool was denied');
}

async function runTurn(message) {
	running = true;
	interrupted = false;
	const content = message.message?.content;
	const text = typeof content === 'string' ? content : Array.isArray(content) ? content.filter((block) => block.type === 'text').map((block) => block.text).join('\n') : '';
	record({ type: 'user', uuid: message.uuid ?? randomUUID(), message: { role: 'user', content } });
	if (replayUserMessages) emit({ type: 'user', message: message.message, parent_tool_use_id: null, uuid: message.uuid ?? randomUUID(), isReplay: true });
	systemInit();
	sessionState('running');
	log({ turn: { text, uuid: message.uuid ?? null, images: Array.isArray(content) ? content.filter((block) => block.type === 'image').length : 0 } });
	const [word, ...restWords] = text.split(' ');
	if (word === 'crash') {
		log({ exit: 3 });
		process.exit(3);
	}
	let finished;
	if (word === 'tool') finished = await toolTurn(restWords.join(' '));
	else if (word === 'ask') finished = await askTurn(restWords.join(' '));
	else if (word === 'mode') {
		reportMode(restWords[0] ?? 'default');
		finished = await streamText(`mode: ${permissionMode}`);
	} else if (word === 'slow') finished = await streamText(`echo: ${restWords.join(' ')}`, { slow: true });
	else finished = await streamText(`echo: ${text}`);
	if (finished) result('done', false);
	else {
		record({ type: 'user', uuid: randomUUID(), message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] } });
		result('', true);
	}
	sessionState('idle');
	running = false;
	const next = queue.shift();
	if (next) void runTurn(next);
}

const lines = readline.createInterface({ input: process.stdin });
lines.on('line', (line) => {
	let message;
	try {
		message = JSON.parse(line);
	} catch {
		return;
	}
	if (message.type === 'control_request') answerControl(message);
	else if (message.type === 'control_response') {
		const resolve = pendingResponses.get(message.response?.request_id);
		pendingResponses.delete(message.response?.request_id);
		resolve?.(message.response);
	} else if (message.type === 'user') {
		if (running) {
			queue.push(message);
			log({ queued: { uuid: message.uuid ?? null } });
		} else void runTurn(message);
	}
});
// Claude Code exits 1 when its input closes right after an interrupted turn (Step 0a), and 0 otherwise.
lines.on('close', async () => {
	while (running) await sleep(10);
	const code = lastResultAborted ? 1 : 0;
	log({ exit: code });
	process.exit(code);
});
