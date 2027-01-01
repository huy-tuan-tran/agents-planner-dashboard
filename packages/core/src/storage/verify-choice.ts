// A plan's verify request: the user's Verify the result click on a root plan that has no verify task yet (plans/<id>/verify-choice.json).
// The server's guarded route is the file's only writer; the hooks and plans.ts only read it. "add" asks the main session to add a verify task;
// Undo removes the file. An old file holding "skip" (a choice this code no longer takes) reads as no request.

import { existsSync, rmSync } from 'node:fs';
import path from 'node:path';
import { readJsonFile, writeFileAtomic } from './fs-safe.ts';
import { objectFields } from './json-fields.ts';

export type VerifyChoice = 'add';

export interface VerifyChoiceRecord {
	choice: VerifyChoice;
	at: string;
}

export const VERIFY_CHOICE_FILE = 'verify-choice.json';

export const isVerifyChoice = (value: unknown): value is VerifyChoice => value === 'add';

/** The plan folder's choice, or null when the user has not chosen (or the file holds anything else). */
export function readVerifyChoice(planDir: string): VerifyChoiceRecord | null {
	const fields = objectFields(readJsonFile(path.join(planDir, VERIFY_CHOICE_FILE)));
	if (!fields || !isVerifyChoice(fields.choice)) return null;
	return { choice: fields.choice, at: typeof fields.at === 'string' ? fields.at : '' };
}

/** Records the user's choice; null (Undo) removes it. */
export function writeVerifyChoice(planDir: string, choice: VerifyChoice | null, now: Date = new Date()): VerifyChoiceRecord | null {
	const file = path.join(planDir, VERIFY_CHOICE_FILE);
	if (choice === null) {
		if (existsSync(file)) rmSync(file);
		return null;
	}
	const record: VerifyChoiceRecord = { choice, at: now.toISOString() };
	writeFileAtomic(file, `${JSON.stringify(record, null, 2)}\n`);
	return record;
}
