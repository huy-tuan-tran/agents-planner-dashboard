// The library worker and verifier end to end, through context.ts with the fake `claude -p` (DASHBOARD_CLAUDE_BIN, scripted through the
// CLAUDE_CONFIG_DIR folder the allowlist keeps): process turns pending items ready with the exact argv, the prompt on stdin, cwd the
// library folder and only the allowlisted environment; bad output fails with the default contexts kept; the worker off spawns nothing;
// note/link/add start a run in the background; link --fetch; search --verify, its cache, its feedback, auto mode only
// after the eval's thresholds, and the unverified list on bad output. Every spawn gets a throwaway HOME, and no test runs a real claude.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { afterAll, describe, test } from 'bun:test';
import { readTraceEvents } from '@agent-planner/core/domain/trace.ts';
import { processAlive } from '@agent-planner/core/integrations/daemon.ts';
import { embedderPaths, lockHolder, stopEmbedder } from '@agent-planner/core/integrations/embedder.ts';
import type { LibrarySearchResult } from '@agent-planner/core/integrations/library-search-run.ts';
import { contextsFileOf, libraryPaths, readFeedback, readLibraryItem } from '@agent-planner/core/storage/library.ts';
import { waitFor } from '@agent-planner/test-support/eventually.ts';
import { FAKE_CLAUDE_LOG, FAKE_CLAUDE_SCRIPT } from '@agent-planner/test-support/fake-claude-print.ts';
import type { FakeClaudeCall, FakeClaudeScript } from '@agent-planner/test-support/fake-claude-print.ts';
import { FAKE_EMBEDDER_OWNER_ENV } from '@agent-planner/test-support/fake-embedder.ts';
import { parseJson, parseJsonLines } from '@agent-planner/test-support/json.ts';
import { captured, defined } from '@agent-planner/test-support/values.ts';
import { CONTEXTS_SYSTEM_PROMPT, FETCH_SYSTEM_PROMPT, VERIFY_SYSTEM_PROMPT } from '../../apps/cli/src/addons/library/library-worker.ts';

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const contextCli = path.join(repoRoot, 'apps', 'cli', 'context.ts');
const fakeClaude = path.join(repoRoot, 'packages', 'test-support', 'fake-claude-print.ts');
const scratch = mkdtempSync(path.join(tmpdir(), 'library-worker-e2e-'));
const runtimes: string[] = [];
afterAll(async () => {
	for (const runtime of runtimes) {
		const { lock, fallbackDir } = embedderPaths(runtime);
		const pid = lockHolder(lock);
		await stopEmbedder({ runtime });
		if (pid) {
			if (lockHolder(lock) === pid) process.kill(pid, 'SIGKILL');
			await waitFor(() => !processAlive(pid), 'the embedder exiting');
		}
		if (fallbackDir) rmSync(fallbackDir, { recursive: true, force: true });
	}
	rmSync(scratch, { recursive: true, force: true });
});
const SESSION = 'worker-session';
let folders = 0;

const paragraph = (topic: string, n: number) => `${topic} paragraph ${n}: ${'the retry queue drains jobs in order and backs off between attempts '.repeat(5)}`;
/** Three sections of about 450 tokens: over the 1000 tokens that get Claude's contexts, three body chunks. */
const LONG_BODY = ['Setup', 'Operation', 'Recovery'].map((heading) => `# ${heading}\n\n${[1, 2, 3, 4].map((n) => paragraph(heading, n)).join('\n\n')}`).join('\n\n');

interface SearchJson {
	search: string;
	semantic: { on: boolean };
	verification?: { trigger: string; verified: boolean; cached?: boolean; candidates?: number; reason?: string };
	results: (LibrarySearchResult & { verdict?: string; reason?: string })[];
}

/**
 * A fresh data folder and context.ts bound to it, with the worker off (each case turns it on where it means to), the fake claude, and
 * variables planted that the allowlist must drop before claude starts.
 */
