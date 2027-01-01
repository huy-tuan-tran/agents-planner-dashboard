// peers.ts delegate, confirm, report, status and close against the fake tmux, herdr and Orca: where the session starts, what it is started
// with, who may confirm and report, and what close ends. The pure decisions are in apps/cli/test/peers/delegate-plan.test.ts.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, test } from 'bun:test';
import { handoffWorkers } from '../../apps/server/src/routes/handoff-status.ts';
import { handoffFacts } from '@agent-planner/core/integrations/handoff-facts.ts';
import { createHandoff } from '@agent-planner/core/integrations/handoff-write.ts';
import { projectDir } from '@agent-planner/core/storage/locations.ts';
import { createProject } from '@agent-planner/core/storage/projects.ts';
import { allPeers, readRegistry, updateRegistry } from '@agent-planner/core/storage/sessions.ts';
import { fakeOrcaStatePath, readFakeOrcaState } from '@agent-planner/test-support/fake-orca.ts';
import { parseJson, parseJsonLines } from '@agent-planner/test-support/json.ts';
import { writeTestRegistry } from '@agent-planner/test-support/registry.ts';
import { defined } from '@agent-planner/test-support/values.ts';

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const fake = (name: string) => path.join(repoRoot, 'packages', 'test-support', name);
const tmp = realpathSync(mkdtempSync(path.join(tmpdir(), 'dashboard-delegate-')));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const MAIN = '22222222-aaaa-bbbb-cccc-000000000002';
const OTHER = '33333333-aaaa-bbbb-cccc-000000000003';
const HANDLE = 'term_00000000-0000-4000-8000-000000000002';
const IDLE = JSON.stringify(['─'.repeat(40), '❯ ', '─'.repeat(40), '  ? for shortcuts']);
const DIALOG = JSON.stringify([' Do you trust the files in this folder?', ' ❯ 1. Yes, proceed', '   2. No, exit']);

const git = (cwd: string, ...args: string[]) => {
	const run = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' });
	assert.equal(run.status, 0, run.stderr);
	return run.stdout.trim();
};

