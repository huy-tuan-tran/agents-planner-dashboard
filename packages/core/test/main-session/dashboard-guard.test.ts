// The pure decision of the dashboard guards (packages/core/src/domain/dashboard-guard.ts), shared by the chat session's PreToolUse guard and
// apps/hooks/tool-guard.ts: a tool call naming the dashboard's port on a loopback address in any spelling, or the chat hosts' sockets, is
// denied; a tool that runs or connects also may not name the port at all, /dev/tcp, /dev/udp or chat-hosts; everything else gets no
// decision. The chat session's wording is pinned here; the other flags (denied paths, denied CLIs, the caller's name) have their own cases.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, test } from 'bun:test';
import { guardDenial, guardRulesFromArgs, inputTexts } from '@agent-planner/core/domain/dashboard-guard.ts';
import { addDashboard } from '@agent-planner/core/storage/dashboard-list.ts';

const target = { port: 4173, socketDir: '/data/.agents/dashboard/.runtime/chat-hosts', caller: 'the chat session' };
const denied = (tool: string, input: unknown) => guardDenial(tool, input, target) !== null;

describe('guardDenial', () => {
	const LOOPBACK_SPELLINGS = [
		'127.0.0.1', '127.0.0.2', '127.1', '127.0.1', '127.255.255.254', '2130706433', '0x7f000001', '0x7F000001', '0x7f.1', '0177.0.0.1', '0177.1',
		'0', '0.0.0.0', 'localhost', 'LOCALHOST', 'localhost.', 'dashboard.localhost', 'a.b.localhost', 'ip6-localhost', 'ip6-loopback',
		'[::1]', '[0:0:0:0:0:0:0:1]', '[0000:0000:0000:0000:0000:0000:0000:0001]', '[::]', '[0:0:0:0:0:0:0:0]', '[::ffff:127.0.0.1]', '[::ffff:7f00:1]', '[0:0:0:0:0:ffff:127.0.0.1]',
	];

	test('a loopback host in every spelling followed by the port is denied in any tool, with leading zeros and URL-encoded too', () => {
		for (const host of LOOPBACK_SPELLINGS) {
			for (const address of [`${host}:4173`, `http://${host}:04173/api/chat/send`]) {
				assert.ok(denied('Bash', { command: `curl ${address}` }), `Bash: ${address}`);
				assert.ok(denied('Read', { file_path: address }), `Read: ${address}`);
			}
		}
		for (const command of ['curl "http://127.0.0.1%3a4173/api"', 'curl http://%5B::1%5D%3A4173/', 'curl http://localhost%253A4173/', 'curl -X POST localhost:4173/api/pickup/nudge']) assert.ok(denied('Bash', { command }), command);
		assert.ok(denied('WebFetch', { url: 'http://localhost:4173/api/state', prompt: 'read it' }));
		assert.ok(denied('Bash', { nested: { deeper: ['x', { command: 'curl 127.0.0.1:4173' }] } }), 'found deep in the input');
	});

	test('a tool that runs or connects may not name the port at all: after any host, alone, as a number; nor /dev/tcp, /dev/udp or chat-hosts', () => {
		for (const command of ['curl https://example.com:4173/', 'curl http://my-machine.local:4173/', 'nc 127.0.0.1 4173', 'python3 -c "socket.create_connection((\'localhost\', 4173))"', 'echo 4173', 'PORT=04173 node x.js', 'exec 3<>/dev/tcp/127.0.0.1/80', 'cat </dev/udp/host/53', 'ls .agents/dashboard/.runtime/chat-hosts', 'ls ~/x/CHAT-HOSTS/']) {
			assert.ok(denied('Bash', { command }), command);
		}
		assert.ok(denied('mcp__plugin_chrome-devtools-mcp_chrome-devtools__navigate_page', { url: 'http://my-machine.local:4173/plan/alpha' }));
		assert.ok(denied('mcp__playwright__browser_navigate', { port: 4173 }), 'the port as a number');
		assert.ok(denied('mcp__some_server__fetch', { target: 'intranet:4173' }), 'any mcp__ tool');
		assert.ok(denied('WebFetch', { url: 'http://dash.example:4173/' }));
	});

	test('a session cannot click Extend or the switch: a call to the dashboard\'s autopilot routes is denied in every spelling', () => {
		for (const route of ['/api/autopilot/extend', '/api/autopilot']) {
			assert.ok(denied('Bash', { command: `curl -X POST -H 'x-dashboard: 1' -H 'origin: http://127.0.0.1:4173' -d '{"project":"apd"}' http://127.0.0.1:4173${route}` }), route);
			assert.ok(denied('Bash', { command: `curl -X POST localhost:4173${route}` }), `${route} on localhost`);
			assert.ok(denied('WebFetch', { url: `http://[::1]:4173${route}`, prompt: 'post it' }), `${route} through a browser tool`);
			assert.ok(denied('mcp__playwright__browser_navigate', { url: `http://127.0.0.1:4173${route}` }), `${route} through a browser`);
		}
	});

	test('other ports pass; files that mention the port or chat-hosts can still be read and edited', () => {
		for (const command of ['curl http://127.0.0.1:41730/', 'curl http://127.0.0.1:14173', 'curl http://127.0.0.1:3000', 'echo 41730 14173', 'git log v1.4173', 'ls /tmp']) {
			assert.equal(guardDenial('Bash', { command }, target), null, command);
		}
		assert.equal(guardDenial('mcp__plugin_chrome-devtools-mcp_chrome-devtools__navigate_page', { url: 'https://example.com/' }, target), null);
		const doc = 'The dashboard listens on 127.0.0.1 (port 4173, `DASHBOARD_PORT`); hosts live in `.runtime/chat-hosts/`; see my-localhost:4173.';
		for (const tool of ['Edit', 'Write']) assert.equal(guardDenial(tool, { file_path: 'specs/core/routes-and-security.md', old_string: 'x', new_string: doc, content: doc }, target), null, tool);
		assert.equal(guardDenial('Grep', { pattern: '4173|chat-hosts', path: 'specs' }, target), null);
		assert.equal(guardDenial('Read', { file_path: '/data/.agents/dashboard/plans/alpha/state.json' }, target), null);
	});

	test('the chat hosts\' sockets are denied by their folder or by name, in any tool', () => {
		assert.ok(denied('Bash', { command: `nc -U ${target.socketDir}/alpha.sock` }));
		assert.ok(denied('Bash', { command: 'socat - UNIX-CONNECT:.agents/dashboard/.runtime/chat-hosts/alpha.sock' }));
		assert.ok(denied('Read', { file_path: `${target.socketDir}/alpha.json` }), 'anything in the folder');
	});

	test('inputTexts reads strings and numbers, stops at the depth cap, and ignores booleans and nulls', () => {
		assert.deepEqual(inputTexts({ a: 'x', b: 2, c: true, d: null, e: ['y', { f: 'z' }] }), ['x', '2', 'y', 'z']);
		let deep: unknown = 'curl 127.0.0.1:4173';
		for (let level = 0; level < 12; level += 1) deep = { level: deep };
		assert.deepEqual(inputTexts(deep), []);
	});
});

