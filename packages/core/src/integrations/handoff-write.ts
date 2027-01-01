// The only writer of a handoff card: creates it in the project's inbox and moves it through domain/handoff.ts's steps, for handoff.ts and the
// server. Every change holds the project's handoff lock across the read and the write, so of two callers asking for the same step only one is told
// `changed`, and the state is on the card, so a restart loses nothing. Each change writes one trace line.
// Who may call what is the caller's to check (handoffCallerRefusal); this file only holds the steps.

import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { advanceHandoff, handoffNotPickedUp, isHandoffUnfinished } from '../domain/handoff.ts';
import { appendTraceEvent, newTraceId } from '../domain/trace.ts';
import { withFileLock } from '../storage/fs-safe.ts';
import { HANDOFF_NOTE_MAX } from '../storage/handoff-fields.ts';
import { projectDir, projectScope } from '../storage/locations.ts';
import { createPendingStore } from '../storage/pending-store.ts';
import { listProjectIds } from '../storage/projects.ts';
import type { Handoff, HandoffEvent, HandoffSessionKind } from '../types/handoff.ts';
import type { ItemStatus, LocatedItem } from '../types/review-items.ts';
import { HANDOFF_FACTS_HEADING, handoffFacts, delegatedSessions, delegatedTaskRefs, projectTasks } from './handoff-facts.ts';

/** The longest text a session may file, in characters. */
export const HANDOFF_TEXT_MAX = 60_000;

export interface HandoffRef {
	/** The data folder. */
	base: string;
	project: string;
	id: string;
}

/** Who makes a change, for its trace line. */
export interface HandoffActor {
	actor: 'agent' | 'daemon' | 'user';
	session: string | null;
}

export interface HandoffCard {
	project: string;
	id: string;
	title: string;
	trace: string;
	status: ItemStatus;
	body: string;
	handoff: Handoff;
}

export type HandoffResult = { ok: true; changed: boolean; card: HandoffCard } | { ok: false; status: 400 | 404 | 409 | 413; error: string; notPickedUp?: string[] };

const storeOf = (base: string, project: string) => createPendingStore({ root: projectDir(base, project), useDb: false });

const cardOf = (project: string, item: LocatedItem): HandoffCard | null =>
	item.kind === 'handoff' && item.handoff ? { project, id: item.id, title: item.title, trace: item.trace, status: item.status, body: item.body, handoff: item.handoff } : null;

/** The card wherever it is (an archived one is `done`), or null. */
export function readHandoffCard({ base, project, id }: HandoffRef): HandoffCard | null {
	const item = storeOf(base, project).readItem(id);
	return item ? cardOf(project, item) : null;
}

/** Every handoff card of this id on the dashboard, with no project named (an id names its project, so more than one is a hand-made file). */
export const findHandoffCards = (base: string, id: string): HandoffCard[] => listProjectIds(base).flatMap((project) => readHandoffCard({ base, project, id }) ?? []);

/** The project's unfinished handoff of this kind, or null: what a restarted server reads to carry on. */
export function liveHandoffCard(base: string, project: string, kind: HandoffSessionKind): HandoffCard | null {
	for (const item of storeOf(base, project).scan()) {
		const card = cardOf(project, item);
		if (card && card.handoff.kind === kind && isHandoffUnfinished(card.handoff)) return card;
	}
	return null;
}

/** A handoff's writes take milliseconds: a lock older than this was left by a process that was stopped inside one, and must not fail the handoff. */
export const HANDOFF_LOCK = { staleMs: 3000, timeoutMs: 8000 };

function locked<T>(base: string, project: string, work: () => T): T {
	const folder = projectDir(base, project);
	mkdirSync(folder, { recursive: true });
	return withFileLock(path.join(folder, '.handoff.lock'), work, HANDOFF_LOCK);
}

function trace(ref: HandoffRef, card: { trace: string }, by: HandoffActor, action: string, detail: string): void {
	appendTraceEvent(projectDir(ref.base, ref.project), { trace: card.trace || newTraceId(), plan: projectScope(ref.project), actor: by.actor, session: by.session, action, target: `pending:${ref.id}`, detail: detail.slice(0, 190) });
}

export interface CreateHandoffRequest {
	base: string;
	project: string;
	kind: HandoffSessionKind;
	oldSession: string;
	/** The trace of the card; a new one when absent. */
	trace?: string;
	/** The runtime folder that holds the session registry; the data folder's `.runtime` when absent. */
	stateDir?: string;
	now?: Date;
}

