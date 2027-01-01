// Loading the optional Agent SDK and checking the user's `claude` before a chat host spawns it.
// The SDK is not a dependency of this repo (see agentSdkPin in packages/core/src/integrations/daemon.ts), so nothing here imports its types:
// the few calls the host makes are typed below, and every message it streams is read as `unknown` and checked field by field.

import { execFile } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { claudeBinary, claudeEnv } from '@agent-planner/core/integrations/claude-env.ts';
import { agentSdkInstallCommand, agentSdkPin, installedAgentSdk } from '@agent-planner/core/integrations/daemon.ts';
import { errorMessage } from '@agent-planner/core/storage/fs-safe.ts';
import { HOME_DIR } from '@agent-planner/core/storage/locations.ts';
import type { Readable, Writable } from 'node:stream';
import type { ChatSandbox } from './sandbox.ts';

// Used only when the installed SDK does not say which `claude` it was built with (Step 0a tested this pair).
export const FALLBACK_MIN_CLAUDE = '2.1.328';

/** A user message on the SDK's input stream. `origin: human` marks text the user sent (the SDK treats an unmarked one as unattributed). */
export interface SdkUserMessage {
	type: 'user';
	message: { role: 'user'; content: string | Record<string, unknown>[] };
	parent_tool_use_id: null;
	uuid: string;
	origin: { kind: 'human' };
}

/** What the SDK hands a custom spawner (`spawnClaudeCodeProcess`). */
export interface SdkSpawnOptions {
	command: string;
	args: string[];
	cwd?: string;
	env: Record<string, string | undefined>;
	signal: AbortSignal;
}

