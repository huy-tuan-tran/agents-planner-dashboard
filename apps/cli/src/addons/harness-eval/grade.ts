// Grades one finished attempt: each check grader runs its function (a case's checks.ts or a builtin), each llm grader asks the injected judge.
// A check that throws or a judge call that fails is an error (pass: null), never a failed claim: the harness rule is not blamed for a broken grader.

import { existsSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { BUILTIN_CHECKS } from './builtin-checks.ts';
import type { CheckResult } from './builtin-checks.ts';
import type { CaseGrader, CheckRef, EvalCase } from './case-format.ts';
import type { CheckContext } from './check-context.ts';
import type { EvidenceFile, Judge } from './judge.ts';
import type { Transcript } from './check-context.ts';
import { errorMessage } from '@agent-planner/core/storage/fs-safe.ts';

export interface GraderResult {
	id: string;
	type: 'check' | 'llm';
	rules: string[];
	weight: number;
	/** true / false, or null when the grader itself failed (an error). */
	pass: boolean | null;
	detail: string;
	costUsd: number;
}

export interface GradeAttemptInput {
	case: EvalCase;
	context: CheckContext;
	transcript: Transcript;
	judge: Judge;
	/** `regrade --checks-only`: each llm grader's stored judgement by grader id, reused instead of asking the judge again. */
	keptJudgements?: ReadonlyMap<string, GraderResult>;
}

function normalizeCheckResult(value: unknown): CheckResult {
	if (typeof value === 'boolean') return { pass: value, detail: '' };
	if (value !== null && typeof value === 'object' && typeof (value as CheckResult).pass === 'boolean') {
		const { pass, detail } = value as CheckResult;
		return { pass, detail: typeof detail === 'string' ? detail : '' };
	}
	throw new Error('a check must return a boolean or {pass, detail}');
}

/** Runs a case's check function (`checks.ts#fn`). Throws when it cannot run. */
async function runCheckRef(caseDir: string, check: CheckRef, context: CheckContext): Promise<CheckResult> {
	const mod: unknown = await import(pathToFileURL(path.join(caseDir, check.file)).href);
	const fn = (mod as Record<string, unknown>)[check.fn];
	if (typeof fn !== 'function') throw new Error(`${check.file} exports no function ${check.fn}`);
	return normalizeCheckResult(await fn(context));
}

async function runCheck(evalCase: EvalCase, grader: CaseGrader, context: CheckContext): Promise<CheckResult> {
	const check = grader.check;
	if (!check) throw new Error('no check configured');
	if ('builtin' in check) {
		const fn = BUILTIN_CHECKS[check.builtin];
		if (!fn) throw new Error(`unknown builtin check ${check.builtin}`);
		return fn(context);
	}
	return runCheckRef(evalCase.dir, check, context);
}

function walk(dir: string, base: string): string[] {
	return readdirSync(dir).flatMap((name) => {
		const full = path.join(dir, name);
		const relative = path.relative(base, full).split(path.sep).join('/');
		return statSync(full).isDirectory() ? walk(full, base) : [relative];
	});
}

/** The evidence files of an outcome or trace judgement: what the session changed (before and after), plus the grader's `files` globs. */
export function evidenceFiles(context: CheckContext, globs: string[]): EvidenceFile[] {
	const paths = new Set(context.changedFiles);
	if (globs.length && existsSync(context.dataDir)) {
		const matchers = globs.map((glob) => new Bun.Glob(glob));
		for (const relative of walk(context.dataDir, context.dataDir)) if (matchers.some((matcher) => matcher.match(relative))) paths.add(relative);
	}
	return [...paths].sort().map((relative) => ({ path: relative, before: context.fileBefore(relative), after: context.file(relative) }));
}

async function gradeOne(input: GradeAttemptInput, grader: CaseGrader): Promise<GraderResult> {
	const base = { id: grader.id, type: grader.type, rules: grader.rules, weight: grader.weight };
	if (grader.type === 'check') {
		try {
			const result = await runCheck(input.case, grader, input.context);
			return { ...base, pass: result.pass, detail: result.detail, costUsd: 0 };
		} catch (err) {
			return { ...base, pass: null, detail: `check failed to run: ${errorMessage(err)}`, costUsd: 0 };
		}
	}
	if (input.keptJudgements) {
		const kept = input.keptJudgements.get(grader.id);
		return kept ? { ...kept, ...base } : { ...base, pass: null, detail: 'not judged: regrade --checks-only reuses stored judgements and this grader has none', costUsd: 0 };
	}
	try {
		const result = await input.judge({
			claim: grader.claim,
			expectedOutcome: input.case.expectedOutcome,
			focus: grader.focus,
			files: grader.focus === 'final' ? [] : evidenceFiles(input.context, grader.files),
			toolCalls: input.transcript.toolCalls,
			finalMessage: input.transcript.finalMessage,
		});
		return result.ok ? { ...base, pass: result.pass, detail: result.reason, costUsd: result.costUsd ?? 0 } : { ...base, pass: null, detail: `judge failed: ${result.reason}`, costUsd: result.costUsd ?? 0 };
	} catch (err) {
		return { ...base, pass: null, detail: `judge failed: ${errorMessage(err)}`, costUsd: 0 };
	}
}

export async function gradeAttempt(input: GradeAttemptInput): Promise<{ graders: GraderResult[] }> {
	const graders: GraderResult[] = [];
	for (const grader of input.case.graders) graders.push(await gradeOne(input, grader));
	return { graders };
}
