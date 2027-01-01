// context.ts eval end to end, with the fake embedder (DASHBOARD_EMBEDDER=fake) and the fake `claude -p` (DASHBOARD_CLAUDE_BIN): it needs
// the embedder and a question and otherwise writes nothing; it scores every mode and writes the thresholds and {semantic} to
// library/settings.json, true only when hybrid finds what keyword search misses; it records no search, no feedback and no query vector;
// feedback on a query as close as an eval question does not count, and the report says whether feedback held recall@5 and MRR without
// writing the switch; autoVerify is written true only when the verifier mode held them; --generate writes one English and one Vietnamese
// question per item not yet covered or asked, with the worker's argv, and --retry asks again; the verifier mode runs
// on the unsure questions. Every spawn gets a throwaway HOME, and no test runs a real claude or the real model.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Database } from 'bun:sqlite';
import { afterAll, describe, test } from 'bun:test';
import { readTraceEvents } from '@agent-planner/core/domain/trace.ts';
import { processAlive } from '@agent-planner/core/integrations/daemon.ts';
import { embedderPaths, lockHolder, stopEmbedder } from '@agent-planner/core/integrations/embedder.ts';
import type { LibrarySettings } from '@agent-planner/core/integrations/library-search-run.ts';
import { appendFeedback, itemVersion, libraryPaths, readLibraryItem, writeNewLibraryItem } from '@agent-planner/core/storage/library.ts';
import { waitFor } from '@agent-planner/test-support/eventually.ts';
import { FAKE_CLAUDE_LOG, FAKE_CLAUDE_SCRIPT } from '@agent-planner/test-support/fake-claude-print.ts';
import type { FakeClaudeCall, FakeClaudeScript } from '@agent-planner/test-support/fake-claude-print.ts';
import { FAKE_EMBEDDER_MODEL, FAKE_EMBEDDER_OWNER_ENV, fakeVector } from '@agent-planner/test-support/fake-embedder.ts';
import { parseJson, parseJsonLines } from '@agent-planner/test-support/json.ts';
import { captured, defined } from '@agent-planner/test-support/values.ts';
import type { EvalQuestion, EvalReport } from '../../apps/cli/src/addons/library/library-eval.ts';
import { EVAL_QUESTIONS_SYSTEM_PROMPT, VERIFY_SYSTEM_PROMPT, evalQuestionsSchema, libraryPrintArgv } from '../../apps/cli/src/addons/library/library-worker.ts';

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const contextCli = path.join(repoRoot, 'apps', 'cli', 'context.ts');
const fakeClaude = path.join(repoRoot, 'packages', 'test-support', 'fake-claude-print.ts');
const scratch = mkdtempSync(path.join(tmpdir(), 'library-eval-e2e-'));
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
const SESSION = 'eval-session';
let folders = 0;

type EvalJson = EvalReport & { generated?: { items: number; questions: number; failed: string[]; costUsd: number }; trace: string };
type StoredSettings = LibrarySettings & { eval?: EvalReport & { asked?: string[] } };

