// The "all done" trigger of the session summary (specs/addons/autopilot.md, "The session summary"): while the user's autopilot switch is on and the
// project has no open task left, the Stop hook files one Session summary card, once per all-done state. The state is keyed on the newest task change
// and remembered in `<state dir>/session-summary/<project id>.all-done` (written only here, never in the autopilot state folder). Reads only the board until a card is written.

import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { readAutopilotSwitch } from '../storage/autopilot-switch.ts';
import { readJsonFile, writeFileAtomic } from '../storage/fs-safe.ts';
import { jsonObject, listField } from '../storage/json-fields.ts';
import { projectDir } from '../storage/locations.ts';
import { PLAN_ID_RE, extraPlanDir, readPlanMeta } from '../storage/plans.ts';
import { plansOfProject } from '../storage/projects.ts';
import { plansOwnedBy } from '../storage/subplans.ts';
import { hasSummaryInWrapUp, lastCompletedSession, scopesTouchedSince, sessionWindowStart, writeSessionSummary } from './session-summary-write.ts';
import type { SessionSummaryWritten } from './session-summary-write.ts';

export interface AllDoneOptions {
	dataDir: string;
	stateDir: string;
	projectId: string;
	/** The repo main is in; the project root when left out. */
	repoRoot?: string;
}

interface Board {
	/** The scopes that have tasks: the project's id for its own tasks, and every plan of it (done ones too) with its sub plans. */
	scopes: string[];
	open: number;
	/** The newest `updatedAt` of a task, '' when none has one. */
	newest: string;
	tasks: number;
}

/** The project's own tasks and those of its active plans; a draft or done plan's tasks and a draft task are not open work. */
function readBoard(dataDir: string, projectId: string): Board {
	const board: Board = { scopes: [], open: 0, newest: '', tasks: 0 };
	const read = (scope: string, dir: string, counts = true): void => {
		const manifest = jsonObject(readJsonFile(path.join(dir, 'plan.json')));
		const tasks = manifest ? listField(manifest.tasks).flatMap((entry) => {
			const fields = jsonObject(entry);
			return fields ? [fields] : [];
		}) : [];
		if (tasks.length) board.scopes.push(scope);
		for (const task of tasks) {
			board.tasks += 1;
			if (typeof task.updatedAt === 'string' && task.updatedAt > board.newest) board.newest = task.updatedAt;
			if (counts && task.status !== 'done' && task.status !== 'draft') board.open += 1;
		}
	};
	read(projectId, projectDir(dataDir, projectId));
	for (const root of plansOfProject(dataDir, projectId)) {
		// A plan that is not active has no open work, but its tasks belong to the card's window (done plans included).
		const active = readPlanMeta(extraPlanDir(dataDir, root)).status === 'active';
		for (const plan of plansOwnedBy(dataDir, root)) read(plan, extraPlanDir(dataDir, plan), active);
	}
	return board;
}

const keyPath = (stateDir: string, projectId: string): string => path.join(stateDir, 'session-summary', `${projectId}.all-done`);

/**
 * Files the "all done" card and returns where, or null: the user's switch is off, a task is open, there is no task, this all-done state (its newest
 * task change) already has its card, a summary card is picked up or in its Complete session wrap-up, or the only task changes since the newest completed card are the wrap-up's own (none after its close). The hooks' gateway checks the add-on is on; a failure throws.
 */
export function writeAllDoneSummary(options: AllDoneOptions): SessionSummaryWritten | null {
	const { dataDir, stateDir, projectId } = options;
	if (!PLAN_ID_RE.test(projectId)) return null;
	const file = readAutopilotSwitch(stateDir, projectId);
	if (!file?.on) return null;
	const board = readBoard(dataDir, projectId);
	if (board.open > 0 || board.tasks === 0) return null;
	// A card whose wrap-up is running (or picked up) is not folded into or doubled.
	if (hasSummaryInWrapUp(dataDir, projectId)) return null;
	// A Complete session wrap-up does its own work as tasks (docs pass, fixes, lessons), all finished before the card is closed. When no task changed after the
	// newest completed card was closed, nothing is new: that work is the wrap-up's own. A task the user or the session starts after the close changes after it.
	const completed = lastCompletedSession(dataDir, projectId, file.since);
	if (completed && board.newest && board.newest <= completed.closedAt) return null;
	const key = board.newest || `tasks:${board.tasks}`;
	let remembered = '';
	try {
		remembered = readFileSync(keyPath(stateDir, projectId), 'utf8').trim();
	} catch {
		// no key yet
	}
	if (remembered === key) return null;
	const since = sessionWindowStart(dataDir, projectId, file.since);
	const written = writeSessionSummary({ ...options, reason: 'all done', plans: scopesTouchedSince(dataDir, projectId, since), since, onlyWhileOn: true });
	if (written) {
		mkdirSync(path.dirname(keyPath(stateDir, projectId)), { recursive: true });
		writeFileAtomic(keyPath(stateDir, projectId), `${key}\n`);
	}
	return written;
}
