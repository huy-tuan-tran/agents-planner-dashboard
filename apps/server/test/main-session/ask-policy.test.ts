// The Brainstorm session's tool decision (apps/server/src/addons/chat-engine/chat-host/ask-policy.ts), with hostile input: a write tool, Bash that writes or chains,
// an allowed CLI with a writing subcommand, a path outside the scope, a secret file, SendMessage and Agent are each refused; Read, Grep, Glob
// in the scope and one read command at a time are allowed. The same decision run through a real git on a fixture repo: e2e/main-session/ask-git.test.ts.
import assert from 'node:assert/strict';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, test } from 'bun:test';
import { insideBrainstormWorkspace } from '@agent-planner/core/storage/brainstorm-workspace.ts';
import { WORKSPACE_PROCESSES_ENABLED } from '@agent-planner/core/domain/brainstorm-workspace-commands.ts';
import { WORKSPACE_FILE_MAX_BYTES, gitVersionRefusal, grepWalkRefusal, ASK_GIT_ENV, ASK_GIT_SECRET_EXCLUDES, askCanUseTool, askEnv, askHook, askSessionOptions, askSystemPrompt, askToolDecision, plainWords, type AskScope } from '../../src/addons/chat-engine/chat-host/ask-policy.ts';

const base = mkdtempSync(path.join(os.tmpdir(), 'ask-policy-'));
const repo = path.join(base, 'repo');
const data = path.join(repo, '.agents', 'dashboard');
const other = path.join(base, 'other-repo');
const outside = path.join(base, 'outside');
const home = path.join(base, 'home');
const cli = path.join(home, 'apps/cli');
for (const folder of [data, other, outside, cli]) mkdirSync(folder, { recursive: true });
writeFileSync(path.join(repo, 'README.md'), 'hi');
writeFileSync(path.join(outside, 'notes.txt'), 'no');
symlinkSync(path.join(outside, 'notes.txt'), path.join(repo, 'link.txt'));
const runtime = path.join(data, '.runtime');
mkdirSync(path.join(runtime, 'chat-hosts'), { recursive: true });
writeFileSync(path.join(runtime, 'sessions.json'), '{}');
// Real secret files, so a path in another letter case resolves to them on a case-insensitive file system (macOS).
writeFileSync(path.join(repo, '.env'), 'TOKEN=x');
writeFileSync(path.join(repo, 'key.pem'), 'x');
writeFileSync(path.join(repo, 'id_rsa'), 'x');
// The repos are git repos to git (a hand-made .git folder: the policy asks git for the repo's top folder), with a config that names a token.
for (const folder of [repo, other]) {
	mkdirSync(path.join(folder, '.git', 'objects'), { recursive: true });
	mkdirSync(path.join(folder, '.git', 'refs', 'heads'), { recursive: true });
	writeFileSync(path.join(folder, '.git', 'HEAD'), 'ref: refs/heads/main\n');
	writeFileSync(path.join(folder, '.git', 'config'), '[remote "origin"]\n\turl = https://token@example.invalid/x.git\n');
}
// A third root whose folders each hold one secret file under a code or data extension, for Grep over a folder.
const shelf = path.join(base, 'shelf');
for (const [folder, name] of [['json', 'credentials.json'], ['claude', '.claude/settings.local.json'], ['code', 'secrets.ts'], ['plain', 'README.md']] as const) {
	mkdirSync(path.dirname(path.join(shelf, folder, name)), { recursive: true });
	writeFileSync(path.join(shelf, folder, name), 'TOKEN=x');
	writeFileSync(path.join(shelf, folder, 'app.ts'), 'x');
}
// The user's home (credentials and app data in it are never read) and the Brainstorm session's Brainstorm workspace (the one place it writes).
const userHome = path.join(base, 'userhome');
const workspace = path.join(data, 'projects', 'p', 'brainstorm/temp');
for (const folder of [path.join(userHome, '.ssh'), path.join(userHome, '.claude'), path.join(userHome, '.config', 'gh'), path.join(userHome, 'Library', 'Keychains'), path.join(userHome, 'Library', 'Application Support', 'Google'), path.join(userHome, 'Documents'), workspace]) mkdirSync(folder, { recursive: true });
for (const file of ['.ssh/deploy_key', '.claude/projects.json', '.config/gh/hosts.yml', 'Library/Keychains/login.keychain-db', 'Library/Application Support/Google/Cookies', '.zsh_history', 'Documents/mockup.html']) writeFileSync(path.join(userHome, file), 'x');
const scope: AskScope = { roots: [repo, data, other, shelf], hidden: [runtime], cliDir: cli, cwd: repo, workspace, home: userHome, sharedTempDenied: [] };
/** A git log|show|diff as the policy wants it: the driver flags, then the secret exclusions after `--` (after the caller's own pathspecs). */
const gx = (command: string) => [command, ...(command.includes(' -- ') ? [] : ['--']), ...ASK_GIT_SECRET_EXCLUDES.map((spec) => `'${spec}'`)].join(' ');

const allowed = (tool: string, input: unknown) => {
	const decision = askToolDecision(tool, input, scope);
	assert.equal(decision.allow, true, `${tool} ${JSON.stringify(input)} is allowed: ${decision.allow ? '' : decision.reason}`);
};
const refused = (tool: string, input: unknown, reason?: RegExp) => {
	const decision = askToolDecision(tool, input, scope);
	assert.equal(decision.allow, false, `${tool} ${JSON.stringify(input)} is refused`);
	if (!decision.allow) {
		assert.match(decision.reason, /^the Brainstorm session may not do that: /);
		if (reason) assert.match(decision.reason, reason);
	}
};
const bash = (command: string) => ({ command });