/** A fresh data folder with the fake embedder, the worker off unless `env` turns it on, and the fake claude scripted by `script`. */
function freshLibrary(env: NodeJS.ProcessEnv = {}, script: FakeClaudeScript = {}) {
	const n = (folders += 1);
	const base = path.join(scratch, `data-${n}`);
	const home = path.join(scratch, `home-${n}`);
	const claudeConfig = path.join(scratch, `claude-${n}`);
	for (const dir of [base, home, claudeConfig]) mkdirSync(dir, { recursive: true });
	runtimes.push(path.join(base, '.runtime'));
	writeFileSync(path.join(claudeConfig, FAKE_CLAUDE_SCRIPT), JSON.stringify(script));
	const fullEnv: NodeJS.ProcessEnv = {
		...process.env,
		AGENT_PLANNER_DATA: base,
		DASHBOARD_PLANS_BASE: base,
		CLAUDE_CODE_SESSION_ID: SESSION,
		HOME: home,
		CLAUDE_CONFIG_DIR: claudeConfig,
		DASHBOARD_CLAUDE_BIN: fakeClaude,
		DASHBOARD_EMBEDDER: 'fake',
		DASHBOARD_LIBRARY_WORKER: 'off',
		DASHBOARD_LIBRARY_FEEDBACK: '',
		DASHBOARD_LIBRARY_MODEL: '',
		[FAKE_EMBEDDER_OWNER_ENV]: String(process.pid),
		...env,
	};
	const runWith = (extra: NodeJS.ProcessEnv, ...args: string[]) => spawnSync(process.execPath, [contextCli, ...args], { encoding: 'utf8', env: { ...fullEnv, ...extra } });
	const run = (...args: string[]) => runWith({}, ...args);
	const okWith = (extra: NodeJS.ProcessEnv, ...args: string[]) => {
		const result = runWith(extra, ...args);
		assert.equal(result.status, 0, `${args.join(' ')}\n${result.stdout}\n${result.stderr}`);
		return result.stdout;
	};
	const ok = (...args: string[]) => okWith({}, ...args);
	const paths = libraryPaths(base);
	// The worker stays off for note, so no background run races the eval's own claude calls.
	const note = (text: string, title: string, summary: string) => captured(/^saved (\S+)/m, okWith({ DASHBOARD_LIBRARY_WORKER: 'off' }, 'note', text, '--title', title, '--summary', summary, '--trace', 'new'));
	const writeEvalSet = (rows: Partial<EvalQuestion>[]) => {
		mkdirSync(paths.root, { recursive: true });
		writeFileSync(path.join(paths.root, 'eval.jsonl'), rows.map((row) => `${JSON.stringify(row)}\n`).join(''));
	};
	const evalSet = () => parseJsonLines<EvalQuestion>(readFileSync(path.join(paths.root, 'eval.jsonl'), 'utf8'));
	const evalJson = (...args: string[]) => parseJson<EvalJson>(ok('eval', ...args, '--json', '--trace', 'new'));
	const evalFile = path.join(paths.root, 'eval.jsonl');
	const settings = () => parseJson<StoredSettings>(readFileSync(paths.settings, 'utf8'));
	const claudeCalls = () => {
		const log = path.join(claudeConfig, FAKE_CLAUDE_LOG);
		return existsSync(log) ? parseJsonLines<FakeClaudeCall>(readFileSync(log, 'utf8')) : [];
	};
	const countRows = (table: string) => {
		const db = new Database(paths.index, { readonly: true });
		try {
			return db.query<{ n: number }, []>(`SELECT count(*) AS n FROM ${table}`).get()?.n ?? 0;
		} finally {
			db.close();
		}
	};
	return { base, paths, evalFile, run, ok, note, writeEvalSet, evalSet, evalJson, settings, claudeCalls, countRows };
}

/** A made-up word the fake embedder puts in the same slot as `word`: the vector side finds `word`'s text, the keyword side cannot. */
function synonymOf(word: string): string {
	const slot = fakeVector(word).findIndex((value) => value > 0);
	for (let n = 0; ; n += 1) {
		const candidate = `zq${n}`;
		if (fakeVector(candidate).findIndex((value) => value > 0) === slot) return candidate;
	}
}

const RETRY = ['Retries use exponential backoff with jitter, at most five attempts per job.', 'Retry policy', 'How failed jobs retry'] as const;
const DEPLOY = ['Deploys go out on Tuesdays after the code freeze ends.', 'Deploy day', 'When releases ship'] as const;