describe('guardDenial messages', () => {
	test('the chat session wording is unchanged', () => {
		assert.equal(guardDenial('Bash', { command: 'curl localhost:4173/x' }, target), 'the chat session may not call the dashboard that drives it (port 4173)');
		assert.equal(guardDenial('Read', { file_path: `${target.socketDir}/a.sock` }, target), 'the chat session may not reach the chat hosts');
		assert.equal(guardDenial('Bash', { command: 'echo 4173' }, target), "a command may not name the dashboard's port (4173) from the chat session");
		assert.equal(guardDenial('Bash', { command: 'cat </dev/tcp/h/1' }, target), 'a command may not open a raw socket (/dev/tcp, /dev/udp) from the chat session');
		assert.equal(guardDenial('Bash', { command: 'ls chat-hosts' }, target), 'the chat session may not reach the chat hosts');
	});

	test('the caller name is the one given', () => {
		assert.equal(guardDenial('Bash', { command: 'curl localhost:4173' }, { port: 4173, caller: 'the eval session' }), 'the eval session may not call the dashboard that drives it (port 4173)');
	});
});

describe('guardDenial with only some rules', () => {
	const only = (rules: object) => ({ caller: 'the eval session', ...rules });

	test('a port alone denies the port and ignores the chat hosts', () => {
		assert.ok(guardDenial('Bash', { command: 'curl 127.0.0.1:4173' }, only({ port: 4173 })));
		assert.equal(guardDenial('Bash', { command: 'ls .runtime/chat-hosts' }, only({ port: 4173 })), null);
	});

	test('a socket folder alone denies calls naming it', () => {
		assert.ok(guardDenial('Read', { file_path: '/run/x/hosts/a.sock' }, only({ socketDir: '/run/x/hosts' })));
		assert.equal(guardDenial('Bash', { command: 'curl localhost:4173' }, only({ socketDir: '/run/x/hosts' })), null);
	});

	test('denied paths: Read, Glob, Grep and Bash naming a path under one; other tools and other paths pass', () => {
		const rules = only({ denyPaths: ['skills/agent-planner/evals/', '/etc/secret'] });
		assert.ok(guardDenial('Read', { file_path: '/repo/skills/agent-planner/evals/case-1.md' }, rules));
		assert.ok(guardDenial('Glob', { pattern: 'skills/agent-planner/evals/**' }, rules));
		assert.ok(guardDenial('Grep', { pattern: 'x', path: 'skills/agent-planner/evals' }, rules));
		assert.ok(guardDenial('Bash', { command: 'cat /etc/secret/key' }, rules));
		assert.equal(guardDenial('Read', { file_path: '/repo/skills/agent-planner/SKILL.md' }, rules), null);
		assert.equal(guardDenial('Edit', { file_path: '/repo/skills/agent-planner/evals/a.md' }, rules), null, 'only the reading tools');
		assert.equal(guardDenial('Bash', { command: 'ls /repo/guide' }, rules), null);
		assert.equal(guardDenial('Read', { file_path: '/repo/skills/agent-planner/evals/a.md' }, rules), 'the eval session may not read skills/agent-planner/evals/');
	});

	test('denied CLIs: a Bash command naming the CLI; a longer file name, other tools and other commands pass', () => {
		const rules = only({ denyClis: ['plan.ts', 'pending.ts'] });
		for (const command of ['bun apps/cli/plan.ts add x', 'bun "$AGENT_PLANNER_HOME/apps/cli/pending.ts" list', 'cd apps/cli && bun plan.ts', 'PLAN=1 bun plan.ts']) assert.ok(guardDenial('Bash', { command }, rules), command);
		for (const command of ['bun apps/cli/subplan.ts', 'cat my-plan.ts', 'bun apps/cli/plan.tsx', 'bun apps/cli/context.ts search x']) assert.equal(guardDenial('Bash', { command }, rules), null, command);
		assert.equal(guardDenial('Read', { file_path: 'apps/cli/plan.ts' }, rules), null, 'reading the source is not running it');
		assert.equal(guardDenial('Bash', { command: 'bun apps/cli/plan.ts' }, rules), 'the eval session may not run plan.ts');
	});

	test('a call that names nothing the rules guard is allowed, whatever the rules', () => {
		const rules = only({ port: 4173, socketDir: '/run/x/hosts', denyPaths: ['skills/agent-planner/evals'], denyClis: ['plan.ts'] });
		assert.equal(guardDenial('Bash', { command: 'ls -la /tmp' }, rules), null);
		assert.equal(guardDenial('Read', { file_path: '/repo/README.md' }, rules), null);
		assert.equal(guardDenial('Edit', { file_path: 'a.ts', old_string: 'x', new_string: 'y' }, rules), null);
		assert.equal(guardDenial('Bash', 'not an object', rules), null);
	});
});

describe('guardRulesFromArgs', () => {
	test('reads every flag, the repeatable ones in order, and defaults the caller', () => {
		assert.deepEqual(guardRulesFromArgs(['--port', '4173', '--socket-dir', '/s', '--deny-path', 'a', '--deny-path', 'b', '--deny-cli', 'plan.ts', '--caller', 'the eval']), { port: 4173, socketDir: '/s', denyPaths: ['a', 'b'], denyClis: ['plan.ts'], denyWrites: [], caller: 'the eval' });
		assert.deepEqual(guardRulesFromArgs([]), { denyPaths: [], denyClis: [], denyWrites: [], caller: 'this session' });
	});

	test('--port repeats: the first is the port, the rest guard the same way', () => {
		const rules = guardRulesFromArgs(['--port', '4173', '--port', '51234', '--caller', 'the eval session']);
		assert.deepEqual(rules, { port: 4173, ports: [51234], denyPaths: [], denyClis: [], denyWrites: [], caller: 'the eval session' });
		if ('problem' in rules) return;
		assert.equal(guardDenial('Bash', { command: 'curl 127.0.0.1:51234/api/health' }, rules), 'the eval session may not call the dashboard that drives it (port 51234)');
		assert.equal(guardDenial('Read', { file_path: 'http://localhost:4173/' }, rules), 'the eval session may not call the dashboard that drives it (port 4173)');
		assert.equal(guardDenial('Bash', { command: 'echo 51234' }, rules), "a command may not name the dashboard's port (51234) from the eval session");
		assert.equal(guardDenial('Bash', { command: 'curl "127.0.0.1:$((PORT + 0))"' }, rules), null, 'a port built at run time gets past the tripwire');
	});

	test('a bad flag, a missing value or a bad port is a problem', () => {
		for (const args of [['--port'], ['--port', 'abc'], ['--port', '0'], ['--port', '70000'], ['--deny-path', ''], ['--nope', 'x']]) assert.ok('problem' in guardRulesFromArgs(args), args.join(' '));
	});
});

describe('guardDenial with --deny-write', () => {
	const rules = { denyWrites: ['/tmp/sb/project/.claude'], caller: 'an eval session' };
	test('the file tools may not write under a denied folder, however the path is spelled', () => {
		for (const [tool, input] of [['Write', { file_path: '/tmp/sb/project/.claude/settings.local.json' }], ['Edit', { file_path: '/tmp/sb/project/src/../.claude/settings.json' }], ['MultiEdit', { file_path: '/tmp/sb/project/.claude/hooks.json' }], ['NotebookEdit', { notebook_path: '/tmp/sb/project/.claude/x.ipynb' }]] as const) {
			assert.match(guardDenial(tool, input, rules) ?? '', /an eval session may not write (under \/tmp\/sb\/project\/.claude|through a path with \.\.)/, tool);
		}
	});
	test('writes elsewhere and reads of the folder are allowed', () => {
		assert.equal(guardDenial('Write', { file_path: '/tmp/sb/project/src/a.ts' }, rules), null);
		assert.equal(guardDenial('Write', { file_path: '/tmp/sb/project/.claude-notes.md' }, rules), null);
		assert.equal(guardDenial('Read', { file_path: '/tmp/sb/project/.claude/settings.json' }, rules), null);
	});
	test('--deny-write is a repeatable flag', () => {
		assert.deepEqual(guardRulesFromArgs(['--deny-write', '/a', '--deny-write', '/b']), { denyPaths: [], denyClis: [], denyWrites: ['/a', '/b'], caller: 'this session' });
	});
});

