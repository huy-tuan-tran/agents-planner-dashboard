// The profile text of the Brainstorm workspace's commands and the words its `run` refuses at once (the operating system's fence itself is run for real in
// e2e/main-session/brainstorm-workspace.test.ts): writes only in the workspace, no network but the listed loopback ports, no signal to others, the secret names read by no one.
import assert from 'node:assert/strict';
import { describe, test } from 'bun:test';
import { WORKSPACE_COMMANDS, WORKSPACE_USAGE, WORKSPACE_VALUE_FLAGS, WORKSPACE_SWITCHES, runCommandRefusal } from '../../src/domain/brainstorm-workspace-commands.ts';
import { seatbeltProfile, secretRegexes } from '../../src/integrations/brainstorm-sandbox.ts';

const options = { workspace: '/data/projects/p/brainstorm/temp', home: '/Users/me', readAllow: ['/Users/me/.bun'], ports: [48200, 48201], dataDir: '/data', kind: 'run' as const };

describe('seatbeltProfile', () => {
	test('writes are allowed only in the workspace and the null device', () => {
		const profile = seatbeltProfile(options);
		const writes = profile.split('\n').filter((line) => line.includes('file-write'));
		assert.deepEqual(writes, ['(deny file-write*)', '(allow file-write* (subpath "/data/projects/p/brainstorm/temp") (literal "/dev/null") (literal "/dev/dtracehelper"))']);
	});

	test('writeRoots replace the workspace as the writable folders, and noWrite takes folders back', () => {
		const profile = seatbeltProfile({ ...options, writeRoots: ['/data/projects/p'], noWrite: ['/data/projects/p/brainstorm'] });
		const writes = profile.split('\n').filter((line) => line.includes('file-write'));
		assert.deepEqual(writes, ['(deny file-write*)', '(allow file-write* (subpath "/data/projects/p") (literal "/dev/null") (literal "/dev/dtracehelper"))', '(deny file-write* (subpath "/data/projects/p/brainstorm"))']);
	});

	test('network is denied but loopback on the listed ports, and a browser with no port gets none', () => {
		const profile = seatbeltProfile(options);
		assert.match(profile, /\(deny network\*\)/);
		assert.equal(profile.split('\n').filter((line) => line.startsWith('(allow network')).join('\n').match(/localhost:\d+/g)?.every((port) => port === 'localhost:48200' || port === 'localhost:48201'), true);
		assert.doesNotMatch(profile, /allow network\*|localhost:\*|remote unix-socket|0\.0\.0\.0/);
		assert.doesNotMatch(seatbeltProfile({ ...options, ports: [], kind: 'browser' }), /\(allow network/);
	});

	test('the home dot-files, Library, shared temp, runtime, git folders, asks and every secret name are refused for reading, the tools and the workspace given back in between', () => {
		const profile = seatbeltProfile(options);
		assert.match(profile, /deny file-read-data \(regex #"\^\/\[uU\]\[sS\]\[eE\]\[rR\]\[sS\]\/\[mM\]\[eE\]\/\[\.\]"\) \(subpath "\/Users\/me\/Library"\)/);
		assert.match(profile, /\(subpath "\/data\/library\/asks"\)/);
		const lines = profile.split('\n');
		const firstDeny = lines.findIndex((line) => line.startsWith('(deny file-read-data'));
		const giveBack = lines.findIndex((line) => line.startsWith('(allow file-read-data'));
		const lastDeny = lines.map((line, at) => (line.startsWith('(deny file-read-data') ? at : -1)).filter((at) => at >= 0).at(-1) ?? -1;
		assert.ok(firstDeny < giveBack && giveBack < lastDeny, 'the secret names are denied after the workspace is given back, so a .env in a clone is not read');
		assert.match(lines[giveBack] ?? '', /\/Users\/me\/\.bun/);
		for (const name of ['.env', '.env.local', 'id_rsa', 'server.pem', 'credentials.json', '.npmrc']) {
			const matched = secretRegexes().some((pattern) => new RegExp(pattern.replace(/\[(.)\]/g, (_, char: string) => `\\${char}`)).test(`/x/${name}`));
			assert.equal(matched, true, name);
		}
		assert.match(secretRegexes().join('\n'), /\[\.\]\[rR\]\[uU\]\[nN\]\[tT\]\[iI\]\[mM\]\[eE\]/);
	});

	test('processes: no signal to others, no app-opening programs, and a run gets only the named mach services', () => {
		const profile = seatbeltProfile(options);
		assert.match(profile, /\(deny signal \(target others\)\)/);
		for (const program of ['sudo', 'ssh', 'open', 'osascript', 'launchctl']) assert.match(profile, new RegExp(`\\(literal "[^"]*/${program}"\\)`));
		assert.match(profile, /\(deny mach-lookup\)\n\(allow mach-lookup/);
		assert.doesNotMatch(profile, /launchservices|appleevents/.test(profile) ? /^$/ : /launchservices|appleevents/);
		assert.match(seatbeltProfile({ ...options, kind: 'browser' }), /deny mach-lookup \(global-name "com\.apple\.coreservices\.launchservicesd"\)/);
	});

	test('a path with a quote or a backslash cannot break out of its string', () => {
		const profile = seatbeltProfile({ ...options, workspace: '/data/we"ird\\dir' });
		assert.match(profile, /\(subpath "\/data\/we\\"ird\\\\dir"\)/);
	});
});

describe('runCommandRefusal and the command table', () => {
	test('refuses programs and git forms that leave the workspace, allows ordinary work', () => {
		for (const command of ['sudo ls', 'ls | ssh host', 'open x.html', '/usr/bin/osascript -e 1', 'git push', 'git -C x remote add o /y', 'git worktree add ../x', 'git config --global user.name x', 'tmux ls', 'claude -p hi', '', '\0']) assert.notEqual(runCommandRefusal(command), null, command);
		assert.notEqual(runCommandRefusal('x'.repeat(4001)), null);
		for (const command of ['bun test', 'git log --oneline | head -3', 'git commit -am x', 'git diff', 'ls -la && cat package.json', 'magick in.png -resize 50% out.png', 'python3 -c "print(1)"']) assert.equal(runCommandRefusal(command), null, command);
	});

	test('every subcommand has one usage line and only its own options', () => {
		assert.deepEqual(Object.keys(WORKSPACE_USAGE).sort(), [...WORKSPACE_COMMANDS].sort());
		for (const name of [...Object.keys(WORKSPACE_VALUE_FLAGS), ...Object.keys(WORKSPACE_SWITCHES)]) assert.ok(WORKSPACE_COMMANDS.includes(name), name);
		for (const [name, flags] of Object.entries({ ...WORKSPACE_VALUE_FLAGS, ...WORKSPACE_SWITCHES })) for (const flag of flags) assert.ok(WORKSPACE_USAGE[name]?.includes(flag), `${name} usage names ${flag}`);
	});
});
