// The numbers a run reports: an attempt's weighted pass share, each grader's passes across attempts, each rule tag's weighted passes.
// A grader that errored (pass: null) is counted apart and left out of every share, so a broken grader never lowers a rule's rate.

import type { GraderResult } from './grade.ts';

export interface AttemptGrades {
	case: string;
	n: number;
	graders: GraderResult[];
	/** The attempt did not finish (no grades): it counts as one error, not as failed graders. */
	unfinished?: boolean;
	/** Never launched (the usage limit stopped the queue): no error, no score, left out of every share. */
	notStarted?: boolean;
}

export interface AttemptScore {
	/** Weighted pass share over graded graders (0 to 1), or null when none was graded. */
	score: number | null;
	graded: number;
	errors: number;
}

export function attemptScore(attempt: AttemptGrades): AttemptScore {
	const graded = attempt.graders.filter((grader) => grader.pass !== null);
	const total = graded.reduce((sum, grader) => sum + grader.weight, 0);
	const passed = graded.filter((grader) => grader.pass).reduce((sum, grader) => sum + grader.weight, 0);
	const errors = attempt.graders.length - graded.length + (attempt.unfinished ? 1 : 0);
	return { score: total > 0 ? passed / total : null, graded: graded.length, errors };
}

export interface GraderStat {
	key: string;
	passes: number;
	graded: number;
	errors: number;
	flaky: boolean;
}

export const graderKey = (caseName: string, graderId: string): string => `${caseName}/${graderId}`;

/** Per grader across attempts. Flaky means it passed in some graded attempts and failed in others. */
export function graderStats(attempts: AttemptGrades[]): GraderStat[] {
	const stats = new Map<string, GraderStat>();
	for (const attempt of attempts) {
		for (const grader of attempt.graders) {
			const key = graderKey(attempt.case, grader.id);
			const stat = stats.get(key) ?? { key, passes: 0, graded: 0, errors: 0, flaky: false };
			if (grader.pass === null) stat.errors++;
			else {
				stat.graded++;
				if (grader.pass) stat.passes++;
			}
			stats.set(key, stat);
		}
	}
	return [...stats.values()].map((stat) => ({ ...stat, flaky: stat.passes > 0 && stat.passes < stat.graded })).sort((a, b) => a.key.localeCompare(b.key));
}

export interface RuleStat {
	tag: string;
	/** Weighted passes and weighted total over every graded grader carrying the tag. */
	passed: number;
	total: number;
	/** How many attempts had at least one graded grader with the tag. */
	attempts: number;
}

export function ruleStats(attempts: AttemptGrades[]): RuleStat[] {
	const stats = new Map<string, RuleStat & { seen: Set<string> }>();
	for (const attempt of attempts) {
		for (const grader of attempt.graders) {
			if (grader.pass === null) continue;
			for (const tag of grader.rules) {
				const stat = stats.get(tag) ?? { tag, passed: 0, total: 0, attempts: 0, seen: new Set<string>() };
				stat.total += grader.weight;
				if (grader.pass) stat.passed += grader.weight;
				stat.seen.add(`${attempt.case}/${attempt.n}`);
				stats.set(tag, stat);
			}
		}
	}
	return [...stats.values()].map(({ seen, ...stat }) => ({ ...stat, attempts: seen.size })).sort((a, b) => a.tag.localeCompare(b.tag));
}

export const passPercent = (stat: Pick<RuleStat, 'passed' | 'total'>): number => (stat.total > 0 ? (100 * stat.passed) / stat.total : 0);

export interface RunGrades {
	id: string;
	/** The harness fingerprint: runs with the same one measured the same harness and may be pooled. */
	fingerprint: string;
	attempts: AttemptGrades[];
}

/**
 * Attempts of every run that shares a harness fingerprint, pooled.
 * Each attempt is renumbered within its case, because ruleStats tells attempts apart by case and number and every run starts at 1.
 */
export function poolByHarness(runs: RunGrades[]): Map<string, AttemptGrades[]> {
	const pooled = new Map<string, AttemptGrades[]>();
	for (const run of runs) {
		const attempts = pooled.get(run.fingerprint) ?? [];
		for (const attempt of run.attempts.filter((entry) => !entry.notStarted)) attempts.push({ ...attempt, n: attempts.filter((earlier) => earlier.case === attempt.case).length + 1 });
		pooled.set(run.fingerprint, attempts);
	}
	return pooled;
}

export interface Rollup {
	attempts: number;
	unfinished: number;
	/** Attempts never launched because of the usage limit; they are not in `unfinished` or `errors`. */
	notStarted: number;
	/** Mean of the attempt scores that have one, or null. */
	score: number | null;
	errors: number;
	graders: GraderStat[];
	rules: RuleStat[];
}

export function rollup(attempts: AttemptGrades[]): Rollup {
	const scores = attempts.map(attemptScore);
	const scored = scores.flatMap((entry) => (entry.score === null ? [] : [entry.score]));
	return {
		attempts: attempts.length,
		unfinished: attempts.filter((attempt) => attempt.unfinished).length,
		notStarted: attempts.filter((attempt) => attempt.notStarted).length,
		score: scored.length ? scored.reduce((sum, value) => sum + value, 0) / scored.length : null,
		errors: scores.reduce((sum, entry) => sum + entry.errors, 0),
		graders: graderStats(attempts),
		rules: ruleStats(attempts),
	};
}