function freshLibrary(script: FakeClaudeScript = {}, env: NodeJS.ProcessEnv = {}) {
	const n = (folders += 1);
	const base = path.join(scratch, `data-${n}`);
	const home = path.join(scratch, `home-${n}`);
	const claudeConfig = path.join(scratch, `claude-${n}`);
	for (const dir of [base, home, claudeConfig]) mkdirSync(dir, { recursive: true });
	runtimes.push(path.join(base, '.runtime'));
	const setScript = (next: FakeClaudeScript) => writeFileSync(path.join(claudeConfig, FAKE_CLAUDE_SCRIPT), JSON.stringify(next));
	setScript(script);
	const fullEnv: NodeJS.ProcessEnv = {
		...process.env,
		AGENT_PLANNER_DATA: base,
		DASHBOARD_PLANS_BASE: base,
		CLAUDE_CODE_SESSION_ID: SESSION,
		HOME: home,
		CLAUDE_CONFIG_DIR: claudeConfig,
		DASHBOARD_CLAUDE_BIN: fakeClaude,
		DASHBOARD_EMBEDDER: 'off',
		DASHBOARD_LIBRARY_WORKER: 'off',
		DASHBOARD_LIBRARY_MODEL: '',
		[FAKE_EMBEDDER_OWNER_ENV]: String(process.pid),
		ORCA_TERMINAL_HANDLE: 'term_planted',
		CLAUDE_CODE_PLUGIN_DIRS: '/planted/orca-plugin',
		CLAUDECODE: '1',
		...env,
	};
	const bind = (boundEnv: NodeJS.ProcessEnv) => {
		const run = (...args: string[]) => spawnSync(process.execPath, [contextCli, ...args], { encoding: 'utf8', env: boundEnv });
		const ok = (...args: string[]) => {
			const result = run(...args);
			assert.equal(result.status, 0, `${args.join(' ')}\n${result.stderr}`);
			return result.stdout;
		};
		const search = (...args: string[]) => parseJson<SearchJson>(ok('search', ...args, '--json'));
		return { run, ok, search };
	};
	const off = bind(fullEnv);
	/** The same CLI with the worker on, plus any other switch. */
	const on = (extra: NodeJS.ProcessEnv = {}) => bind({ ...fullEnv, DASHBOARD_LIBRARY_WORKER: '', ...extra });
	const paths = libraryPaths(base);
	const savedId = (stdout: string) => captured(/^(?:saved|updated|edited) (\S+)/m, stdout);
	const addDoc = (title: string, extra: string[] = []) => {
		const file = path.join(base, `${title.replaceAll(' ', '-')}.md`);
		writeFileSync(file, `${LONG_BODY}\n\n${title} ends here.`);
		return savedId(off.ok('add', file, '--title', title, ...extra, '--trace', 'new'));
	};
	const calls = () => {
		const log = path.join(claudeConfig, FAKE_CLAUDE_LOG);
		return existsSync(log) ? parseJsonLines<FakeClaudeCall>(readFileSync(log, 'utf8')) : [];
	};
	const listed = (id: string) => off.ok('list').split('\n').find((line) => line.startsWith(`${id}  `)) ?? '';
	const processLog = path.join(paths.root, '.process.log');
	/** Waits until a run started in the background has finished: it prints its summary last, after letting go of the lock. */
	const backgroundDone = () => waitFor(() => existsSync(processLog) && /processed \d+ items/.test(readFileSync(processLog, 'utf8')) && !existsSync(path.join(paths.root, '.process.lock')), 'the background run finishing', { attempts: 150 });
	return { base, paths, ...off, on, setScript, addDoc, calls, listed, savedId, backgroundDone, processLog, claudeConfig };
}

const schemaOf = (call: FakeClaudeCall | undefined) => parseJson<{ properties: Record<string, { required?: string[] }>; required: string[] }>(defined(call?.argv[4], 'the schema'));
const fixedTail = (tools: string[], systemPrompt: string, model = 'sonnet') => ['--no-session-persistence', '--safe-mode', '--setting-sources', '', '--strict-mcp-config', '--disable-slash-commands', ...tools, '--permission-mode', 'dontAsk', '--system-prompt', systemPrompt, '--model', model];

