// Which handoffs this dashboard is carrying out: `.runtime/handoff-runs.json`, written only by the server on the user's click (the start route
// and the Complete retry). The runner acts on these records alone, never on a card it merely finds in the inbox, so a card file written by
// anything else starts nothing. `sent` names the last message claimed for typing, so no restart types it a second time.

import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { readJsonFile, withFileLock, writeFileAtomic } from '@agent-planner/core/storage/fs-safe.ts';
import { HANDOFF_LOCK } from '@agent-planner/core/integrations/handoff-write.ts';
import { jsonObject } from '@agent-planner/core/storage/json-fields.ts';
import type { HandoffSessionKind } from '@agent-planner/core/types/handoff.ts';

export interface HandoffRun {
	card: string;
	project: string;
	kind: HandoffSessionKind;
	/** The session the card hands over, as it was at the click. */
	oldSession: string;
	/** How the session is reached: a terminal or the chat engine (a Brainstorm session is always a chat). */
	engine: 'terminal' | 'chat';
	/** `<step>|<stepAt>` of the last message claimed for typing; '' for none. */
	sent: string;
	/** The key of the message the session is known to have taken (its transcript shows it, or the chat engine saw it taken); '' for none. */
	asked: string;
	/** The size of the old session's transcript when `sent` was claimed: only what follows it can show that message. */
	from: number;
	/** When the text on the card was filed, as this run saw it; '' until then. A message of the user's after it is not in the text. */
	textAt: string;
	/** When a running server last looked at it (ms). */
	seenAt: number;
}

const fileOf = (stateDir: string): string => path.join(stateDir, 'handoff-runs.json');

function isRun(value: unknown): value is HandoffRun {
	const run = jsonObject(value);
	return Boolean(run) && typeof run?.card === 'string' && typeof run.project === 'string' && (run.kind === 'main' || run.kind === 'brainstorm') && typeof run.oldSession === 'string' && (run.engine === 'terminal' || run.engine === 'chat') && typeof run.sent === 'string' && typeof run.asked === 'string' && typeof run.from === 'number' && typeof run.textAt === 'string' && typeof run.seenAt === 'number';
}

export const readRuns = (stateDir: string): HandoffRun[] => Object.values(jsonObject(readJsonFile(fileOf(stateDir), {})) ?? {}).filter(isRun);

/** Read, change and write under a lock. -> what `change` returns. */
function withRuns<T>(stateDir: string, change: (runs: Map<string, HandoffRun>) => T): T {
	mkdirSync(stateDir, { recursive: true });
	return withFileLock(path.join(stateDir, '.handoff-runs.lock'), () => {
		const runs = new Map(readRuns(stateDir).map((run) => [run.card, run]));
		const result = change(runs);
		writeFileAtomic(fileOf(stateDir), `${JSON.stringify(Object.fromEntries(runs), null, 2)}\n`);
		return result;
	}, HANDOFF_LOCK);
}

export const saveRun = (stateDir: string, run: HandoffRun): void => withRuns(stateDir, (runs) => void runs.set(run.card, run));
export const dropRun = (stateDir: string, card: string): void => withRuns(stateDir, (runs) => void runs.delete(card));
export const updateRun = (stateDir: string, card: string, fields: Partial<Pick<HandoffRun, 'seenAt' | 'asked' | 'textAt'>>): void =>
	withRuns(stateDir, (runs) => {
		const run = runs.get(card);
		if (run) runs.set(card, { ...run, ...fields });
	});

/** Claims the message of one step for typing. -> false when it was claimed already (or the run is gone): type nothing then. */
export const claimSend = (stateDir: string, card: string, key: string, from: number): boolean =>
	withRuns(stateDir, (runs) => {
		const run = runs.get(card);
		if (!run || run.sent === key) return false;
		runs.set(card, { ...run, sent: key, from });
		return true;
	});

/** Whether the project's Brainstorm session is handing over now: the user's messages to it wait, so none is lost with the old session. */
export const brainstormHandingOver = (stateDir: string, project: string): boolean => readRuns(stateDir).some((run) => run.kind === 'brainstorm' && run.project === project);