describe('context.ts eval', () => {
	test('needs a trace, the embedder and a question; otherwise it exits and writes nothing', () => {
		const off = freshLibrary({ DASHBOARD_EMBEDDER: 'off' });
		off.note(...RETRY);
		const noTrace = off.run('eval');
		assert.equal(noTrace.status, 2, noTrace.stderr);
		const noEmbedder = off.run('eval', '--trace', 'new');
		assert.equal(noEmbedder.status, 1);
		assert.match(noEmbedder.stderr, /^eval needs the embedder: .*; nothing was written$/m);
		assert.ok(!existsSync(off.paths.settings));

		const empty = freshLibrary();
		empty.note(...RETRY);
		const noQuestions = empty.run('eval', '--trace', 'new');
		assert.equal(noQuestions.status, 1);
		assert.match(noQuestions.stderr, /^no eval questions: .*context\.ts eval --generate; nothing was written$/m);
		empty.writeEvalSet([{ query: 'how do jobs retry', expected: ['20261119-gone'] }]);
		const gone = empty.run('eval', '--trace', 'new');
		assert.equal(gone.status, 1);
		assert.match(gone.stderr, /^skipped 1 question whose expected items are all removed or superseded$/m);
		assert.ok(!existsSync(empty.paths.settings));
	});

	test('hybrid finds what keyword search misses: every mode scored, thresholds and semantic: true written, search turns hybrid, nothing recorded', () => {
		const lib = freshLibrary();
		const retry = lib.note(...RETRY);
		const deploy = lib.note(...DEPLOY);
		const synonym = synonymOf('jitter');
		lib.writeEvalSet([
			{ query: synonym, expected: [retry], lang: 'en' },
			{ query: 'which day do deploys go out', expected: [deploy], lang: 'vi' },
		]);
		appendFileSync(lib.evalFile, 'not a row\n');
		const before = lib.run('search', 'deploys', '--json');
		assert.match(before.stdout, /"reason": "no eval yet \(run context\.ts eval\)"/);
		const searchesBefore = lib.countRows('searches');

		const report = lib.evalJson();
		assert.equal(report.questions, 2);
		assert.equal(report.model, FAKE_EMBEDDER_MODEL);
		assert.deepEqual(Object.keys(report.modes).sort(), ['feedback', 'hybrid', 'keyword', 'vector']);
		assert.equal(report.notes.verifier, 'skipped: DASHBOARD_LIBRARY_WORKER is off');
		assert.equal(report.notes.feedback, 'no feedback recorded');
		assert.equal(defined(report.modes.keyword, 'keyword').recall20, 0.5);
		assert.equal(defined(report.modes.vector, 'vector').recall20, 1);
		assert.equal(defined(report.modes.hybrid, 'hybrid').recall20, 1);
		assert.deepEqual([report.byLanguage.en.questions, report.byLanguage.en.keyword.recall20, report.byLanguage.en.hybrid.recall20], [1, 0, 1]);
		assert.equal(report.semantic, true);
		assert.deepEqual(report.gates, { feedback: 'not run', verifier: 'not run' });
		assert.equal(report.autoVerify, false, 'the worker is off, so the verifier was never judged');
		assert.deepEqual(report.overlap, { fired: 0, total: 2, level: 0.85 });
		assert.equal(report.unsure.total, 2);
		const { floor, confident, gap } = report.thresholds;
		assert.ok(floor > 0 && floor <= confident && confident <= 1 && gap >= 0, JSON.stringify(report.thresholds));

		const saved = lib.settings();
		assert.equal(saved.semantic, true);
		assert.deepEqual(saved.thresholds, report.thresholds);
		assert.equal(saved.autoVerify, false);
		assert.deepEqual(saved.eval?.asked, []);
		assert.equal(saved.eval?.questions, 2);
		const [event] = readTraceEvents(path.join(lib.base, 'global')).filter((entry) => entry.action === 'library.eval');
		assert.equal(event?.trace, report.trace);
		assert.equal(event?.target, 'library:eval');
		assert.match(event?.detail ?? '', /^2 questions; recall@20 hybrid 1\.000, keyword 0\.500; semantic on; auto-verify off$/);

		assert.equal(lib.countRows('searches'), searchesBefore);
		assert.equal(lib.countRows('query_cache'), 0);
		assert.ok(!existsSync(lib.paths.feedback));
		assert.deepEqual(
			readTraceEvents(path.join(lib.base, 'global')).filter((entry) => entry.action === 'library.verify'),
			[],
		);
		const after = parseJson<{ semantic: { on: boolean; model?: string } }>(lib.ok('search', 'deploys', '--json'));
		assert.deepEqual(after.semantic, { on: true, model: FAKE_EMBEDDER_MODEL });

		const text = lib.ok('eval', '--trace', 'new');
		assert.match(text, /^skipped 1 line of library\/eval\.jsonl that are not/m);
		assert.match(text, /^eval: 2 questions \(1 en, 1 vi\), model fake:hashed-words:f32$/m);
		assert.match(text, /^keyword only {8}0\.500 {5}0\.500 {6}0\.500$/m);
		assert.match(text, /^hybrid \+ verifier {3}not run {2}\(skipped: DASHBOARD_LIBRARY_WORKER is off\)$/m);
		assert.match(text, /^semantic search: on \(hybrid recall@20 1\.000 beats keyword only 0\.500\)$/m);
		assert.match(text, /^auto-verify: not judged \(skipped: DASHBOARD_LIBRARY_WORKER is off\): off, search --verify still works by hand$/m);
		assert.match(text, /^wrote library\/settings\.json: search is hybrid, and nothing verifies by itself \(search --verify still does\) {2}trace tr_\S+$/m);
	});

	test('keyword search as good: semantic: false, and search stays keyword only with the reason', () => {
		const lib = freshLibrary();
		const retry = lib.note(...RETRY);
		lib.note(...DEPLOY);
		lib.writeEvalSet([{ query: 'retries backoff jitter', expected: [retry] }]);
		const report = lib.evalJson();
		assert.equal(report.semantic, false);
		assert.equal(lib.settings().semantic, false);
		const search = parseJson<{ semantic: { on: boolean; reason?: string } }>(lib.ok('search', 'retries', '--json'));
		assert.deepEqual(search.semantic, { on: false, reason: 'the last eval found keyword search as good (library/settings.json)' });
	});

	test('every mode is scored on the 20 chunks a search shows: an answer only a 30-chunk list reaches does not turn semantic on', () => {
		const lib = freshLibrary();
		// Seven documents of three chunks whose title and text are the query word: 21 chunks both lists rank above the answer.
		const repeated = (word: string) => Array.from({ length: 150 }, () => word).join(' ');
		for (let n = 1; n <= 7; n += 1) writeNewLibraryItem(lib.paths, { id: `20261119-zebra-${n}`, kind: 'doc', title: `Zebra ${n}`, summary: 'zebra zebra', body: `## Part ${n}a\n\n${repeated('zebra')}\n\n## Part ${n}b\n\n${repeated('zebra')}` });
		// The answer shares no word with the query: only the vector side finds it, below every zebra chunk.
		const answer = '20261119-tapir';
		writeNewLibraryItem(lib.paths, { id: answer, kind: 'note', title: `Tapir ${synonymOf('zebra')}`, summary: 'tapir tapir', body: 'tapir lives here' });
		lib.writeEvalSet([{ query: 'zebra', expected: [answer] }]);

		const report = lib.evalJson();
		assert.equal(defined(report.modes.keyword, 'keyword').recall20, 0);
		assert.equal(defined(report.modes.hybrid, 'hybrid').recall20, 0, 'the answer lies past the 20 chunks a search shows');
		assert.equal(report.semantic, false);
		// The premise: a hybrid search 30 chunks deep (the verifier's candidates) does reach the answer, as its 22nd chunk.
		writeFileSync(lib.paths.settings, JSON.stringify({ semantic: true, thresholds: report.thresholds }));
		const deep = parseJson<{ results: { item: string }[] }>(lib.ok('search', 'zebra', '--k', '30', '--json'));
		assert.equal(
			deep.results.findIndex((result) => result.item === answer),
			21,
			JSON.stringify(deep.results.map((result) => result.item)),
		);
	});

	test('feedback on a query as close as an eval question is ignored by the eval, though search would use it', () => {
		const lib = freshLibrary({ DASHBOARD_LIBRARY_FEEDBACK: 'on' });
		const retry = lib.note(...RETRY);
		const other = lib.note('Retries of failed uploads wait a minute between attempts.', 'Upload retries', 'How uploads retry');
		const question = 'retries attempts job backoff';
		lib.writeEvalSet([{ query: question, expected: [retry] }]);
		const wrong = defined(readLibraryItem(lib.paths, other), 'the other item');
		appendFeedback(lib.paths, { at: new Date().toISOString(), search: 'sr_planted0001', query: question, item: other, itemVersion: itemVersion(wrong), model: FAKE_EMBEDDER_MODEL, verdict: 'useful', by: 'agent', session: SESSION });

		const report = lib.evalJson();
		assert.equal(defined(report.modes.hybrid, 'hybrid').mrr, 1);
		assert.equal(defined(report.modes.feedback, 'feedback').mrr, 1);
		assert.equal(report.gates.feedback, 'holds');
		const line = lib.ok('eval', '--trace', 'new');
		assert.match(line, /^feedback: holds recall@5 and MRR \(recall@5 1\.000 -> 1\.000, MRR 1\.000 -> 1\.000\): you can set DASHBOARD_LIBRARY_FEEDBACK=on$/m);
		// Feedback stays the user's switch: the eval writes nothing about it.
		assert.deepEqual(Object.keys(lib.settings()).sort(), ['autoVerify', 'eval', 'semantic', 'thresholds']);
		// The same feedback does move a real (hybrid) search: the eval left it out on purpose.
		writeFileSync(lib.paths.settings, JSON.stringify({ semantic: true }));
		const search = parseJson<{ feedbackUsed: boolean; results: { item: string }[] }>(lib.ok('search', question, '--json'));
		assert.equal(search.feedbackUsed, true);
		assert.equal(search.results[0]?.item, other);
	});

	test('autoVerify is written true only when the verifier mode held recall@5 and MRR; search --verify works by hand either way', () => {
		// Each verdict list gets its own library: the verifier caches its verdicts for the same query, candidates and library.
		const twoRetryItems = (verdicts: string[]) => {
			const lib = freshLibrary({ DASHBOARD_LIBRARY_WORKER: 'on' }, { verdicts });
			const retry = lib.note(...RETRY);
			lib.note('Failed uploads retry after a minute.', 'Upload retries', 'How uploads retry');
			lib.writeEvalSet([{ query: 'how do failed jobs retry', expected: [retry] }]);
			return lib;
		};
		// The retry item's two chunks rank first; judging them "no" and the upload item "relevant" leaves a verified search with only the
		// wrong item, as a real one returns it: the right one is not shown at all.
		const lib = twoRetryItems(['no', 'no', 'relevant', 'relevant', 'relevant', 'relevant']);
		const lowered = lib.evalJson();
		assert.equal(lowered.gates.verifier, 'lowers', JSON.stringify(lowered.modes));
		assert.deepEqual(defined(lowered.modes.verifier, 'verifier'), { recall5: 0, recall20: 0, mrr: 0 });
		assert.equal(lowered.autoVerify, false);
		assert.equal(lib.settings().autoVerify, false);
		assert.match(lib.ok('eval', '--trace', 'new'), /^auto-verify: lowers recall@5 or MRR \(recall@5 1\.000 -> 0\.000, MRR 1\.000 -> 0\.000\): off, search --verify still works by hand$/m);
		const byHand = parseJson<{ verification?: { trigger: string; verified: boolean } }>(lib.ok('search', 'failed jobs', '--verify', '--json'));
		assert.deepEqual([byHand.verification?.trigger, byHand.verification?.verified], ['--verify', true]);

		// Claude marks the right item `no` and nothing else relevant: a verified search answers "nothing relevant", so the right item is
		// lost and the gate must not say "holds" (scoring "verified first, then the rest of hybrid" kept it and said so).
		const nothing = twoRetryItems(['no']);
		const dropped = nothing.evalJson();
		assert.equal(dropped.gates.verifier, 'lowers', JSON.stringify(dropped.modes));
		assert.deepEqual(defined(dropped.modes.verifier, 'verifier'), { recall5: 0, recall20: 0, mrr: 0 });
		assert.equal(nothing.settings().autoVerify, false);

		const good = twoRetryItems(['relevant', 'relevant', 'no', 'no', 'no', 'no']);
		const held = good.evalJson();
		assert.equal(held.gates.verifier, 'holds');
		assert.equal(good.settings().autoVerify, true);
		const skipped = good.evalJson('--no-verify');
		assert.equal(skipped.gates.verifier, 'not run');
		assert.equal(good.settings().autoVerify, false);
	});

	test('--generate writes one English and one Vietnamese question per uncovered item with the worker argv, once', () => {
		const offRun = freshLibrary();
		offRun.note(...RETRY);
		const refused = offRun.run('eval', '--generate', '--trace', 'new');
		assert.equal(refused.status, 2);
		assert.match(refused.stderr, /--generate needs the library worker/);

		const script: FakeClaudeScript = { questions: { en: 'How do failed jobs retry?', vi: 'Công việc lỗi được thử lại thế nào?' }, verdicts: ['relevant'] };
		const lib = freshLibrary({ DASHBOARD_LIBRARY_WORKER: 'on' }, script);
		const retry = lib.note(...RETRY);
		const callsBefore = lib.claudeCalls().length;
		assert.equal(callsBefore, 0);

		const report = lib.evalJson('--generate');
		assert.deepEqual(report.generated, { items: 1, questions: 2, failed: [], costUsd: 0.01 });
		assert.deepEqual(lib.evalSet(), [
			{ query: 'How do failed jobs retry?', expected: [retry], lang: 'en', source: 'generated' },
			{ query: 'Công việc lỗi được thử lại thế nào?', expected: [retry], lang: 'vi', source: 'generated' },
		]);
		const calls = lib.claudeCalls().slice(callsBefore);
		const [generate, ...verifies] = calls;
		assert.deepEqual(generate?.argv, libraryPrintArgv({ schema: evalQuestionsSchema(), systemPrompt: EVAL_QUESTIONS_SYSTEM_PROMPT, model: 'sonnet' }));
		assert.equal(generate?.cwd, realpathSync(lib.paths.root));
		assert.match(generate?.stdin ?? '', /<title-[0-9a-f]{12}>\nRetry policy\n<\/title-/);
		// The verifier mode ran on the unsure questions, with the verifier's own instructions, and recorded no feedback.
		assert.ok(verifies.length > 0 && verifies.every((call) => call.argv.includes(VERIFY_SYSTEM_PROMPT)), JSON.stringify(verifies.map((call) => call.argv.length)));
		assert.match(report.notes.verifier ?? '', /^\d+ unsure, \d+ verified, \$\d+\.\d{4} estimated$/);
		assert.ok(report.modes.verifier);
		assert.ok(!existsSync(lib.paths.feedback));
		assert.match(readTraceEvents(path.join(lib.base, 'global')).find((entry) => entry.action === 'library.eval')?.detail ?? '', /; generated 2$/);

		const again = lib.evalJson('--generate', '--no-verify');
		assert.deepEqual(again.generated, { items: 0, questions: 0, failed: [], costUsd: 0 });
		assert.equal(again.notes.verifier, 'skipped: --no-verify');
		assert.equal(lib.claudeCalls().length, calls.length + callsBefore);

		assert.deepEqual(lib.settings().eval?.asked, [retry]);

		// The second item's questions are the first one's again (the fake writes the same two for every item): none is added, but the
		// item is remembered as asked, so the next --generate does not pay for it again; --retry does.
		const upload = lib.note('Failed uploads retry after a minute.', 'Upload retries', 'How uploads retry');
		const generateCalls = () => lib.claudeCalls().filter((call) => call.argv.includes(EVAL_QUESTIONS_SYSTEM_PROMPT)).length;
		assert.deepEqual(lib.evalJson('--generate', '--no-verify').generated, { items: 1, questions: 0, failed: [], costUsd: 0.01 });
		assert.equal(generateCalls(), 2);
		assert.deepEqual(lib.settings().eval?.asked, [retry, upload]);
		assert.deepEqual(lib.evalJson('--generate', '--no-verify').generated?.items, 0);
		assert.equal(generateCalls(), 2);
		assert.deepEqual(lib.evalJson('--no-verify').generated, undefined);
		assert.deepEqual(lib.settings().eval?.asked, [retry, upload], 'an eval without --generate keeps the list');
		assert.deepEqual(lib.evalJson('--generate', '--retry', '--no-verify').generated?.items, 1);
		assert.equal(generateCalls(), 3);
		assert.deepEqual(lib.settings().eval?.asked, [upload]);
		const retryAlone = lib.run('eval', '--retry', '--trace', 'new');
		assert.equal(retryAlone.status, 2);
		assert.match(retryAlone.stderr, /^--retry goes with --generate$/m);
	});
});