/** A project `apd` whose main session is MAIN, with tasks t1 (running by the main session) and t2, in a repo with one committed worktree. */
function setup(extraEnv: Record<string, string> = {}) {
	const root = mkdtempSync(path.join(tmp, 'case-'));
	const checkout = path.join(root, 'repo');
	mkdirSync(checkout);
	git(checkout, 'init', '-q', '-b', 'main');
	writeFileSync(path.join(checkout, '.gitignore'), '.agents/\n.temp/\n');
	git(checkout, 'add', '.gitignore');
	git(checkout, 'commit', '-q', '-m', 'init');
	const tree = path.join(root, 'tree one');
	git(checkout, 'worktree', 'add', '-q', '-b', 'half-done', tree);
	const base = path.join(checkout, '.agents', 'dashboard');
	mkdirSync(base, { recursive: true });
	createProject(base, { id: 'apd', title: 'Agent planner', session: 'sess-1', trace: 'tr_abcdefgh1' });
	writeFileSync(path.join(projectDir(base, 'apd'), 'plan.json'), JSON.stringify({ tasks: [{ id: 't1', title: 'first', phase: 'Phase 1', status: 'running', agent: 'main' }, { id: 't2', title: 'second', phase: 'Phase 1', status: 'pending' }] }));
	const hooks = path.join(base, '.runtime');
	const transcripts = path.join(root, 'transcripts', 'p1');
	mkdirSync(transcripts, { recursive: true });
	writeFileSync(path.join(transcripts, `${MAIN}.jsonl`), `${JSON.stringify({ type: 'permission-mode', permissionMode: 'auto' })}\n`);
	writeTestRegistry(hooks, { plans: {}, projects: { apd: { sessionId: MAIN, terminal: HANDLE, transcriptPath: path.join(transcripts, `${MAIN}.jsonl`) } }, workers: [] });
	const briefFile = path.join(root, 'brief.md');
	writeFileSync(briefFile, 'Said: finish the parser.\nDone when: bun test passes. $(touch pwned)\n');
	const claudeDir = path.join(root, 'claude');
	mkdirSync(path.join(claudeDir, 'sessions'), { recursive: true });
	writeFileSync(path.join(claudeDir, 'sessions', `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: MAIN, name: 'the main one' }));
	const log = path.join(root, 'terminals.log');
	const env: NodeJS.ProcessEnv = {
		...process.env,
		DASHBOARD_PLANS_BASE: base,
		DASHBOARD_HOOK_STATE_DIR: hooks,
		DASHBOARD_REPO_ROOT: checkout,
		CLAUDE_PROJECTS_DIR: path.dirname(transcripts),
		CLAUDE_CONFIG_DIR: claudeDir,
		CLAUDE_CODE_SESSION_ID: MAIN,
		DASHBOARD_ORCA_BIN: fake('fake-orca.ts'),
		DASHBOARD_TMUX_BIN: fake('fake-tmux.ts'),
		DASHBOARD_HERDR_BIN: fake('fake-herdr.ts'),
		DASHBOARD_CLAUDE_BIN: '/opt/fake claude',
		FAKE_LOG: log,
		FAKE_TMUX_DIR: root,
		FAKE_SCREEN: IDLE,
		DASHBOARD_DELEGATE_WAIT_MS: '200',
		TMUX: '',
		TMUX_PANE: '',
		HERDR_ENV: '',
		HERDR_PANE_ID: '',
		ORCA_TERMINAL_HANDLE: '',
		ORCA_AGENT_PANE: '',
		...extraEnv,
	};
	const peers = (args: string[], more: Record<string, string> = {}) => spawnSync(process.execPath, [path.join(repoRoot, 'apps/cli/peers.ts'), ...args], { encoding: 'utf8', env: { ...env, ...more } });
	const delegate = (more: Record<string, string> = {}, args: string[] = ['--project', 'apd', '--task', 't1', '--worktree', tree, '--brief-file', briefFile]) => peers(['delegate', ...args, '--trace', 'new'], more);
	const peerList = () => allPeers(readRegistry(hooks));
	const only = () => {
		assert.equal(peerList().length, 1);
		return defined(peerList()[0], 'the peer');
	};
	const calls = () => (existsSync(log) ? parseJsonLines<string[]>(readFileSync(log, 'utf8')) : []);
	const tasks = () => parseJson<{ tasks: { id: string; status: string; agent?: string; agent_kind?: string }[] }>(readFileSync(path.join(projectDir(base, 'apd'), 'plan.json'), 'utf8')).tasks;
	/** The environment of the delegated session: its own id, as Claude Code sets it, and the marker it was started with. */
	const delegated = () => ({ CLAUDE_CODE_SESSION_ID: defined(only().sessionIds[0], 'its session'), DASHBOARD_DELEGATED: only().key });
	return { root, checkout, tree, base, hooks, env, briefFile, peers, delegate, peerList, only, calls, tasks, delegated };
}

const TMUX = { TMUX: '/private/tmp/tmux-1/default,1,0', TMUX_PANE: '%7' };
const HERDR = { HERDR_ENV: '1', HERDR_PANE_ID: 'w7:p8' };
const ORCA = { ORCA_TERMINAL_HANDLE: HANDLE };

describe('delegate: where it starts and with what', () => {
	test('in tmux: a split beside the main pane, in the worktree, in the same permission mode, with a fixed first prompt', () => {
		const ctx = setup(TMUX);
		const run = ctx.delegate();
		assert.equal(run.status, 0, run.stderr);
		const peer = ctx.only();
		const split = defined(ctx.calls().find((call) => call.includes('split-window')), 'the split');
		assert.deepEqual(split.slice(1, 10), ['-S', '/private/tmp/tmux-1/default', 'split-window', '-d', '-h', '-t', '%7', '-c', ctx.tree]);
		const command = split.slice(split.indexOf('env'));
		assert.equal(command[command.indexOf('--permission-mode') + 1], 'auto');
		assert.equal(command[command.indexOf('--session-id') + 1], peer.sessionIds[0]);
		assert.ok(command.includes(`DASHBOARD_DATA_DIR=${ctx.base}`) && command.includes(`DASHBOARD_DELEGATED=${peer.key}`) && command.includes('/opt/fake claude'));
		const prompt = defined(command.at(-1), 'the prompt');
		const briefPath = path.join(ctx.base, '.runtime', 'delegates', peer.key, 'brief.md');
		assert.ok(prompt.startsWith(`[agent-planner peer ${peer.key}]`) && prompt.includes(briefPath));
		assert.ok(!JSON.stringify(ctx.calls()).includes('finish the parser'), "the brief's text is never on a command line");
		assert.match(readFileSync(briefPath, 'utf8'), /finish the parser/);
		assert.deepEqual([peer.state, peer.worktree, peer.delegate?.host, peer.delegate?.folder, peer.delegate?.branch], ['opened', 'current', 'tmux', ctx.tree, 'half-done']);
		assert.deepEqual([ctx.tasks()[0]?.status, ctx.tasks()[0]?.agent, ctx.tasks()[0]?.agent_kind], ['running', peer.sessionIds[0], 'peer']);
		assert.match(run.stdout, /not confirmed yet/);
	});

	test('with no pane to split: a detached tmux session, and the command to open it', () => {
		const ctx = setup();
		const run = ctx.delegate();
		assert.equal(run.status, 0, run.stderr);
		const session = defined(ctx.only().delegate?.tmuxSession, 'its tmux session');
		assert.match(session, /^apd-delegate-[0-9a-f]{8}$/);
		assert.ok(ctx.calls().some((call) => call.includes('new-session') && call.includes(session)));
		assert.ok(run.stdout.includes(`tmux attach -t ${session}`));
	});

	test('in herdr: a split, then the command as one quoted line', () => {
		const ctx = setup(HERDR);
		const run = ctx.delegate();
		assert.equal(run.status, 0, run.stderr);
		assert.deepEqual(defined(ctx.calls().find((call) => call[2] === 'split'), 'the split').slice(1), ['pane', 'split', 'w7:p8', '--direction', 'right', '--cwd', ctx.tree, '--no-focus']);
		const line = defined(ctx.calls().find((call) => call[2] === 'run'), 'the run')[4] ?? '';
		assert.ok(line.startsWith(`cd '${ctx.tree}' && 'env' `) && line.includes("'/opt/fake claude'"), line);
	});

	test('in Orca: a split beside this terminal, then worker-start on it from this terminal, kept open', () => {
		const ctx = setup(ORCA);
		const run = ctx.delegate();
		assert.equal(run.status, 0, run.stderr);
		const peer = ctx.only();
		const split = defined(ctx.calls().find((call) => call[1] === 'split'), 'the split');
		assert.deepEqual(split.slice(0, 6), ['terminal', 'split', '--terminal', HANDLE, '--direction', 'vertical']);
		const line = split[split.indexOf('--command') + 1] ?? '';
		assert.ok(line.includes("'/opt/fake claude'") && !line.includes('[agent-planner peer'), 'no first prompt: worker-start brings the brief');
		const start = defined(ctx.calls().find((call) => call[1] === 'worker-start'), 'the start');
		assert.equal(start[start.indexOf('--terminal') + 1], peer.terminal);
		assert.ok(start.includes('--keep-open') && !start.includes('--worktree') && !start.includes('--agent'));
		const dispatch = defined(readFakeOrcaState(fakeOrcaStatePath(ctx.env)).dispatches[0], 'the dispatch');
		assert.ok(dispatch.spec.startsWith(`[agent-planner peer ${peer.key}]`) && dispatch.spec.includes('worker_done'));
		assert.deepEqual([peer.state, peer.dispatchIds], ['opened', [dispatch.dispatchId]]);
	});

	test('in Orca with a dialog in the new pane: nothing is typed into it, and the same command goes on once it is answered', () => {
		const ctx = setup(ORCA);
		const stuck = ctx.delegate({ FAKE_SCREEN: DIALOG });
		assert.equal(stuck.status, 1);
		assert.match(stuck.stderr, /question or a permission prompt/);
		assert.equal(ctx.calls().filter((call) => call[1] === 'worker-start').length, 0);
		const again = ctx.delegate();
		assert.equal(again.status, 0, again.stderr);
		assert.deepEqual([ctx.calls().filter((call) => call[1] === 'split').length, ctx.calls().filter((call) => call[1] === 'worker-start').length, ctx.peerList().length], [1, 1, 1]);
	});
});

describe('delegate: what is refused', () => {
	test('not the main session, a dirty worktree, the main checkout, a folder git does not list, a higher permission mode', () => {
		const ctx = setup(TMUX);
		const withTree = (tree: string) => ['--project', 'apd', '--task', 't1', '--worktree', tree, '--brief-file', ctx.briefFile];
		const refused = (pattern: RegExp, more: Record<string, string> = {}, args?: string[]) => {
			const run = ctx.delegate(more, args);
			assert.equal(run.status, 1, run.stdout);
			assert.match(run.stderr, pattern);
		};
		refused(/main session/, { CLAUDE_CODE_SESSION_ID: OTHER });
		refused(/main checkout/, {}, withTree(ctx.checkout));
		refused(/not a worktree/, {}, withTree(ctx.root));
		writeFileSync(path.join(ctx.tree, 'half.txt'), 'x');
		refused(/commit/);
		rmSync(path.join(ctx.tree, 'half.txt'));
		refused(/permission mode/, {}, [...withTree(ctx.tree), '--mode', 'bypassPermissions']);
		assert.deepEqual([ctx.peerList().length, ctx.calls().filter((call) => call.includes('split-window')).length], [0, 0]);
	});

	test('a pane that cannot be made leaves no record, and a second delegate of the same worktree is refused', () => {
		const ctx = setup(TMUX);
		const failed = ctx.delegate({ FAKE_TMUX_MODE: 'fail' });
		assert.equal(failed.status, 1);
		assert.equal(ctx.peerList().length, 0);
		assert.equal(ctx.delegate().status, 0);
		const second = ctx.delegate({}, ['--project', 'apd', '--task', 't2', '--worktree', ctx.tree, '--brief-file', ctx.briefFile]);
		assert.equal(second.status, 1);
		assert.match(second.stderr, /already works in/);
	});
});

describe('confirm, report, status', () => {
	const ctx = setup(TMUX);
	const started = ctx.delegate();
	const key = () => ctx.only().key;

	test('only the delegated session confirms and reports', () => {
		assert.equal(started.status, 0, started.stderr);
		for (const command of ['confirm', 'report']) {
			const run = ctx.peers([command, key(), '--body-file', ctx.briefFile, '--trace', 'new']);
			assert.equal(run.status, 1, run.stdout);
			assert.match(run.stderr, /only the delegated session/);
		}
		assert.equal(ctx.only().delegate?.confirmedAt, undefined);
	});

	test('status shows a session that has not confirmed, and one stuck on a prompt', () => {
		const status = ctx.peers(['status', '--project', 'apd'], { FAKE_SCREEN: DIALOG });
		assert.equal(status.status, 0, status.stderr);
		assert.match(status.stdout, /not confirmed yet/);
		assert.match(status.stdout, /question or a permission prompt: answer it in that pane/);
		assert.match(status.stdout, /no report yet/);
	});

	test('confirm names the main session; report stores the text, files it as a doc and names whoever is main by then', () => {
		const confirmed = ctx.peers(['confirm', key(), '--trace', 'new'], ctx.delegated());
		assert.equal(confirmed.status, 0, confirmed.stderr);
		assert.match(confirmed.stdout, /SendMessage to "the main one"/);
		updateRegistry(ctx.hooks, (registry) => ({ ...registry, projects: { apd: { ...defined(registry.projects.apd, 'apd'), sessionId: OTHER } } }));
		const report = path.join(ctx.root, 'report.md');
		writeFileSync(report, 'Parser done: bun test 4 pass.\n');
		const filed = ctx.peers(['report', key(), '--body-file', report, '--trace', 'new'], ctx.delegated());
		assert.equal(filed.status, 0, filed.stderr);
		assert.match(filed.stdout, new RegExp(`No running process of the main session \\(session ${OTHER}\\)`));
		const docs = path.join(projectDir(ctx.base, 'apd'), 'docs');
		const doc = defined(readdirSync(docs).find((name) => name.startsWith('delegate-') && name.endsWith('.md')), 'the doc');
		assert.match(readFileSync(path.join(docs, doc), 'utf8'), /Parser done/);
		const status = ctx.peers(['status', '--project', 'apd'], { CLAUDE_CODE_SESSION_ID: OTHER });
		assert.match(status.stdout, /confirmed at /);
		assert.match(status.stdout, new RegExp(`report at .*delegates/${key()}/report.md`));
		assert.match(status.stdout, /peers\.ts" close/);
	});
});

describe('close', () => {
	const closeArgs = (key: string, extra: string[] = []) => ['close', key, ...extra, '--trace', 'new'];

	test('before the report it needs --stop; then it kills the pane it started and nothing else, and keeps the worktree', () => {
		const ctx = setup(TMUX);
		assert.equal(ctx.delegate().status, 0);
		const { key, delegate } = ctx.only();
		const early = ctx.peers(closeArgs(key));
		assert.equal(early.status, 1);
		assert.match(early.stderr, /has not reported/);
		const closed = ctx.peers(closeArgs(key, ['--stop']));
		assert.equal(closed.status, 0, closed.stderr);
		assert.deepEqual(ctx.calls().filter((call) => call.includes('kill-pane')).map((call) => call.at(-1)), [delegate?.pane]);
		assert.equal(ctx.peerList().length, 0);
		assert.ok(existsSync(path.join(ctx.tree, '.git')));
	});

	test('a tmux pane id that now names another process is left alone', () => {
		const ctx = setup(TMUX);
		assert.equal(ctx.delegate().status, 0);
		const { key } = ctx.only();
		updateRegistry(ctx.hooks, (registry) => {
			const entry = defined(registry.projects.apd, 'apd');
			const peer = defined(entry.peers?.[key], 'the peer');
			return { ...registry, projects: { apd: { ...entry, peers: { [key]: { ...peer, delegate: { ...defined(peer.delegate, 'delegate'), panePid: 1 } } } } } };
		});
		const closed = ctx.peers(closeArgs(key, ['--stop']));
		assert.equal(closed.status, 0, closed.stderr);
		assert.equal(ctx.calls().filter((call) => call.includes('kill-pane')).length, 0);
		assert.match(closed.stdout, /already gone/);
	});

	test('background: kills its own tmux session', () => {
		const ctx = setup();
		assert.equal(ctx.delegate().status, 0);
		const { key, delegate } = ctx.only();
		assert.equal(ctx.peers(closeArgs(key, ['--stop'])).status, 0);
		assert.ok(ctx.calls().some((call) => call.includes('kill-session') && call.at(-1) === `=${delegate?.tmuxSession}`));
	});

	test("herdr: closes the pane only when it shows the delegate's name, else keeps the record and says what to check", () => {
		const ctx = setup(HERDR);
		assert.equal(ctx.delegate().status, 0);
		const { key, delegate } = ctx.only();
		const kept = ctx.peers(closeArgs(key, ['--stop']));
		assert.equal(kept.status, 1, kept.stdout);
		assert.match(kept.stderr, /does not show the name.*by hand.*record is kept/s);
		assert.equal(ctx.calls().filter((call) => call[2] === 'close').length, 0);
		assert.equal(ctx.peerList().length, 1);
		spawnSync(process.execPath, [fake('fake-herdr.ts'), 'pane', 'close', delegate?.pane ?? ''], { env: ctx.env });
		const gone = ctx.peers(closeArgs(key, ['--stop']));
		assert.equal(gone.status, 0, gone.stderr);
		assert.match(gone.stdout, /already gone/);

		const named = setup(HERDR);
		assert.equal(named.delegate().status, 0);
		const peer = named.only();
		const screen = JSON.stringify([`${'─'.repeat(20)} ${peer.delegate?.name} ──`, '❯ ', '─'.repeat(40)]);
		assert.equal(named.peers(closeArgs(peer.key, ['--stop']), { FAKE_SCREEN: screen }).status, 0);
		assert.deepEqual(named.calls().filter((call) => call[2] === 'close').map((call) => call[3]), [peer.delegate?.pane]);
	});

	test('Orca: releases the worker and closes the terminal it split', () => {
		const ctx = setup(ORCA);
		assert.equal(ctx.delegate().status, 0);
		const peer = ctx.only();
		const closed = ctx.peers(closeArgs(peer.key, ['--stop']));
		assert.equal(closed.status, 0, closed.stderr);
		assert.ok(ctx.calls().some((call) => call[1] === 'worker-release'));
		assert.deepEqual(ctx.calls().filter((call) => call[0] === 'terminal' && call[1] === 'close').map((call) => call[3]), [peer.terminal]);
		assert.equal(ctx.peerList().length, 0);
	});

	test('status never drops a delegated session Orca released', () => {
		const ctx = setup(ORCA);
		assert.equal(ctx.delegate().status, 0);
		spawnSync(process.execPath, [fake('fake-orca.ts'), 'orchestration', 'worker-release', '--dispatch', ctx.only().dispatchIds[0] ?? '', '--json'], { env: ctx.env });
		assert.equal(ctx.peers(['status', '--project', 'apd']).status, 0);
		assert.equal(ctx.peerList().length, 1);
	});
});

describe('what a delegated session may not do', () => {
	const ctx = setup(TMUX);
	const started = ctx.delegate();
	const cli = (script: string, args: string[], more: Record<string, string>) => spawnSync(process.execPath, [path.join(repoRoot, 'apps/cli', script), ...args], { encoding: 'utf8', env: { ...ctx.env, ...more } });

	test('it never merges, and never orders what only the user may', () => {
		assert.equal(started.status, 0, started.stderr);
		const merge = cli('merge.ts', ['t1', '--project', 'apd', '--branch', 'half-done', '--eval', 'not needed', '--stop-kinds', 'none', '--beyond', 'none', '--trace', 'new'], ctx.delegated());
		assert.equal(merge.status, 1, merge.stderr);
		assert.match(merge.stderr, /a delegated session never/);
		const spoofed = cli('merge.ts', ['t1', '--project', 'apd', '--branch', 'half-done', '--eval', 'not needed', '--stop-kinds', 'none', '--beyond', 'none', '--trace', 'new', '--session', MAIN], ctx.delegated());
		assert.match(spoofed.stderr, /a delegated session never/);
		const switched = cli('addons.ts', ['off', 'math', '--user-msg', 'm_0123456789', '--trace', 'new'], ctx.delegated());
		assert.notEqual(switched.status, 0);
		assert.match(switched.stderr, /a delegated session never/);
	});

	test('its prompts get its own line', () => {
		const prompt = spawnSync(process.execPath, [path.join(repoRoot, 'apps/hooks/remind.ts')], { input: JSON.stringify({ session_id: ctx.delegated().CLAUDE_CODE_SESSION_ID, prompt: 'delete t1' }), encoding: 'utf8', env: { ...ctx.env, ...ctx.delegated(), CLAUDE_CODE_ENTRYPOINT: 'cli' } });
		assert.equal(prompt.status, 0, prompt.stderr);
		assert.match(prompt.stdout, /You are a delegated session/);
		assert.match(prompt.stdout, /peers\.ts" report [0-9a-f]{32}/);
	});

	test('the main session is told about it, so a compaction loses nothing', () => {
		const prompt = spawnSync(process.execPath, [path.join(repoRoot, 'apps/hooks/remind.ts')], { input: JSON.stringify({ session_id: MAIN, prompt: 'go on' }), encoding: 'utf8', env: ctx.env });
		assert.equal(prompt.status, 0, prompt.stderr);
		assert.match(prompt.stdout, /delegated session [0-9a-f]{8} .*t1.*not confirmed/);
		assert.match(prompt.stdout, /peers\.ts" status --project apd/);
	});

	test('a handoff leaves its running task to it and names it for the new session', () => {
		updateRegistry(ctx.hooks, (registry) => registry);
		const created = createHandoff({ base: ctx.base, stateDir: ctx.hooks, project: 'apd', kind: 'main', oldSession: MAIN }, { actor: 'user', session: MAIN });
		assert.ok(created.ok);
		assert.deepEqual(created.card.handoff.tasks, []);
		assert.deepEqual(handoffWorkers(ctx.base, ctx.hooks, 'apd'), [], 'the confirm dialog does not say it will stop');
		const other = cli('plan.ts', ['--project', 'apd', 'start', 't2', '--agent', 'a-worker', '--trace', 'new'], {});
		assert.equal(other.status, 0, other.stderr);
		assert.deepEqual(handoffWorkers(ctx.base, ctx.hooks, 'apd').map((worker) => worker.agent), ['a-worker'], 'any other worker is still listed');
		const facts = handoffFacts({ base: ctx.base, stateDir: ctx.hooks, project: 'apd', kind: 'main', cardId: created.card.id, tasks: created.card.handoff.tasks, now: new Date() });
		assert.match(facts, /### Delegated sessions \(leave them running\)\n- [0-9a-f]{8}: project apd's own tasks, task t1/);
	});
});

describe('a path or a mode that could be turned against the user', () => {
	test('a worktree path with characters a terminal program reads is refused before anything starts', () => {
		for (const [index, name] of ['tree #(touch pwned)', 'tree;'].entries()) {
			const ctx = setup(TMUX);
			const odd = path.join(ctx.root, name);
			git(ctx.checkout, 'worktree', 'add', '-q', '-b', `odd-${index}`, odd);
			const run = ctx.delegate({}, ['--project', 'apd', '--task', 't1', '--worktree', odd, '--brief-file', ctx.briefFile]);
			assert.equal(run.status, 1, run.stdout);
			assert.match(run.stderr, /character/);
			assert.deepEqual([ctx.peerList(), ctx.calls()], [[], []]);
		}
	});

	test("the mode comes from the registered main session's own transcript, never from a folder the caller's environment names", () => {
		const ctx = setup(TMUX);
		updateRegistry(ctx.hooks, (registry) => {
			delete defined(registry.projects.apd, 'apd').transcriptPath;
			return registry;
		});
		const refused = ctx.delegate();
		assert.equal(refused.status, 1, refused.stdout);
		assert.match(refused.stderr, /--mode manual/);
		assert.equal(ctx.delegate({}, ['--project', 'apd', '--task', 't1', '--worktree', ctx.tree, '--brief-file', ctx.briefFile, '--mode', 'auto']).status, 1);
		const run = ctx.delegate({}, ['--project', 'apd', '--task', 't1', '--worktree', ctx.tree, '--brief-file', ctx.briefFile, '--mode', 'manual']);
		assert.equal(run.status, 0, run.stderr);
		assert.equal(ctx.only().delegate?.permissionMode, 'manual');
	});

	test("the prompt hook records where the main session's transcript is", () => {
		const ctx = setup();
		const transcript = path.join(ctx.root, 'elsewhere', `${MAIN}.jsonl`);
		const prompt = spawnSync(process.execPath, [path.join(repoRoot, 'apps/hooks/remind.ts')], { input: JSON.stringify({ session_id: MAIN, prompt: 'go on', transcript_path: transcript }), encoding: 'utf8', env: ctx.env });
		assert.equal(prompt.status, 0, prompt.stderr);
		assert.equal(readRegistry(ctx.hooks).projects.apd?.transcriptPath, transcript);
	});
});

describe('the limits outlive the record', () => {
	const ctx = setup(TMUX);
	const started = ctx.delegate();
	const cli = (script: string, args: string[], env: Record<string, string>) => spawnSync(process.execPath, [path.join(repoRoot, 'apps/cli', script), ...args], { encoding: 'utf8', env: { ...ctx.env, ...env } });
	const prune = ['prune', '--project', 'apd', '--older-than', '3m', '--user-msg', 'm_0123456789', '--trace', 'new'];

	test('forget refuses a delegated session whose pane is still there, and points at close', () => {
		assert.equal(started.status, 0, started.stderr);
		const plan = path.join(projectDir(ctx.base, 'apd'), 'plan.json');
		writeFileSync(plan, readFileSync(plan, 'utf8').replace(/"status":\s*"running"/, '"status":"done"'));
		const run = ctx.peers(['forget', ctx.only().key, '--trace', 'new']);
		assert.equal(run.status, 1, run.stdout);
		assert.match(run.stderr, /close/);
		assert.equal(ctx.peerList().length, 1);
	});

	test('it prunes nothing, and it delegates nothing further', () => {
		for (const env of [ctx.delegated(), { CLAUDE_CODE_SESSION_ID: ctx.delegated().CLAUDE_CODE_SESSION_ID, DASHBOARD_DELEGATED: '' }]) {
			assert.match(cli('data.ts', prune, env).stderr, /a delegated session never/);
		}
		const again = ctx.delegate(ctx.delegated());
		assert.match(again.stderr, /a delegated session never/);
	});

	test('with its record gone, the marker it was started with still refuses it', () => {
		const env = ctx.delegated();
		updateRegistry(ctx.hooks, (registry) => {
			defined(registry.projects.apd, 'apd').peers = {};
			return registry;
		});
		assert.match(cli('data.ts', prune, env).stderr, /a delegated session never/);
		assert.match(cli('merge.ts', ['t1', '--project', 'apd', '--branch', 'half-done', '--eval', 'not needed', '--stop-kinds', 'none', '--beyond', 'none', '--trace', 'new'], env).stderr, /a delegated session never/);
	});
});

/** Turns the project's autopilot switch on as the user's click records it. */
function autopilotOn(base: string, hooks: string): void {
	const since = new Date().toISOString();
	const nonce = 'a'.repeat(32);
	mkdirSync(path.join(hooks, 'autopilot'), { recursive: true });
	writeFileSync(path.join(hooks, 'autopilot', 'apd.json'), JSON.stringify({ v: 1, on: true, since, nonce, plan: '', takes: [] }));
	appendFileSync(path.join(projectDir(base, 'apd'), 'trace.jsonl'), `${JSON.stringify({ at: since, trace: 'tr_abcdefgh1', plan: null, actor: 'user', session: null, action: 'autopilot.on', target: 'project:apd', detail: `nonce ${nonce}` })}\n`);
}

const QUESTION = '## Question\nWhich table shape for the parser?\n\n## Context\nThe parser needs one and two fit.\n\n## Options\n- **A table (recommended)**: a flat table, little code.\n- A list: a linked list, more code.\n\n## Recommendation\nA table, it is smaller.';

describe('a delegated session takes no approval', () => {
	const ctx = setup(TMUX);
	const started = ctx.delegate();
	const cli = (script: string, args: string[], env: Record<string, string>) => spawnSync(process.execPath, [path.join(repoRoot, 'apps/cli', script), ...args], { encoding: 'utf8', env: { ...ctx.env, ...env } });
	const ask = ['--project', 'apd', 'add', 'question', '--title', 'Parser shape', '--body', QUESTION, '--kind', 'design', '--task', 't1', '--trace', 'new'];

	test('autopilot takes nothing for it: its question waits for the user', () => {
		assert.equal(started.status, 0, started.stderr);
		autopilotOn(ctx.base, ctx.hooks);
		const run = cli('pending.ts', ask, ctx.delegated());
		assert.equal(run.status, 0, run.stderr);
		assert.doesNotMatch(run.stdout, /autopilot took/);
		assert.equal(readdirSync(path.join(projectDir(ctx.base, 'apd'), 'pending')).length, 1);
		assert.match(cli('pending.ts', ask.map((word) => (word === 'Parser shape' ? 'Table shape' : word)), {}).stdout, /autopilot took/, 'and takes it for the main session');
	});

	test('it approves no ticket and turns no ask into a task', () => {
		assert.match(cli('improve.ts', ['approve', 't1', '--project', 'apd', '--session', MAIN, '--trace', 'new'], ctx.delegated()).stderr, /a delegated session never/);
		assert.match(cli('ask.ts', ['--project', 'apd', 'transform', '20260101-ask-x', '--task', 'n1', '--phase', 'P', '--title', 'T'], ctx.delegated()).stderr, /a delegated session never/);
	});

	test('it starts and stops no main session, which would run without its limits', () => {
		for (const command of ['start', 'restart', 'stop']) assert.match(cli('session.ts', [command, '--project', 'apd', '--trace', 'new'], ctx.delegated()).stderr, /a delegated session never/, command);
		assert.match(cli('dashboards.ts', ['open', 'anything', '--run'], ctx.delegated()).stderr, /a delegated session never/);
	});

	test("it carries out no answer of the user's", () => {
		const env = ctx.delegated();
		const script = `import { answeredQuestion } from '${path.join(repoRoot, 'apps/cli/src/plan-cap-io.ts')}'; console.log(JSON.stringify(answeredQuestion('${projectDir(ctx.base, 'apd')}', '${path.join(projectDir(ctx.base, 'apd'), 'comments.jsonl')}', '20260101-question-x', 'gone')));`;
		const run = spawnSync(process.execPath, ['-e', script], { cwd: repoRoot, encoding: 'utf8', env: { ...ctx.env, ...env } });
		assert.match(run.stdout, /a delegated session never/, run.stderr);
	});
});

describe('a start cut off before its pane was recorded', () => {
	const HOUR_AGO = () => new Date(Date.now() - 3_600_000).toISOString();
	const cutOff = (ctx: ReturnType<typeof setup>, openedAt: string) => {
		const { key } = ctx.only();
		updateRegistry(ctx.hooks, (registry) => {
			const peer = defined(defined(registry.projects.apd, 'apd').peers?.[key], 'the peer');
			const { pane: _pane, panePid: _pid, socket: _socket, ...record } = defined(peer.delegate, 'delegate');
			delete peer.terminal;
			Object.assign(peer, { delegate: record, state: 'launching', dispatchIds: [], openedAt });
			return registry;
		});
		return key;
	};

	for (const [host, env] of [['tmux', TMUX], ['background', {}], ['orca', ORCA]] as const) {
		test(`${host}: close waits out the launch window, then drops the record and says what to look for`, () => {
			const ctx = setup(env);
			assert.equal(ctx.delegate().status, 0);
			const key = cutOff(ctx, new Date().toISOString());
			assert.match(ctx.peers(['close', key, '--trace', 'new']).stderr, /still being started/);
			assert.match(ctx.peers(['forget', key, '--trace', 'new']).stderr, /still being started/);
			cutOff(ctx, HOUR_AGO());
			const closed = ctx.peers(['close', key, '--trace', 'new']);
			assert.equal(closed.status, 0, closed.stderr);
			assert.ok(closed.stdout.includes(`delegate-${key.slice(0, 8)}`) && /by hand/.test(closed.stdout), closed.stdout);
			assert.equal(ctx.peerList().length, 0);
			if (host === 'background') assert.ok(ctx.calls().some((call) => call.includes('kill-session') && call.at(-1) === `=apd-delegate-${key.slice(0, 8)}`));
		});
	}

	test('a session known to be at work is not dropped by close without --stop, nor by forget', () => {
		const ctx = setup();
		assert.equal(ctx.delegate().status, 0);
		assert.equal(ctx.peers(['confirm', ctx.only().key, '--trace', 'new'], ctx.delegated()).status, 0);
		const key = cutOff(ctx, HOUR_AGO());
		for (const command of ['close', 'forget']) {
			assert.match(ctx.peers([command, key, '--trace', 'new']).stderr, /--stop/, command);
			assert.equal(ctx.peerList().length, 1, command);
		}
		assert.equal(ctx.tasks()[0]?.status, 'running');
		assert.equal(ctx.peers(['close', key, '--stop', '--trace', 'new']).status, 0);
		assert.equal(ctx.peerList().length, 0);
	});

	test('a session that runs but has not confirmed counts as at work, and a split is closed by hand before --stop drops its record', () => {
		for (const [env, closeFirst] of [[TMUX, true], [{}, false]] as const) {
			const ctx = setup(env);
			assert.equal(ctx.delegate().status, 0);
			const key = cutOff(ctx, HOUR_AGO());
			writeFileSync(path.join(defined(ctx.env.CLAUDE_CONFIG_DIR, 'the config folder'), 'sessions', `${process.ppid}.json`), JSON.stringify({ pid: process.ppid, sessionId: ctx.only().sessionIds[0] }));
			const refused = ctx.peers(['close', key, '--trace', 'new']);
			assert.match(refused.stderr, /may be at work.*--stop/s);
			assert.equal(/first close the terminal or pane/.test(refused.stderr), closeFirst, refused.stderr);
			assert.equal(ctx.peerList().length, 1);
		}
	});

	test('forget does the same', () => {
		const ctx = setup();
		assert.equal(ctx.delegate().status, 0);
		const key = cutOff(ctx, HOUR_AGO());
		const run = ctx.peers(['forget', key, '--trace', 'new']);
		assert.equal(run.status, 0, run.stderr);
		assert.match(run.stdout, /by hand/);
		assert.equal(ctx.peerList().length, 0);
	});

	test('forget by another session ends nothing', () => {
		const ctx = setup();
		assert.equal(ctx.delegate().status, 0);
		const key = cutOff(ctx, HOUR_AGO());
		const run = ctx.peers(['forget', key, '--trace', 'new'], { CLAUDE_CODE_SESSION_ID: OTHER });
		assert.match(run.stderr, /main session forgets its peers/);
		assert.ok(!ctx.calls().some((call) => call.includes('kill-session')), 'its tmux session is left running');
		assert.equal(ctx.peerList().length, 1);
	});
});

describe('what a failed or ended delegation leaves behind', () => {
	test('closed after its report, its task is still running: close says what to do with it', () => {
		const ctx = setup(TMUX);
		assert.equal(ctx.delegate().status, 0);
		const { key } = ctx.only();
		assert.equal(ctx.peers(['report', key, '--body-file', ctx.briefFile, '--trace', 'new'], ctx.delegated()).status, 0);
		const run = ctx.peers(['close', key, '--trace', 'new']);
		assert.equal(run.status, 0, run.stderr);
		assert.match(run.stdout, /t1 still shows running.*plan\.ts" --project apd finish t1 .*plan\.ts" --project apd start t1 --main --trace new/s);
	});

	test('forget of one whose pane is gone points at close, not at Orca', () => {
		const ctx = setup(TMUX);
		assert.equal(ctx.delegate().status, 0);
		const { key } = ctx.only();
		rmSync(path.join(ctx.root, 'sessions.json'));
		const run = ctx.peers(['forget', key, '--trace', 'new']);
		assert.match(run.stderr, /peers\.ts" close/);
		assert.doesNotMatch(run.stderr, /orca orchestration/);
	});

	test('Orca reissued the handle: the same pane is still the delegate', () => {
		const ctx = setup(ORCA);
		assert.equal(ctx.delegate().status, 0);
		const peer = ctx.only();
		const fresh = 'term_11111111-0000-4000-8000-000000000009';
		const more = { FAKE_TERMINALS: JSON.stringify([{ handle: HANDLE }, { handle: fresh, tabId: 'split-tab', leafId: peer.terminal?.slice('term_'.length) }]) };
		assert.match(ctx.peers(['close', peer.key, '--trace', 'new'], more).stderr, /has not reported/);
		ctx.peers(['close', peer.key, '--stop', '--trace', 'new'], more);
		assert.ok(ctx.calls().some((call) => call[0] === 'terminal' && call[1] === 'close' && call[3] === fresh));
	});

	test('Orca makes no Run: the message says what is true and what to run', () => {
		const ctx = setup(ORCA);
		const run = ctx.delegate({ FAKE_RUN_CREATE: 'fail' });
		assert.equal(run.status, 1);
		assert.doesNotMatch(run.stderr, /reservation is released/);
		assert.match(run.stderr, /record is kept.*same delegate command again.*close [0-9a-f]{32} --stop/s);
		assert.equal(ctx.peerList().length, 1);
	});

	test('claude ends at once: nothing is marked running, and nothing is left', () => {
		const ctx = setup(TMUX);
		const run = ctx.delegate({ FAKE_TMUX_DIES: '1' });
		assert.equal(run.status, 1, run.stdout);
		assert.match(run.stderr, /ended as soon as it started/);
		assert.deepEqual([ctx.tasks()[0]?.agent, ctx.peerList()], ['main', []]);
	});

	test('the record is gone once the pane is up: the pane is ended', () => {
		const ctx = setup(TMUX);
		const run = ctx.delegate({ FAKE_TMUX_DROPS_RECORDS: path.join(ctx.hooks, 'sessions.json') });
		assert.equal(run.status, 1, run.stdout);
		assert.ok(ctx.calls().some((call) => call.includes('kill-pane')), run.stderr);
	});

	test('close --stop gives the task back as pending with the branch named; after a report it is left alone', () => {
		const ctx = setup(TMUX);
		assert.equal(ctx.delegate().status, 0);
		assert.equal(ctx.peers(['close', ctx.only().key, '--stop', '--trace', 'new']).status, 0);
		const [task] = ctx.tasks() as { status: string; agent?: string; note?: string }[];
		assert.deepEqual([task?.status, task?.agent ?? ''], ['pending', '']);
		assert.match(JSON.stringify(task), /half-done/);

		const reported = setup(TMUX);
		assert.equal(reported.delegate().status, 0);
		const { key } = reported.only();
		const report = path.join(reported.root, 'report.md');
		writeFileSync(report, 'done');
		assert.equal(reported.peers(['report', key, '--body-file', report, '--trace', 'new'], reported.delegated()).status, 0);
		assert.equal(reported.peers(['close', key, '--trace', 'new']).status, 0);
		assert.equal(reported.tasks()[0]?.status, 'running');
	});

	test("herdr: a pane that only quotes the delegate's name is not closed", () => {
		const ctx = setup(HERDR);
		assert.equal(ctx.delegate().status, 0);
		const peer = ctx.only();
		const screen = JSON.stringify([`  the session ${peer.delegate?.name} ──`, `${'─'.repeat(10)} ${peer.delegate?.name} ─`, '❯ quoted', '─'.repeat(40), '❯ ', '─'.repeat(40)]);
		assert.equal(ctx.peers(['close', peer.key, '--stop', '--trace', 'new'], { FAKE_SCREEN: screen }).status, 1);
		assert.equal(ctx.calls().filter((call) => call[2] === 'close').length, 0);
	});

	test('the hints say --stop before a report, and an Orca re-run says it reads no new brief or mode', () => {
		const ctx = setup(ORCA);
		const stuck = ctx.delegate({ FAKE_SCREEN: DIALOG });
		assert.equal(stuck.status, 1);
		const again = ctx.delegate();
		assert.equal(again.status, 0, again.stderr);
		assert.match(again.stdout, /brief and mode of the first run/);
		assert.match(ctx.delegate().stderr, /close [0-9a-f]{32} --stop/);
	});

	test('--register-main --force never drops a delegated session, whatever its tasks say', () => {
		const ctx = setup(TMUX);
		assert.equal(ctx.delegate().status, 0);
		const plan = path.join(projectDir(ctx.base, 'apd'), 'plan.json');
		writeFileSync(plan, readFileSync(plan, 'utf8').replace(/"status":\s*"running"/, '"status":"done"'));
		mkdirSync(path.join(ctx.base, 'plans', 'alpha'), { recursive: true });
		writeFileSync(path.join(ctx.base, 'plans', 'alpha', 'plan-meta.json'), '{"title":"Alpha","status":"active"}');
		const run = spawnSync(process.execPath, [path.join(repoRoot, 'apps/hooks/remind.ts'), '--register-main', '--plan', 'alpha', '--force', MAIN], { encoding: 'utf8', env: ctx.env });
		assert.notEqual(run.status, 0, run.stdout);
		assert.equal(ctx.peerList().length, 1);
	});

	test('status and delegate say how to message a delegated session outside Orca', () => {
		const ctx = setup(TMUX);
		const run = ctx.delegate();
		const line = `SendMessage to "delegate-${ctx.only().key.slice(0, 8)}"`;
		assert.ok(run.stdout.includes(line), run.stdout);
		assert.ok(ctx.peers(['status', '--project', 'apd']).stdout.includes(line));
		const orca = setup(ORCA);
		assert.doesNotMatch(orca.delegate().stdout, /SendMessage/);
	});
});

test('the dashboard server, and so every session it starts, drops the identity of the delegate it was started from', () => {
	const ctx = setup();
	const seen = path.join(ctx.root, 'seen');
	const preload = path.join(ctx.root, 'preload.ts');
	writeFileSync(preload, `import { writeFileSync } from 'node:fs';\nsetTimeout(() => { writeFileSync(${JSON.stringify(seen)}, JSON.stringify([process.env.DASHBOARD_DELEGATED, process.env.DASHBOARD_AGENT_DRIVEN, process.env.CLAUDE_CODE_SESSION_ID])); process.exit(0); }, 500);\n`);
	spawnSync(process.execPath, ['--preload', preload, path.join(repoRoot, 'apps/server/server.ts')], { encoding: 'utf8', timeout: 20000, env: { ...ctx.env, DASHBOARD_DELEGATED: 'key', DASHBOARD_AGENT_DRIVEN: '1', DASHBOARD_PORT: '0' } });
	assert.equal(readFileSync(seen, 'utf8'), '[null,null,null]');
});