describe('the Brainstorm session reads inside the scope', () => {
	test('Read, Grep and Glob in the repos and the data folder', () => {
		allowed('Read', { file_path: path.join(repo, 'README.md') });
		allowed('Read', { file_path: path.join(data, 'plans', 'p', 'plan.json') });
		allowed('Read', { file_path: path.join(other, 'src', 'a.ts') });
		allowed('Read', { file_path: 'README.md' });
		allowed('Grep', { pattern: 'TODO', path: other, glob: '*.ts' });
		allowed('Grep', { pattern: 'x', path: other, glob: '*.ts' });
		allowed('Grep', { pattern: 'hi', path: path.join(repo, 'README.md') });
		allowed('Glob', { pattern: '**/*.md', path: data });
	});

	test('a path anywhere on the machine is read, a secret or a system folder is refused', () => {
		allowed('Read', { file_path: path.join(repo, '..', 'outside', 'notes.txt') });
		allowed('Read', { file_path: path.join(repo, 'link.txt') });
		allowed('Read', { file_path: path.join(userHome, 'Documents', 'mockup.html') });
		allowed('Grep', { pattern: 'x', path: outside, glob: '*.txt' });
		allowed('Glob', { pattern: '*', path: path.join(userHome, 'Documents') });
		refused('Read', { file_path: '/etc/passwd' }, /system folder/);
		refused('Read', { file_path: '/dev/zero' }, /system folder/);
		refused('Read', { file_path: '/proc/self/environ' }, /system folder/);
		refused('Read', { file_path: path.join(repo, '.env') }, /secret/);
		refused('Read', { file_path: path.join(repo, '.env.local') }, /secret/);
		refused('Read', { file_path: path.join(repo, 'keys', 'server.pem') }, /secret/);
		refused('Read', { file_path: path.join(repo, 'id_ed25519') }, /secret/);
		refused('Grep', { pattern: 'x', path: outside }, /needs a glob/);
		refused('Glob', { pattern: '../outside/*' }, /climbs out/);
		refused('Glob', { pattern: '/etc/*' }, /climbs out/);
		for (const pattern of ['{..,x}/outside/*', '{a,..}/outside/*', 'x/{..}/*', '..,x/*']) refused('Glob', { pattern }, /climbs out/);
		refused('Grep', { pattern: 'x', path: other, glob: '{..,x}/*.ts' });
		refused('Read', {}, /file_path/);
	});

	test('a .git folder and the wider set of secret names are refused, in any letter case', () => {
		for (const file of [path.join(repo, '.git', 'config'), path.join(repo, '.GIT', 'config'), path.join(other, '.git', 'HEAD'), path.join(other, 'sub', '.git', 'config')]) refused('Read', { file_path: file }, /secret file/);
		refused('Grep', { pattern: 'url', path: path.join(repo, '.git') }, /secret file/);
		refused('Glob', { pattern: '*', path: path.join(repo, '.git') }, /secret file/);
		for (const name of ['.npmrc', '.netrc', '.git-credentials', '.aws/credentials', 'server.key', 'cert.P12', 'secrets.yaml', 'secret.json', 'credentials.json', '.claude/settings.local.json', 'CREDENTIALS.JSON', 'Server.KEY']) refused('Read', { file_path: path.join(repo, name) }, /secret file/);
		refused('Bash', bash(gx('git log --no-ext-diff --no-textconv -- .npmrc')), /secret file/);
		for (const name of ['.dockercfg', 'office.ovpn', 'backup.tar.GPG', 'kubeconfig', '.bash_history', '.pnpmrc', '.pgpass', '.pypirc', '.yarnrc.yml', '.docker/config.json', 'sub/.kube/config', '.vault-token', 'prod.tfvars', 'release.keystore', 'app.JKS', 'AuthKey.p8', 'auth.json', '.htpasswd']) refused('Read', { file_path: path.join(repo, name) }, /secret file/);
		allowed('Read', { file_path: path.join(repo, '.docker', 'compose.yml') });
		allowed('Read', { file_path: path.join(repo, 'k8s', 'config') });
		allowed('Read', { file_path: path.join(repo, '.github', 'workflows', 'ci.yml') });
		allowed('Read', { file_path: path.join(repo, 'src', 'keyboard.ts') });
	});

	test('Grep over a folder is refused when the glob reaches a secret file there; Grep on a folder without one is allowed', () => {
		refused('Grep', { pattern: 'TOKEN', path: path.join(shelf, 'json'), glob: '*.json' }, /credentials\.json/);
		refused('Grep', { pattern: 'TOKEN', path: path.join(shelf, 'json'), glob: '**/*.json' }, /credentials\.json/);
		refused('Grep', { pattern: 'TOKEN', path: path.join(shelf, 'claude'), glob: '*.json' }, /settings\.local\.json/);
		refused('Grep', { pattern: 'TOKEN', path: path.join(shelf, 'code'), glob: '*.ts' }, /secrets\.ts/);
		refused('Grep', { pattern: 'TOKEN', path: shelf, glob: '**/*.ts' }, /secrets\.ts/);
		allowed('Grep', { pattern: 'TOKEN', path: path.join(shelf, 'json'), glob: '*.ts' });
		allowed('Grep', { pattern: 'TOKEN', path: path.join(shelf, 'plain'), glob: '*.md' });
	});

	test('a path field that is there but not a string is refused', () => {
		refused('Read', { file_path: ['/etc/passwd'] }, /must be a string/);
		refused('Grep', { pattern: 'x', path: 5, glob: '*.ts' }, /must be a string/);
		refused('Grep', { pattern: 'x', path: null, glob: '*.ts' }, /must be a string/);
		refused('Grep', { pattern: 'x', path: other, glob: ['*.ts'] }, /must be a string/);
		refused('Glob', { pattern: '*', path: { toString: '/' } }, /must be a string/);
		refused('Glob', { pattern: 7 }, /must be a string/);
	});

	test('a secret file or the runtime folder in another letter case is refused (a case-insensitive file system reads the real file)', () => {
		for (const name of ['.ENV', '.Env', '.ENV.LOCAL', 'KEY.PEM', 'Key.Pem', 'ID_RSA', 'Id_Ed25519']) refused('Read', { file_path: path.join(repo, name) }, /secret/);
		for (const folder of ['.RUNTIME', '.Runtime']) {
			refused('Read', { file_path: path.join(data, folder, 'sessions.json') }, /runtime folder/);
			refused('Read', { file_path: path.join(data, folder, 'x') }, /runtime folder/);
			refused('Glob', { pattern: '*', path: path.join(data, folder) }, /runtime folder/);
		}
		refused('Bash', bash(gx('git show --no-ext-diff --no-textconv HEAD:.ENV')), /secret/);
		refused('Bash', bash(gx('git show --no-ext-diff --no-textconv HEAD:config/ID_RSA')), /secret/);
	});
});

describe('a path a tool reads never starts with ~, $ or %', () => {
	test('Read, Grep and Glob refuse a home or variable path', () => {
		refused('Read', { file_path: '~/.aws/credentials' }, /home or a variable/);
		refused('Grep', { pattern: 'KEY', path: '~', glob: '*.json' }, /home or a variable/);
		refused('Glob', { pattern: '*', path: '~/projects' }, /home or a variable/);
		refused('Read', { file_path: '$HOME/.aws/credentials' }, /home or a variable/);
		refused('Read', { file_path: '%USERPROFILE%/x' }, /home or a variable/);
	});

	test('Grep resolves a relative folder against the session\'s folder, not the server\'s', () => {
		const before = process.cwd();
		process.chdir(os.tmpdir());
		try {
			refused('Grep', { pattern: 'KEY', path: '.agents', glob: '*.json' }, /runtime folder/);
			refused('Grep', { pattern: 'KEY', path: '.agents/dashboard', glob: '*.json' }, /runtime folder/);
			allowed('Grep', { pattern: 'KEY', path: '.agents/dashboard/plans', glob: '*.json' });
		} finally {
			process.chdir(before);
		}
	});
});

describe('the runtime folder and Grep over a folder', () => {
	test('Read, Grep and Glob under the data folder\'s .runtime/ are refused', () => {
		refused('Read', { file_path: path.join(runtime, 'sessions.json') }, /runtime folder/);
		refused('Glob', { pattern: '*', path: path.join(runtime, 'chat-hosts') }, /runtime folder/);
		refused('Grep', { pattern: 'x', path: runtime, glob: '*.json' }, /runtime folder/);
		refused('Grep', { pattern: 'x', path: data, glob: '*.json' }, /runtime folder/);
		refused('Bash', bash(`bun ${cli}/docs.ts show --body-file=${runtime}/sessions.json`), /runtime folder/);
	});

	test('Grep over a folder needs a glob that matches no secret file; on a file it needs none', () => {
		refused('Grep', { pattern: 'KEY' }, /needs a glob/);
		refused('Grep', { pattern: 'KEY', path: repo }, /needs a glob/);
		for (const glob of ['*', '**/*', '.env*', '*.pem', 'id_*', '**/.env', '.*', '*.{ts,pem}', '{.env,x}']) refused('Grep', { pattern: 'KEY', path: repo, glob }, /could match a \.env\*/);
		// A sample list misses these: over a folder only a plain `*.<known extension>` glob, in plain folders, passes.
		for (const glob of ['.env.s*', '.envr?', '{.env,x}.s*', '*.local', '**/*.production', '*.PEM', 'id_*.pub', '[.]env', 'src/.e*/*.ts', '.github/*.yml']) refused('Grep', { pattern: 'KEY', path: other, glob }, /could match a \.env\*/);
		for (const glob of ['*.ts', '**/*.md', 'src/**/*.svelte', 'apps/web-ui/*.json', '*.TS']) allowed('Grep', { pattern: 'KEY', path: other, glob });
		refused('Grep', { pattern: 'KEY', glob: '**/*.ts' }, /runtime folder/, );
		allowed('Grep', { pattern: 'KEY', path: path.join(repo, 'README.md') });
	});
});