describe('context.ts process', () => {
	test('a pending doc becomes ready: the exact argv, the prompt on stdin, cwd the library folder, only the allowlisted environment, the cost traced', () => {
		const lib = freshLibrary({ costUsd: 0.02 });
		const id = lib.addDoc('Queue handbook');
		assert.match(lib.listed(id), /  pending  /);
		const out = lib.on().ok('process');
		assert.match(out, new RegExp(`^${id}  ready: 3 contexts, summary, tags  \\(\\$0\\.0200\\)$`, 'm'));
		assert.match(out, /processed 1 items with sonnet, \$0\.0200 estimated; 0 still pending/);

		const [call] = lib.calls();
		const argv = defined(call, 'the call').argv;
		assert.deepEqual(argv.slice(0, 4), ['-p', '--output-format', 'json', '--json-schema']);
		assert.deepEqual(argv.slice(5), fixedTail(['--tools', ''], CONTEXTS_SYSTEM_PROMPT));
		assert.deepEqual([schemaOf(call).properties.contexts?.required, schemaOf(call).required], [['1', '2', '3'], ['contexts', 'summary', 'tags']]);
		assert.equal(realpathSync(call?.cwd ?? ''), realpathSync(lib.paths.root));
		assert.match(call?.stdin ?? '', /<title-[0-9a-f]{12}>\nQueue handbook\n<\/title-[0-9a-f]{12}>/);
		const names = call?.env ?? [];
		for (const kept of ['PATH', 'HOME', 'CLAUDE_CONFIG_DIR']) assert.ok(names.includes(kept), kept);
		for (const dropped of ['ORCA_TERMINAL_HANDLE', 'CLAUDE_CODE_PLUGIN_DIRS', 'CLAUDECODE', 'CLAUDE_CODE_SESSION_ID', 'AGENT_PLANNER_DATA', 'DASHBOARD_CLAUDE_BIN', 'DASHBOARD_LIBRARY_WORKER']) assert.ok(!names.includes(dropped), dropped);

		const item = defined(readLibraryItem(lib.paths, id), 'the item');
		assert.deepEqual([item.summary, item.tags], ['A fake summary of the whole document.', ['fake-tag']]);
		assert.match(lib.ok('show', id, '--chunk', '2'), /context: Fake context for chunk 2\./);
		assert.match(lib.listed(id), /  ready  |  pending  /, 'ready, or pending only until a search embeds it');
		const [event] = readTraceEvents(path.join(lib.base, 'global')).filter((entry) => entry.action === 'library.process');
		assert.deepEqual([event?.session, event?.trace, event?.target], [SESSION, item.trace, `library:${id}`]);
		assert.match(event?.detail ?? '', /\$0\.0200 \(1 call, sonnet\)/);

		const second = lib.addDoc('Second handbook', ['--summary', 'Given by the agent']);
		lib.on({ DASHBOARD_LIBRARY_MODEL: 'opus' }).ok('process');
		const last = lib.calls().at(-1);
		assert.deepEqual(last?.argv.slice(-2), ['--model', 'opus']);
		assert.deepEqual(schemaOf(last).required, ['contexts'], `${second} keeps the summary the agent gave`);
		assert.equal(lib.on({ DASHBOARD_LIBRARY_MODEL: '--evil' }).run('process').status, 2);
	});

	test('bad output: failed with the reason and the default contexts kept; process <id> retries it', () => {
		const lib = freshLibrary({ mode: 'missing-ids' });
		const id = lib.addDoc('Flaky answer', ['--summary', 'A summary']);
		assert.match(lib.on().ok('process'), new RegExp(`${id}  failed: the answer has no context for chunk 1`));
		assert.match(lib.listed(id), /failed: the answer has no context for chunk 1/);
		assert.ok(!existsSync(contextsFileOf(lib.paths.items, id)));
		assert.match(lib.ok('show', id, '--chunk', '1'), /context: Flaky answer › Setup\. A summary/);
		assert.match(lib.on().ok('process'), /nothing to process/, 'a failed item is not retried by itself');
		lib.setScript({});
		assert.match(lib.on().ok('process', id), new RegExp(`${id}  ready: 3 contexts`));
	});

	test('with the worker off nothing is spawned: note starts no run and process refuses', () => {
		const lib = freshLibrary();
		lib.ok('note', 'No summary here, so the worker would write one.', '--title', 'Offline note', '--trace', 'new');
		const refused = lib.run('process');
		assert.equal(refused.status, 1);
		assert.match(refused.stderr, /the library worker is off \(DASHBOARD_LIBRARY_WORKER=off\)/);
		assert.deepEqual([lib.calls().length, existsSync(lib.processLog)], [0, false]);
	});

	test('note, link and add start a run in the background, so the item gets its summary without the agent waiting', async () => {
		const lib = freshLibrary();
		const id = lib.savedId(lib.on().ok('note', 'Jobs retry three times, then go to the dead letter queue.', '--title', 'Retry limit', '--trace', 'new'));
		await lib.backgroundDone();
		assert.equal(readLibraryItem(lib.paths, id)?.summary, 'A fake summary of the whole document.');
		assert.match(readFileSync(lib.processLog, 'utf8'), new RegExp(`${id}  ready: summary, tags`));
		assert.equal(lib.calls().length, 1);
	});
});

