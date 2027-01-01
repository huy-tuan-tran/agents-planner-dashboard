// The session's argv, its --settings block (Claude Code's sandbox and the tool guard) and its environment: no --bare, no bypass mode, the
// guard on both ports and the grader paths, and an environment from scratch that keeps nothing of the runner's terminal, session or real data
// folder and refuses any data variable outside the sandbox.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, test } from 'bun:test';
import { guardDenial, guardRulesFromArgs } from '@agent-planner/core/domain/dashboard-guard.ts';
import { networkViewPaths, turnNetworkViewOn } from '@agent-planner/core/integrations/network-view.ts';
import { parseJson } from '@agent-planner/test-support/json.ts';
import { refusedEnvName } from '../../../src/addons/harness-eval/case-format.ts';
import { SandboxError, sandboxPaths } from '../../../src/addons/harness-eval/sandbox.ts';
import { EVAL_CALLER, graderPaths, guardCommand, liveNetworkView, sessionArgv, sessionEnv, sessionSettings } from '../../../src/addons/harness-eval/session.ts';
import type { SessionSettings } from '../../../src/addons/harness-eval/session.ts';

const EXPORT = '/home/u/.cache/agent-planner/evals/harness/0123456789abcdef';
const SANDBOX = sandboxPaths('/tmp/harness-eval-abc123');
const NETWORK = { ports: [4174, 4180], addresses: ['192.168.1.20'], files: ['/home/u/.config/agent-planner/network-view.json', '/home/u/.config/agent-planner/network-view.token'] };
const targets = { bun: '/opt/bun/bin/bun', exportDir: EXPORT, standInPort: 51234, denyPaths: ['/repo/skills', '/repo/skills/agent-planner/evals/case-1', 'skills/agent-planner/evals'], denyWrites: ['/tmp/harness-eval-abc123/project/.claude'], network: NETWORK };
const settings = sessionSettings(targets);
const argvOf = (overrides: Partial<Parameters<typeof sessionArgv>[0]> = {}) => sessionArgv({ prompt: 'fix the review item', model: 'haiku', maxTurns: 40, sessionId: 'S-1', tools: ['Read', 'Bash'], settings, ...overrides });
const after = (argv: string[], name: string) => argv[argv.indexOf(name) + 1];

describe('sessionArgv', () => {
	test('follows the spike: the prompt after -p, stream-json with hook events, project settings only, the case tools, dontAsk, the settings last', () => {
		const argv = argvOf();
		assert.deepEqual(argv.slice(0, 2), ['-p', 'fix the review item']);
		assert.equal(after(argv, '--model'), 'haiku');
		assert.ok(!argv.includes('--max-budget-usd'));
		assert.equal(after(argv, '--max-turns'), '40');
		assert.equal(after(argv, '--output-format'), 'stream-json');
		for (const flag of ['--verbose', '--include-hook-events', '--strict-mcp-config']) assert.ok(argv.includes(flag), flag);
		assert.equal(after(argv, '--session-id'), 'S-1');
		assert.equal(after(argv, '--setting-sources'), 'project,local');
		assert.equal(after(argv, '--tools'), 'Read,Bash');
		assert.equal(after(argv, '--allowedTools'), 'Read,Bash');
		assert.equal(after(argv, '--permission-mode'), 'dontAsk');
		assert.deepEqual(parseJson<SessionSettings>(argv.at(-1) ?? ''), settings);
	});

	test('never --bare, never a bypass mode, never --dangerously-skip-permissions', () => {
		const argv = argvOf();
		assert.ok(!argv.includes('--bare'));
		assert.ok(!argv.some((arg) => /bypass|dangerously/i.test(arg) && arg !== argv.at(-1)));
		assert.ok(!argv.includes('--resume'));
	});

	test('a later turn resumes the session; a prompt starting with a dash is not read as a flag; no tools means no --allowedTools', () => {
		const resumed = argvOf({ resume: true });
		assert.equal(after(resumed, '--resume'), 'S-1');
		assert.ok(!resumed.includes('--session-id'));
		assert.equal(argvOf({ prompt: '--help me' })[1], ' --help me');
		const none = argvOf({ tools: [] });
		assert.equal(after(none, '--tools'), '');
		assert.ok(!none.includes('--allowedTools'));
	});
});

