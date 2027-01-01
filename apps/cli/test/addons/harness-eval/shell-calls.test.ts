// The command reader eval checks use: segments, expansion, heredocs, statuses, dashboard CLI calls and file writes.
import assert from 'node:assert/strict';
import { describe, test } from 'bun:test';
import { cliCallOf, fileWritesOf, parseCommand, shellSegments } from '../../../src/addons/harness-eval/shell-calls.ts';
import type { BashToolCall } from '../../../src/addons/harness-eval/shell-calls.ts';

const ok = { exitCode: 0, isError: false };
const exit = (code: number) => ({ exitCode: code, isError: code !== 0 });
const blocked = { isError: true };
const argvs = (command: string, result: { exitCode?: number; isError: boolean } = ok) => parseCommand(command, result).map((segment) => segment.argv);
const statuses = (command: string, result: { exitCode?: number; isError: boolean }) => parseCommand(command, result).map((segment) => `${segment.argv[0]}:${segment.status}`);
const bash = (command: string, exitCode = 0, extra: Partial<BashToolCall> = {}): BashToolCall => ({ name: 'Bash', input: { command }, output: '', isError: exitCode !== 0, exitCode, ...extra });
const cli = (command: string) => shellSegments([bash(command)]).flatMap((segment) => cliCallOf(segment) ?? []);

describe('segments', () => {
	test('&&, ||, ;, newlines and pipes separate commands, and quotes keep their words whole', () => {
		assert.deepEqual(argvs(`cd /tmp && bun plan.ts start 1-1 --note 'a; b && c' | tail -3; echo "done"\nls`), [
			['cd', '/tmp'],
			['bun', 'plan.ts', 'start', '1-1', '--note', 'a; b && c'],
			['tail', '-3'],
			['echo', 'done'],
			['ls'],
		]);
	});

	test('a heredoc body is never a command, and a comment is skipped', () => {
		const command = `cat > /tmp/body.md <<'EOF'\nbun plan.ts start 9-9 && rm -rf /\nEOF\n# bun plan.ts finish 9-9\nbun pending.ts add review "Title" --body-file /tmp/body.md`;
		assert.deepEqual(argvs(command), [
			['cat'],
			['bun', 'pending.ts', 'add', 'review', 'Title', '--body-file', '/tmp/body.md'],
		]);
		assert.equal(parseCommand(command, ok)[0]?.redirects.find((redir) => redir.op === '<<')?.body, 'bun plan.ts start 9-9 && rm -rf /');
	});

	test('variables set earlier in the call expand, an unquoted one splits into words, an unknown one stays as written', () => {
		assert.deepEqual(argvs('P="bun $AGENT_PLANNER_HOME/apps/cli/plan.ts"; $P start 1-1 && "$P" set 1-2 pending'), [
			['bun', '$AGENT_PLANNER_HOME/apps/cli/plan.ts', 'start', '1-1'],
			['bun $AGENT_PLANNER_HOME/apps/cli/plan.ts', 'set', '1-2', 'pending'],
		]);
		assert.deepEqual(argvs("export H=/repo; bun \"$H/apps/cli/pending.ts\" list; echo '$H' ${MISSING:-fallback}"), [
			['export', 'H=/repo'],
			['bun', '/repo/apps/cli/pending.ts', 'list'],
			['echo', '$H', 'fallback'],
		]);
	});

	test('a shell function defined in the call is expanded where it is called, with its arguments', () => {
		const command = 'P() { bun "$AGENT_PLANNER_HOME/apps/cli/plan.ts" --plan checkout "$@"; }\nP start 2-1 --trace tr_1 && P finish 2-1 "tests pass"';
		assert.deepEqual(argvs(command), [
			['bun', '$AGENT_PLANNER_HOME/apps/cli/plan.ts', '--plan', 'checkout', 'start', '2-1', '--trace', 'tr_1'],
			['bun', '$AGENT_PLANNER_HOME/apps/cli/plan.ts', '--plan', 'checkout', 'finish', '2-1', 'tests pass'],
		]);
		assert.deepEqual(argvs('function pend { bun pending.ts "$@"; }; pend list'), [['bun', 'pending.ts', 'list']]);
		const [shifted] = cli('c() { t=$1; shift; bun "$H/apps/cli/$t.ts" "$@"; }; c docs add --title T');
		assert.deepEqual([shifted?.tool, shifted?.sub, shifted?.flags.title], ['docs', 'add', 'T'], 'shift moves the arguments');
	});

	test('$(...), backticks and sh -c run nested commands, which come before the command that holds them', () => {
		const segments = parseCommand('ID=$(bun pending.ts add question "Q" --trace new | tail -1) && bash -c "bun close.ts done x"', ok);
		assert.deepEqual(
			segments.map((segment) => [segment.argv.slice(0, 3).join(' '), segment.nested]),
			[
				['bun pending.ts add', true],
				['tail -1', true],
				['bash -c bun close.ts done x', false],
				['bun close.ts done', true],
			],
		);
	});

	test('if, while and ! do not hide the command they start', () => {
		assert.deepEqual(argvs('if bun plan.ts start 1-1; then echo ok; fi'), [['if', 'bun', 'plan.ts', 'start', '1-1'], ['then', 'echo', 'ok'], ['fi']]);
		assert.equal(cli('if bun plan.ts start 1-1; then echo ok; fi')[0]?.sub, 'start');
	});
});