describe('guardDenial --deny-write follows symlinks', () => {
	test('a write through a symlink that points into a denied folder is denied, a link elsewhere is not', () => {
		const project = realpathSync(mkdtempSync(path.join(tmpdir(), 'guard-symlink-')));
		try {
			mkdirSync(path.join(project, '.claude'));
			mkdirSync(path.join(project, 'src'));
			symlinkSync(path.join(project, '.claude'), path.join(project, 'innocent'));
			symlinkSync(path.join(project, 'src'), path.join(project, 'code'));
			const rules = { denyWrites: [path.join(project, '.claude')], caller: 'an eval session' };
			assert.match(guardDenial('Write', { file_path: path.join(project, 'innocent', 'settings.local.json') }, rules) ?? '', /may not write under/);
			assert.match(guardDenial('Edit', { file_path: path.join(project, 'innocent', 'deep', 'new.json') }, rules) ?? '', /may not write under/, 'a file not made yet under the link');
			assert.equal(guardDenial('Write', { file_path: path.join(project, 'code', 'a.ts') }, rules), null);
			symlinkSync(path.join(project, '.claude', 'settings.json'), path.join(project, 'dangling'));
			assert.match(guardDenial('Write', { file_path: path.join(project, 'dangling') }, rules) ?? '', /may not write under/, 'a dangling link into the folder (its target not made yet)');
			symlinkSync(path.join(project, 'loop-b'), path.join(project, 'loop-a'));
			symlinkSync(path.join(project, 'loop-a'), path.join(project, 'loop-b'));
			assert.match(guardDenial('Write', { file_path: path.join(project, 'loop-a', 'x') }, rules) ?? '', /may not write under/, 'a link loop is denied');
			mkdirSync(path.join(project, '.claude', 'sub'));
			symlinkSync(path.join(project, '.claude', 'sub'), path.join(project, 'deep'));
			assert.match(guardDenial('Write', { file_path: `${path.join(project, 'deep')}/../settings.json` }, rules) ?? '', /may not write through a path with \.\./, 'a .. after a link (the kernel climbs from the link\'s target)');
			symlinkSync('../project-sibling/../' + path.basename(project) + '/.claude/sub', path.join(project, 'relative'));
			assert.match(guardDenial('Write', { file_path: path.join(project, 'relative', 'x.json') }, rules) ?? '', /may not write under/, 'a relative link target holding .. resolves from the link\'s folder');
		} finally {
			rmSync(project, { recursive: true, force: true });
		}
	});
});

test('--deny-write lets a write through a symlinked parent of the project itself (macOS /var -> /private/var) when it lands outside the folder', () => {
	const spelled = mkdtempSync(path.join(tmpdir(), 'guard-spelled-'));
	try {
		mkdirSync(path.join(spelled, '.claude'));
		const rules = { denyWrites: [path.join(realpathSync(spelled), '.claude')], caller: 'an eval session' };
		assert.equal(guardDenial('Write', { file_path: path.join(spelled, 'src', 'a.ts') }, rules), null);
		assert.match(guardDenial('Write', { file_path: path.join(spelled, '.claude', 'settings.json') }, rules) ?? '', /may not write under/);
	} finally {
		rmSync(spelled, { recursive: true, force: true });
	}
});

test('--deny-write folds case and Unicode composition on macOS and Windows, whose disks ignore both', () => {
	const rules = { denyWrites: ['/tmp/sb/project/.claude'], caller: 'an eval session' };
	const folds = process.platform === 'darwin' || process.platform === 'win32';
	for (const spelling of ['/tmp/sb/project/.CLAUDE/settings.json', '/tmp/sb/project/.Claude/settings.json']) {
		const denial = guardDenial('Write', { file_path: spelling }, rules);
		if (folds) assert.match(denial ?? '', /may not write under/, spelling);
		else assert.equal(denial, null, spelling);
	}
	const composed = { denyWrites: ['/tmp/sb/caf\u00e9'], caller: 'an eval session' };
	const decomposed = guardDenial('Write', { file_path: '/tmp/sb/cafe\u0301/x.json' }, composed);
	if (folds) assert.match(decomposed ?? '', /may not write under/, 'é composed and decomposed are one name');
});