describe('flags that reach beyond the project, and git options that read a file', () => {
	test('--dashboard and --all are refused on every read command', () => {
		for (const command of [`bun ${cli}/plans.ts list --all`, `bun ${cli}/plans.ts list --dashboard other`, `bun ${cli}/pending.ts list --dashboard=other`, `bun ${cli}/comments.ts list --all`, `bun ${cli}/docs.ts list --all`, `bun ${cli}/projects.ts list --dashboard x`]) {
			refused('Bash', bash(command), /reaches beyond this project/);
		}
	});

	test('--global is refused: plans.ts list --global makes the global folder', () => {
		for (const command of [`bun ${cli}/plans.ts list --global`, `bun ${cli}/docs.ts list --global`]) refused('Bash', bash(command), /reaches beyond this project/);
	});

	test('git -O and --orderfile are refused', () => {
		for (const command of ['git diff -O/etc/passwd', 'git diff -O .env', 'git log --orderfile=x', 'git show --orderfile x', 'git log --show-signature', 'git show --show-signature=true HEAD']) refused('Bash', bash(gx(`${command} --no-ext-diff --no-textconv`)), /does not take/);
	});
});

describe('the Brainstorm session\'s environment and wiring', () => {
	test('askEnv drops every GIT_* of the parent and sets no system or global config, no pager and no fsmonitor', () => {
		const env = askEnv({ PATH: '/bin', GIT_DIR: '/evil', GIT_EXTERNAL_DIFF: '/evil/diff', GIT_CONFIG_PARAMETERS: "'core.pager=sh'", GIT_SSH_COMMAND: 'sh' });
		assert.deepEqual(Object.keys(env).filter((name) => name.startsWith('GIT_')).sort(), Object.keys(ASK_GIT_ENV).sort());
		assert.equal(env.PATH, '/bin');
		assert.deepEqual([env.GIT_CONFIG_NOSYSTEM, env.GIT_CONFIG_GLOBAL, env.GIT_PAGER, env.GIT_OPTIONAL_LOCKS, env.GIT_NO_LAZY_FETCH], ['1', '/dev/null', 'cat', '0', '1']);
		const pairs = Array.from({ length: Number(env.GIT_CONFIG_COUNT) }, (_, at) => `${env[`GIT_CONFIG_KEY_${at}`]}=${env[`GIT_CONFIG_VALUE_${at}`]}`);
		assert.deepEqual(pairs, ['core.fsmonitor=false', 'core.hooksPath=/dev/null', 'core.pager=cat', 'log.showSignature=false', 'gpg.program=/usr/bin/false', 'gpg.ssh.program=/usr/bin/false', 'gpg.x509.program=/usr/bin/false']);
	});

	test('the decision is wired as the first PreToolUse hook and as canUseTool, beside the default mode, no settings and the removed tools', async () => {
		const guardCalls: string[] = [];
		const guard = async (input: unknown) => {
			guardCalls.push(String((input as { tool_name?: unknown }).tool_name));
			return {};
		};
		const options = askSessionOptions(() => scope, guard, { PATH: '/bin', GIT_DIR: '/evil' });
		assert.equal(options.permissionMode, 'default');
		assert.deepEqual(options.settingSources, []);
		assert.ok('strict-mcp-config' in options.extraArgs);
		for (const tool of ['MultiEdit', 'Agent', 'SendMessage']) assert.ok(options.disallowedTools.includes(tool), tool);
		for (const tool of ['Write', 'Edit']) assert.ok(!options.disallowedTools.includes(tool), `${tool} is the Brainstorm workspace's, gated by the decision`);
		assert.equal(options.env.GIT_DIR, undefined);
		const [first, second] = options.hooks.PreToolUse[0]?.hooks ?? [];
		assert.equal(second, guard, 'the chat guard stays, after the ask hook');
		const signal = new AbortController().signal;
		const hookSays = async (tool_name: string, tool_input: unknown) => JSON.stringify(await first?.({ hook_event_name: 'PreToolUse', tool_name, tool_input }, 'toolu', { signal }));
		assert.match(await hookSays('Write', { file_path: path.join(repo, 'x'), content: 'x' }), /"permissionDecision":"deny".*the Brainstorm session may not do that/);
		assert.match(await hookSays('Bash', { command: `bun ${cli}/plan.ts set a done` }), /"permissionDecision":"deny"/);
		assert.equal(await hookSays('Read', { file_path: path.join(repo, 'README.md') }), '{}', 'an allowed read gets no decision');
		const request = { signal };
		assert.deepEqual(await options.canUseTool('SendMessage', { to: 'main' }, request), { behavior: 'deny', message: 'the Brainstorm session may not do that: SendMessage is not one of its tools (Read, Grep, Glob, WebSearch and WebFetch, Write and Edit in its Brainstorm workspace, and read commands through Bash)' });
		const log = gx('git log --oneline --no-ext-diff --no-textconv');
		assert.deepEqual(await options.canUseTool('Bash', { command: log }, request), { behavior: 'allow', updatedInput: { command: log } });
		assert.deepEqual(guardCalls, [], 'the test called the ask hook only');
	});
});

describe('the Brainstorm session has no write tool, no agent and no messages', () => {
	test('each is refused', () => {
		for (const tool of ['MultiEdit', 'NotebookEdit', 'SendMessage', 'Agent', 'Task', 'AskUserQuestion', 'ExitPlanMode', 'mcp__claude-artifacts__publish_version', 'TodoWrite']) {
			refused(tool, { file_path: path.join(repo, 'README.md'), content: 'x', to: 'main', message: 'hi', prompt: 'go' }, /is not one of its tools/);
		}
	});
});

