// The note a main session keeps for whoever reads its state next (`remind.ts --note`): the resume doc after a compaction and the handoff card both
// carry it. Kept per owner in the runtime folder, so it follows a /clear.

import { mkdirSync } from 'node:fs';
import path from 'node:path';
import type { MainSessionOwner } from '../types/sessions.ts';
import { readJsonFile, writeFileAtomic } from './fs-safe.ts';
import { jsonObject } from './json-fields.ts';

const NOTE_MAX = 4000;

export const ownerSlug = (owner: MainSessionOwner): string => `${owner.kind}-${owner.id}`;

const notesFile = (stateDir: string) => path.join(stateDir, 'resume-notes.json');

/** The note the owner's main session keeps ('' for none). */
export function readResumeNote(stateDir: string, owner: MainSessionOwner): string {
	const entry = jsonObject(jsonObject(readJsonFile(notesFile(stateDir), {}))?.[ownerSlug(owner)]);
	return typeof entry?.text === 'string' ? entry.text : '';
}

/** Replaces the owner's note; an empty text clears it. */
export function writeResumeNote(stateDir: string, owner: MainSessionOwner, text: string, now: Date = new Date()): void {
	const notes = { ...(jsonObject(readJsonFile(notesFile(stateDir), {})) ?? {}) };
	const clean = text.trim().slice(0, NOTE_MAX);
	if (clean) notes[ownerSlug(owner)] = { text: clean, at: now.toISOString() };
	else delete notes[ownerSlug(owner)];
	mkdirSync(stateDir, { recursive: true });
	writeFileAtomic(notesFile(stateDir), `${JSON.stringify(notes, null, 2)}\n`);
}
