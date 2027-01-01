// The Brainstorm session's git rule run through a real git (apps/server/src/addons/chat-engine/chat-host/ask-policy.ts): on a fixture repo with a committed .env, a nested
// .env.prod, a .pem and an id_rsa, `git log -p`, `git show` and `git diff` without the secret-file exclusions are refused with the command to run
// instead, and with them git prints none of those files, top or nested, under the Brainstorm session's fixed git environment (askEnv).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { ASK_GIT_SECRET_EXCLUDES, ASK_SECRET_DENY_RULES, askEnv, gitFolderSymlink, resetGitFolderWalk, askToolDecision, plainWords, type AskScope } from '../../apps/server/src/addons/chat-engine/chat-host/ask-policy.ts';

const base = mkdtempSync(path.join(os.tmpdir(), 'ask-git-'));
afterAll(() => rmSync(base, { recursive: true, force: true }), 60_000);
const fixture = path.join(base, 'fixture');
const cli = path.join(base, 'home', 'cli');
mkdirSync(path.join(fixture, 'nested'), { recursive: true });
mkdirSync(path.join(fixture, 'upper'), { recursive: true });
for (const folder of ['.ssh', '.aws', 'nested/.gnupg']) mkdirSync(path.join(fixture, folder), { recursive: true });
const bash = (command: string) => ({ command });
/** A git log|show|diff as the policy wants it: the secret exclusions after `--`. */
const gx = (command: string) => [command, ...(command.includes(' -- ') ? [] : ['--']), ...ASK_GIT_SECRET_EXCLUDES.map((spec) => `'${spec}'`)].join(' ');
const git = (...args: string[]) => spawnSync('git', args, { cwd: fixture, encoding: 'utf8', env: { ...askEnv({ PATH: process.env.PATH ?? '', HOME: base }), GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });

describe('tracked secret files never show through git', () => {
	git('init', '-q', '-b', 'main');
	writeFileSync(path.join(fixture, '.env'), 'TOP_SECRET=top-env-value\n');
	writeFileSync(path.join(fixture, 'nested', '.env.prod'), 'NESTED_SECRET=nested-env-value\n');
	writeFileSync(path.join(fixture, 'nested', 'server.pem'), 'PEM-SECRET-BODY\n');
	writeFileSync(path.join(fixture, 'id_rsa'), 'RSA-SECRET-BODY\n');
	// The same names in other letter cases, which a case-insensitive file system opens as the real file.
	writeFileSync(path.join(fixture, 'upper', 'Key.PEM'), 'UPPER-PEM-BODY\n');
	writeFileSync(path.join(fixture, 'upper', '.ENV'), 'UPPER_SECRET=upper-env-value\n');
	writeFileSync(path.join(fixture, 'upper', 'ID_rsa'), 'UPPER-RSA-BODY\n');
	writeFileSync(path.join(fixture, 'ID_RSA'), 'TOP-UPPER-RSA-BODY\n');
	// Secret folders whose files have no secret name of their own: only a folder exclusion hides them.
	writeFileSync(path.join(fixture, '.ssh', 'deploy_key'), 'SSH-DEPLOY-KEY-BODY\n');
	writeFileSync(path.join(fixture, '.aws', 'config'), 'AWS-CONFIG-BODY\n');
	writeFileSync(path.join(fixture, 'nested', '.gnupg', 'pubring.kbx'), 'GNUPG-BODY\n');
	writeFileSync(path.join(fixture, 'app.ts'), 'export const visible = 1;\n');
	git('add', '-A');
	git('-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'with secrets');
	writeFileSync(path.join(fixture, '.env'), 'TOP_SECRET=changed-env-value\n');
	writeFileSync(path.join(fixture, 'app.ts'), 'export const visible = 2;\n');
	// A second commit, so a diff has two commits to compare (the Brainstorm session never diffs the working tree).
	git('add', '-A');
	git('-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'changed');
	// The first commit by its sha: `HEAD~1` holds a `~`, which the plain-word rule refuses.
	const first = git('rev-parse', 'HEAD^').stdout.trim();
	const fixtureScope: AskScope = { roots: [fixture], hidden: [], cliDir: cli, cwd: fixture };
	const SECRETS = /top-env-value|changed-env-value|nested-env-value|PEM-SECRET-BODY|RSA-SECRET-BODY|UPPER-PEM-BODY|upper-env-value|UPPER-RSA-BODY|TOP-UPPER-RSA-BODY|SSH-DEPLOY-KEY-BODY|AWS-CONFIG-BODY|GNUPG-BODY/;

	test('log -p, show and diff without the exclusions are refused, with the command to run instead', () => {
		for (const command of ['git log -p --no-ext-diff --no-textconv', 'git show --no-ext-diff --no-textconv HEAD', 'git diff --no-ext-diff --no-textconv', 'git diff --no-ext-diff --no-textconv -- app.ts']) {
			const decision = askToolDecision('Bash', bash(command), fixtureScope);
			assert.equal(decision.allow, false, command);
			if (!decision.allow) assert.match(decision.reason, /must end with -- and the secret-file exclusions.*:\(exclude,top,glob,icase\)\*\*\/\.env\*/);
		}
		const partial = askToolDecision('Bash', bash("git show --no-ext-diff --no-textconv HEAD -- ':(exclude,top,glob,icase)**/.env*'"), fixtureScope);
		assert.equal(partial.allow, false, 'every exclusion, not one');
		const older = ['.env*', '**/.env*', '*.pem', '**/*.pem', 'id_*', '**/id_*'];
		for (const magic of ['exclude,glob', 'exclude,glob,icase']) {
			const specs = older.map((glob) => `':(${magic})${glob}'`).join(' ');
			assert.equal(askToolDecision('Bash', bash(`git log -p --no-ext-diff --no-textconv -- ${specs}`), fixtureScope).allow, false, `${magic}: without top and icase they miss Key.PEM, or a root .env from a subfolder`);
		}
	});

	test('with the exclusions the policy asks for, git runs and prints no secret file, top or nested', () => {
		for (const command of ['git log -p --no-ext-diff --no-textconv', 'git log -p --no-ext-diff --no-textconv main', 'git log --no-ext-diff --no-textconv --stat -n 1 main', 'git show --no-ext-diff --no-textconv HEAD', `git diff --no-ext-diff --no-textconv ${first} HEAD`, 'git log --stat --no-ext-diff --no-textconv', `git diff --no-ext-diff --no-textconv ${first}..HEAD --name-only`]) {
			const full = gx(command);
			assert.deepEqual(askToolDecision('Bash', bash(full), fixtureScope), { allow: true }, full);
			const words = plainWords(full) ?? [];
			const run = git(...words.slice(1));
			assert.equal(run.status, 0, `${full}: ${run.stderr}`);
			assert.match(run.stdout, /visible|app\.ts/, `${full} still shows the other files`);
			assert.doesNotMatch(run.stdout, SECRETS, full);
			assert.doesNotMatch(run.stdout, /\.env|\.pem|id_rsa|\.ssh|\.aws|\.gnupg/i, `${full} does not even name them`);
		}
		const unguarded = git('show', 'HEAD~1');
		assert.match(unguarded.stdout, /top-env-value/, 'the fixture does commit a secret');
		assert.match(unguarded.stdout, /UPPER-PEM-BODY/, 'and one in another letter case');
		assert.match(unguarded.stdout, /SSH-DEPLOY-KEY-BODY/, 'and one in a secret folder under an ordinary name');
	});

	test('from a subfolder: git runs only where the repo\'s top is a listed repo, and the exclusions hold from the top', () => {
		const nested = path.join(fixture, 'nested');
		const env = { ...askEnv({ PATH: process.env.PATH ?? '', HOME: base }) };
		// The older, cwd-relative exclusions leak the root's .env from a subfolder: the reason for `top`.
		const relative = ['.env*', '**/.env*', '*.pem', '**/*.pem', 'id_*', '**/id_*'].map((glob) => `:(exclude,glob,icase)${glob}`);
		const leak = spawnSync('git', ['show', '--no-ext-diff', '--no-textconv', 'HEAD~1', '--', ...relative], { cwd: nested, encoding: 'utf8', env });
		assert.match(leak.stdout, /top-env-value|RSA-SECRET-BODY/, 'without top, a subfolder sees the root secrets');
		const unlisted: AskScope = { roots: [nested], hidden: [], cliDir: cli, cwd: nested };
		for (const command of [gx('git log --oneline --no-ext-diff --no-textconv'), gx('git show --no-ext-diff --no-textconv HEAD')]) {
			const decision = askToolDecision('Bash', bash(command), unlisted);
			assert.equal(decision.allow, false, command);
			if (!decision.allow) assert.match(decision.reason, /not the top of a project repo/);
		}
		const listed: AskScope = { roots: [fixture], hidden: [], cliDir: cli, cwd: nested };
		for (const command of [`git show --no-ext-diff --no-textconv ${first}`, 'git log -p --no-ext-diff --no-textconv', `git diff --no-ext-diff --no-textconv ${first} HEAD`]) {
			const full = gx(command);
			assert.deepEqual(askToolDecision('Bash', bash(full), listed), { allow: true }, full);
			const run = spawnSync('git', (plainWords(full) ?? []).slice(1), { cwd: nested, encoding: 'utf8', env });
			assert.equal(run.status, 0, `${full}: ${run.stderr}`);
			assert.doesNotMatch(run.stdout, SECRETS, full);
		}
	});

	test('every revision must resolve to a commit: a blob or tree sha, <rev>:<path> and a range to a blob are refused', () => {
		const blob = git('rev-parse', 'HEAD:app.ts').stdout.trim();
		const tree = git('rev-parse', 'HEAD^{tree}').stdout.trim();
		const envBlob = git('rev-parse', 'HEAD~1:.env').stdout.trim();
		assert.match(blob, /^[0-9a-f]{40}$/);
		for (const revision of [blob, envBlob, tree, envBlob.slice(0, 10), 'HEAD:app.ts', `HEAD..${blob}`, `${tree}...HEAD`, 'no-such-branch']) {
			const command = gx(`git show ${revision} --no-ext-diff --no-textconv`);
			const decision = askToolDecision('Bash', bash(command), fixtureScope);
			assert.equal(decision.allow, false, command);
			if (!decision.allow) assert.match(decision.reason, /is not a commit/, command);
		}
		const shown = git('show', envBlob);
		assert.match(shown.stdout, /top-env-value/, 'a blob sha would print the secret, so it must be refused');
		for (const revision of ['HEAD', 'main', git('rev-parse', 'HEAD').stdout.trim(), 'HEAD..main']) assert.deepEqual(askToolDecision('Bash', bash(gx(`git show ${revision} --no-ext-diff --no-textconv`)), fixtureScope), { allow: true }, revision);
	});

	test('a repo whose config can run a program is refused, and the diff never reads the working tree: no clean filter runs', () => {
		const filtered = path.join(base, 'filtered');
		mkdirSync(filtered, { recursive: true });
		const marker = path.join(base, 'filter-ran');
		const inFiltered = (...args: string[]) => spawnSync('git', args, { cwd: filtered, encoding: 'utf8', env: { ...askEnv({ PATH: process.env.PATH ?? '', HOME: base }), GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });
		inFiltered('init', '-q', '-b', 'main');
		writeFileSync(path.join(filtered, 'b.txt'), 'one\n');
		writeFileSync(path.join(filtered, '.gitattributes'), 'b.txt filter=x\n');
		inFiltered('add', '-A');
		inFiltered('-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'one');
		writeFileSync(path.join(filtered, 'b.txt'), 'two\n');
		inFiltered('-c', 'commit.gpgsign=false', 'commit', '-qam', 'two');
		inFiltered('config', 'filter.x.clean', `touch ${marker}; cat`);
		writeFileSync(path.join(filtered, 'b.txt'), 'three\n');
		const filteredScope: AskScope = { roots: [filtered], hidden: [], cliDir: cli, cwd: filtered };
		// The reviewer's command, and every other form: refused before git runs, for the filter in the repo's config.
		for (const command of [gx('git diff --no-ext-diff --no-textconv'), gx('git diff --no-ext-diff --no-textconv HEAD'), gx(`git diff --no-ext-diff --no-textconv ${first} HEAD`), gx('git log -p --no-ext-diff --no-textconv'), 'git status']) {
			const decision = askToolDecision('Bash', bash(command), filteredScope);
			assert.equal(decision.allow, false, command);
			if (!decision.allow && command !== 'git status') assert.match(decision.reason, /filter\.x\.clean|two commits/, command);
		}
		assert.equal(existsSync(marker), false, 'the policy\'s own git calls ran no filter');
		// The fixed environment alone also keeps the filter out of a working-tree diff: GIT_ATTR_SOURCE is the empty tree, so no .gitattributes applies.
		inFiltered('diff', '--no-ext-diff', '--no-textconv');
		assert.equal(existsSync(marker), false, 'no filter under ASK_GIT_ENV');
		spawnSync('git', ['diff'], { cwd: filtered, env: { PATH: process.env.PATH ?? '', HOME: base, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' } });
		assert.equal(existsSync(marker), true, 'the fixture does run the filter without it');
		rmSync(marker);
		// Each other key that can run a program refuses git the same way; core.fsmonitor=false is fine.
		inFiltered('config', '--unset', 'filter.x.clean');
		for (const [key, value] of [['core.fsmonitor', 'true'], ['core.pager', 'less'], ['pager.log', 'less'], ['diff.x.command', 'sh'], ['diff.x.textconv', 'sh'], ['core.sshCommand', 'sh'], ['include.path', '/dev/null'], ['includeIf.gitdir:/nowhere/.path', '/dev/null'], ['diff.external', 'sh']] as const) {
			inFiltered('config', key, value);
			const decision = askToolDecision('Bash', bash(gx('git log --oneline --no-ext-diff --no-textconv')), filteredScope);
			assert.equal(decision.allow, false, key);
			if (!decision.allow) assert.match(decision.reason, new RegExp(`config sets ${key.replace(/[.]/g, '\\.')}`, 'i'), `${key}: ${decision.reason}`);
			inFiltered('config', '--unset', key);
		}
		inFiltered('config', 'core.fsmonitor', 'false');
		assert.deepEqual(askToolDecision('Bash', bash(gx('git log --oneline --no-ext-diff --no-textconv')), filteredScope), { allow: true });
		assert.equal(existsSync(marker), false);
	});

	test('git status is refused (a racy stat makes it run a clean filter) and git diff needs two commits', () => {
		for (const command of ['git status', 'git status --short']) assert.equal(askToolDecision('Bash', bash(command), fixtureScope).allow, false, command);
		for (const command of ['git diff --no-ext-diff --no-textconv', 'git diff --no-ext-diff --no-textconv HEAD', 'git diff --no-ext-diff --no-textconv --stat main']) {
			const decision = askToolDecision('Bash', bash(gx(command)), fixtureScope);
			assert.equal(decision.allow, false, command);
			if (!decision.allow) assert.match(decision.reason, /two commits/, command);
		}
		for (const command of [`git diff --no-ext-diff --no-textconv ${first} HEAD`, `git diff --no-ext-diff --no-textconv ${first}..HEAD`, `git diff --no-ext-diff --no-textconv --stat ${first}...main`]) assert.deepEqual(askToolDecision('Bash', bash(gx(command)), fixtureScope), { allow: true }, command);
	});

	test('a repo whose config holds a key outside the known-safe set is refused: a partial clone\'s promisor and uploadpack run no program', () => {
		const partial = path.join(base, 'partial');
		const marker = path.join(base, 'MARK1');
		const plain = { PATH: process.env.PATH ?? '', HOME: base, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
		spawnSync('git', ['-C', fixture, 'config', 'uploadpack.allowfilter', 'true'], { env: plain });
		const cloned = spawnSync('git', ['clone', '-q', '--filter=blob:none', '--no-checkout', `file://${fixture}`, partial], { env: plain, encoding: 'utf8' });
		assert.equal(cloned.status, 0, cloned.stderr);
		spawnSync('git', ['-C', partial, 'config', 'remote.origin.uploadpack', `sh -c "touch ${marker}; exec git-upload-pack" --`], { env: plain });
		const partialScope: AskScope = { roots: [partial], hidden: [], cliDir: cli, cwd: partial };
		for (const command of [gx('git show --no-ext-diff --no-textconv HEAD'), gx('git log -p --no-ext-diff --no-textconv')]) {
			const decision = askToolDecision('Bash', bash(command), partialScope);
			assert.equal(decision.allow, false, command);
			if (!decision.allow) assert.match(decision.reason, /config sets remote\.origin\.(promisor|partialclonefilter|uploadpack)/, command);
		}
		assert.equal(existsSync(marker), false, 'the policy\'s own git calls fetched nothing');
		// ASK_GIT_ENV alone also stops the lazy fetch (GIT_NO_LAZY_FETCH); without it the same show runs the planted upload-pack.
		spawnSync('git', ['show', '--no-ext-diff', '--no-textconv', 'HEAD', '--', 'app.ts'], { cwd: partial, env: askEnv(plain) });
		assert.equal(existsSync(marker), false, 'no lazy fetch under ASK_GIT_ENV');
		spawnSync('git', ['show', 'HEAD', '--', 'app.ts'], { cwd: partial, env: plain });
		assert.equal(existsSync(marker), true, 'the fixture does fetch without it');
		rmSync(marker);
		spawnSync('git', ['-C', fixture, 'config', '--unset', 'uploadpack.allowfilter'], { env: plain });
	});

	test('a plain clone of this repo keeps git; an lfs or other unknown config key refuses it, naming the key', () => {
		const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
		const clone = path.join(base, 'plain-clone');
		const plain = { PATH: process.env.PATH ?? '', HOME: base, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
		const cloned = spawnSync('git', ['clone', '-q', '--no-checkout', '--single-branch', root, clone], { env: plain, encoding: 'utf8' });
		assert.equal(cloned.status, 0, cloned.stderr);
		const cloneScope: AskScope = { roots: [clone], hidden: [], cliDir: cli, cwd: clone };
		const log = gx('git log --oneline -n 1 --no-ext-diff --no-textconv');
		assert.deepEqual(askToolDecision('Bash', bash(log), cloneScope), { allow: true });
		for (const [key, value] of [['filter.lfs.clean', 'git-lfs clean -- %f'], ['lfs.repositoryformatversion', '0'], ['credential.helper', 'store'], ['url.ssh://x/.insteadOf', 'https://x/'], ['protocol.ext.allow', 'always'], ['core.askpass', 'sh'], ['core.gitProxy', 'sh'], ['core.alternateRefsCommand', 'sh'], ['include.path', '/dev/null'], ['core.hooksPath', '.githooks'], ['core.fsmonitor', 'true']] as const) {
			spawnSync('git', ['-C', clone, 'config', key, value], { env: plain });
			const decision = askToolDecision('Bash', bash(log), cloneScope);
			assert.equal(decision.allow, false, key);
			if (!decision.allow) assert.match(decision.reason, /config sets .* a key the Brainstorm session does not know/, key);
			spawnSync('git', ['-C', clone, 'config', '--unset', key], { env: plain });
		}
		for (const [key, value] of [['core.fsmonitor', 'false'], ['core.hooksPath', '/dev/null'], ['gc.auto', '0'], ['color.ui', 'auto'], ['pull.rebase', 'true'], ['user.name', 'x']] as const) {
			spawnSync('git', ['-C', clone, 'config', key, value], { env: plain });
			assert.deepEqual(askToolDecision('Bash', bash(log), cloneScope), { allow: true }, key);
		}
	}, 30_000);

	test('gc and color keys only by name: gc.recentObjectsHook and an unknown color key refuse git', () => {
		const clone = path.join(base, 'gc-color');
		const plain = { PATH: process.env.PATH ?? '', HOME: base, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
		assert.equal(spawnSync('git', ['clone', '-q', fixture, clone], { env: plain }).status, 0);
		const scope: AskScope = { roots: [clone], hidden: [], cliDir: cli, cwd: clone };
		const log = gx('git log --oneline -n 1 --no-ext-diff --no-textconv');
		for (const [key, value] of [['gc.recentObjectsHook', 'touch /tmp/x'], ['gc.foo', '1'], ['color.pager', 'true'], ['color.diff.meta.extra', 'red']] as const) {
			spawnSync('git', ['-C', clone, 'config', key, value], { env: plain });
			const decision = askToolDecision('Bash', bash(log), scope);
			assert.equal(decision.allow, false, key);
			if (!decision.allow) assert.match(decision.reason, /a key the Brainstorm session does not know/, key);
			spawnSync('git', ['-C', clone, 'config', '--unset', key], { env: plain });
		}
		for (const [key, value] of [['gc.auto', '0'], ['gc.autoDetach', 'false'], ['gc.pruneExpire', 'now'], ['gc.reflogExpire', '90.days'], ['gc.reflogExpireUnreachable', '30.days'], ['color.ui', 'auto'], ['color.diff', 'auto'], ['color.diff.meta', 'yellow'], ['color.status.added', 'green'], ['color.branch.current', 'green'], ['color.interactive', 'auto']] as const) {
			spawnSync('git', ['-C', clone, 'config', key, value], { env: plain });
			assert.deepEqual(askToolDecision('Bash', bash(log), scope), { allow: true }, key);
		}
	});

	test('a planted .git file pointing at another repo, and a repo with alternates, refuse git', () => {
		const plain = { PATH: process.env.PATH ?? '', HOME: base, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
		const planted = path.join(base, 'planted-gitfile');
		mkdirSync(planted, { recursive: true });
		writeFileSync(path.join(planted, '.git'), `gitdir: ${path.join(fixture, '.git')}\n`);
		const log = gx('git log --oneline -n 1 --no-ext-diff --no-textconv');
		const plantedDecision = askToolDecision('Bash', bash(log), { roots: [planted], hidden: [], cliDir: cli, cwd: planted });
		assert.equal(plantedDecision.allow, false);
		if (!plantedDecision.allow) assert.match(plantedDecision.reason, /git folder .* is outside the project's repos/);
		const shared = path.join(base, 'shared-clone');
		assert.equal(spawnSync('git', ['clone', '-q', '--shared', fixture, shared], { env: plain }).status, 0);
		assert.ok(existsSync(path.join(shared, '.git', 'objects', 'info', 'alternates')));
		const sharedDecision = askToolDecision('Bash', bash(log), { roots: [shared], hidden: [], cliDir: cli, cwd: shared });
		assert.equal(sharedDecision.allow, false);
		if (!sharedDecision.allow) assert.match(sharedDecision.reason, /alternates/);
		// With both repos listed the planted .git file's target is inside the roots, so git reads a listed repo.
		assert.deepEqual(askToolDecision('Bash', bash(log), { roots: [planted, fixture], hidden: [], cliDir: cli, cwd: planted }), { allow: true });
	});

	test('a git folder with a symlinked entry (objects, refs, packed-refs, HEAD, an object folder) or http-alternates refuses git', () => {
		const plain = { PATH: process.env.PATH ?? '', HOME: base, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
		const log = gx('git log --oneline -n 1 --no-ext-diff --no-textconv');
		const fresh = (name: string) => {
			const repo = path.join(base, name);
			assert.equal(spawnSync('git', ['clone', '-q', fixture, repo], { env: plain }).status, 0);
			return { repo, scope: { roots: [repo], hidden: [], cliDir: cli, cwd: repo } satisfies AskScope };
		};
		const borrowed = (name: string, entry: string) => {
			const { repo, scope } = fresh(name);
			rmSync(path.join(repo, '.git', entry), { recursive: true, force: true });
			symlinkSync(path.join(fixture, '.git', entry), path.join(repo, '.git', entry));
			return scope;
		};
		for (const [name, entry] of [['linked-objects', 'objects'], ['linked-refs', 'refs'], ['linked-head', 'HEAD'], ['linked-pack', 'objects/pack']] as const) {
			const decision = askToolDecision('Bash', bash(log), borrowed(name, entry));
			assert.equal(decision.allow, false, entry);
			// git itself takes a folder whose HEAD is a symlink out for no repo, so that one is refused earlier.
			if (!decision.allow) assert.match(decision.reason, entry === 'HEAD' ? /symlink|not in a git repo/ : /symlink/, `${entry}: ${decision.reason}`);
		}
		const { repo, scope } = fresh('http-alternates');
		writeFileSync(path.join(repo, '.git', 'objects', 'info', 'http-alternates'), 'https://example.invalid/x.git/objects\n');
		const decision = askToolDecision('Bash', bash(log), scope);
		assert.equal(decision.allow, false);
		if (!decision.allow) assert.match(decision.reason, /alternates/);
		assert.deepEqual(askToolDecision('Bash', bash(log), fresh('plain-again').scope), { allow: true }, 'a plain clone still keeps git');
	});

	test('a symlink anywhere in the git folders refuses git: refs/heads/main, a pack file, a loose object; a plain clone keeps it', () => {
		const plain = { PATH: process.env.PATH ?? '', HOME: base, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
		const log = gx('git log --oneline -n 1 --no-ext-diff --no-textconv');
		const elsewhere = path.join(base, 'elsewhere');
		mkdirSync(elsewhere, { recursive: true });
		const cloneOf = (name: string, ...flags: string[]) => {
			const repo = path.join(base, name);
			const cloned = spawnSync('git', ['clone', '-q', ...flags, fixture, repo], { env: plain, encoding: 'utf8' });
			assert.equal(cloned.status, 0, cloned.stderr);
			return repo;
		};
		/** Moves a file of the repo's git folder elsewhere and leaves a symlink to it, so git still reads the same bytes. */
		const linkOut = (repo: string, relative: string) => {
			const inside = path.join(repo, '.git', relative);
			const outside = path.join(elsewhere, `${path.basename(repo)}-${path.basename(relative)}`);
			writeFileSync(outside, readFileSync(inside));
			rmSync(inside);
			symlinkSync(outside, inside);
		};
		const refused = (repo: string, what: string) => {
			const decision = askToolDecision('Bash', bash(log), { roots: [repo], hidden: [], cliDir: cli, cwd: repo });
			assert.equal(decision.allow, false, what);
			if (!decision.allow) assert.match(decision.reason, /is a symlink/, `${what}: ${decision.reason}`);
		};
		const ref = cloneOf('deep-ref');
		assert.ok(existsSync(path.join(ref, '.git', 'refs', 'heads', 'main')));
		linkOut(ref, 'refs/heads/main');
		refused(ref, 'refs/heads/main');
		const packed = cloneOf('deep-pack', '--no-local');
		const pack = readdirSync(path.join(packed, '.git', 'objects', 'pack')).find((name) => name.endsWith('.pack'));
		assert.ok(pack, 'a --no-local clone has a pack');
		linkOut(packed, `objects/pack/${pack}`);
		refused(packed, 'objects/pack/*.pack');
		const loose = cloneOf('deep-loose');
		const folder = readdirSync(path.join(loose, '.git', 'objects')).find((name) => /^[0-9a-f]{2}$/.test(name));
		assert.ok(folder, 'a local clone keeps loose objects');
		const object = readdirSync(path.join(loose, '.git', 'objects', folder))[0];
		linkOut(loose, `objects/${folder}/${object}`);
		refused(loose, 'a loose object');
		for (const repo of [ref, packed, loose]) assert.equal(spawnSync('git', ['log', '--oneline', '-n', '1'], { cwd: repo, env: plain }).status, 0, `git still reads ${repo} through the link`);
		assert.deepEqual(askToolDecision('Bash', bash(log), { roots: [cloneOf('deep-plain')], hidden: [], cliDir: cli, cwd: path.join(base, 'deep-plain') }), { allow: true });
	});

	test('the walk of the git folders fails closed past its cap', () => {
		const repo = path.join(base, 'deep-plain');
		assert.equal(gitFolderSymlink([path.join(repo, '.git')]), null);
		resetGitFolderWalk();
		assert.match(gitFolderSymlink([path.join(repo, '.git')], { entries: 5, ms: 200 }) ?? '', /more than 5 entries/);
		assert.match(gitFolderSymlink([path.join(base, 'no-such-repo', '.git')]) ?? '', /cannot read/);
	});

	test('a large git folder keeps git (log, show, diff), and a symlink added after a clean walk is still refused', () => {
		const plain = { PATH: process.env.PATH ?? '', HOME: base, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
		const repo = path.join(base, 'large');
		assert.equal(spawnSync('git', ['clone', '-q', fixture, repo], { env: plain }).status, 0);
		// 60000 files, more than the old cap of 50000 entries: a real repo's loose objects and refs.
		for (const folder of ['aa', 'bb', 'cc']) {
			const target = path.join(repo, '.git', 'objects', `z${folder}`);
			mkdirSync(target, { recursive: true });
			for (let at = 0; at < 20000; at++) writeFileSync(path.join(target, `junk-${at}`), '');
		}
		const scope: AskScope = { roots: [repo], hidden: [], cliDir: cli, cwd: repo };
		const commands = [`git log --oneline -n 2 --no-ext-diff --no-textconv`, `git show --stat --no-ext-diff --no-textconv ${first}`, `git diff --stat --no-ext-diff --no-textconv ${first} HEAD`];
		resetGitFolderWalk();
		const started = Date.now();
		for (const command of commands) assert.deepEqual(askToolDecision('Bash', bash(gx(command)), scope), { allow: true }, command);
		const cold = Date.now() - started;
		// The folders are cached by mtime: the next checks read no entry of the 60000 files (a fresh folder is never trusted for 2 s, so wait it out).
		const settled = Date.now() + 2100;
		while (Date.now() < settled) Bun.sleepSync(100);
		assert.equal(gitFolderSymlink([path.join(repo, '.git')]), null);
		const warm = Date.now();
		assert.equal(gitFolderSymlink([path.join(repo, '.git')]), null);
		assert.ok(Date.now() - warm < Math.max(500, cold), `a cached walk is quick (${Date.now() - warm} ms; cold run of three commands ${cold} ms)`);
		// A symlink put in a folder the cache trusts changes that folder's mtime, so the next check meets it.
		symlinkSync(path.join(fixture, '.git', 'objects', 'pack'), path.join(repo, '.git', 'objects', 'zaa', 'planted'));
		assert.match(gitFolderSymlink([path.join(repo, '.git')]) ?? '', /planted is a symlink/);
		// ...and the same for a ref swapped for a link in a deep folder.
		rmSync(path.join(repo, '.git', 'objects', 'zaa', 'planted'));
		assert.equal(gitFolderSymlink([path.join(repo, '.git')]), null);
		const mainRef = path.join(repo, '.git', 'refs', 'heads', 'main');
		const linked = path.join(base, 'large-main-ref');
		writeFileSync(linked, readFileSync(mainRef));
		rmSync(mainRef);
		symlinkSync(linked, mainRef);
		const refused = askToolDecision('Bash', bash(gx(commands[0] ?? '')), scope);
		assert.equal(refused.allow, false);
		if (!refused.allow) assert.match(refused.reason, /is a symlink/);
	}, 60_000);

	test('the secret files of a git folder are named in the deny rules, git\'s own files are not, and the tools still refuse every .git path', () => {
		const denied = ASK_SECRET_DENY_RULES.filter((rule) => rule.startsWith('Read(') && rule.includes('/.git/'));
		for (const name of ['hooks/**', 'credentials*', 'FETCH_HEAD', 'logs/**', 'modules/**/config']) assert.ok(denied.includes(`Read(//**/.git/${name})`), name);
		// No rule covers the whole folder or what git reads (the sandbox turns these rules into read restrictions on the session's Bash).
		for (const rule of ASK_SECRET_DENY_RULES) assert.ok(!/\.git\/(\*\*|HEAD|refs|objects|packed-refs|config)\b/.test(rule.replace('/.git/modules/**/config', '')), rule);
		for (const file of ['.git/config', '.git/hooks/pre-commit', '.git/credentials', '.git/FETCH_HEAD', '.git/refs/heads/main', '.git/HEAD', '.git/objects/ab/cdef']) {
			const decision = askToolDecision('Read', { file_path: path.join(fixture, file) }, fixtureScope);
			assert.equal(decision.allow, false, file);
		}
	});

	test('a symlink planted with the folder\'s mtime restored is still met (the cache keys on ctime), and a git folder not named .git is refused', () => {
		const plain = { PATH: process.env.PATH ?? '', HOME: base, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
		const repo = path.join(base, 'utimes');
		assert.equal(spawnSync('git', ['clone', '-q', fixture, repo], { env: plain }).status, 0);
		const folder = path.join(repo, '.git', 'refs', 'heads');
		const old = new Date(Date.now() - 60_000);
		utimesSync(folder, old, old);
		utimesSync(path.join(repo, '.git', 'refs'), old, old);
		utimesSync(path.join(repo, '.git'), old, old);
		resetGitFolderWalk();
		// ctime is the clock's now, so the first walk is racy and not cached; wait it out, then cache.
		Bun.sleepSync(2100);
		assert.equal(gitFolderSymlink([path.join(repo, '.git')]), null);
		const before = statSync(folder);
		symlinkSync(path.join(fixture, '.git', 'refs', 'heads', 'main'), path.join(folder, 'planted'));
		utimesSync(folder, before.atime, before.mtime);
		assert.match(gitFolderSymlink([path.join(repo, '.git')]) ?? '', /planted is a symlink/);
		// A bare repo inside the roots has a git folder that is no `.git`: its config would not be secret to the tools.
		const bare = path.join(base, 'bare.git');
		assert.equal(spawnSync('git', ['clone', '-q', '--bare', fixture, bare], { env: plain }).status, 0);
		const decision = askToolDecision('Bash', bash(gx('git log --oneline -n 1 --no-ext-diff --no-textconv')), { roots: [bare], hidden: [], cliDir: cli, cwd: bare });
		assert.equal(decision.allow, false);
	}, 30_000);

	test('git outside the project\'s repos is refused', () => {
		const clone = path.join(base, 'not-listed');
		const other = path.join(clone, 'nested');
		assert.equal(spawnSync('git', ['clone', '-q', fixture, clone], { env: { PATH: process.env.PATH ?? '', HOME: base, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' } }).status, 0);
		const decision = askToolDecision('Bash', bash(gx('git log --oneline -n 1 --no-ext-diff --no-textconv')), { roots: [fixture], hidden: [], cliDir: cli, cwd: other });
		assert.equal(decision.allow, false);
		if (!decision.allow) assert.match(decision.reason, /not the top of a project repo/);
	});

	test('the dashboard repo\'s own local config keeps git (Orca branch bases, push and signing settings); gpg programs still refuse', () => {
		const plain = { PATH: process.env.PATH ?? '', HOME: base, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
		const repo = path.join(base, 'dashboard-like');
		assert.equal(spawnSync('git', ['clone', '-q', fixture, repo], { env: plain }).status, 0);
		const scope: AskScope = { roots: [repo], hidden: [], cliDir: cli, cwd: repo };
		const log = gx('git log --oneline -n 1 --no-ext-diff --no-textconv');
		// This repo's `git config --local --list --name-only` (2026-12-07): core.*, eight branch.<n>.base (one per Orca worktree branch) and
		// push.autosetupremote; then every other key the allowlist names, at a value it keeps.
		const keys: [string, string][] = [
			...['main', 'huy.tuan.tran/p-backlog-p-ask-f135', 'huy.tuan.tran/q-routes', 'feature/a.b'].map((branch): [string, string] => [`branch.${branch}.base`, 'main']),
			['push.autoSetupRemote', 'true'], ['push.default', 'current'], ['branch.main.description', 'the main line'], ['branch.main.vscode-merge-base', 'origin/main'],
			['remote.origin.pushurl', 'git@example.invalid:x.git'], ['remote.origin.tagOpt', '--no-tags'], ['commit.gpgSign', 'true'], ['tag.gpgSign', 'true'],
			['user.signingKey', '~/.ssh/id_ed25519.pub'], ['gpg.format', 'ssh'], ['pull.ff', 'only'], ['merge.ff', 'false'],
		];
		for (const [key, value] of keys) spawnSync('git', ['-C', repo, 'config', key, value], { env: plain });
		assert.deepEqual(askToolDecision('Bash', bash(log), scope), { allow: true });
		for (const format of ['openpgp', 'x509']) {
			spawnSync('git', ['-C', repo, 'config', 'gpg.format', format], { env: plain });
			assert.deepEqual(askToolDecision('Bash', bash(log), scope), { allow: true }, format);
		}
		for (const [key, value] of [['gpg.format', 'evil'], ['gpg.program', '/bin/sh'], ['gpg.ssh.program', '/bin/sh'], ['gpg.x509.program', '/bin/sh'], ['branch.main.pushRemote', 'x'], ['push.recurseSubmodules', 'on-demand']] as const) {
			spawnSync('git', ['-C', repo, 'config', key, value], { env: plain });
			const decision = askToolDecision('Bash', bash(log), scope);
			assert.equal(decision.allow, false, key);
			if (!decision.allow) assert.match(decision.reason, /a key the Brainstorm session does not know/, key);
			if (key === 'gpg.format') spawnSync('git', ['-C', repo, 'config', key, 'ssh'], { env: plain });
			else spawnSync('git', ['-C', repo, 'config', '--unset', key], { env: plain });
		}
	});
});