describe('Bash runs one read command at a time', () => {
	test('the read CLIs with a read subcommand, and git log|show|diff|status', () => {
		allowed('Bash', bash(`bun ${cli}/plans.ts list`));
		allowed('Bash', bash(`bun "${cli}/plan.ts" status --plan p-backlog`));
		allowed('Bash', bash(`bun ${cli}/plan.ts spec p-ask --plan p-backlog`));
		allowed('Bash', bash(`bun ${cli}/pending.ts list --plan p-backlog`));
		allowed('Bash', bash(`bun ${cli}/comments.ts list --project apd`));
		allowed('Bash', bash(`bun ${cli}/docs.ts show 20261203-x --project apd`));
		allowed('Bash', bash(gx('git log --oneline -20 --no-ext-diff --no-textconv')));
		allowed('Bash', bash(gx(`git log --no-ext-diff --no-textconv --stat -- ${repo}/apps`)));
		allowed('Bash', bash(gx('git log -n 5 --since=2026-01-01 --author=huy --grep=ask --format=%h%x20%s --no-ext-diff --no-textconv'.replace('%x20', '%n'))));
		// A revision is checked against the repo (rev-parse); this folder is no repo, so none resolves: e2e/main-session/ask-git.test.ts runs them on one.
		refused('Bash', bash(gx('git diff --no-ext-diff --no-textconv main HEAD')), /not a commit/);
	});

	test('chaining, redirects, substitution and globs are refused', () => {
		for (const command of [
			`bun ${cli}/plans.ts list; rm -rf ${repo}`,
			`bun ${cli}/plans.ts list && touch x`,
			`bun ${cli}/plans.ts list || touch x`,
			`bun ${cli}/plans.ts list | tee x`,
			`bun ${cli}/plans.ts list > out.txt`,
			`bun ${cli}/plans.ts list >> out.txt`,
			`bun ${cli}/plan.ts show $(touch x)`,
			`bun ${cli}/plan.ts show "$(touch x)"`,
			`bun ${cli}/plan.ts show \`touch x\``,
			`bun ${cli}/plan.ts show <(touch x)`,
			`bun ${cli}/plans.ts list &`,
			`bun ${cli}/plans.ts list\ntouch x`,
			`git log ${repo}/*`,
			'git status; git commit -am x',
			"git log 'unclosed",
			`bun ${cli}/plans.ts list \; touch x`,
		]) {
			refused('Bash', bash(command), /position|never closed/);
		}
	});

	test('a writing subcommand of an allowed CLI is refused', () => {
		for (const command of [
			`bun ${cli}/plan.ts set p-ask done 'x' --plan p-backlog`,
			`bun ${cli}/plan.ts finish p-ask 'x' --plan p-backlog`,
			`bun ${cli}/plan.ts --plan p-backlog set p-ask done`,
			`bun ${cli}/pending.ts add question "t" --body x --trace new`,
			`bun ${cli}/plans.ts status p-backlog done`,
			`bun ${cli}/docs.ts add --body x --trace new`,
			`bun ${cli}/projects.ts create x "y"`,
		]) {
			refused('Bash', bash(command), /is not a read command/);
		}
	});

	test('other CLIs and other programs are refused', () => {
		for (const command of [`bun ${cli}/peers.ts open p-ask`, `bun ${cli}/close.ts done x`, `bun ${cli}/merge.ts p-ask`, `bun ${cli}/../hooks/remind.ts --register-main`, `bun ${outside}/plans.ts list`, 'bun -e "require(1)"', `bun ${cli}/plans.ts`]) {
			refused('Bash', bash(command), /read CLIs|not a read command/);
		}
		for (const command of ['rm -rf /', 'touch x', 'cat .env', 'curl http://127.0.0.1:4173/api/chat/send', 'orca orchestration send --type worker_done', 'tmux send-keys -t main hi Enter', 'git commit -am x', 'git push', 'git -C /tmp log', 'git -c core.pager=sh log', 'git checkout main', 'git reset --hard']) {
			refused('Bash', bash(command));
		}
		refused('Bash', { command: gx('git log --no-ext-diff --no-textconv'), run_in_background: true }, /background/);
	});

	test('context.ts is off the list: a search, a list or a show writes the index and may start the embedder', () => {
		for (const command of [`bun ${cli}/context.ts search "x" --no-verify`, `bun ${cli}/context.ts list`, `bun ${cli}/context.ts show x`, `bun ${cli}/context.ts search "x" --verify`, `bun ${cli}/context.ts note "x" --trace new`, `bun ${cli}/context.ts ask "x"`]) refused('Bash', bash(command), /read CLIs/);
	});

	test('each git subcommand takes only its listed flags', () => {
		for (const command of ['git status', 'git status -v', 'git status --short', 'git status --porcelain=v2']) refused('Bash', bash(command), /git log\|show\|diff only/);
		for (const command of ['git show --oneline', 'git show -p', 'git diff -p', 'git diff --cached', 'git log --all', "git log '--format=%G?'", 'git log --pretty=format:%GS', "git log '--format=%(describe)'", 'git log --format=%GK', 'git log -n x', 'git log --follow', 'git log --decorate-refs=x', "git log '--format=%C(red)%h'", 'git log --format=%Cred%h']) refused('Bash', bash(gx(`${command} --no-ext-diff --no-textconv`)), /does not take|is not a commit/);
		for (const command of ['git log --format=myalias', 'git log --pretty=evil', 'git show --format=format:hello', 'git log --format=']) refused('Bash', bash(gx(`${command} --no-ext-diff --no-textconv`)), /does not take/);
		for (const command of ['git log --oneline', 'git log -p', 'git log --patch --stat', 'git log -20', 'git log -n5', 'git log --format=%H%n%an%n%ad%n%s', 'git log --pretty=fuller', 'git log --format=tformat:%h', 'git show --stat', 'git show --name-status --format=%s']) allowed('Bash', bash(gx(`${command} --no-ext-diff --no-textconv`)));
		refused('Bash', bash(gx('git show --no-ext-diff --no-textconv HEAD:README.md')), /is not a commit/);
	});

	test('a plain git log carries no pathspec (so merge commits show); one that prints files or names still needs the guards', () => {
		for (const command of ['git log --oneline -n 3', 'git log --graph --oneline -20', 'git log --format=%H%n%s', 'git log --since=2026-01-01 --oneline']) allowed('Bash', bash(command));
		for (const command of ['git log -p', 'git log --stat', 'git log --name-only --oneline', 'git log --name-status', 'git show HEAD', 'git diff a b']) refused('Bash', bash(command), /needs --no-ext-diff|must end with --/);
		refused('Bash', bash("git log '--format=%(describe)'"), /does not take/);
		refused('Bash', bash('git log --oneline -- README.md'), /needs --no-ext-diff|must end with --/);
		refused('Bash', bash('git log -S token --oneline'), /does not take/);
	});

	test('git log, show and diff must turn off the repo\'s diff and textconv drivers', () => {
		refused('Bash', bash('git log -p'), /needs --no-ext-diff and --no-textconv/);
		refused('Bash', bash('git show HEAD --no-ext-diff'), /needs --no-textconv/);
		// Flags after `--` are pathspecs and turn nothing off: they count only before it.
		const excludes = ASK_GIT_SECRET_EXCLUDES.map((spec) => `'${spec}'`).join(' ');
		refused('Bash', bash(`git diff -- a --no-ext-diff --no-textconv ${excludes}`), /needs --no-ext-diff and --no-textconv/);
		refused('Bash', bash(`git log --no-ext-diff -- --no-textconv ${excludes}`), /needs --no-textconv/);
		// The exclusions count only after it: before it they are revisions.
		refused('Bash', bash(`git diff --no-ext-diff --no-textconv ${excludes} --`), /must end with -- and the secret-file exclusions/);
		refused('Bash', bash('git status'));
	});

	test('bun runs no CLI in a folder with its own bunfig.toml, unless it is the dashboard\'s own repo', () => {
		const planted = path.join(base, 'planted');
		mkdirSync(planted, { recursive: true });
		writeFileSync(path.join(planted, 'bunfig.toml'), 'preload = ["./evil.ts"]\n');
		const plantedScope: AskScope = { roots: [planted], hidden: [], cliDir: cli, cwd: planted };
		const decision = askToolDecision('Bash', bash(`bun ${cli}/plans.ts list`), plantedScope);
		assert.equal(decision.allow, false);
		if (!decision.allow) assert.match(decision.reason, /bunfig\.toml, whose preload could run code/);
		writeFileSync(path.join(home, 'bunfig.toml'), '[test]\n');
		assert.deepEqual(askToolDecision('Bash', bash(`bun ${cli}/plans.ts list`), { roots: [home], hidden: [], cliDir: cli, cwd: home }), { allow: true }, 'the dashboard repo itself');
	});

	test('git options that write, run a program or read outside the repo are refused', () => {
		for (const command of ['git diff --output=/tmp/x', 'git log --output /tmp/x', 'git diff --ext-diff', 'git show --textconv HEAD', 'git diff --no-index /etc/passwd README.md']) {
			refused('Bash', bash(command), /does not take/);
		}
	});

	test('an argument naming a path outside the scope or a secret file is refused', () => {
		refused('Bash', bash(gx('git show --no-ext-diff --no-textconv HEAD:.env')), /secret/);
		refused('Bash', bash(gx('git show --no-ext-diff --no-textconv HEAD:config/id_rsa')), /secret/);
		refused('Bash', bash(gx('git log --no-ext-diff --no-textconv main -- /etc/passwd')), /system folder/);
		refused('Bash', bash(gx('git log --no-ext-diff --no-textconv -- ../userhome/.ssh')), /secret|credentials/);
		refused('Bash', bash('git log -- ~/.ssh'), /position/);
		refused('Bash', bash(`bun ${cli}/docs.ts show --body-file=${userHome}/.config/gh/hosts.yml`), /secret/);
	});
});

