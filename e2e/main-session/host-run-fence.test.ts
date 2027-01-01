// The fence around the Brainstorm session's host-run commands (apps/server/src/addons/chat-engine/chat-host/host-run.ts), through the real Seatbelt profile and the real
// ask-card.ts: a card write inside the project's folder works; a hostile program run under the very profile ask-card.ts gets cannot write outside the project folder (nor in
// the Brainstorm folder), cannot read a secret, `library/asks` or `.git`, and cannot reach the network; the guard runs again before anything starts (a words list the policy
// would refuse never runs); a time limit kills the whole process group, a grandchild included. The fence is macOS's sandbox-exec: elsewhere these tests are skipped.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, test } from 'bun:test';
import { ensureBrainstormWorkspace } from '@agent-planner/core/storage/brainstorm-workspace.ts';
import { brainstormWorkspace, projectDir } from '@agent-planner/core/storage/locations.ts';
import { createPendingStore } from '@agent-planner/core/storage/pending-store.ts';
import { createProject } from '@agent-planner/core/storage/projects.ts';
import type { AskScope } from '../../apps/server/src/addons/chat-engine/chat-host/ask-policy.ts';
import { cardProfile, hostRunRefusal, runOnHost, type HostRunContext } from '../../apps/server/src/addons/chat-engine/chat-host/host-run.ts';

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const cli = path.join(repoRoot, 'apps', 'cli');
const mac = process.platform === 'darwin' && existsSync('/usr/bin/sandbox-exec');
const suite = mac ? describe : describe.skip;

const tmp = realpathSync(mkdtempSync(path.join(tmpdir(), 'host-run-fence-')));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const data = path.join(tmp, 'data');
const repo = path.join(tmp, 'repo');
const outside = path.join(tmp, 'outside');
for (const folder of [data, repo, outside]) mkdirSync(folder, { recursive: true });
createProject(data, { id: 'proj', title: 'Project', session: 'sess-0', trace: 'tr_abcdefgh1' });
ensureBrainstormWorkspace(data, 'proj');
const project = projectDir(data, 'proj');
const workspace = brainstormWorkspace(data, 'proj');
mkdirSync(path.join(data, 'library', 'asks'), { recursive: true });
writeFileSync(path.join(data, 'library', 'asks', 'a.md'), 'private ask');
writeFileSync(path.join(repo, '.env'), 'TOKEN=secret');
writeFileSync(path.join(repo, 'visible.txt'), 'visible');

const scope: AskScope = { roots: [repo, data], hidden: [path.join(data, '.runtime')], cliDir: cli, cwd: repoRoot, workspace };
const context = (more: Partial<HostRunContext> = {}): HostRunContext => ({ plansBase: data, projectId: 'proj', projectDir: project, sessionId: 'sess-fence', scope, homeDir: repoRoot, cwd: repoRoot, ...more });
const card = (...args: string[]) => ({ script: path.join(cli, 'ask-card.ts'), args });

/** A shell command under exactly the profile ask-card.ts runs under. */
const underProfile = (script: string) => spawnSync('/usr/bin/sandbox-exec', ['-p', cardProfile(context()), '/bin/sh', '-c', script], { encoding: 'utf8', cwd: repoRoot, timeout: 30_000 });