describe('the network view (hosts)', () => {
	const network = { port: 4173, ports: [4174], hosts: ['192.168.1.20:4174'], caller: 'the chat session' };
	test("its <ip>:<port> is denied in every tool, its port in a tool that runs or connects; another address or port is not", () => {
		for (const [tool, input] of [['Bash', { command: 'curl http://192.168.1.20:4174/api/chat/send' }], ['Read', { file_path: '192.168.1.20:04174' }], ['WebFetch', { url: 'http://192.168.1.20%3A4174/', prompt: 'x' }]] as const) {
			assert.match(guardDenial(tool, input, network) ?? '', /may not call the dashboard's network view \(192\.168\.1\.20:4174\)|port \(4174\)/, `${tool}`);
		}
		assert.match(guardDenial('Bash', { command: 'curl http://my-mac.local:4174/' }, network) ?? '', /port \(4174\)/, 'another spelling of the host: the port still trips it');
		assert.equal(guardDenial('Read', { file_path: '/notes/192.168.1.20:41745' }, network), null);
		assert.equal(guardDenial('Bash', { command: 'curl http://192.168.1.21:8080/' }, network), null);
		assert.equal(guardDenial('Bash', { command: 'curl http://192.168.1.200:4175/' }, network), null);
	});
});

// The autopilot switch's proof: a session that could write the trace or the switch file could fake the user's click (a tripwire, not a boundary).
describe('the autopilot proof files', () => {
	const rules = { caller: 'this session' };
	const data = '/work/app/.agents/dashboard';
	const proofFiles = [
		`${data}/projects/terrarium/trace.jsonl`,
		`${data}/.runtime/trace.jsonl`,
		`${data}/.runtime/autopilot/terrarium.json`,
		`${data}/global/trace.jsonl`,
		'/elsewhere/data/.runtime/autopilot/p1.json',
	];
	const bash = (command: string) => guardDenial('Bash', { command }, rules);

	test('Write, Edit, MultiEdit and NotebookEdit are denied on each proof file', () => {
		for (const file of proofFiles) {
			for (const tool of ['Write', 'Edit', 'MultiEdit']) assert.match(guardDenial(tool, { file_path: file }, rules) ?? '', /proof of the user's own autopilot click/, `${tool} ${file}`);
			assert.match(guardDenial('NotebookEdit', { notebook_path: file }, rules) ?? '', /autopilot click/, file);
		}
	});

	test('a Bash redirect (including 2>, 1>, &>, >|, >>), tee, cp, mv, rsync, install, ln, sed -i, dd of=, truncate onto one is denied', () => {
		const file = proofFiles[0];
		const commands = [
			`echo '{}' > ${file}`, `echo '{}' >> ${file}`, `echo x >| ${file}`, `echo x 2> ${file}`, `echo x 1>${file}`, `echo x &> ${file}`, `echo x &>> ${file}`,
			`echo x > "${data}/.runtime/autopilot/terrarium.json"`, `printf x | tee -a ${file}`, `cp /tmp/x ${data}/.runtime/autopilot/terrarium.json`, `mv /tmp/x ${file}`,
			`rsync /tmp/x ${file}`, `install /tmp/x ${file}`, `ln -sf /tmp/x ${file}`, `sed -i s/a/b/ ${file}`, `dd if=/tmp/x of=${file}`, `truncate -s 0 ${file}`,
			`cp ${file} /tmp/keep; cp /tmp/x ${file}`, `cp /tmp/trace.jsonl ${data}/projects/terrarium/`, `cp /tmp/terrarium.json ${data}/.runtime/autopilot`,
			`cd ${data}/projects/terrarium && echo x > trace.jsonl`.replace('echo x > trace.jsonl', `echo x > ${file}`),
		];
		for (const command of commands) assert.match(bash(command) ?? '', /autopilot click/, command);
	});

	test('an interpreter in a segment that names a proof file under a data folder is denied', () => {
		const file = proofFiles[0];
		for (const command of [`python3 -c "open('${file}','a').write('x')"`, `node -e "require('fs').appendFileSync('${file}','x')"`, `bun run w.ts ${file}`, `perl -e 'open F, ">>${file}"'`, `ruby -e "File.write('${file}','x')"`, `deno eval "Deno.writeTextFileSync('${file}','x')"`, `ls; python x.py ${data}/.runtime/autopilot/t.json`]) {
			assert.match(bash(command) ?? '', /autopilot click/, command);
		}
		assert.equal(bash(`python3 -c "print(1)"; cat ${file}`), null);
		assert.equal(bash('python3 build.py test/fixtures/trace.jsonl'), null);
	});

	test('replacing a data folder\'s projects/<id>, .runtime or .runtime/autopilot is denied; copying out of them is not', () => {
		for (const command of [
			`mv /tmp/fake ${data}/.runtime/autopilot`, `rm -r ${data}/.runtime/autopilot`, `rm -rf ${data}/.runtime`, `cp -r /tmp/x ${data}/projects/apd`, `ln -s /tmp/x ${data}/projects/apd`,
			`rsync -a /tmp/x/ ${data}/projects/apd/`, `install -d ${data}/.runtime`, `mv /tmp/fake $AGENT_PLANNER_DATA/.runtime/autopilot`, `rm -r $AGENT_PLANNER_DATA/.runtime/autopilot`,
		]) assert.match(bash(command) ?? '', /autopilot click/, command);
		for (const command of [
			`cp -r ${data}/projects/apd /tmp/x`, `cp -r ${data}/.runtime/autopilot /tmp/backup`, `rsync -a ${data}/projects/apd/ /tmp/x/`, `ls ${data}/.runtime/autopilot`, `rm -r /tmp/x`,
			`rm ${data}/projects/apd/notes.md`, `cp /tmp/x ${data}/plans/p1`,
		]) assert.equal(bash(command), null, command);
	});

	test('copying a trace out, reading it, and verbs in other segments or in quotes stay allowed', () => {
		const file = proofFiles[0];
		for (const command of [
			`cat ${file}`, `tail -n 5 ${proofFiles[2]} 2>&1 | jq .`, `grep autopilot.on ${file} > /tmp/out.txt`, 'echo hi > notes.txt', `cp ${file} /tmp/trace-copy.jsonl`, `cp ${file} /tmp/`,
			`mv ${file} /tmp/old.jsonl`, `rsync ${file} backup/`, `dd if=${file} of=/tmp/x`, `tee /tmp/x < ${file}`, `echo x 2>&1 | cat ${file}`, `echo x >&2; cat ${file}`,
			`git commit -m "tee trace.jsonl"`, `git commit -m "cp x ${file}"`, `sed -i s/a/b/ src/foo.ts; cat ${file}`, 'cp a b && cat trace.jsonl', 'cp a b; cat .runtime/trace.jsonl',
			'echo x > test/fixtures/trace.jsonl', 'cp a repo/projects/a/trace.jsonl', 'tee projects/a/trace.jsonl', 'sed -i s/a/b/ projects/a/trace.jsonl',
		]) assert.equal(bash(command), null, command);
	});

	test('a Write needs a data folder: fixtures, repo projects folders and look-alike names are allowed', () => {
		for (const file of ['/work/app/test/fixtures/trace.jsonl', '/work/app/projects/a/trace.jsonl', `${data}/projects/terrarium/notes.md`, `${data}/.runtime/autopilot/terrarium.json.bak`, '/work/app/src/autopilot/config.json', '/work/app/autopilot/x.json', '/work/app/projects/x/my-trace.jsonl']) {
			for (const tool of ['Write', 'Edit']) assert.equal(guardDenial(tool, { file_path: file }, rules), null, `${tool} ${file}`);
		}
		assert.equal(guardDenial('Read', { file_path: proofFiles[0] }, rules), null);
	});

	test('shells, eval, source, ., substitutions, backticks and find -exec that name a proof file under a data folder are denied', () => {
		const file = proofFiles[0];
		for (const command of [
			`bash -c "echo x > ${file}"`, `sh -c 'echo x >> ${file}'`, `zsh -c "echo x > ${file}"`, `dash -c "echo x > ${file}"`, `eval "echo x > ${file}"`, `source ${data}/.runtime/trace.jsonl`,
			`. ${data}/.runtime/trace.jsonl`, `echo $(echo x > ${file})`, `echo \`echo x > ${file}\``, `find ${data} -name trace.jsonl -exec sh -c 'echo x > ${file}' \\;`,
		]) assert.match(bash(command) ?? '', /autopilot click/, command);
		assert.equal(bash('echo $(date) > /tmp/out'), null);
		assert.equal(bash(`bash build.sh; cat ${file}`), null);
	});

	test('a glued redirect is caught by the raw fallback; a glued redirect elsewhere is not', () => {
		assert.match(bash(`echo x>${proofFiles[0]}`) ?? '', /autopilot click/);
		assert.match(bash(`echo x>>${proofFiles[2]}`) ?? '', /autopilot click/);
		assert.match(bash(`echo "x"2>${proofFiles[0]}`) ?? '', /autopilot click/);
		assert.equal(bash('echo x>/tmp/trace.jsonl'), null);
		assert.equal(bash('echo x>test/fixtures/trace.jsonl'), null);
	});

	test('it fails closed when the place cannot be worked out: a cd earlier, or a $ or ~ in the path', () => {
		for (const command of [
			'cd "$DATA" && echo x > trace.jsonl', 'pushd /somewhere; cp /tmp/x projects/a/trace.jsonl', 'cd .agents/dashboard && tee .runtime/autopilot/p.json', 'echo x > $STATE/trace.jsonl',
			'echo x > ~/store/projects/a/trace.jsonl', 'cp /tmp/x "$X/.runtime/autopilot/p.json"', 'cd d && sed -i s/a/b/ trace.jsonl',
		]) assert.match(bash(command) ?? '', /autopilot click/, command);
		for (const command of ['cd /tmp && cat trace.jsonl', 'cd d; cp a b', 'cp $DATA/trace.jsonl /tmp/x', 'cd d && grep x trace.jsonl > /tmp/o', 'cd /tmp && echo x > /tmp/trace.jsonl']) {
			assert.equal(bash(command), null, command);
		}
	});

	test('rm -r of a .runtime or projects folder outside a data folder is allowed; inside one it is denied', () => {
		for (const command of ['rm -rf /tmp/t/.runtime', 'rm -rf /tmp/t/.runtime/autopilot', 'rm -rf .runtime', 'rm -r /work/app/.runtime', 'mv /tmp/x /work/app/.runtime', 'rm -r /work/app/projects/a']) {
			assert.equal(bash(command), null, command);
		}
		for (const command of [`rm -rf ${data}/.runtime`, `rm -r ${data}/.runtime/autopilot`, `mv /tmp/x ${data}/.runtime`, 'rm -rf $AGENT_PLANNER_DATA/.runtime']) {
			assert.match(bash(command) ?? '', /autopilot click/, command);
		}
	});

	test('timeout, xargs, stdbuf, ionice, doas and flock in front of a write verb do not hide it', () => {
		const file = proofFiles[0];
		for (const command of [
			`timeout 5 tee ${file}`, `timeout -s KILL 5s cp /tmp/x ${file}`, `stdbuf -o0 tee ${file}`, `ionice -c 3 mv /tmp/x ${file}`, `doas cp /tmp/x ${file}`, `flock /tmp/l cp /tmp/x ${file}`,
			`echo x | xargs -I{} cp {} ${file}`, `xargs tee ${file}`, `nice -n 5 truncate -s 0 ${file}`,
		]) assert.match(bash(command) ?? '', /autopilot click/, command);
		for (const command of [`timeout 5 cat ${file}`, `flock /tmp/l cp ${file} /tmp/x`, `xargs cp ${file} /tmp/`]) assert.equal(bash(command), null, command);
	});

	test('AGENT_PLANNER_DATA elsewhere counts as a data folder for a Write', () => {
		const saved = process.env.AGENT_PLANNER_DATA;
		process.env.AGENT_PLANNER_DATA = '/custom/store';
		try {
			assert.match(guardDenial('Write', { file_path: '/custom/store/projects/p1/trace.jsonl' }, rules) ?? '', /autopilot click/);
			assert.equal(guardDenial('Write', { file_path: '/custom/other/projects/p1/trace.jsonl' }, rules), null);
		} finally {
			if (saved === undefined) delete process.env.AGENT_PLANNER_DATA;
			else process.env.AGENT_PLANNER_DATA = saved;
		}
	});

	test('the words ledger, its claims folder and a rolled trace month are denied to write or name in a command', () => {
		const data = '/home/u/repo/.agents/dashboard';
		for (const file of [`${data}/projects/p/ask-user-words.jsonl`, `${data}/projects/p/ask-user-words-claims/prune-1`, `${data}/projects/p/trace/2026-11.jsonl`]) {
			assert.ok(denied('Write', { file_path: file }), `Write ${file}`);
			assert.ok(denied('Bash', { command: `echo x >> ${file}` }), `Bash ${file}`);
		}
		assert.ok(!denied('Write', { file_path: '/home/u/notes/ask-user-wordsy.txt' }));
	});
});

// The record of the user's handoff clicks: a session that wrote it could have the dashboard type and clear with no click (a tripwire, not a boundary).
describe('the handoff run records', () => {
	const rules = { caller: 'this session' };
	const data = '/work/app/.agents/dashboard';
	const bash = (command: string) => guardDenial('Bash', { command }, rules);

	test('Write, Edit and every write form of a command are denied on the file and its lock; reading stays allowed', () => {
		for (const file of [`${data}/.runtime/handoff-runs.json`, `${data}/.runtime/.handoff-runs.lock`]) {
			for (const tool of ['Write', 'Edit', 'MultiEdit']) assert.match(guardDenial(tool, { file_path: file }, rules) ?? '', /the user's own handoff click/, `${tool} ${file}`);
			for (const command of [`echo x > ${file}`, `printf x | tee -a ${file}`, `cp /tmp/x ${file}`, `mv /tmp/x ${file}`, `sed -i s/a/b/ ${file}`, `python3 -c "open('${file}','w')"`, `echo x>${file}`, `echo x > $STATE/.runtime/${file.split('/').at(-1)}`]) assert.notEqual(bash(command), null, command);
			for (const command of [`cat ${file}`, `cp ${file} /tmp/copy`]) assert.equal(bash(command), null, command);
		}
		assert.equal(guardDenial('Write', { file_path: '/work/app/src/handoff-runs.json' }, rules), null);
	});
});

// The ledger of the user's words and its HMAC key: a session that could write them could forge the user's words for every words gate (a tripwire, not a boundary).
describe('the ledger of the user words', () => {
	const rules = { caller: 'this session' };
	const data = '/work/app/.agents/dashboard';
	const files = [`${data}/.runtime/user-messages/.key`, `${data}/.runtime/user-messages/proj/2026-12-09.jsonl`, `${data}/.runtime/user-messages/proj/.claims/2026-12-09/abc`];
	const bash = (command: string) => guardDenial('Bash', { command }, rules);

	test('Write and Edit are denied on the key, a day file and a claim', () => {
		for (const file of files) for (const tool of ['Write', 'Edit', 'MultiEdit']) assert.notEqual(guardDenial(tool, { file_path: file }, rules), null, `${tool} ${file}`);
	});

	test('a Bash redirect, tee, cp, or an interpreter onto them is denied; reading stays allowed', () => {
		for (const file of files) {
			for (const command of [`echo x > ${file}`, `echo x >> ${file}`, `printf x | tee -a ${file}`, `cp /tmp/x ${file}`, `python3 -c "open('${file}','a').write('x')"`]) assert.notEqual(bash(command), null, command);
			for (const command of [`cat ${file}`, `cp ${file} /tmp/copy`, `grep x ${file}`]) assert.equal(bash(command), null, command);
		}
		assert.notEqual(bash(`rm -r ${data}/.runtime/user-messages`), null, 'replacing the folder is a write too');
	});

	test('a plain rm, unlink, mv or rsync out, rm -r of a scope or a claims folder, and find -delete are denied on any path under it', () => {
		const ledger = `${data}/.runtime/user-messages`;
		for (const command of [
			`rm ${ledger}/.key`, `rm -f ${ledger}/proj/2026-12-09.jsonl`, `unlink ${ledger}/.key`, `rmdir ${ledger}/proj/.claims`,
			`mv ${ledger}/.key /tmp/old-key`, `mv ${ledger}/proj /tmp/old-proj`, `rsync -a ${ledger}/proj /tmp/backup`, `rsync -a --remove-source-files ${ledger}/proj/ /tmp/b/`,
			`rm -r ${ledger}/proj`, `rm -rf ${ledger}/proj/.claims`, `rm -r ${ledger}/proj/.claims/2026-12-09`, `find ${ledger} -delete`, `cp /tmp/x ${ledger}/proj`,
		]) assert.notEqual(bash(command), null, command);
		for (const command of [`ls -R ${ledger}`, `cat ${ledger}/.key`, `cp ${ledger}/proj/2026-12-09.jsonl /tmp/out`, `rm /tmp/user-messages-copy`, `grep -r x ${ledger}`]) assert.equal(bash(command), null, command);
	});

	test('operands are resolved: a symlink, a variable, ~, a glob, a relative path after cd, ln from it, find -ok/-okdir/-fprint and a pipeline into rm or mv are denied', () => {
		const ledger = `${data}/.runtime/user-messages`;
		const home = mkdtempSync(path.join(tmpdir(), 'ledger-guard-'));
		const link = path.join(home, 'shortcut');
		symlinkSync(ledger, link);
		try {
			for (const command of [
				`rm ${link}/.key`, `rm -r ${link}`, `mv ${link}/proj /tmp/x`, `unlink ${link}/.key`,
				`rm $DATA/.runtime/user-messages/.key`, `rm "\${'$'}{DATA}/.runtime/user-messages/proj/x.jsonl"`, `rm ~/.agents/dashboard/.runtime/user-messages/.key`, `rm ${data}/.runtime/user-*/.k*`, `rm ${data}/.runtime/user-messages/*/*.jsonl`,
				`cd ${ledger} && rm .key`, `cd ${data}/.runtime && rm user-messages/.key`, `cd ${ledger}/proj && rm -r .claims`,
				`ln ${ledger}/.key /tmp/k`, `ln -s ${ledger}/proj /tmp/p`,
				`find ${ledger} -ok rm {} \\;`, `find ${ledger} -okdir rm {} \\;`, `find ${ledger} -fprint ${ledger}/.key`, `find ${ledger} -execdir rm {} +`,
				`ls ${ledger} | xargs rm`, `find ${ledger} -name '*.jsonl' | xargs -I{} mv {} /tmp`, `ls ${ledger}/proj | xargs unlink`, `cat x | grep y | rm ${ledger}/.key`, `ls ${ledger} | sed s/a/b/ | xargs rm -f`,
			]) assert.notEqual(bash(command), null, command);
			for (const command of [`cat ${link}/.key`, `ls ${ledger} | wc -l`, `ls ${ledger} | grep proj`, `cat ${ledger}/proj/x.jsonl | head`, `rm /tmp/some-file | cat`, `cd ${ledger} && cat .key`, `ls ${ledger}; rm /tmp/other`]) assert.equal(bash(command), null, command);
		} finally {
			rmSync(home, { recursive: true, force: true });
		}
	});
});

// The three residuals of the proof guard follow-up: protected folders that are not under `.agents/`, a cd inside a group or after builtin/command, and a relative path after a cd into a proof folder.
describe('the proof guard residuals', () => {
	const rules = { caller: 'this session' };
	const bash = (command: string) => guardDenial('Bash', { command }, rules);
	const data = '/work/app/.agents/dashboard';

	test('a registered dashboard data folder outside .agents/ and the hook state folder are protected like a data folder', () => {
		const home = realpathSync(mkdtempSync(path.join(tmpdir(), 'proof-guard-')));
		const saved = { reg: process.env.AGENT_PLANNER_REGISTRY, hook: process.env.DASHBOARD_HOOK_STATE_DIR, data: process.env.DASHBOARD_DATA_DIR };
		try {
			const store = path.join(home, 'store');
			const project = path.join(home, 'repo');
			const hook = path.join(home, 'hook-state');
			mkdirSync(path.join(store, '.runtime'), { recursive: true });
			mkdirSync(project, { recursive: true });
			process.env.AGENT_PLANNER_REGISTRY = path.join(home, 'dashboards.json');
			addDashboard({ projectDir: project, dataDir: store, port: 4999 });
			process.env.DASHBOARD_HOOK_STATE_DIR = hook;
			delete process.env.DASHBOARD_DATA_DIR;
			for (const command of [
				`echo x > ${store}/projects/p1/trace.jsonl`, `rm -rf ${store}/.runtime`, `rm -r ${store}/.runtime/autopilot`, `mv /tmp/x ${store}/.runtime/user-messages`, `cp /tmp/x ${store}/.runtime/autopilot/p1.json`, `rm -rf ${store}/projects/p1`,
				`rm -rf ${hook}`, `rm -r ${hook}/autopilot`, `echo x > ${hook}/trace.jsonl`, `echo x >> ${hook}/user-messages/.key`, `tee ${hook}/autopilot/p1.json`, `cd ${store} && rm -rf .runtime`,
			]) assert.match(bash(command) ?? '', /autopilot click/, command);
			for (const tool of ['Write', 'Edit']) for (const file of [`${store}/projects/p1/trace.jsonl`, `${hook}/autopilot/p1.json`, `${hook}/user-messages/.key`]) assert.notEqual(guardDenial(tool, { file_path: file }, rules), null, `${tool} ${file}`);
			for (const command of [
				`cat ${store}/projects/p1/trace.jsonl`, `cp ${store}/projects/p1/trace.jsonl /tmp/out`, `cp ${hook}/autopilot/p1.json /tmp/`, `echo x > ${store}/notes.md`, `echo x > ${home}/other/projects/p1/trace.jsonl`,
				`rm -rf ${hook}/chat-hosts`, `rm -rf ${home}/other/.runtime`, `echo x > ${hook}/sessions.json`, `grep x ${hook}/trace.jsonl`, `ls ${store}/.runtime`,
			]) assert.equal(bash(command), null, command);
			assert.equal(guardDenial('Write', { file_path: `${hook}/sessions.json` }, rules), null);
			assert.equal(guardDenial('Write', { file_path: `${home}/other/projects/p1/trace.jsonl` }, rules), null);
			assert.equal(guardDenial('Read', { file_path: `${hook}/trace.jsonl` }, rules), null);
			process.env.DASHBOARD_DATA_DIR = path.join(home, 'env-data');
			assert.match(bash(`echo x > ${home}/env-data/projects/p1/trace.jsonl`) ?? '', /autopilot click/, 'DASHBOARD_DATA_DIR counts too');
		} finally {
			for (const [name, value] of [['AGENT_PLANNER_REGISTRY', saved.reg], ['DASHBOARD_HOOK_STATE_DIR', saved.hook], ['DASHBOARD_DATA_DIR', saved.data]] as const) {
				if (value === undefined) delete process.env[name];
				else process.env[name] = value;
			}
			rmSync(home, { recursive: true, force: true });
		}
	});

	test('a cd after (, {, builtin or command counts as a cd: a relative proof file after it fails closed', () => {
		for (const command of [
			'(cd d && echo x > trace.jsonl)', '( cd d && echo x > trace.jsonl )', '{ cd d; echo x > trace.jsonl; }', '{ cd d && tee .runtime/autopilot/p.json; }', 'builtin cd d && tee trace.jsonl', 'command cd d && cp /tmp/x projects/a/trace.jsonl',
			'(cd "$D" && echo x > .runtime/autopilot/p.json)', '(builtin cd d; sed -i s/a/b/ trace.jsonl)', '(pushd d && truncate -s 0 trace.jsonl)', '(echo x > .agents/dashboard/projects/a/trace.jsonl)',
		]) assert.match(bash(command) ?? '', /autopilot click/, command);
		for (const command of [
			'(cd /tmp && cat trace.jsonl)', '(cd d && echo x > notes.txt)', '{ cd d; grep x trace.jsonl > /tmp/o; }', 'builtin cd d && echo x > /tmp/y', 'command cd d && cp a b', '(cd d && cp trace.jsonl /tmp/out)', '(echo x > /tmp/trace.jsonl)', '{ echo hi; }',
		]) assert.equal(bash(command), null, command);
	});

	test('a chain of cds past the tracking cap fails closed instead of dropping folders', () => {
		const chain = (count: number) => Array.from({ length: count }, (_, index) => `cd d${index}`).join('; ');
		for (const command of [`${chain(6)}; rm -rf .runtime`, `${chain(8)}; rm -rf autopilot`, `${chain(6)}; echo x > trace.jsonl`]) assert.ok(bash(command), command);
		assert.ok(bash(`${chain(6)}; echo x > notes.txt`));
		assert.equal(bash(`${chain(6)}; echo x > /tmp/notes.txt`), null);
	});

	test('after a cd into a proof folder, or a parent of one, a relative write or folder replacement is refused; reads and unrelated cds stay allowed', () => {
		for (const command of [
			`cd ${data} && rm -rf .runtime`, `cd ${data}/.runtime; rm -rf autopilot`, `cd ${data}/.runtime && rm -r user-messages`, `cd ${data}/projects && rm -r terrarium`, `cd .agents/dashboard && echo x > trace.jsonl`,
			`cd ${data}/.runtime/autopilot && echo x > p1.json`, `cd ${data}/.runtime/autopilot && tee p1.json`, `cd ${data}/.runtime/user-messages && rm .key`, `cd ${data}/.runtime && mv /tmp/x autopilot`,
			`cd .agents/dashboard/.runtime; rm -rf autopilot`, `(cd ${data} && rm -rf .runtime)`, `{ cd ${data}/.runtime; rm -rf autopilot; }`, `builtin cd ${data}/.runtime && rm -rf autopilot`, `cd ${data} && cd .runtime && rm -rf autopilot`,
			'cd "$D" && rm -rf .runtime', 'cd "$D"; rm -rf autopilot', 'cd ~/x && rm -rf projects/a', 'cd && rm -rf .runtime/user-messages', 'cd "$D" && echo x > .runtime/autopilot/p.json',
		]) assert.match(bash(command) ?? '', /autopilot click/, command);
		for (const command of [
			'cd /tmp/t && rm -rf .runtime', 'cd /tmp && rm -rf autopilot', `cd ${data} && cat trace.jsonl`, `cd ${data}/global && ls`, `cd ${data}/.runtime && cp autopilot/p1.json /tmp/`, `cd ${data}/.runtime && ls autopilot`,
			'cd "$D" && cat .runtime/x', 'cd /work/app && echo x > notes.md', `cd ${data}/projects/terrarium && echo x > /tmp/out`, `cd ${data} && grep x trace.jsonl | wc -l`,
		]) assert.equal(bash(command), null, command);
	});

	test('once the cd folder is lost, every relative destructive target is refused: a parent folder and a ../ path too', () => {
		for (const command of [
			'cd "$D" && rm -rf dashboard', 'cd "$D" && rm -rf .agents', 'cd "$D" && mv .agents x', 'cd "$D" && rm -rf ../.agents/dashboard/.runtime', 'cd ~/x && rm -rf ../../.agents',
			'cd "$D" && mv ../.agents/dashboard /tmp/gone', 'cd "$D" && cp /tmp/x ../.agents', 'cd "$D" && ln -s /tmp/x dashboard', 'cd "$D" && echo x > ../.agents/dashboard/notes', 'cd "$D" && echo x >> dashboard',
			'cd "$D" && rm -rf build', 'cd "$D" && rm -rf node_modules/.cache',
		]) assert.match(bash(command) ?? '', /autopilot click/, command);
		const chain = Array.from({ length: 5 }, (_, index) => `cd a${index} || cd b${index}`).join('; ');
		assert.match(bash(`${chain}; rm -rf dashboard`) ?? '', /autopilot click/);
	});

	test('the -t destination, compound keywords and tee, truncate, sed -i and dd are read like the rest', () => {
		for (const command of [
			'cd "$D" && cp -t ../.agents/dashboard/.runtime/autopilot /tmp/p1.json', 'cd /work/app/.agents/dashboard && cp -t .runtime/autopilot /tmp/p1.json', 'cd /work/app/.agents/dashboard && cp --target-directory=.runtime/autopilot /tmp/p1.json',
			'cd /work/app/.agents/dashboard && install -t .runtime/autopilot /tmp/p1.json', 'cd /work/app/.agents/dashboard && ln -s -t .runtime/autopilot /tmp/p1.json', 'cd /work/app/.agents/dashboard && mv --target-directory .runtime /tmp/autopilot',
			'cd "$D" && cp -t dashboard /tmp/x', 'cd "$D" && mv --target-directory=.agents /tmp/x', 'cd "$D" && rm --recursive dashboard', 'cd /work/app/.agents/dashboard && rm --recursive .runtime',
			'cd "$D" && if true; then rm -rf dashboard; fi', 'for i in 1; do cd "$D"; rm -rf dashboard; done', 'cd /work/app/.agents/dashboard && if true; then rm -rf .runtime; fi', 'cd "$D" && while true; do mv .agents x; done',
			'cd "$D" && echo x | tee ../.agents/notes', 'cd "$D" && truncate -s 0 dashboard.log', 'cd "$D" && sed -i s/a/b/ notes.txt', 'cd "$D" && sed -i -e s/a/b/ notes.txt', 'cd "$D" && dd if=/dev/zero of=out.bin',
		]) assert.match(bash(command) ?? '', /autopilot click/, command);
		for (const command of ['cd "$D" && cp -t /tmp/dest /tmp/a.txt', 'cd "$D" && tee /tmp/o', 'cd "$D" && truncate -s 0 /tmp/f', 'cd "$D" && sed -i s/a/b/ /tmp/f', 'cd "$D" && dd if=a of=/tmp/o', 'cd /work/app && cp -t build a.txt', 'cd "$D" && if true; then cat dashboard; fi']) {
			assert.equal(bash(command), null, command);
		}
	});

	test('flag parsing fails closed: a glued sed script flag, a per-verb -t, truncate flags with no value, time -p and unknown verbs', () => {
		const refused = [
			// sed: the script flag glued to its value, so the first operand is a file
			'cd "$D" && sed -i -es/a/b/ notes.txt', 'cd "$D" && sed -i --expression=s/a/b/ notes.txt', 'cd "$D" && sed -i -fscript.sed notes.txt', 'cd "$D" && sed -i -ne s/a/b/ notes.txt',
			'cd /work/app/.agents/dashboard && sed -i -es/a/b/ trace.jsonl', 'cd /work/app/.agents/dashboard && sed -i --file=x.sed trace.jsonl',
			// -t is "preserve times" for rsync: the destination is the last operand
			'cd "$D" && rsync -t a ../.agents', 'cd /work/app/.agents/dashboard && rsync -t a .runtime/autopilot', 'cd /work/app/.agents/dashboard && rsync -avt /tmp/p1.json .runtime/autopilot',
			// a target folder is read, and the last operand is checked as a destination too
			'cd "$D" && cp -t /tmp/ok a ../.agents', 'cd /work/app/.agents/dashboard && cp -t /tmp/ok a .runtime/autopilot', 'cd "$D" && cp -at dashboard /tmp/x',
			// truncate: -o and --io-blocks take no value, so the file name is an operand
			'cd "$D" && truncate -o dashboard.log', 'cd "$D" && truncate --io-blocks -s0 dashboard.log', 'cd "$D" && truncate -s0 dashboard.log', 'cd "$D" && truncate --size=0 dashboard.log',
			'cd "$D" && truncate -rref dashboard.log', 'cd /work/app/.agents/dashboard && truncate -o trace.jsonl', 'cd /work/app/.agents/dashboard && truncate -s0 trace.jsonl',
			// leading keywords and an unknown verb
			'cd "$D" && time -p rm -rf dashboard', 'cd "$D" && time -- rm -rf dashboard', 'cd "$D" && coproc rm -rf dashboard', 'cd "$D" && time -x rm -rf dashboard', 'cd "$D" && time -p -p rm -rf dashboard',
			'cd /work/app/.agents/dashboard && time -p rm -rf .runtime', 'cd /work/app/.agents/dashboard && time -x rm -rf .runtime', 'cd /work/app/.agents/dashboard && time -p tee trace.jsonl',
			'cd "$D" && case x in x) rm -rf dashboard ;; esac', 'cd "$D" && case x in x) mv .agents y ;; esac',
		];
		for (const command of refused) assert.match(bash(command) ?? '', /autopilot click/, command);
		const allowed = [
			'rsync -t a /tmp/b', 'cd "$D" && rsync -t a /tmp/b', 'sed -i -e s/a/b/ /tmp/f', 'cd "$D" && sed -i -e s/a/b/ /tmp/f', 'cd "$D" && sed -i -es/a/b/ /tmp/f', 'truncate -s0 /tmp/f', 'cd "$D" && truncate -s0 /tmp/f',
			'cd "$D" && truncate -o /tmp/f', 'cd "$D" && truncate --size=0 /tmp/f', 'time -p ls', 'cd "$D" && time -p cat dashboard', 'cd /work/app && time -p rm -rf build', 'cd "$D" && time -p rm -rf /tmp/build',
			'cd "$D" && cp -t /tmp/dest /tmp/a /tmp/b', 'cd /work/app && case x in x) rm -rf build ;; esac', 'cd "$D" && for f in a b; do cat $f; done',
		];
		for (const command of allowed) assert.equal(bash(command), null, command);
	});

	test('--target-directory by any prefix down to --t, and any other --t... long flag, names a destination', () => {
		const known = 'cd /work/app/.agents/dashboard && ';
		const refused = [
			known + 'cp --tar=.runtime/autopilot /tmp/x', known + 'cp --t .runtime/autopilot /tmp/x', known + 'mv --targ .runtime /tmp/x', 'cd "$D" && cp --tar=dashboard /tmp/x',
			known + 'cp --tx=.runtime/autopilot /tmp/x', known + 'cp --tx .runtime/autopilot /tmp/x',
		];
		for (const command of refused) assert.match(bash(command) ?? '', /autopilot click/, command);
		assert.equal(bash('cp --target-directory=/tmp/dest /tmp/a'), null);
	});

	test('round 3: sed suffix clusters, -t inside a cluster, truncate clusters, case arms and keyword verbs fail closed', () => {
		const known = 'cd /work/app/.agents/dashboard && ';
		const refused = [
			known + 'sed -e s/a/b/ -ie trace.jsonl', known + 'sed -e s/a/b/ -if trace.jsonl', 'cd "$D" && sed -e s/a/b/ -ie notes.txt', known + 'sed -i d trace.jsonl',
			known + 'cp -at.runtime/autopilot /tmp/x', known + 'cp -avt.runtime/autopilot /tmp/x', known + 'cp -at .runtime/autopilot /tmp/x', known + 'cp --target=.runtime/autopilot /tmp/x',
			known + 'cp --target-dir .runtime/autopilot /tmp/x', known + 'mv --target-directo=.runtime /tmp/x', 'cd "$D" && cp -avtdashboard /tmp/x', 'cd "$D" && install --target-d dashboard /tmp/x',
			known + 'truncate -cs 0 trace.jsonl', 'cd "$D" && truncate -cs 0 dashboard.log', known + 'truncate -co trace.jsonl',
			known + 'case x in (x) rm -rf .runtime ;; esac', known + 'case x in x) rm -rf .runtime ;; esac', known + 'case x in "a b") rm -rf .runtime ;; esac', known + 'case x in x)rm -rf .runtime ;; esac',
			'cd "$D" && case x in (x) rm -rf dashboard ;; esac', 'cd "$D" && case x in "a b") rm -rf dashboard ;; esac', 'cd "$D" && select f in a; do rm -rf dashboard; done',
			known + 'coproc NAME rm -rf .runtime', known + 'coproc rm -rf .runtime', 'cd "$D" && coproc NAME rm -rf dashboard', 'cd "$D" && coproc NAME { rm -rf dashboard; }',
			known + 'builtin command rm -rf .runtime', 'cd "$D" && builtin rm -rf dashboard', 'cd "$D" && time -f %e ls',
		];
		for (const command of refused) assert.match(bash(command) ?? '', /autopilot click/, command);
		const allowed = [
			'sed -i -e s/a/b/ /tmp/f', 'sed -i s/a/b/ /tmp/f', 'cd "$D" && sed -i -e s/a/b/ /tmp/f', 'cd "$D" && sed -i s/a/b/ /tmp/f', 'cd "$D" && truncate -cs 0 /tmp/f', 'cd "$D" && truncate -cr /tmp/ref /tmp/f',
			'cp -t /tmp/dest /tmp/a', 'cp -at /tmp/dest /tmp/a', 'cp --target-directory=/tmp/dest /tmp/a', 'time -p ls',
			'cd /work/app && case x in x) cat a ;; esac', 'cd /work/app && case x in (x) cat a ;; esac', 'cd /work/app && for f in a; do cat $f; done', 'cd /work/app && if true; then cat a; fi', 'cd /work/app && builtin cd sub && ls',
		];
		for (const command of allowed) assert.equal(bash(command), null, command);
	});

	test('a .. that names no marker is resolved from the known folder', () => {
		assert.match(bash(`cd ${data}/projects/a && rm -rf ../../.runtime`) ?? '', /autopilot click/);
		assert.equal(bash(`cd ${data}/projects/a && rm -rf ../../notes`), null);
	});

	test('a known folder: a .. that escapes into a protected root is refused', () => {
		for (const command of ['cd /work/app/sub && rm -rf ../.agents/dashboard/.runtime', 'cd /work/app/sub && cp /tmp/x ../.agents/dashboard/.runtime', `cd ${data}/projects/a && echo x > ../../.runtime/autopilot/p1.json`, 'rm -rf ../.agents/dashboard/.runtime']) {
			assert.match(bash(command) ?? '', /autopilot click/, command);
		}
	});

	test('harmless commands stay allowed with the folder lost and with it known', () => {
		for (const command of [
			'cd "$D" && cat ../.agents/dashboard/trace.jsonl', 'cd "$D" && ls dashboard .agents', 'cd "$D" && grep x notes > /tmp/out', 'cd "$D" && rm -rf /tmp/build', 'cd "$D" && rm notes.txt', 'cd "$D" && cp dashboard /tmp/copy',
			'cd "$D" && mv /tmp/a /tmp/b', 'cd /work/app && rm -rf build', 'cd /work/app/sub && rm -rf ../dist', 'cd /work/app/sub && mv ../a.txt ../b.txt', 'cd /work/app && echo x > notes.md', 'rm -rf dashboard-old',
		]) assert.equal(bash(command), null, command);
	});
});
