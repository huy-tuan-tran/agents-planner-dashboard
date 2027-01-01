// A dashboard's environment and switches (apps/server/src/switches.ts). A process started for a dashboard gets its folders whatever this server
// inherited from the project that started it; a dashboard on the machine server reads its switches from its own daemon-settings.json (plan
// j-one-port decision D7), and single mode's dashboard from this process's environment, as before.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, test } from 'bun:test';
import { writeSetting } from '@agent-planner/core/integrations/daemon.ts';
import { dataDir } from '@agent-planner/core/storage/locations.ts';
import { homeRepo } from '@agent-planner/core/storage/project-repos.ts';
import { runtimeDir } from '@agent-planner/core/storage/runtime-dir.ts';
import { PORT } from '../../src/config.ts';
import { createDashboardContext, type DashboardContext } from '../../src/context.ts';
import { chatEnabled, chatEngineOn, dashboardEnv, nudgeEnabled, peerPollMs, sessionStartEnabled, switchEnv, transportModeOf } from '../../src/switches.ts';

const folders: string[] = [];
afterAll(() => {
	for (const folder of folders) rmSync(folder, { recursive: true, force: true });
});
const saved = { ...process.env };
afterEach(() => {
	for (const name of Object.keys(process.env)) if (!(name in saved)) delete process.env[name];
	Object.assign(process.env, saved);
});

function dashboard(name: string, options: { stateDir?: string; switchesFromEnv?: boolean } = {}): DashboardContext {
	const repoRoot = mkdtempSync(path.join(os.tmpdir(), `switches-${name}-`));
	folders.push(repoRoot);
	const data = path.join(repoRoot, '.agents', 'dashboard');
	return createDashboardContext({ name, dataDir: data, stateDir: options.stateDir ?? path.join(data, '.runtime'), repoRoot }, { switchesFromEnv: options.switchesFromEnv ?? false });
}

test("dashboardEnv: the dashboard's folders and the server's port, never the folders this server inherited", () => {
	const b = dashboard('b');
	const polluted: NodeJS.ProcessEnv = { PATH: '/bin', AGENT_PLANNER_DATA: '/elsewhere/data', AGENT_PLANNER_PROJECT: '/elsewhere', CLAUDE_PROJECT_DIR: '/elsewhere', DASHBOARD_PLANS_BASE: '/elsewhere/data', DASHBOARD_DATA_DIR: '/elsewhere/data', DASHBOARD_REPO_ROOT: '/elsewhere', DASHBOARD_HOOK_STATE_DIR: '/elsewhere/runtime', DASHBOARD_PORT: '4999' };
	const env = dashboardEnv(b, polluted);
	assert.equal(env.PATH, '/bin', 'the rest passes');
	assert.equal(dataDir(env), b.dataDir);
	assert.equal(runtimeDir(env), b.stateDir, 'its .runtime/: the embedder socket and the chat hosts are its own');
	assert.equal(homeRepo(env), b.repoRoot);
	assert.equal(env.DASHBOARD_PORT, String(PORT));
	for (const name of ['CLAUDE_PROJECT_DIR', 'DASHBOARD_PLANS_BASE', 'DASHBOARD_DATA_DIR', 'DASHBOARD_REPO_ROOT', 'DASHBOARD_HOOK_STATE_DIR']) assert.equal(env[name], undefined, name);
	const moved = dashboard('single', { stateDir: path.join(os.tmpdir(), 'elsewhere-runtime'), switchesFromEnv: true });
	assert.equal(dashboardEnv(moved, polluted).DASHBOARD_HOOK_STATE_DIR, moved.stateDir, "a state folder outside the data folder is passed on (single mode's test knob)");
});

test("on the machine server a dashboard's switches come from its own settings, whatever this process's environment says", () => {
	Object.assign(process.env, { DASHBOARD_NUDGE: 'off', DASHBOARD_HEADLESS: 'off', DASHBOARD_TRANSPORT: 'herdr', DASHBOARD_PEER_POLL_MS: '2000', DASHBOARD_CHAT: 'off', DASHBOARD_SESSION_START: 'off' });
	const a = dashboard('a');
	const b = dashboard('b');
	writeSetting(b.stateDir, 'headless', 'on');
	writeSetting(b.stateDir, 'nudge', 'off');
	writeSetting(b.stateDir, 'transport', 'tmux');
	writeSetting(b.stateDir, 'peer-poll-ms', '5000');
	writeSetting(b.stateDir, 'claude-bin', '/opt/fake/claude-x');
	assert.deepEqual([nudgeEnabled(a), chatEnabled(a), chatEngineOn(a), sessionStartEnabled(a), transportModeOf(a), peerPollMs(a)], [true, true, false, true, 'auto', 10000], "a has no settings: every default, none of this process's switches");
	assert.deepEqual([nudgeEnabled(b), chatEnabled(b), chatEngineOn(b), sessionStartEnabled(b), transportModeOf(b), peerPollMs(b)], [false, true, true, true, 'tmux', 5000]);
	assert.equal(switchEnv(b).DASHBOARD_CLAUDE_BIN, '/opt/fake/claude-x');
	assert.equal(dashboardEnv(b).DASHBOARD_HEADLESS, 'on', 'a process started for b gets its switches too');
	assert.equal(dashboardEnv(a).DASHBOARD_HEADLESS, undefined);
});

test("single mode's dashboard reads its switches from this process's environment, as before", () => {
	Object.assign(process.env, { DASHBOARD_NUDGE: 'off', DASHBOARD_TRANSPORT: 'orca', DASHBOARD_PEER_POLL_MS: '2000' });
	const single = dashboard('', { switchesFromEnv: true });
	writeSetting(single.stateDir, 'nudge', 'on');
	assert.deepEqual([nudgeEnabled(single), transportModeOf(single), peerPollMs(single)], [false, 'orca', 2000]);
});

test("a claude-bin inside the dashboard's own repo or data folder is not used: its settings file lives there", () => {
	const b = dashboard('b');
	writeSetting(b.stateDir, 'claude-bin', path.join(b.repoRoot, 'tools', 'claude'));
	assert.equal(switchEnv(b).DASHBOARD_CLAUDE_BIN, undefined, 'a script the repo could ship');
	writeSetting(b.stateDir, 'claude-bin', path.join(b.dataDir, 'claude'));
	assert.equal(switchEnv(b).DASHBOARD_CLAUDE_BIN, undefined);
	writeSetting(b.stateDir, 'claude-bin', '/opt/claude/bin/claude');
	assert.equal(switchEnv(b).DASHBOARD_CLAUDE_BIN, '/opt/claude/bin/claude', 'a path outside both is kept');
});
