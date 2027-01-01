// The chat engine's parts of packages/core/src/integrations/daemon.ts: the optional Agent SDK (its pin, finding it installed, what
// `daemon.ts up` runs), the chat hosts' owner keys, and clearing a crashed chat host's pid from the registry when its socket refuses a connection.
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { AGENT_SDK_PACKAGE, agentSdkInstallArgs, agentSdkInstallCommand, agentSdkPin, chatHostAccepts, chatHostKey, chatHostOwner, chatHostSocket, clearStaleChatHosts, installedAgentSdk, legacyChatHostKey, legacyChatHostRefusal, setupSteps, socketAccepts, socketState, writeSetting } from '@agent-planner/core/integrations/daemon.ts';
import { readRegistry } from '@agent-planner/core/storage/sessions.ts';
import { writeTestRegistry } from '@agent-planner/test-support/registry.ts';
import { defined } from '@agent-planner/test-support/values.ts';
import { parseJson } from '@agent-planner/test-support/json.ts';

const tmp = mkdtempSync(path.join(tmpdir(), 'daemon-chat-engine-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const PIN = '0.3.328';

function dashboardHome(name: string, serverManifest: unknown = { chatEngineDependencies: { [AGENT_SDK_PACKAGE]: PIN } }): string {
	const home = path.join(tmp, name);
	mkdirSync(path.join(home, 'apps', 'server'), { recursive: true });
	writeFileSync(path.join(home, 'apps', 'server', 'package.json'), JSON.stringify(serverManifest));
	return home;
}

function installSdk(home: string, where: 'root' | 'server', manifest: Record<string, unknown>): string {
	const dir = path.join(home, ...(where === 'server' ? ['apps', 'server'] : []), 'node_modules', '@anthropic-ai', 'claude-agent-sdk');
	mkdirSync(dir, { recursive: true });
	writeFileSync(path.join(dir, 'package.json'), JSON.stringify(manifest));
	return dir;
}

describe('the Agent SDK pin and install', () => {
	test('the pin is read from chatEngineDependencies in apps/server/package.json; a range or a missing one is no pin', () => {
		assert.equal(agentSdkPin(dashboardHome('pinned')), PIN);
		assert.equal(agentSdkPin(dashboardHome('range', { chatEngineDependencies: { [AGENT_SDK_PACKAGE]: '^0.3.0' } })), null);
		assert.equal(agentSdkPin(dashboardHome('none', { dependencies: {} })), null);
	});

	test('the repo\'s own server manifest pins the SDK where a plain `bun install` never looks', () => {
		const manifest = parseJson<Record<string, Record<string, string> | undefined>>(readFileSync(path.join(import.meta.dir, '..', '..', '..', '..', 'apps', 'server', 'package.json'), 'utf8'));
		assert.equal(manifest.chatEngineDependencies?.[AGENT_SDK_PACKAGE], PIN);
		for (const field of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) assert.equal(manifest[field]?.[AGENT_SDK_PACKAGE], undefined, `not in ${field}`);
	});

	test('the installed SDK is found in the server\'s node_modules first, then the root\'s, with its entry and the claude it pairs with', () => {
		const home = dashboardHome('installed');
		assert.equal(installedAgentSdk(home), null);
		const rootDir = installSdk(home, 'root', { version: '0.3.1', main: 'main.mjs' });
		assert.deepEqual(installedAgentSdk(home), { dir: rootDir, version: '0.3.1', entry: path.join(rootDir, 'main.mjs'), claudeCodeVersion: null });
		const serverDir = installSdk(home, 'server', { version: PIN, exports: { '.': { types: './sdk.d.ts', default: './sdk.mjs' } }, claudeCodeVersion: '2.1.328' });
		assert.deepEqual(installedAgentSdk(home), { dir: serverDir, version: PIN, entry: path.join(serverDir, 'sdk.mjs'), claudeCodeVersion: '2.1.328' });
	});

	test('the install leaves package.json and bun.lock alone and skips the native binaries and the peers; the user runs it through daemon.ts up', () => {
		assert.deepEqual(agentSdkInstallArgs(PIN), ['add', '--no-save', '--exact', '--omit=optional', '--omit=peer', `${AGENT_SDK_PACKAGE}@${PIN}`]);
		assert.equal(agentSdkInstallCommand('/home/dash'), 'DASHBOARD_HEADLESS=on bun /home/dash/apps/cli/daemon.ts up');
	});
});

describe('setupSteps (daemon.ts up)', () => {
	const built = (home: string) => (file: string) => file.startsWith(home) && !file.includes('missing');

	test('nothing to do when the dependencies and both bundles exist and the chat engine is off', () => {
		const home = dashboardHome('steps-off');
		assert.deepEqual(setupSteps({ dashboardDir: home, env: {}, exists: built(home) }), []);
	});

	test('DASHBOARD_HEADLESS=on installs the pinned SDK when it is missing or another version, as an optional step', () => {
		const home = dashboardHome('steps-on');
		const sdkStep = { label: `installing the Agent SDK ${PIN} for the chat engine`, args: agentSdkInstallArgs(PIN), optional: true };
		assert.deepEqual(setupSteps({ dashboardDir: home, env: { DASHBOARD_HEADLESS: 'on' }, exists: built(home) }), [sdkStep]);
		installSdk(home, 'root', { version: '0.3.1' });
		assert.deepEqual(setupSteps({ dashboardDir: home, env: { DASHBOARD_HEADLESS: 'on' }, exists: built(home) }), [sdkStep]);
		installSdk(home, 'server', { version: PIN });
		assert.deepEqual(setupSteps({ dashboardDir: home, env: { DASHBOARD_HEADLESS: 'on' }, exists: built(home) }), []);
		assert.deepEqual(setupSteps({ dashboardDir: dashboardHome('steps-on-off'), env: { DASHBOARD_HEADLESS: 'off' }, exists: built(home) }), [], 'any other value is off');
	});

	test('a missing ws installs the dependencies; a missing app bundle builds, in that order', () => {
		const home = dashboardHome('steps-build');
		const dist = path.join(home, 'apps', 'web', 'public', 'dist');
		const labels = (missing: string[]) => setupSteps({ dashboardDir: home, env: {}, exists: (file) => !missing.includes(file) }).map((step) => step.label);
		assert.deepEqual(labels([path.join(home, 'node_modules', 'ws'), path.join(dist, 'app.js')]), ['installing dependencies', 'building the UI']);
	});

	test('a missing vendor bundle builds only once its build config exists, so `up` does not rebuild on every run before it does', () => {
		const home = dashboardHome('steps-vendor');
		const web = path.join(home, 'apps', 'web');
		const labels = (missing: string[]) => setupSteps({ dashboardDir: home, env: {}, exists: (file) => !missing.includes(file) }).map((step) => step.label);
		assert.deepEqual(labels([path.join(web, 'public', 'dist', 'vendor')]), ['building the UI']);
		assert.deepEqual(labels([path.join(web, 'public', 'dist', 'vendor'), path.join(web, 'vite.vendor.config.ts')]), []);
	});
});

describe('clearStaleChatHosts', () => {
	test('a chat entry whose socket refuses loses its hostPid (it stays the parked main session); a listening host and other entries are kept', async () => {
		const stateDir = path.join(tmp, 'registry');
		mkdirSync(path.join(stateDir, 'chat-hosts'), { recursive: true });
		const listening = net.createServer();
		await new Promise<void>((resolve) => listening.listen(chatHostSocket(stateDir, 'alive'), () => resolve()));
		writeFileSync(chatHostSocket(stateDir, 'leftover'), '');
		writeTestRegistry(stateDir, {
			plans: {
				alive: { sessionId: 's-alive', engine: 'chat', hostPid: process.pid, terminal: null },
				dead: { sessionId: 's-dead', engine: 'chat', hostPid: process.pid, terminal: null },
				leftover: { sessionId: 's-leftover', engine: 'chat', hostPid: process.pid, terminal: null },
				terminal: { sessionId: 's-terminal', terminal: null },
				parked: { sessionId: 's-parked', engine: 'chat', terminal: null },
			},
			workers: [],
		});
		assert.equal(await socketAccepts(chatHostSocket(stateDir, 'alive')), true);
		assert.equal(await socketAccepts(chatHostSocket(stateDir, 'dead')), false);
		assert.deepEqual((await clearStaleChatHosts(stateDir)).sort(), ['dead', 'leftover'], 'a pid that runs (this test\'s own) is not enough');
		const plans = readRegistry(stateDir).plans;
		assert.equal(defined(plans.alive, 'alive').hostPid, process.pid);
		assert.deepEqual(plans.dead, { sessionId: 's-dead', engine: 'chat', terminal: null });
		assert.equal(defined(plans.leftover, 'leftover').hostPid, undefined);
		assert.deepEqual(plans.terminal, { sessionId: 's-terminal', terminal: null });
		assert.deepEqual(await clearStaleChatHosts(stateDir), [], 'nothing left to clear');
		listening.close();
	});

	test('a host the caller cannot reach (a sandbox or a permission blocks the connect) is never cleared: only refused or missing sockets are dead', async () => {
		const stateDir = path.join(tmp, 'blocked');
		const hosts = path.join(stateDir, 'chat-hosts');
		mkdirSync(hosts, { recursive: true });
		const listening = net.createServer();
		await new Promise<void>((resolve) => listening.listen(chatHostSocket(stateDir, 'alive'), () => resolve()));
		writeTestRegistry(stateDir, { plans: { alive: { sessionId: 's-alive', engine: 'chat', hostPid: process.pid, terminal: null } }, workers: [] });
		assert.equal(await socketState(chatHostSocket(stateDir, 'alive')), 'accepts');
		assert.equal(await socketState(chatHostSocket(stateDir, 'missing')), 'dead');
		chmodSync(hosts, 0o000);
		try {
			assert.equal(await socketState(chatHostSocket(stateDir, 'alive')), 'unknown', 'EACCES says nothing about the host');
			assert.deepEqual(await clearStaleChatHosts(stateDir), []);
		} finally {
			chmodSync(hosts, 0o700);
			listening.close();
		}
		assert.equal(defined(readRegistry(stateDir).plans.alive, 'alive').hostPid, process.pid);
	});
});

describe('chat host owner keys', () => {
	test('a host is keyed plan:<id> or project:<id>; only a plan has a legacy key (its bare id); anything else names no owner', () => {
		assert.equal(chatHostKey({ kind: 'plan', id: 'alpha' }), 'plan:alpha');
		assert.equal(chatHostKey({ kind: 'project', id: 'apd' }), 'project:apd');
		assert.deepEqual(chatHostOwner('project:apd'), { kind: 'project', id: 'apd' });
		assert.deepEqual(chatHostOwner('plan:alpha'), { kind: 'plan', id: 'alpha' });
		for (const bad of ['alpha', 'plan:', 'project:../x', 'plan:Alpha', 'team:apd', 'project:apd/x', null]) assert.equal(chatHostOwner(bad), null, String(bad));
		assert.equal(legacyChatHostKey({ kind: 'plan', id: 'alpha' }), 'alpha');
		assert.equal(legacyChatHostKey({ kind: 'project', id: 'apd' }), null);
	});

	test('a plan host is found on its owner socket or its legacy one; a project host only on its own; stale project hosts are cleared too', async () => {
		const stateDir = path.join(tmp, 'owners');
		mkdirSync(path.join(stateDir, 'chat-hosts'), { recursive: true });
		const listen = async (key: string) => {
			const server = net.createServer();
			await new Promise<void>((resolve) => server.listen(chatHostSocket(stateDir, key), () => resolve()));
			return server;
		};
		const servers = [await listen('plan:fresh'), await listen('legacy'), await listen('project:live')];
		assert.equal(await chatHostAccepts(stateDir, { kind: 'plan', id: 'fresh' }), true);
		assert.equal(await chatHostAccepts(stateDir, { kind: 'plan', id: 'legacy' }), true, 'a host started before owners');
		assert.equal(await chatHostAccepts(stateDir, { kind: 'project', id: 'live' }), true);
		assert.equal(await chatHostAccepts(stateDir, { kind: 'project', id: 'legacy' }), false, 'a project never listens on a bare id');
		writeTestRegistry(stateDir, {
			plans: { fresh: { sessionId: 's-fresh', engine: 'chat', hostPid: process.pid, terminal: null }, legacy: { sessionId: 's-legacy', engine: 'chat', hostPid: process.pid, terminal: null } },
			projects: { live: { sessionId: 's-live', engine: 'chat', hostPid: process.pid, terminal: null }, dead: { sessionId: 's-dead', engine: 'chat', hostPid: process.pid, terminal: null }, parked: { sessionId: 's-parked', terminal: null } },
			workers: [],
		});
		assert.deepEqual(await clearStaleChatHosts(stateDir), ['project:dead']);
		const registry = readRegistry(stateDir);
		assert.equal(registry.plans.fresh?.hostPid, process.pid);
		assert.equal(registry.plans.legacy?.hostPid, process.pid);
		assert.equal(registry.projects.live?.hostPid, process.pid);
		assert.deepEqual(registry.projects.dead, { sessionId: 's-dead', engine: 'chat', terminal: null }, 'parked: still the project\'s main session');
		assert.deepEqual(registry.projects.parked, { sessionId: 's-parked', terminal: null });
		for (const server of servers) server.close();
	});
});

describe('legacyChatHostRefusal', () => {
	test('a listening host keyed by a bare plan id (from before projects) refuses a project registration, naming the plan; owner-keyed hosts and dead sockets do not', async () => {
		const stateDir = path.join(tmp, 'legacy');
		mkdirSync(path.join(stateDir, 'chat-hosts'), { recursive: true });
		assert.equal(await legacyChatHostRefusal(path.join(tmp, 'no-runtime-folder')), null, 'no chat-hosts folder');
		const listen = async (key: string) => {
			const server = net.createServer();
			await new Promise<void>((resolve) => server.listen(chatHostSocket(stateDir, key), () => resolve()));
			return server;
		};
		const owned = [await listen('plan:fresh'), await listen('project:apd')];
		writeFileSync(chatHostSocket(stateDir, 'dead'), '');
		assert.equal(await legacyChatHostRefusal(stateDir), null, 'owner-keyed hosts and a dead socket file are no legacy host');
		const legacy = await listen('alpha');
		assert.match(defined(await legacyChatHostRefusal(stateDir), 'the refusal'), /^plan "alpha" has a chat session started before projects existed: .*Stop that chat session first/);
		legacy.close();
		await new Promise((resolve) => setTimeout(resolve, 20));
		assert.equal(await legacyChatHostRefusal(stateDir), null, 'once it stops');
		for (const server of owned) server.close();
	});
});

describe('setupSteps and the dashboard\'s own headless setting (daemon.ts set headless)', () => {
	const built = (home: string) => (file: string) => file.startsWith(home) && !file.includes('missing');
	const sdkLabel = `installing the Agent SDK ${PIN} for the chat engine`;
	const labels = (home: string, stateDir: string, env: NodeJS.ProcessEnv) => setupSteps({ dashboardDir: home, env, exists: built(home), stateDir }).map((step) => step.label);

	test('the setting on installs the pinned SDK with the variable unset; the setting off or unset installs nothing', () => {
		const home = dashboardHome('steps-setting');
		const stateDir = path.join(home, '.runtime');
		assert.deepEqual(labels(home, stateDir, {}), [], 'no settings file');
		writeSetting(stateDir, 'headless', 'off');
		assert.deepEqual(labels(home, stateDir, {}), [], 'off');
		writeSetting(stateDir, 'headless', 'on');
		assert.deepEqual(labels(home, stateDir, {}), [sdkLabel]);
		installSdk(home, 'server', { version: PIN });
		assert.deepEqual(labels(home, stateDir, {}), [], 'already installed');
	});

	test('the variable alone still installs, and a setting that is off does not beat it', () => {
		const home = dashboardHome('steps-setting-env');
		const stateDir = path.join(home, '.runtime');
		writeSetting(stateDir, 'headless', 'off');
		assert.deepEqual(labels(home, stateDir, { DASHBOARD_HEADLESS: 'on' }), [sdkLabel]);
	});

	test('the install command leaves the variable out when the dashboard\'s setting is on', () => {
		assert.equal(agentSdkInstallCommand('/home/dash', { needsVariable: false }), 'bun /home/dash/apps/cli/daemon.ts up');
	});
});