describe('sessionSettings', () => {
	test('the sandbox is on with no way out and no localhost', () => {
		assert.deepEqual(settings.sandbox, { enabled: true, allowUnsandboxedCommands: false, network: { allowLocalBinding: false, deniedDomains: ['localhost', '*.localhost', '192.168.1.20'] }, filesystem: { denyRead: NETWORK.files, denyWrite: [...targets.denyWrites, ...NETWORK.files] } });
	});

	test('one PreToolUse hook for every tool runs the export\'s tool-guard.ts on the live port, the stand-in port, the grader paths and the runner CLI', () => {
		const [entry] = settings.hooks.PreToolUse;
		assert.equal(entry?.matcher, '*');
		const command = entry?.hooks[0]?.command ?? '';
		assert.equal(command, guardCommand(targets));
		const words = [...command.matchAll(/'([^']*)'|(\S+)/g)].map((match) => match[1] ?? match[2] ?? '');
		assert.deepEqual(words.slice(0, 3), ['cd', EXPORT, '&&'], 'it runs from the export, never from the project (bunfig.toml, .env)');
		assert.deepEqual(words.slice(3, 5), ['/opt/bun/bin/bun', path.join(EXPORT, 'apps', 'hooks', 'tool-guard.ts')]);
		assert.deepEqual(guardRulesFromArgs(words.slice(5)), { port: 4173, ports: [51234, 4174, 4180], denyPaths: [...targets.denyPaths, ...NETWORK.files], denyClis: ['harness-eval.ts'], denyWrites: [...targets.denyWrites, ...NETWORK.files], caller: EVAL_CALLER });
	});

	test('the settings survive a JSON round trip unchanged (they go through --settings as text)', () => {
		assert.deepEqual(parseJson<SessionSettings>(JSON.stringify(settings)), settings);
	});
});

describe('graderPaths', () => {
	test('the repo skills folder, the evals folder, the case folder, the runner code and the evals tail', () => {
		const paths = graderPaths({ repoRoot: '/repo', exportDir: EXPORT, evalsDir: '/elsewhere/evals', caseDir: '/elsewhere/evals/case-1' });
		for (const expected of ['/repo/skills', '/elsewhere/evals', '/elsewhere/evals/case-1', '/repo/apps/cli/src/addons/harness-eval', `${EXPORT}/apps/cli/src/addons/harness-eval`, 'skills/agent-planner/evals']) assert.ok(paths.includes(expected), expected);
		assert.ok(!paths.some((entry) => entry.startsWith(`${EXPORT}/skills`)), 'the export\'s skill stays readable');
		assert.ok(!paths.includes('/repo/apps/cli'), 'the dashboard CLIs stay runnable');
	});
});