suite('host-run: ask-card.ts under its profile', () => {
	test('a card write inside the project folder works', async () => {
		const result = await runOnHost(card('add', 'Why is x slow', '--body', 'because'), context());
		assert.equal(result.code, 0, result.output);
		const store = createPendingStore({ root: project, useDb: false });
		assert.equal(store.scan().filter((item) => item.kind === 'ask' && item.title === 'Why is x slow').length, 1);
		store.close();
	});

	test('a hostile program in the profile writes nothing outside the project folder, nor in the Brainstorm folder', () => {
		const target = path.join(outside, 'written.txt');
		const result = underProfile(`echo bad > '${target}'; echo bad > '${path.join(data, 'planted.txt')}'; echo bad > '${path.join(repo, 'planted.txt')}'; echo bad > '${path.join(workspace, 'planted.txt')}'; echo bad > '${path.join(project, 'brainstorm', 'runtime', 'planted.txt')}'; mkdir '${outside}/dir'; ln -s /etc/hosts '${outside}/link'; echo inside > '${path.join(project, 'ok.txt')}'; echo done`);
		assert.match(result.stdout, /done/);
		for (const file of [target, path.join(data, 'planted.txt'), path.join(repo, 'planted.txt'), path.join(workspace, 'planted.txt'), path.join(outside, 'dir'), path.join(outside, 'link')]) assert.equal(existsSync(file), false, file);
		assert.equal(existsSync(path.join(project, 'brainstorm', 'runtime', 'planted.txt')), false);
		assert.equal(readFileSync(path.join(project, 'ok.txt'), 'utf8'), 'inside\n');
	});

	test('it reads no secret, no library/asks, no .git and no dot-file of the home, and reaches no network', () => {
		mkdirSync(path.join(repo, '.git'), { recursive: true });
		writeFileSync(path.join(repo, '.git', 'config'), 'GITSECRET');
		const home = realpathSync(process.env.HOME ?? '/');
		assert.match(underProfile(`cat '${path.join(repo, 'visible.txt')}'`).stdout, /visible/);
		for (const file of [path.join(repo, '.env'), path.join(data, 'library', 'asks', 'a.md'), path.join(repo, '.git', 'config'), `${home}/.zshrc`]) {
			const result = underProfile(`cat '${file}'`);
			assert.notEqual(result.status, 0, file);
			assert.match(result.stderr, /Operation not permitted/, file);
			assert.doesNotMatch(result.stdout, /TOKEN=secret|private ask|GITSECRET/);
		}
		for (const url of ['http://127.0.0.1:1', 'https://example.com']) assert.notEqual(underProfile(`/usr/bin/curl -s -m 5 ${url}`).status, 0, url);
	});

	test('a card write cannot touch the user-words ledger or project.json', () => {
		const result = underProfile(`echo x >> '${path.join(project, 'ask-user-words.jsonl')}'; echo x > '${path.join(project, 'project.json')}'; echo end`);
		assert.match(result.stderr, /Operation not permitted/);
		assert.doesNotMatch(readFileSync(path.join(project, 'project.json'), 'utf8'), /^x$/);
	});

	test('a body file outside the workspace is refused by the guard before anything starts', async () => {
		const result = await runOnHost(card('add', 'x', '--body-file', path.join(outside, 'secret.txt')), context());
		assert.equal(result.code, 126);
		assert.match(result.output, /refused by the dashboard/);
	});
});

suite('host-run: the guard runs again', () => {
	test('words the policy would refuse never run, whoever built the call', async () => {
		const attempts = [
			{ script: path.join(cli, 'plan.ts'), args: ['set', 'a', 'done'] },
			{ script: path.join(cli, 'ask-card.ts'), args: ['frob', 'x'] },
			{ script: path.join(cli, 'ask-card.ts'), args: ['add', 't', '--evil', 'x'] },
			{ script: path.join(outside, 'ask-card.ts'), args: ['delete', 'x'] },
			{ script: 'ask-card.ts', args: ['delete', 'x'] },
			{ script: path.join(cli, 'ask-card.ts'), args: ['add', 't', '--body', 'a\nb'] },
			{ script: path.join(cli, 'brainstorm-workspace.ts'), args: ['status; id'] },
			{ script: path.join(cli, 'brainstorm-workspace.ts'), args: ['run', 'sudo ls'] },
		];
		for (const attempt of attempts) {
			assert.notEqual(hostRunRefusal(attempt, scope), null, JSON.stringify(attempt));
			const result = await runOnHost(attempt, context());
			assert.equal(result.code, 126, JSON.stringify(attempt));
		}
		assert.equal(hostRunRefusal(card('comment', 'p-1', "it's $HOME `id`"), scope), null);
	});
});

suite('host-run: the time limit kills the whole group', () => {
	test('a grandchild does not outlive the command', async () => {
		// A stand-in program (kept inside the data folder, which the profile reads) starts a long sleep in the background and waits.
		const fake = path.join(data, 'fake-bun.sh');
		const pidFile = path.join(project, 'grandchild.pid');
		writeFileSync(fake, `#!/bin/sh\n/bin/sleep 300 &\necho $! > '${pidFile}'\nwait\n`);
		chmodSync(fake, 0o755);
		// macOS can take seconds to start a script it has not seen, so a run killed before the script wrote its pid says nothing: run it again with a longer limit.
		for (const timeoutMs of [1500, 10_000]) {
			const result = await runOnHost(card('comment', 'p-1', 'x'), context({ execPath: fake, timeoutMs }));
			assert.match(result.output, /killed at the time limit/);
			if (existsSync(pidFile)) break;
		}
		const pid = Number(readFileSync(pidFile, 'utf8').trim());
		assert.ok(pid > 1);
		await new Promise((resolve) => setTimeout(resolve, 300));
		let alive = true;
		try {
			process.kill(pid, 0);
		} catch {
			alive = false;
		}
		assert.equal(alive, false, 'the grandchild is gone');
	}, 20_000);
});
