// Two runs side by side: per rule the before -> after counts, the graders that broke or got fixed, the flaky ones, and which harness files changed.
// A move counts only above the margin and with enough graded attempts on both sides; anything smaller is reported as noise.

import { graderStats, ruleStats, passPercent } from './rollup.ts';
import type { AttemptGrades, GraderStat, RuleStat } from './rollup.ts';
import type { RuleSource } from './rules.ts';

export const DEFAULT_MARGIN_POINTS = 20;
export const MIN_GRADED_ATTEMPTS = 3;

export interface RunSide {
	id: string;
	/** run.json's harness.files: path -> sha256. */
	harnessFiles: Record<string, string>;
	attempts: AttemptGrades[];
}

export type Verdict = 'up' | 'down' | 'same' | 'noise';

export interface RuleChange {
	tag: string;
	before: RuleStat | null;
	after: RuleStat | null;
	deltaPoints: number;
	verdict: Verdict;
}

export interface Comparison {
	rules: RuleChange[];
	broke: string[];
	fixed: string[];
	flaky: string[];
	changedHarnessFiles: string[];
	/** Attempts on the newer side. */
	attempts: number;
	margin: number;
}

function verdictOf(before: { points: number; attempts: number } | null, after: { points: number; attempts: number } | null, margin: number): { deltaPoints: number; verdict: Verdict } {
	if (!before || !after) return { deltaPoints: 0, verdict: 'noise' };
	const deltaPoints = after.points - before.points;
	if (before.attempts < MIN_GRADED_ATTEMPTS || after.attempts < MIN_GRADED_ATTEMPTS) return { deltaPoints, verdict: 'noise' };
	if (Math.abs(deltaPoints) < margin) return { deltaPoints, verdict: 'same' };
	return { deltaPoints, verdict: deltaPoints > 0 ? 'up' : 'down' };
}

const graderPoints = (stat: GraderStat | undefined) => (stat && stat.graded > 0 ? { points: (100 * stat.passes) / stat.graded, attempts: stat.graded } : null);

export function changedFilesBetween(before: Record<string, string>, after: Record<string, string>): string[] {
	return [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((file) => before[file] !== after[file]).sort();
}

export function compareRuns(a: RunSide, b: RunSide, { margin = DEFAULT_MARGIN_POINTS }: { margin?: number } = {}): Comparison {
	const beforeRules = new Map(ruleStats(a.attempts).map((stat) => [stat.tag, stat]));
	const afterRules = new Map(ruleStats(b.attempts).map((stat) => [stat.tag, stat]));
	const rules: RuleChange[] = [...new Set([...beforeRules.keys(), ...afterRules.keys()])].sort().map((tag) => {
		const before = beforeRules.get(tag) ?? null;
		const after = afterRules.get(tag) ?? null;
		const { deltaPoints, verdict } = verdictOf(before && { points: passPercent(before), attempts: before.attempts }, after && { points: passPercent(after), attempts: after.attempts }, margin);
		return { tag, before, after, deltaPoints, verdict };
	});

	const beforeGraders = new Map(graderStats(a.attempts).map((stat) => [stat.key, stat]));
	const afterStats = graderStats(b.attempts);
	const broke: string[] = [];
	const fixed: string[] = [];
	for (const stat of afterStats) {
		const { verdict } = verdictOf(graderPoints(beforeGraders.get(stat.key)), graderPoints(stat), margin);
		if (verdict === 'down') broke.push(stat.key);
		if (verdict === 'up') fixed.push(stat.key);
	}
	return {
		rules,
		broke,
		fixed,
		flaky: afterStats.filter((stat) => stat.flaky).map((stat) => stat.key),
		changedHarnessFiles: changedFilesBetween(a.harnessFiles, b.harnessFiles),
		attempts: b.attempts.length,
		margin,
	};
}

/** "8/10" for a rule's side: weighted passes over weighted total, rounded. */
export const countText = (stat: RuleStat | null): string => (stat ? `${Math.round(stat.passed)}/${Math.round(stat.total)}` : 'n/a');

/** One line for a commit message: the rules that moved, no case text. */
export function commitLine(comparison: Comparison): string {
	const moved = comparison.rules.filter((rule) => rule.verdict === 'up' || rule.verdict === 'down');
	const body = moved.length ? moved.map((rule) => `${rule.tag} ${countText(rule.before)} -> ${countText(rule.after)}`).join(', ') : 'no rule moved';
	return `eval: ${body} (n=${comparison.attempts})`;
}

/** Report lines, rules whose source file changed first (with the source heading), then the rest. */
export function reportLines(comparison: Comparison, sourceOf: (tag: string) => RuleSource | null): string[] {
	const changed = new Set(comparison.changedHarnessFiles);
	const entries = comparison.rules.map((rule) => {
		const source = sourceOf(rule.tag);
		return { rule, source, touched: source !== null && changed.has(source.file) };
	});
	entries.sort((x, y) => Number(y.touched) - Number(x.touched) || x.rule.tag.localeCompare(y.rule.tag));
	const lines = entries.map(({ rule, source, touched }) => {
		const where = touched && source ? ` [source changed: ${source.file}${source.heading ? `, "${source.heading}"` : ''}]` : '';
		const note = rule.verdict === 'noise' ? ' (noise: too few graded attempts)' : rule.verdict === 'same' ? ' (within margin)' : ` (${rule.verdict} ${Math.abs(Math.round(rule.deltaPoints))} points)`;
		return `${rule.tag} ${countText(rule.before)} -> ${countText(rule.after)}${note}${where}`;
	});
	if (comparison.broke.length) lines.push(`broke: ${comparison.broke.join(', ')}`);
	if (comparison.fixed.length) lines.push(`fixed: ${comparison.fixed.join(', ')}`);
	if (comparison.flaky.length) lines.push(`flaky: ${comparison.flaky.join(', ')}`);
	if (comparison.changedHarnessFiles.length) lines.push(`harness files changed: ${comparison.changedHarnessFiles.join(', ')}`);
	return lines;
}
