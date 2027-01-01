// A task's spec as an edit gives it (--spec, or `spec` / `spec_file` in an apply file or a split's sub-tasks): a plain file name is a file
// in the plan's specs/ folder, as plan.json stores it. A value with a path is an .md file to bring in: it is copied to specs/<task>.md and
// that name is stored, so `plan.ts spec` and a peer's brief find it. Anything else with a path is refused before anything is written.

import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { writeFileAtomic } from '@agent-planner/core/storage/fs-safe.ts';
import { jsonObject } from '@agent-planner/core/storage/json-fields.ts';
import { type PlanOp, PlanEditError } from './plan-edit.ts';

/** One spec file an edit brings into the plan: copied from `from` to `to` (specs/<name>) when the edit is written. */
export type SpecCopy = { task: string; from: string; to: string; name: string };

const TASK_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/;
const SPEC_KEYS = ['spec', 'spec_file'] as const;

const hasPath = (value: string): boolean => /[\\/]/.test(value);

/** The name to store for one spec value, and the copy it needs (none for a plain name or a file already in specs/). */
function resolveSpec(value: string, task: unknown, { specsDir, cwd, wildcard }: SpecImportContext): { name: string; copy: SpecCopy | null } {
	if (!hasPath(value)) return { name: value, copy: null };
	if (wildcard) throw new PlanEditError(`task ${String(task)}: a wildcard task's spec is a file name, not a path (got "${value}")`);
	if (typeof task !== 'string' || !TASK_ID_RE.test(task)) throw new PlanEditError(`a spec given as a path ("${value}") needs a valid task id to name its copy`);
	const from = path.resolve(cwd, value);
	const isMarkdownFile = /\.md$/i.test(from) && existsSync(from) && statSync(from).isFile();
	if (!isMarkdownFile) throw new PlanEditError(`task ${task}: spec "${value}" is a path but not an existing .md file. Give a file name inside the plan's specs/ folder, or the path of an existing .md file to copy there.`);
	if (path.dirname(from) === path.resolve(specsDir)) return { name: path.basename(from), copy: null };
	const name = `${task}.md`;
	return { name, copy: { task, from, to: path.join(specsDir, name), name } };
}

export type SpecImportContext = { specsDir: string; cwd: string; wildcard: boolean };

/**
 * Rewrites every spec value with a path in the operations to the name it is stored under, and lists the copies that makes.
 * Reads only: the caller copies (copySpecFiles) once the edit is known to be valid, and not at all on a dry run.
 */
export function importSpecPaths(ops: readonly PlanOp[], context: SpecImportContext): { ops: PlanOp[]; copies: SpecCopy[] } {
	const copies: SpecCopy[] = [];
	// Returns the fields with each spec value that has a path replaced by its stored name; other fields are left as given.
	const rewrite = <T extends object>(fields: T, task: unknown): T => {
		let next = fields;
		for (const key of SPEC_KEYS) {
			const value: unknown = Reflect.get(fields, key);
			if (typeof value !== 'string') continue;
			const { name, copy } = resolveSpec(value, task, context);
			if (copy) copies.push(copy);
			if (name !== value) next = { ...next, [key]: name };
		}
		return next;
	};
	const rewritten = ops.map((op): PlanOp => {
		if (op.op === 'add' || op.op === 'edit') return rewrite(op, op.id);
		if (op.op === 'split' && Array.isArray(op.into)) {
			const into = op.into.map((part, i) => {
				const fields = jsonObject(part);
				return fields ? rewrite(fields, i === 0 ? op.id : fields.id) : part;
			});
			return { ...op, into };
		}
		return op;
	});
	return { ops: rewritten, copies };
}

/** Copies each spec file into the plan's specs/ folder (the edit was validated first). */
export function copySpecFiles(copies: readonly SpecCopy[]): void {
	for (const copy of copies) {
		mkdirSync(path.dirname(copy.to), { recursive: true });
		writeFileAtomic(copy.to, readFileSync(copy.from));
	}
}

/** The line a copy prints: written, or (dry run) what a write would do. */
export const describeSpecCopy = (copy: SpecCopy, dryRun: boolean | undefined): string =>
	`${dryRun ? '(on write: ' : ''}spec of task ${copy.task}: ${dryRun ? 'copies' : 'copied'} ${copy.from} to specs/${copy.name}, stored as "${copy.name}"${dryRun ? ')' : ''}`;