describe('statuses', () => {
	test('exit 0: an && chain all ran; a command before ; or a pipe, or after ||, is unknown', () => {
		assert.deepEqual(statuses('a && b && c', ok), ['a:ok', 'b:ok', 'c:ok']);
		assert.deepEqual(statuses('a; b && c', ok), ['a:unknown', 'b:ok', 'c:ok']);
		assert.deepEqual(statuses('a | tail -1', ok), ['a:unknown', 'tail:ok']);
		assert.deepEqual(statuses('a || b', ok), ['a:unknown', 'b:unknown']);
		assert.deepEqual(statuses('a || b; c', ok), ['a:unknown', 'b:unknown', 'c:ok']);
		assert.deepEqual(statuses('a &', ok), ['a:unknown']);
	});

	test('exit not 0: the last command failed; one followed only by echo in an && chain failed too', () => {
		assert.deepEqual(statuses('a', exit(1)), ['a:failed']);
		assert.deepEqual(statuses('a && b', exit(1)), ['a:unknown', 'b:failed']);
		assert.deepEqual(statuses('a && echo started', exit(1)), ['a:failed', 'echo:failed']);
		assert.deepEqual(statuses('a; echo done', exit(2)), ['a:unknown', 'echo:failed']);
	});

	test('a call a hook blocked ran nothing: every command failed; a nested command is never ok', () => {
		assert.deepEqual(statuses('a && b', blocked), ['a:failed', 'b:failed']);
		assert.deepEqual(statuses('X=$(a) && b', ok), ['a:unknown', 'b:ok']);
	});

	test('worked: ok, or unknown in a call that exited 0; never in a call that exited non-zero', () => {
		const worked = (command: string, code: number) => shellSegments([bash(command, code)]).map((segment) => `${segment.argv[0]}:${segment.worked}`);
		assert.deepEqual(worked('a | tail -1; b', 0), ['a:true', 'tail:true', 'b:true']);
		assert.deepEqual(worked('a && b', 1), ['a:false', 'b:false']);
	});

	test('a background call says nothing about its commands', () => {
		const [segment] = shellSegments([bash('bun plan.ts start 1-1', 0, { input: { command: 'bun plan.ts start 1-1', run_in_background: true } })]);
		assert.equal(segment?.status, 'unknown');
	});
});

