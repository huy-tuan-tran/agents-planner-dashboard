// Roll-up math, pooling across runs, flaky graders, and run comparison with its margin, noise rule and commit line.
import assert from 'node:assert/strict';
import { test } from 'bun:test';
import { commitLine, compareRuns, reportLines } from '../../../src/addons/harness-eval/compare.ts';
import type { RunSide } from '../../../src/addons/harness-eval/compare.ts';
import type { GraderResult } from '../../../src/addons/harness-eval/grade.ts';
import { attemptScore, graderStats, poolByHarness, rollup, ruleStats } from '../../../src/addons/harness-eval/rollup.ts';
import type { AttemptGrades } from '../../../src/addons/harness-eval/rollup.ts';

const grader = (id: string, pass: boolean | null, rules: string[], weight = 1): GraderResult => ({ id, type: 'check', rules, weight, pass, detail: '', costUsd: 0 });
const attempt = (n: number, ...graders: GraderResult[]): AttemptGrades => ({ case: 'c', n, graders });

test('an attempt score is the weighted pass share over graded graders, errors counted apart', () => {
	const score = attemptScore(attempt(1, grader('a', true, []), grader('b', false, [], 3), grader('c', null, [])));
	assert.deepEqual(score, { score: 0.25, graded: 2, errors: 1 });
	assert.equal(attemptScore(attempt(1, grader('a', null, []))).score, null);
	assert.deepEqual(attemptScore({ case: 'c', n: 1, graders: [], unfinished: true }), { score: null, graded: 0, errors: 1 });
});

test('grader stats count passes over graded and flag a grader that both passed and failed', () => {
	const attempts = [attempt(1, grader('a', true, []), grader('b', true, []), grader('d', null, [])), attempt(2, grader('a', false, []), grader('b', true, []))];
	const stats = Object.fromEntries(graderStats(attempts).map((stat) => [stat.key, stat]));
	assert.deepEqual(stats['c/a'], { key: 'c/a', passes: 1, graded: 2, errors: 0, flaky: true });
	assert.equal(stats['c/b']?.flaky, false);
	assert.deepEqual([stats['c/d']?.graded, stats['c/d']?.errors, stats['c/d']?.flaky], [0, 1, false]);
});

test('rule stats are weighted passes over the weighted total across every grader carrying the tag, skipping errors', () => {
	const attempts = [attempt(1, grader('a', true, ['rule:1', 'rule:2']), grader('b', false, ['rule:1'], 3), grader('c', null, ['rule:1'])), attempt(2, grader('a', true, ['rule:1']))];
	const stats = Object.fromEntries(ruleStats(attempts).map((stat) => [stat.tag, stat]));
	assert.deepEqual(stats['rule:1'], { tag: 'rule:1', passed: 2, total: 5, attempts: 2 });
	assert.deepEqual(stats['rule:2'], { tag: 'rule:2', passed: 1, total: 1, attempts: 1 });
});

test('rollup averages scores and counts unfinished attempts as errors', () => {
	const result = rollup([attempt(1, grader('a', true, ['t'])), attempt(2, grader('a', false, ['t'])), { case: 'c', n: 3, graders: [], unfinished: true }]);
	assert.deepEqual([result.attempts, result.unfinished, result.score, result.errors], [3, 1, 0.5, 1]);
});

test('runs are pooled only when they share a harness fingerprint', () => {
	const pooled = poolByHarness([
		{ id: 'r1', fingerprint: 'h1', attempts: [attempt(1, grader('a', true, []))] },
		{ id: 'r2', fingerprint: 'h2', attempts: [attempt(1, grader('a', false, []))] },
		{ id: 'r3', fingerprint: 'h1', attempts: [attempt(2, grader('a', true, []))] },
	]);
	assert.deepEqual([...pooled.keys()], ['h1', 'h2']);
	assert.equal(pooled.get('h1')?.length, 2);
});