describe('link --fetch', () => {
	test('the worker reads the page with WebFetch for that one domain; the description replaces the URL, marked source: web', async () => {
		const lib = freshLibrary({ description: 'How the vendor queue retries, with the limits per plan.' });
		const id = lib.savedId(lib.on().ok('link', 'https://Docs.Example.com/queues#retries', '--title', 'Vendor queue docs', '--fetch', '--trace', 'new'));
		await lib.backgroundDone();
		const item = defined(readLibraryItem(lib.paths, id), 'the link');
		assert.deepEqual([item.source, item.summary, item.body, item.tags], ['web', 'How the vendor queue retries, with the limits per plan.', 'How the vendor queue retries, with the limits per plan.', ['fake-tag']]);
		const [call] = lib.calls();
		assert.deepEqual(call?.argv.slice(5), fixedTail(['--tools', 'WebFetch', '--allowedTools', 'WebFetch(domain:docs.example.com)'], FETCH_SYSTEM_PROMPT));
		assert.match(call?.stdin ?? '', /<url-[0-9a-f]{12}>\nhttps:\/\/Docs\.Example\.com\/queues#retries\n/);
	});

	test('refused: a local address, --description with --fetch, and a page whose text holds a secret', async () => {
		const lib = freshLibrary({ description: 'export API_TOKEN=abcdefghijklmnopqrstuvwxyz123456 is the first setup step' });
		for (const url of ['http://127.0.0.1:4173/api/state', 'http://localhost/', 'https://printer.local/']) {
			const local = lib.on().run('link', url, '--title', 'Local', '--fetch', '--trace', 'new');
			assert.equal(local.status, 2, url);
			assert.match(local.stderr, /public web pages only/);
		}
		const both = lib.on().run('link', 'https://example.com', '--title', 'Both', '--fetch', '--description', 'd', '--trace', 'new');
		assert.equal(both.status, 2);
		const id = lib.savedId(lib.on().ok('link', 'https://example.com/setup', '--title', 'Setup page', '--fetch', '--trace', 'new'));
		await lib.backgroundDone();
		assert.match(lib.listed(id), /failed: the answer holds a secret in a KEY=value line/);
		assert.deepEqual([readLibraryItem(lib.paths, id)?.body, readLibraryItem(lib.paths, id)?.source], ['https://example.com/setup', 'fetch']);
	});
});

describe('search --verify', () => {
	function verifyLibrary(script: FakeClaudeScript, env: NodeJS.ProcessEnv = {}) {
		const lib = freshLibrary(script, env);
		// "retry" is only in the bodies (the title and summary go into every chunk's keyword row), so each note gives one candidate.
		const notes = [
			['Job policy', 'How failed jobs behave', 'Jobs retry three times with backoff.'],
			['Queue budget', 'Limits per queue', 'Each queue may retry up to ten jobs a minute.'],
			['Lunch menu', 'Food at the office', 'The pasta of the day is called retry pasta.'],
		];
		for (const [title = '', summary = '', body = ''] of notes) lib.ok('note', body, '--title', title, '--summary', summary, '--trace', 'new');
		return lib;
	}

	test('Claude judges the candidates: at most 5 relevant or partly items, labelled, recorded as feedback and traced; the same search again is cached', () => {
		const lib = verifyLibrary({ verdicts: ['relevant', 'no', 'partly'], costUsd: 0.03 });
		const first = lib.on().search('retry', '--verify', '--context', 'fixing the job runner');
		assert.deepEqual(first.verification, { trigger: '--verify', verified: true, cached: false, candidates: 3 });
		assert.deepEqual(first.results.map((result) => [result.rank, result.verdict]), [[1, 'relevant'], [2, 'partly']]);
		const [call] = lib.calls();
		assert.deepEqual(call?.argv.slice(5), fixedTail(['--tools', ''], VERIFY_SYSTEM_PROMPT));
		assert.equal(schemaOf(call).properties.verdicts?.required?.join(), 'c1,c2,c3');
		assert.match(call?.stdin ?? '', /<working-on-[0-9a-f]{12}>\nfixing the job runner/);
		const feedback = readFeedback(lib.paths);
		assert.deepEqual(feedback.map((row) => [row.search, row.by, row.verdict]).sort(), [[first.search, 'verifier', 'no'], [first.search, 'verifier', 'partly'], [first.search, 'verifier', 'relevant']]);
		const [event] = readTraceEvents(path.join(lib.base, 'global')).filter((entry) => entry.action === 'library.verify');
		assert.deepEqual([event?.session, event?.target], [SESSION, `library:search:${first.search}`]);
		assert.match(event?.detail ?? '', /^--verify; 2 items relevant or partly of 3 candidates; \$0\.0300$/);

		const again = lib.on().search('retry', '--verify', '--context', 'fixing the job runner');
		assert.deepEqual([again.verification?.cached, lib.calls().length, readFeedback(lib.paths).length], [true, 1, 3]);
		const text = lib.on().ok('search', 'retry', '--verify', '--context', 'fixing the job runner');
		assert.match(text, /verified by Claude \(--verify, cached\): 2 relevant or partly of 3 candidates/);
		assert.match(text, /verified: relevant: fake reason for c1/);
	});

	test('nothing relevant says so; bad output and the worker off give the unverified list with the reason', () => {
		const lib = verifyLibrary({ verdicts: ['no', 'no', 'no'] });
		const none = lib.on().search('retry', '--verify');
		assert.deepEqual([none.verification?.verified, none.results.length], [true, 0]);
		assert.match(lib.on().ok('search', 'retry', '--verify'), /verified by Claude \(--verify, cached\): nothing relevant among 3 candidates/);
		lib.setScript({ mode: 'invalid-json' });
		// Another --context is another cache key, so Claude is asked again.
		const bad = lib.on().search('retry', '--verify', '--context', 'a second look');
		assert.deepEqual([bad.verification?.verified, bad.results.length], [false, 3]);
		assert.match(bad.verification?.reason ?? '', /without a JSON answer/);
		assert.match(lib.on().ok('search', 'retry', '--verify', '--context', 'a third look'), /not verified \(--verify\): claude exited .* the results below are unverified/);
		const callsBefore = lib.calls().length;
		const off = lib.search('retry', '--verify');
		assert.deepEqual([off.verification?.reason, lib.calls().length], ['DASHBOARD_LIBRARY_WORKER is off', callsBefore]);
	});

	test('before the eval saved thresholds and autoVerify nothing verifies by itself; after, an unsure hybrid search does, unless --no-verify; keyword-only never', () => {
		const lib = verifyLibrary({ verdicts: ['relevant'] }, { DASHBOARD_EMBEDDER: 'fake' });
		const settings = path.join(lib.paths.root, 'settings.json');
		writeFileSync(settings, JSON.stringify({ semantic: true, thresholds: null }));
		assert.equal(lib.on().search('retry').verification, undefined);
		// The fake embedder's cosines sit far under 0.99, so the best one is always "weak": the search is unsure.
		const unsureThresholds = { floor: 0, confident: 0.99, gap: 0 };
		// Thresholds alone are not enough: the eval found the verifier lowered recall@5 or MRR.
		writeFileSync(settings, JSON.stringify({ semantic: true, thresholds: unsureThresholds, autoVerify: false }));
		assert.equal(lib.on().search('retry').verification, undefined);
		assert.equal(lib.calls().length, 0);
		writeFileSync(settings, JSON.stringify({ semantic: true, thresholds: unsureThresholds, autoVerify: true }));
		const auto = lib.on().search('retry');
		assert.match(auto.verification?.trigger ?? '', /^auto, unsure: weak-best/);
		assert.equal(lib.calls().length, 1);
		assert.equal(lib.on().search('retry jobs', '--no-verify').verification, undefined);
		assert.equal(lib.on({ DASHBOARD_EMBEDDER: 'off' }).search('retry queue').verification, undefined, 'keyword only');
		assert.equal(lib.calls().length, 1);
		assert.equal(lib.on().run('search', 'retry', '--verify', '--no-verify').status, 2);
	});
});