/** Files the card (`requested`), or answers the unfinished one of this kind with `changed: false`: a project hands a session over once at a time. */
export function createHandoff(request: CreateHandoffRequest, by: HandoffActor): HandoffResult {
	const { base, project, kind, oldSession, stateDir = path.join(base, '.runtime'), now = new Date() } = request;
	if (!/^[A-Za-z0-9._:-]{1,64}$/.test(oldSession)) return { ok: false, status: 400, error: 'the session handed over needs a valid session id' };
	return locked(base, project, () => {
		const live = liveHandoffCard(base, project, kind);
		if (live) return { ok: true, changed: false, card: live };
		// A delegated session's running tasks stay its own: the new session neither saves nor restarts them.
		const delegated = delegatedTaskRefs(delegatedSessions(base, stateDir, project));
		const tasks = kind === 'main' ? [...projectTasks(base, project)].filter(([ref, task]) => task.status === 'running' && !delegated.has(ref)).map(([ref]) => ref) : [];
		const handoff: Handoff = { kind, oldSession, newSession: '', state: { step: 'requested' }, stepAt: now.toISOString(), note: '', textSource: '', tasks };
		const session = kind === 'main' ? 'main session' : 'Brainstorm session';
		const id = storeOf(base, project).addItem({ kind: 'handoff', title: `Refresh of the ${session} (${project})`, body: `The ${session} of project ${project} is handing over to a fresh one. Its text is not written yet.`, trace: request.trace ?? newTraceId(), session: 'dashboard-server', handoff });
		const card = readHandoffCard({ base, project, id });
		if (!card) throw new Error('the handoff card could not be read back');
		trace({ base, project, id }, card, by, 'handoff.create', `${session} ${oldSession.slice(0, 8)}${tasks.length ? `, running: ${tasks.join(', ')}` : ''}`);
		return { ok: true, changed: true, card };
	});
}

const notFound = (id: string): HandoffResult => ({ ok: false, status: 404, error: `no handoff card ${id}` });

/** Writes the card's fields (and body), then reads it back. */
function save(ref: HandoffRef, handoff: Handoff, body?: string): HandoffResult {
	if (!storeOf(ref.base, ref.project).updateHandoff(ref.id, { handoff, ...(body === undefined ? {} : { body }) })) return { ok: false, status: 413, error: `the handoff card ${ref.id} could not be written (is it still in pending review, and under the size cap?)` };
	const card = readHandoffCard(ref);
	return card ? { ok: true, changed: true, card } : notFound(ref.id);
}

/** A step the server takes (`ask`, `clear`, `reask`, `cleared`, `fail`, `retry`) or a session's `fail`. The other events have their own functions. */
export function advanceHandoffCard(ref: HandoffRef, event: Exclude<HandoffEvent, { type: 'write' | 'take' | 'finish' }>, by: HandoffActor, now = new Date()): HandoffResult {
	return locked(ref.base, ref.project, () => {
		const card = readHandoffCard(ref);
		if (!card) return notFound(ref.id);
		const next = advanceHandoff(card.handoff.state, event);
		if (!next.ok) return { ok: false, status: 409, error: next.error };
		if (!next.changed) return { ok: true, changed: false, card };
		const result = save(ref, { ...card.handoff, state: next.state, stepAt: now.toISOString() });
		if (result.ok) trace(ref, card, by, `handoff.${event.type}`, event.type === 'fail' ? `failed at ${event.step}: ${event.why}` : `now ${next.state.step}`);
		return result;
	});
}

export interface WriteHandoffRequest {
	ref: HandoffRef;
	/** The runtime folder, where the saved note is. */
	stateDir: string;
	/** The session's own text; null when it could not write any, so the card holds the facts and the last note only. */
	text: string | null;
	/** More for the dashboard's part, under the facts (the Brainstorm chat's last messages, word for word). */
	addition?: string;
	now?: Date;
}

const NOTHING_WRITTEN = '## The old session wrote nothing\n\nIt did not write a handoff, so this card holds only what the dashboard can read and the last note the session saved.';