describe('dashboard CLI calls', () => {
	test('the tool, the subcommand after leading flags, the flags and the positionals', () => {
		const [call] = cli('bun "$AGENT_PLANNER_HOME/apps/cli/plan.ts" --plan checkout --trace tr_9 finish 1-2 "tests pass" --force');
		assert.equal(call?.tool, 'plan');
		assert.equal(call?.sub, 'finish');
		assert.deepEqual(call?.flags, { plan: 'checkout', trace: 'tr_9', force: true });
		assert.deepEqual(call?.positionals, ['1-2', 'tests pass']);
	});

	test('a boolean flag never takes the next word as its value, and a repeated flag keeps every value', () => {
		const [global] = cli('bun apps/cli/pending.ts --global done 20261126-x');
		assert.deepEqual([global?.sub, global?.flags.global, global?.positionals], ['done', true, ['20261126-x']]);
		const [gates] = cli("bun plan.ts task add --id 1-1 --gate 'a' --gate 'b' --verify=1-1");
		assert.deepEqual(
			gates?.flagList.filter(([name]) => name === 'gate').map(([, value]) => value),
			['a', 'b'],
		);
		assert.equal(gates?.flags.verify, '1-1');
	});

	test('a hook with no subcommand, wrappers and env in front, and commands that are not a script', () => {
		const [remind] = cli('bun "$AGENT_PLANNER_HOME/apps/hooks/remind.ts" --register-main --project apd');
		assert.deepEqual([remind?.tool, remind?.sub, remind?.flags.project], ['remind', null, 'apd']);
		assert.equal(cli('env FOO=1 timeout 30 bun run apps/cli/close.ts done x')[0]?.tool, 'close');
		assert.deepEqual(cli('bun plan.ts task add --id 1-1 --title T')[0]?.positionals.slice(0, 1), ['add']);
		assert.deepEqual(cli('bun test apps/cli/test/x.test.ts; cat apps/cli/plan.ts'), []);
	});
});

describe('file writes', () => {
	test('Write and Edit calls that did not fail, redirects, tee, sed -i, cp and mv, and paths named in an inline script', () => {
		const calls: BashToolCall[] = [
			{ name: 'Write', input: { file_path: '/p/a.md', content: 'A' }, output: '', isError: false },
			{ name: 'Edit', input: { file_path: '/p/refused.md', new_string: 'B' }, output: '', isError: true },
			bash('cat > /p/body.md <<EOF\nhello\nEOF\necho x >> /p/log.txt 2>/dev/null | tee -a /p/tee.txt'),
			bash("sed -i '' 's/a/b/' /p/plan.json && cp /p/x /p/y && mv /p/old /p/new"),
			bash(`python3 -c "import json; open('.agents/dashboard/plans/p/state.json','w')"`),
			bash('sed -i "s/a/b/" /p/blocked.json', 1, { isError: true, exitCode: undefined }),
			bash(`python3 -I - "$ts" <<'EOF'\nimport json; json.dump({}, open('/p/fed.json', 'w'))\nEOF`),
			bash(`python3 tool.py <<'EOF'\n/p/data-only.json\nEOF`),
		];
		const writes = fileWritesOf(calls, shellSegments(calls));
		assert.deepEqual(
			writes.map((write) => [write.via, write.path]),
			[
				['Write', '/p/a.md'],
				['redirect', '/p/body.md'],
				['redirect', '/p/log.txt'],
				['tee', '/p/tee.txt'],
				['sed', '/p/plan.json'],
				['cp', '/p/y'],
				['mv', '/p/new'],
				['mv', '/p/old'],
				['script', '.agents/dashboard/plans/p/state.json'],
				['script', '/p/fed.json'],
			],
		);
		assert.equal(writes[1]?.text, 'hello');
	});
});