describe('sessionEnv', () => {
	const source = {
		PATH: '/usr/local/bin:/usr/bin',
		HOME: '/home/u',
		USER: 'u',
		LANG: 'en_US.UTF-8',
		ANTHROPIC_MODEL: 'x',
		CLAUDE_CONFIG_DIR: '/home/u/.claude-alt',
		ORCA_TERMINAL_HANDLE: 'term_1',
		ORCA_PANE_KEY: 'p',
		TMUX: '/tmp/tmux-1/default',
		TMUX_PANE: '%1',
		HERDR_PANE: 'w1:p1',
		CLAUDE_CODE_SESSION_ID: 'parent-session',
		CLAUDE_PROJECT_DIR: '/real/project',
		AGENT_PLANNER_DATA: '/real/project/.agents/dashboard',
		AGENT_PLANNER_HOME: '/real/repo',
		AGENT_PLANNER_REGISTRY: '/home/u/.config/agent-planner/dashboards.json',
		DASHBOARD_PLANS_BASE: '/real/project/.agents/dashboard',
		DASHBOARD_PORT: '4173',
	};
	const env = sessionEnv({ source, sandbox: SANDBOX, exportDir: EXPORT, standInPort: 51234, caseEnv: { FAKE_MODE: 'never', DASHBOARD_TRANSPORT: 'orca' } });

	test('drops the terminal, the parent session and the real data folder; keeps the login and the basics', () => {
		for (const name of ['ORCA_TERMINAL_HANDLE', 'ORCA_PANE_KEY', 'TMUX', 'TMUX_PANE', 'HERDR_PANE', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_PROJECT_DIR', 'DASHBOARD_PLANS_BASE']) assert.equal(env[name], undefined, name);
		assert.equal(env.HOME, '/home/u');
		assert.equal(env.ANTHROPIC_MODEL, 'x');
		assert.equal(env.CLAUDE_CONFIG_DIR, '/home/u/.claude-alt');
	});

	test('the session runs a plain bash, not the user\'s shell, and a case cannot change it', () => {
		const withShell = sessionEnv({ source: { ...source, SHELL: '/bin/zsh' }, sandbox: SANDBOX, exportDir: EXPORT, standInPort: 51234, caseEnv: { FAKE_MODE: 'never' } });
		assert.equal(withShell.CLAUDE_CODE_SHELL, '/bin/bash');
		assert.equal(withShell.SHELL, '/bin/bash');
		assert.equal(env.CLAUDE_CODE_SHELL, '/bin/bash');
	});

	test('the sandbox\'s own: the export, the data folder, the list of dashboards, the stand-in port, the fakes first in PATH, the embedder and worker off, the case env', () => {
		assert.equal(env.AGENT_PLANNER_HOME, EXPORT);
		assert.equal(env.AGENT_PLANNER_DATA, SANDBOX.dataDir);
		assert.equal(env.AGENT_PLANNER_REGISTRY, SANDBOX.registry);
		assert.equal(env.DASHBOARD_PORT, '51234');
		assert.equal(env.PATH, `${SANDBOX.fakesDir}${path.delimiter}/usr/local/bin:/usr/bin`);
		assert.equal(env.DASHBOARD_EMBEDDER, 'off');
		assert.equal(env.DASHBOARD_LIBRARY_WORKER, 'off');
		assert.equal(env.FAKE_MODE, 'never');
		assert.equal(env.DASHBOARD_TRANSPORT, 'orca');
	});

	test('improve.ts propose from a session can only reach the attempt\'s own data folder: the real one is dropped and a case cannot name another', () => {
		assert.equal(env.DASHBOARD_IMPROVEMENTS_DATA, SANDBOX.dataDir);
		const withReal = sessionEnv({ source: { ...source, DASHBOARD_IMPROVEMENTS_DATA: '/real/project/.agents/dashboard' }, sandbox: SANDBOX, exportDir: EXPORT, standInPort: 51234 });
		assert.equal(withReal.DASHBOARD_IMPROVEMENTS_DATA, SANDBOX.dataDir);
		assert.equal(refusedEnvName('DASHBOARD_IMPROVEMENTS_DATA'), 'DASHBOARD_IMPROVEMENTS_DATA is owned by the runner');
	});

	test('refuses a data folder outside the sandbox, and a case variable the runner owns', () => {
		const leaky = { ...SANDBOX, dataDir: '/real/project/.agents/dashboard' };
		assert.throws(() => sessionEnv({ source, sandbox: leaky, exportDir: EXPORT, standInPort: 51234 }), (err: unknown) => err instanceof SandboxError && /AGENT_PLANNER_DATA=\/real\/project/.test(err.message));
		const outsideRegistry = { ...SANDBOX, registry: '/home/u/.config/agent-planner/dashboards.json' };
		assert.throws(() => sessionEnv({ source, sandbox: outsideRegistry, exportDir: EXPORT, standInPort: 51234 }), SandboxError);
		assert.throws(() => sessionEnv({ source, sandbox: SANDBOX, exportDir: EXPORT, standInPort: 51234, caseEnv: { DASHBOARD_PLANS_BASE: '/real' } }), /owned by the runner/);
	});
});

describe('the project\'s .claude/ is closed to writes', () => {
	test('the sandbox denies Bash writes there and the guard denies the file tools', () => {
		assert.deepEqual(settings.sandbox.filesystem.denyWrite, ['/tmp/harness-eval-abc123/project/.claude', ...NETWORK.files]);
		assert.ok(guardCommand(targets).includes("'--deny-write' '/tmp/harness-eval-abc123/project/.claude'") || guardCommand(targets).includes('--deny-write /tmp/harness-eval-abc123/project/.claude'), guardCommand(targets));
	});
});

describe('the live network view', () => {
	test('liveNetworkView reads the runner\'s own list folder: the default port and the one its setting names, both files', () => {
		const root = mkdtempSync(path.join(tmpdir(), 'eval-network-'));
		try {
			const env = { AGENT_PLANNER_REGISTRY: path.join(root, 'dashboards.json') };
			assert.deepEqual(liveNetworkView(env).ports, [4174], 'off: the default port still guarded');
			turnNetworkViewOn({ host: null, port: 4190, mode: 'full', allowPublic: false, server: { pid: 1, nonce: 'a'.repeat(32) } }, env);
			const live = liveNetworkView(env);
			assert.deepEqual(live.ports, [4174, 4190]);
			for (const file of Object.values(networkViewPaths(env))) assert.ok(live.files.includes(file), file);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	test('sessionSettings without targets guards the live one; the guard it builds denies its port, its token and its files', () => {
		const defaulted = sessionSettings({ ...targets, network: undefined });
		const live = liveNetworkView();
		assert.deepEqual(defaulted.sandbox.filesystem.denyRead, [...live.files]);
		const words = [...(defaulted.hooks.PreToolUse[0]?.hooks[0]?.command ?? '').matchAll(/'([^']*)'|(\S+)/g)].map((match) => match[1] ?? match[2] ?? '');
		const rules = guardRulesFromArgs(words.slice(5));
		assert.ok(!('problem' in rules), 'the flags parse');
		if ('problem' in rules) return;
		const token = defaulted.sandbox.filesystem.denyRead.find((file) => file.endsWith('network-view.token')) ?? '';
		assert.match(guardDenial('Read', { file_path: token }, rules) ?? '', /may not read/);
		assert.match(guardDenial('Bash', { command: `cat ${token}` }, rules) ?? '', /may not read/);
		assert.match(guardDenial('Bash', { command: 'curl http://192.168.1.20:4174/api/chat/send' }, rules) ?? '', /port \(4174\)/);
		assert.match(guardDenial('Write', { file_path: token, content: 'x' }, rules) ?? '', /may not write under/);
	});
});