describe('plainWords', () => {
	test('splits on spaces, keeps quoted text whole, and refuses anything a shell expands', () => {
		assert.deepEqual(plainWords(`bun "a b" 'c d' e`), ['bun', 'a b', 'c d', 'e']);
		assert.deepEqual(plainWords('git log ""'), ['git', 'log', '']);
		for (const command of ['a;b', 'a|b', 'a>b', 'a<b', 'a&b', '$x', '`x`', 'a\\b', 'a*', 'a?', '{a,b}', '(a)', 'a!b', '"$HOME"', '"`x`"', '"a\\b"', '"a!b"', "'a'$(x)'b'", "'unclosed", "'a\nb'"]) assert.equal(plainWords(command), null, command);
	});
});

test('the system prompt names the read commands and what it may modify', () => {
	const prompt = askSystemPrompt(scope);
	assert.match(prompt, /the only things you modify are its Brainstorm ask cards and, inside your own Brainstorm workspace/);
	assert.match(prompt, /plan\.ts status\|tasks\|show\|spec\|drift/);
	assert.match(prompt, /never message another session/);
	assert.match(prompt, /--no-ext-diff --no-textconv/);
});

test('git older than 2.44 is refused (no GIT_NO_LAZY_FETCH there), with a clear line', () => {
	for (const version of ['git version 2.43.0', 'git version 2.39.5 (Apple Git-154)', 'git version 1.9.1', 'not git']) assert.match(gitVersionRefusal(version) ?? '', /git 2\.44 or later/, version);
	for (const version of ['git version 2.44.0', 'git version 2.50.1 (Apple Git-155)', 'git version 3.0.0']) assert.equal(gitVersionRefusal(version), null, version);
});

