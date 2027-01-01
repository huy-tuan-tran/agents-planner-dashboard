// The results folder of one run, skills/agent-planner/evals/_runs/<stamp>-<variant>-<sha>/:
//   run.json            the run's setup and its attempts, written up front (an attempt that never finishes stays "pending" and counts as an error)
//   <case>/<n>/grades.json   one attempt's grader results
//   summary.json        the roll-up, written at the end

import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { GraderResult } from './grade.ts';
import { rollup } from './rollup.ts';
import type { AttemptGrades, Rollup } from './rollup.ts';
import { readJsonFile } from '@agent-planner/core/storage/fs-safe.ts';

export const RUN_SCHEMA = 1;
/** `not-started`: never launched because an earlier attempt ended on the account's usage limit (`RunFile.usageLimit`); not an error, and left out of every score. */
export type AttemptStatus = 'pending' | 'running' | 'done' | 'error' | 'not-started';

export interface RunAttempt {
	case: string;
	n: number;
	sandbox: string;
	sessionId: string;
	status: AttemptStatus;
}

export interface RunFile {
	schema: typeof RUN_SCHEMA;
	id: string;
	variant: string;
	harness: { sha: string; dirty: boolean; fingerprint: string; files: Record<string, string> };
	model: string;
	runs: number;
	cases: string[];
	attempts: RunAttempt[];
	costUsd: number;
	/** `run --ticket <item>`: the approved improvement ticket this run is for. */
	ticket?: string;
	/** The usage limit that stopped the launch queue: the attempt it ended and its message. */
	usageLimit?: { attempt: string; message: string; resetsAt: string | null };
}

export interface GradesFile {
	graders: GraderResult[];
}

export interface SummaryFile extends Rollup {
	schema: typeof RUN_SCHEMA;
	id: string;
	costUsd: number;
}

export const runId = (stamp: string, variant: string, sha: string): string => `${stamp}-${variant}-${sha}`;
export const runDir = (evalsDir: string, id: string): string => path.join(evalsDir, '_runs', id);
export const attemptDir = (dir: string, caseName: string, n: number): string => path.join(dir, caseName, String(n));

function writeJson(file: string, value: unknown): void {
	mkdirSync(path.dirname(file), { recursive: true });
	writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

export const writeRun = (dir: string, run: RunFile): void => writeJson(path.join(dir, 'run.json'), run);

export function readRun(dir: string): RunFile | null {
	const value = readJsonFile(path.join(dir, 'run.json')) as Partial<RunFile> | null;
	if (!value || value.schema !== RUN_SCHEMA || typeof value.id !== 'string' || !value.harness || !Array.isArray(value.attempts)) return null;
	return value as RunFile;
}

/** Records one attempt's new status (and session id or sandbox) in run.json. */
export function updateAttempt(dir: string, caseName: string, n: number, change: Partial<Pick<RunAttempt, 'status' | 'sessionId' | 'sandbox'>>): void {
	const run = readRun(dir);
	const attempt = run?.attempts.find((entry) => entry.case === caseName && entry.n === n);
	if (!run || !attempt) throw new Error(`no attempt ${caseName}/${n} in ${dir}/run.json`);
	Object.assign(attempt, change);
	writeRun(dir, run);
}

export const writeGrades = (dir: string, caseName: string, n: number, grades: GradesFile): void => writeJson(path.join(attemptDir(dir, caseName, n), 'grades.json'), grades);

export function readGrades(dir: string, caseName: string, n: number): GradesFile | null {
	const value = readJsonFile(path.join(attemptDir(dir, caseName, n), 'grades.json')) as Partial<GradesFile> | null;
	return value && Array.isArray(value.graders) ? (value as GradesFile) : null;
}

/** Every recorded attempt as grades: one without a grades file (or not "done") is unfinished, which counts as an error. */
export function loadRunGrades(dir: string): AttemptGrades[] {
	const run = readRun(dir);
	if (!run) return [];
	return run.attempts.map((attempt) => {
		if (attempt.status === 'not-started') return { case: attempt.case, n: attempt.n, graders: [], notStarted: true };
		const grades = attempt.status === 'done' ? readGrades(dir, attempt.case, attempt.n) : null;
		return grades ? { case: attempt.case, n: attempt.n, graders: grades.graders } : { case: attempt.case, n: attempt.n, graders: [], unfinished: true };
	});
}

export function buildSummary(run: RunFile, attempts: AttemptGrades[]): SummaryFile {
	const costUsd = run.costUsd + attempts.reduce((sum, attempt) => sum + attempt.graders.reduce((inner, grader) => inner + grader.costUsd, 0), 0);
	return { schema: RUN_SCHEMA, id: run.id, costUsd, ...rollup(attempts) };
}

export const writeSummary = (dir: string, summary: SummaryFile): void => writeJson(path.join(dir, 'summary.json'), summary);

export function readSummary(dir: string): SummaryFile | null {
	const value = readJsonFile(path.join(dir, 'summary.json')) as Partial<SummaryFile> | null;
	return value && value.schema === RUN_SCHEMA && Array.isArray(value.rules) ? (value as SummaryFile) : null;
}

export const hasRun = (evalsDir: string, id: string): boolean => existsSync(path.join(runDir(evalsDir, id), 'run.json'));