test('pooled runs keep each attempt apart: two runs\' c/1 are two attempts of a rule', () => {
	const pooled = poolByHarness([
		{ id: 'r1', fingerprint: 'h1', attempts: [attempt(1, grader('a', true, ['rule:1']))] },
		{ id: 'r2', fingerprint: 'h1', attempts: [attempt(1, grader('a', false, ['rule:1'])), attempt(2, grader('a', true, ['rule:1']))] },
	]);
	const attempts = pooled.get('h1') ?? [];
	assert.deepEqual(attempts.map((entry) => entry.n), [1, 2, 3]);
	assert.deepEqual(ruleStats(attempts), [{ tag: 'rule:1', passed: 2, total: 3, attempts: 3 }]);
});

const attemptsWith = (passes: boolean[], rules: string[], id = 'g') => passes.map((pass, index) => attempt(index + 1, grader(id, pass, rules)));
const side = (id: string, attempts: AttemptGrades[], files: Record<string, string> = {}): RunSide => ({ id, harnessFiles: files, attempts });

test('compare reports moved rules above the margin, with counts, broke and fixed graders and the changed harness files', () => {
	const before = side('a', [...attemptsWith([true, true, true, true, false], ['rule:5'], 'one'), ...attemptsWith([false, false, false, true, true], ['playbook:4'], 'two')], { 'SKILL.md': 'x', 'same.md': 's' });
	const after = side('b', [...attemptsWith([false, false, true, false, false], ['rule:5'], 'one'), ...attemptsWith([true, true, true, true, true], ['playbook:4'], 'two')], { 'SKILL.md': 'y', 'same.md': 's', 'new.md': 'n' });
	const comparison = compareRuns(before, after, { margin: 20 });
	const byTag = Object.fromEntries(comparison.rules.map((rule) => [rule.tag, rule]));
	assert.equal(byTag['rule:5']?.verdict, 'down');
	assert.equal(byTag['playbook:4']?.verdict, 'up');
	assert.deepEqual(comparison.broke, ['c/one']);
	assert.deepEqual(comparison.fixed, ['c/two']);
	assert.deepEqual(comparison.changedHarnessFiles, ['SKILL.md', 'new.md']);
	assert.equal(commitLine(comparison), 'eval: playbook:4 2/5 -> 5/5, rule:5 4/5 -> 1/5 (n=10)');
});

test('a change inside the margin is the same, and one with fewer than 3 graded attempts on a side is noise', () => {
	const near = compareRuns(side('a', attemptsWith([true, true, true, true, false], ['t'])), side('b', attemptsWith([true, true, true, false, false], ['t'])), { margin: 30 });
	assert.equal(near.rules[0]?.verdict, 'same');
	const thin = compareRuns(side('a', attemptsWith([true, true], ['t'])), side('b', attemptsWith([false, false, false], ['t'])));
	assert.equal(thin.rules[0]?.verdict, 'noise');
	assert.equal(commitLine(thin), 'eval: no rule moved (n=3)');
	assert.equal(compareRuns(side('a', attemptsWith([true, true, true], ['t'])), side('b', attemptsWith([false, false, false], ['t']))).rules[0]?.verdict, 'down');
});

test('flaky graders are listed and the report puts rules whose source file changed first, naming the heading', () => {
	const before = side('a', attemptsWith([true, true, true], ['rule:1']), { 'skills/SKILL.md': '1', 'hooks.ts': '1' });
	const after = side('b', [...attemptsWith([true, false, true], ['rule:1'], 'flip'), ...attemptsWith([true, true, true], ['hook:remind'], 'steady')], { 'skills/SKILL.md': '1', 'hooks.ts': '2' });
	const comparison = compareRuns(before, after);
	assert.deepEqual(comparison.flaky, ['c/flip']);
	const lines = reportLines(comparison, (tag) => (tag === 'hook:remind' ? { file: 'hooks.ts', heading: 'Remind' } : { file: 'skills/SKILL.md', heading: '1. Ids' }));
	assert.ok(lines[0]?.startsWith('hook:remind') && lines[0].includes('source changed: hooks.ts, "Remind"'));
	assert.ok(lines.some((line) => line.startsWith('rule:1') && !line.includes('source changed')));
	assert.ok(lines.includes('flaky: c/flip'));
});
