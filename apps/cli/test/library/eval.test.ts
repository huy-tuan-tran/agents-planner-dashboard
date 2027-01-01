// The eval in process (apps/cli/src/addons/library/library-eval.ts): the eval set file, recall@k and MRR by item, the thresholds fitted from raw cosines,
// how often "unsure" and the overlap level fire, the gates, the report's lines, the once-per-query embedder; and the worker's question
// writer (apps/cli/src/addons/library/library-worker.ts) with a stub runner built on the fake `claude -p`'s answers. The command itself (context.ts eval)
// is covered in e2e/library/eval.test.ts.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { DEFAULT_SCORE_FLOOR } from '@agent-planner/core/domain/library-search.ts';
import { libraryPaths } from '@agent-planner/core/storage/library.ts';
import { openLibraryIndex } from '@agent-planner/core/storage/library-index.ts';
import { fakeClaudeAnswer } from '@agent-planner/test-support/fake-claude-print.ts';
import type { FakeClaudeScript } from '@agent-planner/test-support/fake-claude-print.ts';
import {
	appendEvalQuestions,
	askedAlready,
	coveredItems,
	embedOnce,
	evalFile,
	evalReportLines,
	fitThresholds,
	holdsOrdering,
	orderingGate,
	overlapRate,
	percentile,
	rankedItems,
	readAskedItems,
	readEvalSet,
	recallAt,
	reciprocalRank,
	scoreMode,
	semanticWins,
	shownItems,
	unsureRate,
	verifiedSearchItems,
} from '../../src/addons/library/library-eval.ts';
import type { EvalReport, ModeScore } from '../../src/addons/library/library-eval.ts';
import { EVAL_QUESTIONS_SYSTEM_PROMPT, evalQuestionsPrompt, evalQuestionsSchema, readEvalQuestions, libraryPrintArgv, writeEvalQuestions } from '../../src/addons/library/library-worker.ts';
import type { ClaudeCall, ClaudeRunner } from '../../src/claude-print.ts';

