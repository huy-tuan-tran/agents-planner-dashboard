// The worktree records of a dashboard: `<data folder>/worktrees.json`, one entry per worktree an agent made (specs/setup/worktrees.md, "Worktree
// lifecycle"). A reader accepts every older shape (a bare list, a single `ownerTask`, missing fields) and skips an entry with no usable path or
// branch (it is counted, and gone from the file at the next write). Writes hold one lock across the read and the write.

import { mkdirSync } from 'node:fs';
import path from 'node:path';
import type { WorktreeParentOwner, WorktreeRecord } from '../types/worktrees.ts';
import { readJsonCapped, withFileLock, writeFileAtomic } from './fs-safe.ts';
import { jsonObject, listField, objectFields, textField } from './json-fields.ts';

export const WORKTREE_RECORDS_FILE = 'worktrees.json';
const MAX_BYTES = 4 * 1024 * 1024;
const MAX_RECORDS = 2000;
const SLUG_RE = /^[a-z][a-z0-9-]{0,39}$/;

export const worktreeRecordsFile = (base: string): string => path.join(base, WORKTREE_RECORDS_FILE);

const textList = (value: unknown): string[] => listField(value).flatMap((item) => (typeof item === 'string' && item ? [item] : []));

/** One entry as stored, or null when it has no absolute path or no branch (so nothing could be checked against git). */
export function normalizeWorktreeRecord(raw: unknown): WorktreeRecord | null {
	const fields = jsonObject(raw);
	if (!fields) return null;
	const folder = textField(fields.path);
	const branch = textField(fields.branch);
	if (!path.isAbsolute(folder) || !branch) return null;
	const tasks = textList(fields.ownerTasks);
	if (!tasks.length && textField(fields.ownerTask)) tasks.push(textField(fields.ownerTask));
	const parent = objectFields(fields.parentOwner);
	const parentOwner: WorktreeParentOwner | null = parent && textField(parent.id) ? { kind: textField(parent.kind) || 'unknown', id: textField(parent.id), ...(textField(parent.task) && { task: textField(parent.task) }) } : null;
	const kind = textField(fields.ownerKind);
	const created = textField(fields.createdAt);
	const card = objectFields(fields.card);
	return {
		path: folder,
		branch,
		repo: textField(fields.repo),
		scope: textField(fields.scope) || textField(fields.ownerPlan),
		ownerTasks: tasks,
		ownerKind: SLUG_RE.test(kind) ? kind : 'unknown',
		ownerSession: textField(fields.ownerSession),
		parentOwner,
		baseCommit: /^[0-9a-f]{40}$/.test(textField(fields.baseCommit)) ? textField(fields.baseCommit) : '',
		...(fields.ownCommit === true && { ownCommit: true }),
		...(/^[0-9a-f]{32}$/.test(textField(fields.token)) && { token: textField(fields.token) }),
		via: fields.via === 'orca' ? 'orca' : 'git',
		lock: typeof fields.lock === 'string' && fields.lock ? fields.lock : null,
		createdAt: created,
		lastSeen: textField(fields.lastSeen) || created,
		...(card && textField(card.id) && { card: { id: textField(card.id), at: textField(card.at), reason: textField(card.reason) } }),
	};
}

/** Every readable record and how many entries could not be read. A missing or unreadable file is an empty list. */
export function readWorktreeRecords(base: string): { records: WorktreeRecord[]; skipped: number } {
	const { value } = readJsonCapped(worktreeRecordsFile(base), MAX_BYTES);
	const entries = Array.isArray(value) ? value : listField(jsonObject(value)?.worktrees);
	const records = entries.slice(0, MAX_RECORDS).map(normalizeWorktreeRecord);
	return { records: records.filter((record): record is WorktreeRecord => record !== null), skipped: records.filter((record) => record === null).length + Math.max(0, entries.length - MAX_RECORDS) };
}

/** Read, change and write the records under one lock; `change` returns the new list, or null to leave the file as it is. Returns what it returned. */
export function updateWorktreeRecords(base: string, change: (records: WorktreeRecord[]) => WorktreeRecord[] | null): WorktreeRecord[] {
	const file = worktreeRecordsFile(base);
	mkdirSync(base, { recursive: true });
	return withFileLock(`${file}.lock`, () => {
		const current = readWorktreeRecords(base).records;
		const next = change(current);
		if (next === null) return current;
		writeFileAtomic(file, `${JSON.stringify({ version: 1, worktrees: next }, null, 2)}\n`);
		return next;
	});
}