/** The process a custom spawner returns; a node ChildProcess with piped stdio is one. */
export interface SdkSpawnedProcess {
	stdin: Writable;
	stdout: Readable;
	readonly killed: boolean;
	readonly exitCode: number | null;
	kill(signal: NodeJS.Signals): boolean;
	on(event: 'exit', listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown;
	on(event: 'error', listener: (error: Error) => void): unknown;
	once(event: 'exit', listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown;
	once(event: 'error', listener: (error: Error) => void): unknown;
	off(event: 'exit', listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown;
	off(event: 'error', listener: (error: Error) => void): unknown;
}

/** A PreToolUse hook as the SDK calls it: the hook input, the tool use id, an abort signal; it answers with hook output. */
export type SdkHookCallback = (input: unknown, toolUseId: string | undefined, options: { signal: AbortSignal }) => Promise<Record<string, unknown>>;

/** A permission rule: a tool, and the specifier that narrows it (`npm test:*` in `Bash(npm test:*)`). */
export interface SdkPermissionRule {
	toolName: string;
	ruleContent?: string;
}

/** What the SDK passes `canUseTool` beside the tool and its input (the fields the host reads; the rest stays unread). */
export interface SdkPermissionRequest {
	signal: AbortSignal;
	suggestions?: unknown[];
	title?: string;
	displayName?: string;
	description?: string;
	toolUseID?: string;
}

/** `canUseTool`'s answer: allow (with the input to run, and rules to add) or deny with a message to Claude. */
export type SdkPermissionResult =
	| { behavior: 'allow'; updatedInput: Record<string, unknown>; updatedPermissions?: { type: 'addRules'; rules: SdkPermissionRule[]; behavior: 'allow'; destination: 'session' }[] }
	| { behavior: 'deny'; message: string };

export type SdkCanUseTool = (toolName: string, input: Record<string, unknown>, request: SdkPermissionRequest) => Promise<SdkPermissionResult>;

/** The `query()` options the host sets. Never `bypassPermissions`, never `allowDangerouslySkipPermissions` (plan decision 2). */
export interface SdkQueryOptions {
	pathToClaudeCodeExecutable: string;
	spawnClaudeCodeProcess: (options: SdkSpawnOptions) => SdkSpawnedProcess;
	cwd: string;
	env: Record<string, string>;
	systemPrompt: { type: 'preset'; preset: 'claude_code'; append?: string };
	/** Empty for the Brainstorm session: no settings file, so none of their hooks, allow rules or MCP servers. */
	settingSources: ('user' | 'project' | 'local')[];
	includePartialMessages: true;
	extraArgs: Record<string, string | null>;
	sessionId?: string;
	resume?: string;
	permissionMode: 'default' | 'plan' | 'acceptEdits' | 'auto';
	model?: string;
	/** The reasoning effort (the SDK's EffortLevel): only the Brainstorm session sets it, from its fixed list (ask-settings.ts). */
	effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
	/** Tools removed from the session altogether (the Brainstorm session's write and agent tools). */
	disallowedTools?: string[];
	hooks: { PreToolUse: { hooks: SdkHookCallback[]; /** Seconds the hooks may take (the Brainstorm session's host-run commands wait for a command). */ timeout?: number }[] };
	canUseTool: SdkCanUseTool;
	/** Claude Code's sandbox for the session's commands (`sandbox.ts`). */
	sandbox: ChatSandbox;
	/** Extra settings in the flag layer: the ask rules for the user's excluded commands; the Brainstorm session's deny rules for secret files. */
	settings?: { permissions: { ask?: string[]; deny?: string[] } };
}

/** The handle `query()` returns: an async stream of messages plus the controls the host uses. */
export interface SdkQuery extends AsyncIterable<unknown> {
	interrupt(): Promise<unknown>;
	setPermissionMode(mode: string): Promise<void>;
	setModel(model?: string): Promise<void>;
	/** The flag-tier settings overlay; the Brainstorm session sends only `effortLevel` (null puts it back to the model's own). */
	applyFlagSettings?(settings: { effortLevel: 'low' | 'medium' | 'high' | 'xhigh' | 'max' | null }): Promise<void>;
	initializationResult(): Promise<unknown>;
	close(): void;
}

export interface AgentSdk {
	query(params: { prompt: AsyncIterable<SdkUserMessage>; options: SdkQueryOptions }): SdkQuery;
}

/** Why the chat engine cannot start, said to the user as is. */
export type EngineCheck<T> = { ok: true; value: T } | { ok: false; reason: string };

/** The installed SDK, imported from the folder it was found in, when it is the pinned version. */
export async function loadAgentSdk(dashboardDir: string = HOME_DIR): Promise<EngineCheck<{ sdk: AgentSdk; version: string; minimumClaude: string }>> {
	const pin = agentSdkPin(dashboardDir);
	if (!pin) return { ok: false, reason: 'apps/server/package.json pins no Agent SDK version' };
	const installed = installedAgentSdk(dashboardDir);
	const install = `run ${agentSdkInstallCommand(dashboardDir)}`;
	// A plain `bun install` keeps it, but it is never saved to package.json, so a fresh node_modules (or `bun install --force`) leaves it out.
	if (!installed) return { ok: false, reason: `the Agent SDK is not installed (it is installed without saving, so a fresh node_modules or \`bun install --force\` leaves it out): ${install}` };
	if (installed.version !== pin) return { ok: false, reason: `the installed Agent SDK is ${installed.version}, the dashboard needs ${pin}: ${install}` };
	let loaded: unknown;
	try {
		loaded = await import(pathToFileURL(installed.entry).href);
	} catch (err) {
		return { ok: false, reason: `the Agent SDK could not be loaded: ${errorMessage(err).slice(0, 200)}` };
	}
	if (!isAgentSdk(loaded)) return { ok: false, reason: 'the Agent SDK has no query()' };
	return { ok: true, value: { sdk: loaded, version: installed.version, minimumClaude: installed.claudeCodeVersion ?? FALLBACK_MIN_CLAUDE } };
}

function isAgentSdk(value: unknown): value is AgentSdk {
	return typeof value === 'object' && value !== null && 'query' in value && typeof value.query === 'function';
}

/** -1, 0 or 1 for two `x.y.z` versions; a part that is not a number counts as 0. */
export function compareVersions(left: string, right: string): number {
	const parts = (version: string) => version.split('.').map((part) => Number.parseInt(part, 10) || 0);
	const [a, b] = [parts(left), parts(right)];
	for (let at = 0; at < Math.max(a.length, b.length); at += 1) {
		const difference = (a[at] ?? 0) - (b[at] ?? 0);
		if (difference !== 0) return Math.sign(difference);
	}
	return 0;
}

// The SDK runs a script path through the JavaScript runtime and anything else as a program; the version check does the same.
const SCRIPT_RE = /\.(?:m?js|tsx?|jsx)$/;

/** The `claude` command line: [program, ...arguments before the CLI's own]. */
export function claudeCommand(env: NodeJS.ProcessEnv): string[] {
	const binary = claudeBinary(env);
	return SCRIPT_RE.test(binary) ? [process.execPath, binary] : [binary];
}

/** The `claude` path the SDK spawns: DASHBOARD_CLAUDE_BIN as a path, or the bare name found on PATH; null when it is not there. */
export function claudeExecutable(env: NodeJS.ProcessEnv): string | null {
	const binary = claudeBinary(env);
	if (binary.includes('/')) return path.resolve(binary);
	return Bun.which(binary, { PATH: env.PATH ?? '' });
}

/** `claude --version`, run with the same allowlisted environment as the session: the version it prints. */
export function claudeVersion(env: NodeJS.ProcessEnv): Promise<EngineCheck<string>> {
	const [program = 'claude', ...prefix] = claudeCommand(env);
	return new Promise((resolve) => {
		execFile(program, [...prefix, '--version'], { env: claudeEnv(env), timeout: 15000 }, (err, stdout) => {
			const version = /(\d+\.\d+\.\d+)/.exec(String(stdout))?.[1];
			if (version) resolve({ ok: true, value: version });
			else resolve({ ok: false, reason: err ? `\`claude --version\` failed: ${errorMessage(err).slice(0, 200)}` : '`claude --version` printed no version' });
		});
	});
}

/** The CLI check that runs before every spawn: the version, refused below the minimum the SDK pin pairs with. */
export async function checkClaude(env: NodeJS.ProcessEnv, minimum: string): Promise<EngineCheck<string>> {
	const version = await claudeVersion(env);
	if (!version.ok) return version;
	if (compareVersions(version.value, minimum) < 0) return { ok: false, reason: `claude ${version.value} is older than ${minimum}, the oldest the chat engine supports: update Claude Code` };
	return version;
}

/** Whether the switches let the chat engine run: DASHBOARD_HEADLESS=on (off by default, plan decision 5) and DASHBOARD_CHAT not off. */
export function engineSwitch(env: NodeJS.ProcessEnv): EngineCheck<true> {
	if (env.DASHBOARD_CHAT === 'off') return { ok: false, reason: 'the chat is off (DASHBOARD_CHAT=off)' };
	if (env.DASHBOARD_HEADLESS !== 'on') return { ok: false, reason: 'the chat engine is off: set DASHBOARD_HEADLESS=on to turn it on' };
	return { ok: true, value: true };
}

/** Everything a start needs, checked in order: the switches, the SDK, the CLI. */
export async function checkChatEngine(env: NodeJS.ProcessEnv, dashboardDir: string = HOME_DIR): Promise<EngineCheck<{ sdk: AgentSdk; sdkVersion: string; claudeVersion: string }>> {
	const switched = engineSwitch(env);
	if (!switched.ok) return switched;
	const loaded = await loadAgentSdk(dashboardDir);
	if (!loaded.ok) return loaded;
	const claude = await checkClaude(env, loaded.value.minimumClaude);
	if (!claude.ok) return claude;
	return { ok: true, value: { sdk: loaded.value.sdk, sdkVersion: loaded.value.version, claudeVersion: claude.value } };
}