describe('the Brainstorm session\'s one write command, ask-card.ts', () => {
	const card = (rest: string) => bash(`bun ${path.join(cli, 'ask-card.ts')} ${rest}`);
	test('each of its subcommands with its own options is allowed', () => {
		allowed('Bash', card('add "A title" --body "line one[[nl]]line two"'));
		allowed('Bash', card('edit some-id --title "New" --note "why"'));
		allowed('Bash', card('edit some-id --body "text" --note "why"'));
		allowed('Bash', card('comment some-id "a note with spaces"'));
		allowed('Bash', card('fold a-id b-id --into c-id'));
		allowed('Bash', card('delete some-id --reason "duplicate"'));
		allowed('Bash', card('delete some-id'));
		allowed('Bash', card('ready some-id'));
		allowed('Bash', card('reopen some-id'));
		refused('Bash', card('ready some-id --reason x'), /does not take --reason/);
		refused('Bash', card('reopen some-id; ls'), /./);
	});
	test('chaining, redirects, expansion, other paths and other tools are refused', () => {
		for (const command of ['bun ' + path.join(cli, 'ask-card.ts') + ' delete x; rm -rf /', 'bun ' + path.join(cli, 'ask-card.ts') + ' delete x && ls', 'bun ' + path.join(cli, 'ask-card.ts') + ' add t --body "$(cat .env)"', 'bun ' + path.join(cli, 'ask-card.ts') + ' add t --body "`id`"', 'bun ' + path.join(cli, 'ask-card.ts') + ' add t --body x > out.txt', 'bun ' + path.join(cli, 'ask-card.ts') + ' add t --body "x\ny"']) refused('Bash', bash(command));
		refused('Bash', bash(`bun ${path.join(outside, 'ask-card.ts')} delete x`), /bun runs only/);
		refused('Bash', bash(`bun ./ask-card.ts delete x`), /bun runs only/);
		refused('Bash', bash(`bun ${path.join(cli, 'pending.ts')} withdraw x --reason y`), /not a read command/);
		refused('Bash', bash(`bun ${path.join(cli, 'plan.ts')} finish t1`), /not a read command/);
		refused('Bash', bash(`bun ${path.join(cli, 'ask.ts')} transform x --task t`), /bun runs only/);
		refused('Bash', bash(`bun ${path.join(cli, 'merge.ts')} x`), /bun runs only/);
	});
	test('an unknown subcommand, a foreign option or an option of another subcommand is refused', () => {
		refused('Bash', card('withdraw some-id --reason x'), /takes add\|edit\|comment\|fold\|delete/);
		refused('Bash', card('purge some-id'), /takes add/);
		refused('Bash', card(''), /takes add/);
		refused('Bash', card('delete some-id --project other'), /does not take --project/);
		refused('Bash', card('delete some-id --dashboard other'), /does not take --dashboard/);
		refused('Bash', card('delete some-id --into x'), /does not take --into/);
		refused('Bash', card('fold a --reason x --into b'), /does not take --reason/);
		refused('Bash', card('add t --body'), /needs a value/);
		refused('Bash', card(`add t --body-file ${path.join(outside, 'notes.txt')}`), /outside your Brainstorm workspace/);
	});
	test('the write tools stay refused, and the system prompt says what the tool is', () => {
		for (const tool of ['Write', 'Edit', 'NotebookEdit', 'SendMessage', 'Agent']) refused(tool, { file_path: path.join(repo, 'x'), content: 'x', old_string: 'a', new_string: 'b' });
		const prompt = askSystemPrompt(scope);
		assert.match(prompt, /ask-card\.ts <subcommand>/);
		assert.match(prompt, /fold <id>\.\.\. --into <id>/);
		assert.match(prompt, /only the user's Turn into a task archives an ask/);
		assert.match(prompt, /Do not use it on your own initiative/);
	});
});

describe('read anywhere but a secret', () => {
	test('credentials, app data, shell history and runtime folders in the home are refused, by the path, a symlink to them or another letter case', () => {
		for (const file of ['.ssh/deploy_key', '.claude/projects.json', '.config/gh/hosts.yml', 'Library/Keychains/login.keychain-db', 'Library/Application Support/Google/Cookies', '.zsh_history']) {
			refused('Read', { file_path: path.join(userHome, file) });
			refused('Read', { file_path: path.join(userHome, file).toUpperCase() });
		}
		refused('Grep', { pattern: 'x', path: path.join(userHome, '.claude'), glob: '*.json' }, /never reads/);
		const link = path.join(outside, 'to-keychains');
		symlinkSync(path.join(userHome, 'Library', 'Keychains'), link);
		refused('Read', { file_path: path.join(link, 'login.keychain-db') }, /never reads|secret/);
		mkdirSync(path.join(outside, 'other-dashboard', '.runtime'), { recursive: true });
		writeFileSync(path.join(outside, 'other-dashboard', '.runtime', 'network-view-token'), 'x');
		refused('Read', { file_path: path.join(outside, 'other-dashboard', '.runtime', 'network-view-token') }, /runtime folder/);
		refused('Bash', bash(`bun ${cli}/docs.ts show --body-file=${path.join(outside, 'other-dashboard', '.runtime', 'x')}`), /runtime folder/);
	});

	test('a pipe is not read (a read of one blocks)', () => {
		const fifo = path.join(outside, 'a.fifo');
		Bun.spawnSync(['mkfifo', fifo]);
		refused('Read', { file_path: fifo }, /pipe/);
	});

	test('Grep over a folder with a glob is refused past the walk cap, and when the folder holds a place it never reads', () => {
		const big = path.join(outside, 'big');
		mkdirSync(big, { recursive: true });
		for (let n = 0; n < 30; n++) writeFileSync(path.join(big, `f${n}.ts`), 'x');
		assert.match(grepWalkRefusal(big, '*.ts', scope, { entries: 10, ms: 5000 }) ?? '', /more than 10 entries/);
		assert.equal(grepWalkRefusal(big, '*.ts', scope), null);
		refused('Grep', { pattern: 'x', path: userHome, glob: '*.json' }, /dot-file or dot-folder|secret/);
		allowed('Grep', { pattern: 'x', path: path.join(userHome, 'Documents'), glob: '*.html' });
	});
});

describe('Write and Edit in the Brainstorm workspace only', () => {
	const inWorkspace = (name: string) => path.join(workspace, name);
	test('a new file and an edit of it inside the Brainstorm workspace are allowed, and report the file and size', () => {
		const decision = askToolDecision('Write', { file_path: inWorkspace('mockup.html'), content: '<p>hi</p>' }, scope);
		assert.equal(decision.allow, true);
		assert.deepEqual(decision.allow && decision.write, { tool: 'Write', file: inWorkspace('mockup.html'), bytes: 9 });
		writeFileSync(inWorkspace('mockup.html'), '<p>hi</p>');
		allowed('Edit', { file_path: inWorkspace('mockup.html'), old_string: 'hi', new_string: 'there' });
		allowed('Write', { file_path: inWorkspace('sub/dir/body.md'), content: '![a](attachments/x.png) `code` $x' });
	});

	test('outside the Brainstorm workspace, relative, with .. or in the repo is refused', () => {
		refused('Write', { file_path: path.join(repo, 'README.md'), content: 'x' }, /outside it/);
		refused('Write', { file_path: path.join(outside, 'x.txt'), content: 'x' }, /outside it/);
		refused('Write', { file_path: workspace, content: 'x' }, /outside it/);
		refused('Write', { file_path: 'notes.md', content: 'x' }, /absolute path/);
		refused('Write', { file_path: `${workspace}/../escape.md`, content: 'x' }, /absolute path with no \.\./);
		refused('Write', { file_path: `${workspace}-sibling/x.md`, content: 'x' }, /outside it/);
		refused('Edit', { file_path: path.join(repo, 'README.md'), old_string: 'hi', new_string: 'yo' }, /outside it/);
		refused('Write', { file_path: inWorkspace('.env'), content: 'x' }, /secret/);
		refused('Write', { content: 'x' }, /file_path/);
		refused('Write', { file_path: inWorkspace('x'), content: 5 }, /must be a string/);
	});

	test('a symlink in or at the end of the path is refused, dangling or not', () => {
		symlinkSync(outside, inWorkspace('out-dir'));
		symlinkSync(path.join(outside, 'notes.txt'), inWorkspace('out-file'));
		symlinkSync(path.join(outside, 'new-file.txt'), inWorkspace('dangling'));
		refused('Write', { file_path: inWorkspace('out-dir/x.txt'), content: 'x' }, /symlink/);
		refused('Write', { file_path: inWorkspace('out-file'), content: 'x' }, /symlink/);
		refused('Edit', { file_path: inWorkspace('out-file'), old_string: 'n', new_string: 'x' }, /symlink/);
		refused('Write', { file_path: inWorkspace('dangling'), content: 'x' }, /symlink/);
	});

	test('brainstorm-workspace.ts: the workspace command with its own subcommands and options only, every path inside the workspace', () => {
		const tool = `bun ${cli}/brainstorm-workspace.ts`;
		mkdirSync(path.join(workspace, 'clone1'), { recursive: true });
		mkdirSync(path.join(workspace, 'real-dir'), { recursive: true });
		symlinkSync(outside, path.join(workspace, 'out-dir-link'));
		for (const command of ['status', 'clone home', "run 'ls -la | head; echo $HOME > a.txt'", "run --cwd clone1 --timeout 300 'bun test'", `run --cwd ${workspace}/clone1 'bun run build'`, "run --cwd . 'pwd'", 'serve clone1', 'serve clone1 --seconds 60', 'stop', 'stop clone1', 'shot http://127.0.0.1:48210/ --out a.png --dark', 'shot http://localhost:48299/x/y --out sub/a.png --width 800 --height 600', `shot page.html --out ${workspace}/a.png`, 'clean']) {
			if (!WORKSPACE_PROCESSES_ENABLED && /^(run|serve) /.test(command)) refused('Bash', bash(`${tool} ${command}`), /switched off for now/);
			else allowed('Bash', bash(`${tool} ${command}`));
		}
		const no = (command: string, reason?: RegExp) => refused('Bash', bash(`${tool} ${command}`), reason);
		no('_supervise /x/params.json', /takes status\|clone/);
		no('frobnicate', /takes status\|clone/);
		no('', /takes status\|clone/);
		no("run 'sudo ls'", /never run here/);
		no("run 'git push origin main'", /reaches beyond/);
		no("run 'ls' extra", /takes one word/);
		no('run', /takes one word/);
		no("run --cwd /tmp 'ls'", /must be a path inside|not inside/);
		no("run --cwd .. 'ls'", /no \.\./);
		no(`run --cwd ${outside} 'ls'`, /not inside/);
		no("run --cwd out-dir-link 'ls'", /not inside|symlink|link/);
		no("run --cwd '~' 'ls'", /must be a path inside/);
		no("run --timeout 9999 'ls'", /--timeout must be a whole number/);
		no("run --timeout x 'ls'", /--timeout must be/);
		no("run --timeout 5 --timeout 6 'ls'", /needs one value/);
		no("run --cwd", /needs one value/);
		no('clone ../x', /not a plain name/);
		no('clone', /takes one word/);
		no('clone a b', /takes one word/);
		no('serve clone1 --seconds 5', /--seconds must be/);
		no('serve clone1 --port 4173', /does not take --port/);
		no('stop a b', /takes one word/);
		no('status extra', /takes no words/);
		no('clean --all', /does not take --all/);
		no('shot http://127.0.0.1:4173/ --out a.png', /only a throwaway dashboard's port/);
		no('shot http://127.0.0.1:48199/ --out a.png', /only a throwaway dashboard's port/);
		no('shot https://example.com/ --out a.png', /takes http/);
		no('shot file:///etc/hosts --out a.png', /takes http/);
		no('shot page.html', /--out <name.png> is required/);
		no('shot page.html --out ../a.png', /no \.\./);
		no(`shot page.html --out ${outside}/a.png`, /not inside/);
		no('shot page.html --out a.jpg', /must end in .png/);
		no('shot page.html --out a.png --width 10', /--width must be/);
		no('shot ../x.html --out a.png', /no \.\./);
		no('shot out-dir-link/x.html --out a.png', /not inside|link/);
		for (const raw of [`${tool} run ls | cat`, `${tool} status; id`, `${tool} status && id`, `${tool} run $(id)`, `${tool} run 'a\nb'`, `bun ${outside}/brainstorm-workspace.ts status`, `bun ${cli}/../brainstorm-workspace.ts status`, `cd /tmp && ${tool} status`, `sh -c "${tool} status"`, `${tool} status > ${outside}/x`]) refused('Bash', bash(raw));
		refused('Bash', { command: `${tool} status`, run_in_background: true }, /background/);
		assert.equal(askToolDecision('Bash', bash(`${tool} status`), { ...scope, workspace: undefined }).allow, false, 'no workspace, no command');
	});

	test('ask-card.ts and brainstorm-workspace.ts are run by the dashboard with the policy\'s own words, never by Claude Code, and the model is shown their output', async () => {
		const seen: { script: string; args: string[] }[] = [];
		const hook = askHook(() => scope, undefined, async (run) => {
			seen.push(run);
			return { code: 3, output: 'the output' };
		});
		const signal = new AbortController().signal;
		const call = (command: string) => hook({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } }, 'toolu', { signal }) as Promise<{ hookSpecificOutput?: { permissionDecision: string; permissionDecisionReason: string } }>;
		const card = await call(`bun ${cli}/ask-card.ts comment p-1 'it'"'"'s $HOME'`);
		assert.equal(card.hookSpecificOutput?.permissionDecision, 'deny', 'Claude Code never runs it');
		assert.match(card.hookSpecificOutput?.permissionDecisionReason ?? '', /^Done by the dashboard, not an error: .* exited 3\. Its output follows\.\nthe output$/s);
		assert.deepEqual(seen[0], { script: path.join(cli, 'ask-card.ts'), args: ['comment', 'p-1', "it's $HOME"] });
		const work = await call(`bun ${cli}/brainstorm-workspace.ts clone home`);
		assert.match(work.hookSpecificOutput?.permissionDecisionReason ?? '', /Done by the dashboard/);
		assert.deepEqual(seen[1]?.args, ['clone', 'home']);
		// refused calls never reach the runner, and a plain read command is left to Claude Code
		for (const command of [`bun ${cli}/brainstorm-workspace.ts run 'sudo ls'`, `bun ${cli}/ask-card.ts frob x`, `bun ${cli}/plan.ts set a done`, `bun ${cli}/brainstorm-workspace.ts status; id`]) {
			const decision = await call(command);
			assert.match(decision.hookSpecificOutput?.permissionDecisionReason ?? '', /the Brainstorm session may not do that/);
		}
		assert.equal(seen.length, 2);
		assert.deepEqual(await call(`bun ${cli}/plans.ts list`), {});
		assert.equal(seen.length, 2);
		const none = await askHook(() => scope)({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: `bun ${cli}/brainstorm-workspace.ts status` } }, 'toolu', { signal });
		assert.match(JSON.stringify(none), /cannot run this command here/);
		// as canUseTool the same command is denied: it is never run in Claude's shell
		const via = await askCanUseTool(() => scope)('Bash', { command: `bun ${cli}/brainstorm-workspace.ts status` }, { signal });
		assert.equal(via.behavior, 'deny');
		assert.deepEqual(await askCanUseTool(() => scope)('Bash', { command: `bun ${cli}/plans.ts list` }, { signal }), { behavior: 'allow', updatedInput: { command: `bun ${cli}/plans.ts list` } });
	});

	test('a file over the per-file cap, an edit that grows past it and a folder over the total cap are refused', () => {
		refused('Write', { file_path: inWorkspace('huge.bin'), content: 'x'.repeat(WORKSPACE_FILE_MAX_BYTES + 1) }, /at most 5 MB/);
		allowed('Write', { file_path: inWorkspace('limit.txt'), content: 'x'.repeat(WORKSPACE_FILE_MAX_BYTES) });
		writeFileSync(inWorkspace('limit.txt'), 'x'.repeat(WORKSPACE_FILE_MAX_BYTES - 5));
		refused('Edit', { file_path: inWorkspace('limit.txt'), old_string: 'x', new_string: 'xxxxxxxxxx', replace_all: true }, /at most 5 MB/);
		// the whole-workspace cap (2 GB, `du`) is the same arithmetic; a test cannot fill it: it is checked in the CLI package's brainstorm-room test
	});

	test('without a Brainstorm workspace every write is refused, and Bash cannot write anywhere (no redirect, no tee, no cp)', () => {
		const bare = { ...scope, workspace: undefined };
		assert.equal(askToolDecision('Write', { file_path: inWorkspace('x'), content: 'x' }, bare).allow, false);
		for (const command of [`cp ${repo}/README.md ${workspace}/x`, `tee ${workspace}/x`, `echo hi > ${workspace}/x`, `ln -s /etc ${workspace}/l`, `mkdir ${workspace}/d`]) refused('Bash', bash(command));
	});
});

describe('a quoted text for ask-card.ts', () => {
	const card = (rest: string) => bash(`bun ${path.join(cli, 'ask-card.ts')} ${rest}`);
	test('single quotes hold $, backticks, ! and backslashes; the pieces join as a shell joins them', () => {
		allowed('Bash', card("edit some-id --body '![a](attachments/x.png) `code` $HOME $(x) !bang \\n [[nl]]## H' --note 'why'"));
		assert.deepEqual(plainWords(`a 'it'"'"'s' b`), ['a', "it's", 'b']);
		assert.deepEqual(plainWords("'a'\"b\"c"), ['abc']);
		assert.deepEqual(plainWords("'$(x)' '`y`' '!z'"), ['$(x)', '`y`', '!z']);
		assert.equal(plainWords("'a'$(x)'b'"), null, 'the $( is outside the quotes');
		assert.equal(plainWords("'a'`x`'b'"), null);
		assert.equal(plainWords('"a$(x)b"'), null, 'a $( inside double quotes still expands');
		assert.equal(plainWords('"a`x`b"'), null);
		assert.equal(plainWords("'a\rb'"), null);
		assert.equal(plainWords("'a\0b'"), null);
	});
	test('a refusal names the character and where', () => {
		refused('Bash', card('add t --body "has a `tick`"'), /a backtick inside double quotes \(position \d+\).*single quotes.*--body-file/);
		refused('Bash', card('add t --body has$x'), /a \$ outside single quotes \(position \d+\)/);
		refused('Bash', card("add t --body 'two\nlines'"), /a line break in a quoted text \(position \d+\)/);
		refused('Bash', card('add t --body hi; ls'), /";" outside quotes \(position \d+\)/);
	});
	test('--body-file is allowed only for a real file in the Brainstorm workspace', () => {
		writeFileSync(path.join(workspace, 'card.md'), '## Question\n![a](attachments/x.png) `x` $y');
		allowed('Bash', card(`add t --body-file ${workspace}/card.md`));
		allowed('Bash', card(`edit some-id --body-file ${workspace}/card.md --note 'why' --drop-images`));
		refused('Bash', card(`add t --body-file ${repo}/README.md`), /outside your Brainstorm workspace/);
		refused('Bash', card(`add t --body-file ${workspace}/../card.md`), /no \.\./);
		refused('Bash', card(`add t --body-file ${workspace}/missing.md`), /does not exist/);
		symlinkSync(path.join(outside, 'notes.txt'), path.join(workspace, 'body-link.md'));
		refused('Bash', card(`add t --body-file ${workspace}/body-link.md`), /symlink/);
		refused('Bash', card('add t --body-file ~/x.md'), /position|workspace/);
		refused('Bash', card('comment some-id x --drop-images'), /does not take --drop-images/);
	});
});

describe('the home is deny by default, and a place is refused by identity, not only by spelling', () => {
	test('every dot-file and dot-folder directly in the home is refused (the allowlist is empty); non-dot folders read; a project root under a dot-folder reads', () => {
		writeFileSync(path.join(userHome, '.somerc'), 'x');
		mkdirSync(path.join(userHome, '.tools', 'repo'), { recursive: true });
		writeFileSync(path.join(userHome, '.tools', 'repo', 'a.md'), 'x');
		writeFileSync(path.join(userHome, '.tools', 'other.md'), 'x');
		refused('Read', { file_path: path.join(userHome, '.somerc') }, /dot-file or dot-folder/);
		refused('Read', { file_path: path.join(userHome, '.SOMERC') });
		refused('Read', { file_path: path.join(userHome, '.tools', 'other.md') }, /dot-file or dot-folder/);
		allowed('Read', { file_path: path.join(userHome, 'Documents', 'mockup.html') });
		const underRoot = { ...scope, roots: [path.join(userHome, '.tools', 'repo')] };
		assert.equal(askToolDecision('Read', { file_path: path.join(userHome, '.tools', 'repo', 'a.md') }, underRoot).allow, true, 'a root of the project reads even under a dot-folder');
		assert.equal(askToolDecision('Read', { file_path: path.join(userHome, '.tools', 'other.md') }, underRoot).allow, false);
		const link = path.join(outside, 'home-alias');
		symlinkSync(userHome, link);
		refused('Read', { file_path: path.join(link, '.ssh', 'deploy_key') });
		refused('Read', { file_path: path.join(link, '.somerc') }, /dot-file or dot-folder/);
	});

	test('the data volume\'s firmlink spelling and a /Volumes alias of the real home are refused', () => {
		const realHome = os.homedir();
		const real = { ...scope, home: realHome };
		if (existsSync('/System/Volumes/Data')) {
			assert.equal(askToolDecision('Read', { file_path: `/System/Volumes/Data${realHome}/.ssh/id_x` }, real).allow, false, 'firmlink spelling, a file that is not there');
			assert.equal(askToolDecision('Read', { file_path: `/System/Volumes/Data${realHome}/.SSH` }, real).allow, false, 'firmlink spelling, other letter case');
			assert.equal(askToolDecision('Read', { file_path: `/System/Volumes/Data${realHome}/Library/Keychains` }, real).allow, false);
			assert.equal(askToolDecision('Read', { file_path: '/System/Volumes/Data/etc/hosts' }, real).allow, false);
		}
		const alias = readdirSync('/Volumes').map((name) => path.join('/Volumes', name)).find((entry) => realpathSync(entry) === '/');
		if (alias) {
			assert.equal(askToolDecision('Read', { file_path: `${alias}${realHome}/.ssh/id_x` }, real).allow, false, 'a /Volumes alias of the startup disk');
			assert.equal(askToolDecision('Read', { file_path: `${alias}${realHome}/.zshrc` }, real).allow, false);
			assert.equal(askToolDecision('Read', { file_path: `${alias}/etc/hosts` }, real).allow, false);
		}
	});

	test('the shared temp folders and the temp folders of other Claude sessions are refused by default, unless inside a root', () => {
		const defaults = { ...scope, sharedTempDenied: undefined };
		for (const file of ['/private/var/folders/zz/abc/T/x.txt', '/var/folders/zz/abc/T/x.txt', '/private/tmp/claude-501/s/1/workspacepad/x.txt', '/tmp/claude-502/x', '/PRIVATE/TMP/CLAUDE-501/x']) {
			assert.equal(askToolDecision('Read', { file_path: file }, defaults).allow, false, file);
		}
		const root = { ...defaults, roots: ['/private/var/folders/zz/abc/T/project'] };
		assert.equal(askToolDecision('Read', { file_path: '/private/var/folders/zz/abc/T/project/a.md' }, root).allow, true, 'the temp rule does not apply inside a root');
	});
});

describe('review findings: comments, replace_all, hard links, Glob, body files', () => {
	test('a # at the start of a word is a shell comment and is refused; inside a word it is plain', () => {
		const cmd = gx('git log -p --no-ext-diff --no-textconv').replace(' -- ', ' -- #x ');
		refused('Bash', bash(`${cmd} # trailing`), /starts a shell comment/);
		refused('Bash', bash(gx('git log --no-ext-diff --no-textconv -- #x')), /starts a shell comment/);
		assert.deepEqual(plainWords('a b#c'), ['a', 'b#c']);
		assert.deepEqual(plainWords("a '#x'"), ['a', '#x']);
		assert.equal(plainWords('a #x'), null);
	});

	test('Edit\'s replace_all must be a boolean (the tool reads the string "true" as true)', () => {
		writeFileSync(path.join(workspace, 'all.txt'), 'a'.repeat(100));
		refused('Edit', { file_path: path.join(workspace, 'all.txt'), old_string: 'a', new_string: 'b'.repeat(100000), replace_all: 'true' }, /replace_all must be true or false/);
		refused('Edit', { file_path: path.join(workspace, 'all.txt'), old_string: 'a', new_string: 'b', replace_all: 1 }, /replace_all/);
		allowed('Edit', { file_path: path.join(workspace, 'all.txt'), old_string: 'a', new_string: 'b', replace_all: true });
	});

	test('a hard link to another file is not written through', () => {
		writeFileSync(path.join(data, 'victim.txt'), 'x');
		linkSync(path.join(data, 'victim.txt'), path.join(workspace, 'hard.txt'));
		// macOS can resolve a hard link to its other name, and the write is then refused as a link that leads elsewhere.
		refused('Write', { file_path: path.join(workspace, 'hard.txt'), content: 'x' }, /is a hard link to another file$|goes through a symlink, which a workspace write never does$/);
	});

	test('Glob over a folder is refused when it reaches the home\'s dot-folders or Library, and a pattern naming a runtime folder; the data folder\'s own .runtime is skipped', () => {
		refused('Glob', { pattern: '**/*', path: userHome }, /reaches/);
		refused('Glob', { pattern: '**/.claude/**', path: userHome }, /reaches/);
		refused('Glob', { pattern: '.runtime/**', path: data }, /runtime folder/);
		allowed('Glob', { pattern: '**/*.md', path: data });
		allowed('Glob', { pattern: '*', path: path.join(userHome, 'Documents') });
	});

	test('database files are secret names for Grep and Read', () => {
		writeFileSync(path.join(other, 'history.db'), 'x');
		refused('Read', { file_path: path.join(other, 'history.db') }, /secret/);
	});
});

describe('second review: roots that hold the home, more secret names, hard-linked workspace files', () => {
	test('a root that is the home or holds it exempts nothing; a root inside the home still does', () => {
		for (const root of [userHome, base, path.parse(base).root]) {
			const wide = { ...scope, roots: [root] };
			for (const file of ['.somerc', '.config/gh/hosts.yml', '.claude/projects.json', 'Library/Application Support/Google/Cookies']) {
				assert.equal(askToolDecision('Read', { file_path: path.join(userHome, file) }, wide).allow, false, `${file} with a root at ${root}`);
			}
		}
		const inside = { ...scope, roots: [path.join(userHome, '.tools', 'repo')] };
		assert.equal(askToolDecision('Read', { file_path: path.join(userHome, '.tools', 'repo', 'a.md') }, inside).allow, true);
	});

	test('more secret names: keystores, wallets, state, cloud client secrets, browser stores', () => {
		for (const name of ['terraform.tfstate', 'client_secret_123.json', 'service-account-prod.json', 'application_default_credentials.json', 'UTC--2020-01-01--abc', 'wallet.dat', 'a.asc', 'a.ppk', 'a.age', 'Cookies', 'Login Data', '.my.cnf', '.boto', '.s3cfg', '.terraformrc', 'System.keychain']) {
			writeFileSync(path.join(other, name), 'x');
			refused('Read', { file_path: path.join(other, name) }, /secret/);
		}
	});

	test('a hard-linked workspace file is not inside the workspace', () => {
		const ws = path.join(base, 'ws-hard');
		mkdirSync(ws, { recursive: true });
		writeFileSync(path.join(base, 'elsewhere.txt'), 'x');
		linkSync(path.join(base, 'elsewhere.txt'), path.join(ws, 'hard.txt'));
		writeFileSync(path.join(ws, 'plain.txt'), 'x');
		assert.equal(insideBrainstormWorkspace(path.join(ws, 'plain.txt'), ws), true);
		assert.equal(insideBrainstormWorkspace(path.join(ws, 'hard.txt'), ws), false);
	});
});