const scratch = mkdtempSync(path.join(tmpdir(), 'library-eval-unit-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
let folders = 0;
function freshPaths() {
	const paths = libraryPaths(path.join(scratch, `data-${(folders += 1)}`));
	mkdirSync(paths.items, { recursive: true });
	return paths;
}

describe('the eval set', () => {
	test('reads rows with a query and expected ids, defaults lang to en and source to agent, and counts the rest as unreadable', () => {
		const paths = freshPaths();
		writeFileSync(
			evalFile(paths),
			[
				'{"query": "how do jobs retry", "expected": ["retry-policy", "retry-policy"], "lang": "en", "source": "generated"}',
				'{"query": "khi nào triển khai", "expected": ["deploy-day"], "lang": "vi"}',
				'{"query": "no answer", "expected": []}',
				'{"expected": ["x"]}',
				'not json',
				'',
				'{"query": "  spaced  ", "expected": ["a", 3], "lang": "fr"}',
			].join('\n'),
		);
		const { questions, unreadable } = readEvalSet(paths);
		assert.deepEqual(questions, [
			{ query: 'how do jobs retry', expected: ['retry-policy'], lang: 'en', source: 'generated' },
			{ query: 'khi nào triển khai', expected: ['deploy-day'], lang: 'vi', source: 'agent' },
			{ query: 'spaced', expected: ['a'], lang: 'en', source: 'agent' },
		]);
		assert.equal(unreadable, 3);
		assert.deepEqual([...coveredItems(questions)].sort(), ['a', 'deploy-day', 'retry-policy']);
		assert.ok(askedAlready(questions, 'How do   JOBS retry'));
		assert.ok(!askedAlready(questions, 'how do jobs fail'));
	});

	test('the items --generate asked about are read from settings.json eval.asked', () => {
		const paths = freshPaths();
		assert.deepEqual(readAskedItems(paths), []);
		writeFileSync(paths.settings, JSON.stringify({ semantic: true, eval: { asked: ['a', 'b', 'a', 3, ''] } }));
		assert.deepEqual(readAskedItems(paths), ['a', 'b']);
		writeFileSync(paths.settings, 'not json');
		assert.deepEqual(readAskedItems(paths), []);
	});

	test('a missing file is an empty set, and appended rows read back', () => {
		const paths = freshPaths();
		assert.deepEqual(readEvalSet(paths), { questions: [], unreadable: 0 });
		appendEvalQuestions(paths, []);
		appendEvalQuestions(paths, [{ query: 'q1', expected: ['a'], lang: 'en', source: 'generated' }]);
		appendEvalQuestions(paths, [{ query: 'q2', expected: ['b'], lang: 'vi', source: 'generated' }]);
		assert.deepEqual(
			readEvalSet(paths).questions.map((question) => question.query),
			['q1', 'q2'],
		);
	});
});

describe('metrics', () => {
	test('recall@k is the share of expected items in the top k; MRR the reciprocal rank of the first; both by item', () => {
		const ranking = { ranked: rankedItems([{ item: 'a' }, { item: 'a' }, { item: 'b' }, { item: 'c' }]), expected: ['c', 'z'] };
		assert.deepEqual(ranking.ranked, ['a', 'b', 'c']);
		assert.equal(recallAt(ranking, 2), 0);
		assert.equal(recallAt(ranking, 3), 0.5);
		assert.equal(reciprocalRank(ranking), 1 / 3);
		assert.equal(reciprocalRank({ ranked: ['a'], expected: ['z'] }), 0);
		assert.equal(recallAt({ ranked: ['a'], expected: [] }, 5), 0);
	});

	test('a mode scores the mean over its questions; recall@20 counts what recall@5 misses', () => {
		const far = Array.from({ length: 10 }, (_, index) => `x${index}`);
		const score = scoreMode([
			{ ranked: ['a'], expected: ['a'] },
			{ ranked: [...far, 'b'], expected: ['b'] },
		]);
		assert.deepEqual(score, { recall5: 0.5, recall20: 1, mrr: (1 + 1 / 11) / 2 });
		assert.deepEqual(scoreMode([]), { recall5: 0, recall20: 0, mrr: 0 });
	});

	test('every mode is scored on the items of the 20 chunks a search shows, 3 per item, however deep the list it was given', () => {
		// 30 chunks of 10 items, 3 each, the expected item last: the first 20 chunks reach only 7 items.
		const thirty = Array.from({ length: 30 }, (_, index) => ({ item: `i${Math.floor(index / 3)}` }));
		assert.deepEqual(shownItems(thirty), ['i0', 'i1', 'i2', 'i3', 'i4', 'i5', 'i6']);
		assert.equal(recallAt({ ranked: shownItems(thirty), expected: ['i9'] }, 20), 0);
		assert.equal(recallAt({ ranked: rankedItems(thirty), expected: ['i9'] }, 20), 1, 'the whole list would have found it');
		// A raw vector list has no per-item cap: one item's many chunks count as 3, so the depth reaches as far as in the other modes.
		const uncapped = [...Array.from({ length: 10 }, () => ({ item: 'a' })), ...Array.from({ length: 19 }, (_, index) => ({ item: `b${index}` }))];
		assert.deepEqual(shownItems(uncapped).length, 18);
	});

	test('the verifier mode is exactly what a verified search returns: the verified items alone, none, or the unverified hybrid list', () => {
		const hybrid = ['a', 'b', 'c', 'd'];
		assert.deepEqual(verifiedSearchItems(hybrid, ['c', 'a']), ['c', 'a']);
		assert.deepEqual(verifiedSearchItems(hybrid, []), [], '"nothing relevant" returns nothing');
		assert.deepEqual(verifiedSearchItems(hybrid, null), hybrid, 'not verified (sure, or the verifier failed): the hybrid list');
		// Claude marks the right item `no`: the verified search drops it, so the gate must say the verifier lowers the ordering.
		const base = scoreMode([{ ranked: hybrid, expected: ['a'] }]);
		const judged = scoreMode([{ ranked: verifiedSearchItems(hybrid, ['b']), expected: ['a'] }]);
		assert.deepEqual(judged, { recall5: 0, recall20: 0, mrr: 0 });
		assert.equal(orderingGate(base, judged), 'lowers');
		assert.equal(orderingGate(base, scoreMode([{ ranked: verifiedSearchItems(hybrid, []), expected: ['a'] }])), 'lowers');
	});

	test('the gates: semantic needs hybrid strictly better on recall@20; feedback and auto-verify must not lower recall@5 or MRR', () => {
		const base: ModeScore = { recall5: 0.6, recall20: 0.8, mrr: 0.5 };
		assert.ok(!semanticWins(base, base));
		assert.ok(semanticWins(base, { ...base, recall20: 0.81 }));
		assert.ok(!semanticWins(base, { recall5: 0.9, recall20: 0.79, mrr: 0.9 }));
		assert.ok(holdsOrdering(base, base));
		assert.ok(holdsOrdering(base, { recall5: 0.7, recall20: 0.1, mrr: 0.5 }));
		assert.ok(!holdsOrdering(base, { ...base, mrr: 0.49 }));
		assert.ok(!holdsOrdering(base, { ...base, recall5: 0.59 }));
		assert.equal(orderingGate(base, base), 'holds');
		assert.equal(orderingGate(base, { ...base, recall20: 1 }), 'holds', 'recall@20 is not an ordering metric');
		assert.equal(orderingGate(base, { ...base, mrr: 0.6 }), 'improves');
		assert.equal(orderingGate(base, { ...base, recall5: 0.7, mrr: 0.45 }), 'lowers', 'one of the two going down is enough');
	});
});

describe('thresholds', () => {
	test('percentile takes the lower value at the fraction, and none of nothing', () => {
		assert.equal(percentile([5, 1, 3, 2, 4], 0), 1);
		assert.equal(percentile([5, 1, 3, 2, 4], 0.25), 2);
		assert.equal(percentile([5, 1, 3, 2, 4], 1), 5);
		assert.equal(percentile([], 0.5), null);
	});

	test('confident is the lowest best cosine where the top item is right 90% of the time; floor and gap come from the right answers', () => {
		const right = (best: number, second: number, item = 'a') => ({ hits: [{ item, score: best }, { item: 'other', score: second }], expected: [item] });
		const wrong = (best: number, expectedScore: number) => ({ hits: [{ item: 'other', score: best }, { item: 'a', score: expectedScore }], expected: ['a'] });
		const rankings = [right(0.9, 0.5), right(0.8, 0.7), right(0.7, 0.6), right(0.65, 0.4), wrong(0.5, 0.45), wrong(0.4, 0.3)];
		// At 0.65 and up the top item is always right; at 0.5 it is right in 4 of 5.
		const fitted = fitThresholds(rankings);
		assert.equal(fitted.confident, 0.65);
		// The best expected-item cosines are 0.9, 0.8, 0.7, 0.65, 0.45, 0.3: the 5th percentile is the lowest.
		assert.equal(fitted.floor, 0.3);
		// The margins of the four right answers are 0.4, 0.1, 0.1, 0.25: the 25th percentile is 0.1.
		assert.equal(fitted.gap, 0.1);
	});

	test('the levels round down to 4 places, so a cosine they were fitted to stays at or above them', () => {
		const fitted = fitThresholds([{ hits: [{ item: 'a', score: 0.56196 }, { item: 'b', score: 0.123456 }], expected: ['a'] }]);
		assert.deepEqual(fitted, { floor: 0.5619, confident: 0.5619, gap: 0.4385 });
	});

	test('never right: confident 1, gap 0; no expected item in any list: the default floor; the floor never passes confident', () => {
		const neverRight = fitThresholds([{ hits: [{ item: 'x', score: 0.3 }], expected: ['a'] }]);
		assert.deepEqual(neverRight, { floor: DEFAULT_SCORE_FLOOR, confident: 1, gap: 0 });
		const onlyRight = fitThresholds([{ hits: [{ item: 'a', score: 0.42 }], expected: ['a'] }]);
		assert.deepEqual(onlyRight, { floor: 0.42, confident: 0.42, gap: 0 });
		assert.deepEqual(fitThresholds([]), { floor: DEFAULT_SCORE_FLOOR, confident: 1, gap: 0 });
		const lowConfident = fitThresholds([
			{ hits: [{ item: 'a', score: 0.2 }], expected: ['a'] },
			{ hits: [{ item: 'x', score: 0.1 }, { item: 'a', score: 0.9 }], expected: ['a'] },
		]);
		assert.ok(lowConfident.floor <= lowConfident.confident, JSON.stringify(lowConfident));
	});
});

describe('how often things fire', () => {
	test('unsure counts the searches with any trigger and each trigger', () => {
		const thresholds = { floor: 0.2, confident: 0.6, gap: 0.05 };
		const agree = { keywordItems: ['a', 'b'], vectorItems: ['a', 'b'] };
		const rate = unsureRate(
			[
				{ vectorScores: [0.9, 0.5], ...agree },
				{ vectorScores: [0.5, 0.48], ...agree },
				{ vectorScores: [0.9, 0.5], keywordItems: ['a'], vectorItems: ['b'] },
			],
			thresholds,
		);
		assert.deepEqual(rate, { fired: 2, total: 3, byTrigger: { 'weak-best': 1, 'close-top': 1, 'lists-disagree': 1 } });
	});

	test('overlap counts the items with another at or above the level', () => {
		const unit = (x: number, y: number) => new Float32Array([x, y]);
		const rate = overlapRate(
			[
				{ item: 'a', vector: unit(1, 0) },
				{ item: 'b', vector: unit(0.99, Math.sqrt(1 - 0.99 ** 2)) },
				{ item: 'c', vector: unit(0, 1) },
			],
			0.85,
		);
		assert.deepEqual(rate, { fired: 2, total: 3, level: 0.85 });
	});
});

test('embedOnce asks the embedder once per distinct query', async () => {
	const asked: string[][] = [];
	const embedder = embedOnce({
		model: 'stub',
		async embedQueries(texts) {
			asked.push([...texts]);
			return texts.map((text) => new Float32Array([text.length]));
		},
	});
	assert.equal(embedder.model, 'stub');
	const first = await embedder.embedQueries(['ab', 'abc', 'ab']);
	const second = await embedder.embedQueries(['abc', 'abcd']);
	assert.deepEqual(asked, [['ab', 'abc'], ['abcd']]);
	assert.deepEqual([...first, ...second].map((vector) => vector[0]), [2, 3, 2, 3, 4]);
});

test('the report names every mode, what did not run and why, the rates, the thresholds and the gates with their numbers', () => {
	const score: ModeScore = { recall5: 0.5, recall20: 0.75, mrr: 0.4 };
	const report: EvalReport = {
		at: '2026-11-19T00:00:00.000Z',
		model: 'fake:model',
		questions: 4,
		byLanguage: { en: { questions: 3, keyword: score, hybrid: { ...score, recall20: 1 } }, vi: { questions: 1, keyword: { ...score, recall20: 0 }, hybrid: score } },
		modes: { keyword: score, vector: score, hybrid: { ...score, recall20: 0.9 }, feedback: { recall5: 0.25, recall20: 0.75, mrr: 0.3 } },
		notes: { feedback: 'no feedback recorded', verifier: 'skipped: --no-verify' },
		thresholds: { floor: 0.3, confident: 0.6, gap: 0.05 },
		unsure: { fired: 1, total: 4, byTrigger: { 'weak-best': 1, 'close-top': 0, 'lists-disagree': 0 } },
		overlap: { fired: 0, total: 3, level: 0.85 },
		semantic: true,
		gates: { feedback: 'lowers', verifier: 'not run' },
		autoVerify: false,
	};
	const lines = evalReportLines(report);
	assert.equal(lines[0], 'eval: 4 questions (3 en, 1 vi), model fake:model');
	assert.ok(lines.includes('hybrid              0.500     0.900      0.400'), lines.join('\n'));
	assert.ok(lines.includes('hybrid + feedback   0.250     0.750      0.300  (no feedback recorded)'));
	assert.ok(lines.includes('hybrid + verifier   not run  (skipped: --no-verify)'));
	assert.ok(lines.includes('recall@20 by language: en hybrid 1.000, keyword 0.750; vi hybrid 0.750, keyword 0.000'));
	assert.ok(lines.includes('unsure fired on 1 of 4 questions (25%): weak-best 1, close-top 0, lists-disagree 0'));
	assert.ok(lines.includes('overlap at 0.85 fired for 0 of 3 notes and docs (0%)'));
	assert.ok(lines.includes('thresholds: floor 0.3, confident 0.6, gap 0.05'));
	assert.ok(lines.includes('semantic search: on (hybrid recall@20 0.900 beats keyword only 0.750)'));
	assert.ok(lines.includes('feedback: lowers recall@5 or MRR (recall@5 0.500 -> 0.250, MRR 0.400 -> 0.300): keep DASHBOARD_LIBRARY_FEEDBACK off'), lines.join('\n'));
	assert.ok(lines.includes('auto-verify: not judged (skipped: --no-verify): off, search --verify still works by hand'));

	const better = evalReportLines({
		...report,
		modes: { ...report.modes, feedback: { ...score, mrr: 0.5 }, verifier: score },
		notes: { verifier: '2 unsure, 2 verified, $0.0200 estimated' },
		gates: { feedback: 'improves', verifier: 'holds' },
		autoVerify: true,
	});
	assert.ok(better.includes('feedback: improves recall@5 or MRR and lowers neither (recall@5 0.500 -> 0.500, MRR 0.400 -> 0.500): you can set DASHBOARD_LIBRARY_FEEDBACK=on'), better.join('\n'));
	assert.ok(better.includes('auto-verify: holds recall@5 and MRR (recall@5 0.500 -> 0.500, MRR 0.400 -> 0.400): on, an unsure hybrid search is verified by Claude unless --no-verify'));
	const unjudged = evalReportLines({ ...report, gates: { feedback: 'not run', verifier: 'not run' } });
	assert.ok(unjudged.includes('feedback: not judged (no feedback recorded): keep DASHBOARD_LIBRARY_FEEDBACK off'));
});

describe('the worker writes eval questions', () => {
	const item = { title: 'Retry policy', summary: 'How failed jobs retry', body: 'Retries back off with jitter, five attempts at most.' };

	test('the prompt fences the item as data; the answer must hold both languages, one line each, and no secret', () => {
		const prompt = evalQuestionsPrompt(item, 'n0nce');
		assert.match(prompt, /<title-n0nce>\nRetry policy\n<\/title-n0nce>/);
		assert.match(prompt, /<summary-n0nce>\nHow failed jobs retry\n<\/summary-n0nce>/);
		assert.match(prompt, /<text-n0nce>\nRetries back off/);
		assert.doesNotMatch(evalQuestionsPrompt({ ...item, summary: '' }, 'n0nce'), /<summary-/);
		assert.deepEqual(readEvalQuestions({ questions: { en: ' How do\njobs retry? ', vi: 'Công việc thử lại thế nào?' } }), { en: 'How do jobs retry?', vi: 'Công việc thử lại thế nào?' });
		assert.equal(readEvalQuestions({}), 'the answer has no questions');
		assert.equal(readEvalQuestions({ questions: { en: 'q' } }), 'the answer has no vi question');
		assert.match(String(readEvalQuestions({ questions: { en: 'what is AKIAABCDEFGHIJKLMNOP for', vi: 'q' } })), /^the answer holds .* \(in en\), so nothing of it was saved$/);
	});

	test('one call with the worker argv, no tools, its cost charged; the fake answers the schema', async () => {
		const paths = freshPaths();
		const db = openLibraryIndex(paths);
		const calls: ClaudeCall[] = [];
		const script: FakeClaudeScript = { questions: { en: 'How do failed jobs retry?', vi: 'Công việc lỗi thử lại thế nào?' } };
		const runner: ClaudeRunner = async (call) => {
			calls.push(call);
			return { ok: true, output: fakeClaudeAnswer(call.argv, script), costUsd: 0.02, sessionId: 'stub' };
		};
		const now = () => new Date('2026-11-19T10:00:00');
		const outcome = await writeEvalQuestions({ db, paths, runner, model: 'sonnet', now }, item);
		assert.deepEqual(outcome, { ok: true, questions: { en: 'How do failed jobs retry?', vi: 'Công việc lỗi thử lại thế nào?' }, costUsd: 0.02 });
		const [call] = calls;
		assert.deepEqual(call?.argv, libraryPrintArgv({ schema: evalQuestionsSchema(), systemPrompt: EVAL_QUESTIONS_SYSTEM_PROMPT, model: 'sonnet' }));
		assert.equal(call?.argv[call.argv.indexOf('--tools') + 1], '');
		assert.equal(call?.cwd, paths.root);

		const failing: ClaudeRunner = async () => ({ ok: true, output: { questions: { en: 'only english' } }, costUsd: 0.01, sessionId: 'stub' });
		const bad = await writeEvalQuestions({ db, paths, runner: failing, model: 'sonnet', now }, item);
		assert.deepEqual(bad, { ok: false, reason: 'the answer has no vi question', costUsd: 0.01 });
		db.close();
	});
});