/** Puts the text and the facts on the card (`written`). The same text again changes nothing; another text replaces it until the old conversation is ended. */
export function writeHandoff({ ref, stateDir, text, addition = '', now = new Date() }: WriteHandoffRequest, by: HandoffActor): HandoffResult {
	const own = text?.replace(/\r\n/g, '\n').trim();
	if (own !== undefined && !own) return { ok: false, status: 400, error: 'the handoff text is empty: write it, then run the command again' };
	if (own !== undefined && own.length > HANDOFF_TEXT_MAX) return { ok: false, status: 413, error: `the handoff text is ${own.length} characters, over the ${HANDOFF_TEXT_MAX} allowed: keep what changes the next step and point at the rest` };
	return locked(ref.base, ref.project, () => {
		const card = readHandoffCard(ref);
		if (!card) return notFound(ref.id);
		const { handoff } = card;
		// A session asked again may answer with the same text: that files it anew, so it moves on.
		const awaited = handoff.state.step === 'requested' || handoff.state.step === 'writing';
		if (!awaited && own !== undefined && handoff.textSource === 'session' && card.body.startsWith(`${own}\n\n${HANDOFF_FACTS_HEADING}`)) return { ok: true, changed: false, card };
		const next = advanceHandoff(handoff.state, { type: 'write' });
		if (!next.ok) return { ok: false, status: 409, error: next.error };
		// The fallback never replaces what was written already.
		if (own === undefined && !next.changed) return { ok: true, changed: false, card };
		// The session wrote earlier and was asked again for a newer text: the facts alone never stand in for that answer.
		if (own === undefined && handoff.textSource === 'session') return { ok: false, status: 409, error: 'the session was asked to bring its text up to date and did not' };
		const facts = handoffFacts({ base: ref.base, stateDir, project: ref.project, kind: handoff.kind, cardId: ref.id, tasks: handoff.tasks, now });
		const body = [own ?? NOTHING_WRITTEN, facts, addition.trim()].filter(Boolean).join('\n\n');
		const result = save(ref, { ...handoff, state: next.state, stepAt: now.toISOString(), textSource: own === undefined ? 'facts' : 'session' }, body);
		const said = own === undefined ? 'facts and the last note only' : `text of the session, ${own.length} characters`;
		if (result.ok) trace(ref, card, by, 'handoff.write', said);
		return result;
	});
}

/** The new session confirms it took over, with its note. The same session and note again change nothing. */
export function takeHandoff(ref: HandoffRef, { session, note }: { session: string; note: string }, by: HandoffActor, now = new Date()): HandoffResult {
	const clean = note.replace(/\s+/g, ' ').trim().slice(0, HANDOFF_NOTE_MAX);
	if (!clean) return { ok: false, status: 400, error: 'the note is empty: say what you took over, what you restart and what you do next' };
	return locked(ref.base, ref.project, () => {
		const card = readHandoffCard(ref);
		if (!card) return notFound(ref.id);
		const { handoff } = card;
		// The session that took over may run `take` again after `done` closed the card.
		if (handoff.state.step === 'done' && handoff.newSession === session) return { ok: true, changed: false, card };
		const next = advanceHandoff(handoff.state, { type: 'take' });
		if (!next.ok) return { ok: false, status: 409, error: next.error };
		if (!next.changed && handoff.newSession === session && handoff.note === clean) return { ok: true, changed: false, card };
		const result = save(ref, { ...handoff, state: next.state, stepAt: next.changed ? now.toISOString() : handoff.stepAt, newSession: session, note: clean });
		if (result.ok) trace(ref, card, by, 'handoff.take', `${session.slice(0, 8)}: ${clean}`);
		return result;
	});
}

/** What keeps `finishHandoff` from closing the card now (empty: nothing). */
export function handoffLeftToPickUp(ref: HandoffRef): string[] {
	const card = readHandoffCard(ref);
	if (!card) return [];
	const tasks = projectTasks(ref.base, ref.project);
	return handoffNotPickedUp(card.handoff, (taskRef) => tasks.get(taskRef)?.status);
}

/** Closes and archives the card once everything on it is picked up (`handed-over`). On an archived one it changes nothing. */
export function finishHandoff(ref: HandoffRef, by: HandoffActor, now = new Date()): HandoffResult {
	return locked(ref.base, ref.project, () => {
		const card = readHandoffCard(ref);
		if (!card) return notFound(ref.id);
		if (card.handoff.state.step === 'done') return { ok: true, changed: false, card };
		const left = handoffLeftToPickUp(ref);
		if (left.length) return { ok: false, status: 409, error: `not picked up yet:\n${left.map((line) => `  - ${line}`).join('\n')}`, notPickedUp: left };
		const next = advanceHandoff(card.handoff.state, { type: 'finish' });
		if (!next.ok) return { ok: false, status: 409, error: next.error };
		const archived = storeOf(ref.base, ref.project).archiveHandoff(ref.id, { handoff: { ...card.handoff, state: next.state, stepAt: now.toISOString() }, reason: `taken over by ${card.handoff.newSession.slice(0, 8)}` });
		if (!archived.ok) return { ok: false, status: 409, error: archived.error };
		trace(ref, card, by, 'handoff.done', `picked up by ${card.handoff.newSession.slice(0, 8)}`);
		const done = readHandoffCard(ref);
		return done ? { ok: true, changed: true, card: done } : notFound(ref.id);
	});
}