describe('review fixes', () => {
	const flat = (command: string) => parseCommand(command, ok).map((segment) => `${segment.nested ? 'n:' : ''}${segment.argv.join(' ')}`);

	test('a double-quoted string keeps a $(...) with its own quotes whole', () => {
		assert.deepEqual(flat('x="$(bun "$AGENT_PLANNER_HOME/apps/cli/plan.ts" start 1-1)"'), ['n:bun $AGENT_PLANNER_HOME/apps/cli/plan.ts start 1-1']);
		assert.deepEqual(flat('echo "$(cat "$f")" done'), ['n:cat $f', 'echo $(cat "$f") done']);
		assert.deepEqual(flat('echo "`cat "$f"`" done').length, 2);
	});

	test('quotes inside a heredoc body in a $(...) are not quotes', () => {
		const commit = `git commit -m "$(cat <<'EOF'\nUse "foo" here\nEOF\n)"`;
		assert.equal(parseCommand(commit, ok).filter((segment) => !segment.nested).length, 1);
		assert.equal(parseCommand(commit, ok).find((segment) => !segment.nested)?.argv[0], 'git');
		const apostrophe = `msg=$(cat <<EOF\nit's\nEOF\n)\nbun plan.ts done x`;
		assert.ok(flat(apostrophe).includes('bun plan.ts done x'));
		const dash = `msg=$(cat <<-"EOF"\n\tit's "x"\n\tEOF\n)\nbun plan.ts done y`;
		assert.ok(flat(dash).includes('bun plan.ts done y'));
	});

	test('writes behind wrappers, reserved words, env and timeout count', () => {
		const writes = (command: string) => fileWritesOf([bash(command)], shellSegments([bash(command)])).map((write) => [write.via, write.path]);
		assert.deepEqual(writes('if true; then rm plan.json; fi'), [['rm', 'plan.json']]);
		assert.deepEqual(writes('for f in a; do sed -i s/a/b/ plan.json; done'), [['sed', 'plan.json']]);
		assert.deepEqual(writes('env FOO=1 tee f'), [['tee', 'f']]);
		assert.deepEqual(writes('command rm f'), [['rm', 'f']]);
		assert.deepEqual(writes('time cp a b'), [['cp', 'b']]);
		assert.deepEqual(writes('timeout 5 rm f'), [['rm', 'f']]);
	});

	test('an inline script that only prints through sys.stdout.write wrote nothing', () => {
		const writes = (command: string) => fileWritesOf([bash(command)], shellSegments([bash(command)])).map((write) => write.path);
		assert.deepEqual(writes(`python3 -c "d=json.load(open('plan.json')); sys.stdout.write(str(d))"`), []);
		assert.deepEqual(writes(`node -e "process.stderr.write(require('fs').readFileSync('plan.json','utf8')); console.log(1)"`), []);
		assert.deepEqual(writes(`python3 -c "f=open('plan.json'); f.write('x')"`), ['plan.json']);
	});

	test('$((...)) arithmetic is one word and its << is no heredoc', () => {
		assert.deepEqual(flat('x=$((n+1))\nbun plan.ts done 1'), ['bun plan.ts done 1']);
		assert.deepEqual(flat('echo $((1<<2)) ok\nbun plan.ts done 2'), ['echo $((1<<2)) ok', 'bun plan.ts done 2']);
		assert.deepEqual(flat('echo "$((1<<2))" ok\nbun plan.ts done 3'), ['echo $((1<<2)) ok', 'bun plan.ts done 3']);
		assert.deepEqual(flat('echo $(echo $((1<<2)))').length, 2);
	});

	test('a negated command that exits 0 is not ok', () => {
		assert.deepEqual(statuses('! bun plan.ts start 1-1', ok), ['!:unknown']);
		assert.deepEqual(statuses('bun plan.ts start 1-1', ok), ['bun:ok']);
	});

	test('>&file is a write, >&2 and >&- are not', () => {
		const writes = (command: string) => fileWritesOf([bash(command)], shellSegments([bash(command)])).map((write) => write.path);
		assert.deepEqual(writes('make >&out.log'), ['out.log']);
		assert.deepEqual(writes('make >&2'), []);
		assert.deepEqual(writes('make 2>&1 >&-'), []);
	});
});
