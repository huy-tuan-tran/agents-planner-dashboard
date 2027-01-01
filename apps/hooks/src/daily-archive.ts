// The board archive the SessionStart hook runs for a registered main session, once a UTC day per project (specs/core/archive.md, "When it runs").
// Done tasks are archived automatically: the same core writer `apps/cli/archive.ts run` uses, under the latest-active-month rule. The server never
// writes plan.json (apps/server/AGENTS.md), so this is where the board part runs without a command. It prints nothing into the session and never
// throws: an error is one stderr line, an over-budget run stops between two scopes and is not stamped, so the next start finishes it.
// The stamp and the lock are in the runtime state folder under `archive-daily/` (never `autopilot/`: only the switch code writes there).

import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { appendTraceEvent, newTraceId } from '@agent-planner/core/domain/trace.ts';
import { type ArchiveMoveRecord, archiveGroup, archiveGroups } from '@agent-planner/core/storage/archive.ts';
import { errorMessage, withFileLock, writeFileAtomic } from '@agent-planner/core/storage/fs-safe.ts';
import { projectOf } from '@agent-planner/core/storage/projects.ts';
import type { MainSessionOwner } from '@agent-planner/core/types/sessions.ts';

export const DAILY_ARCHIVE_BUDGET_MS = 3000;

export interface DailyArchiveOptions {
	base: string;
	stateDir: string;
	role: MainSessionOwner;
	sessionId: string;
	now?: Date;
	budgetMs?: number;
	/** Test seam: the clock the budget reads. */
	clock?: () => number;
}

export type DailyArchiveResult = 'ran' | 'already-today' | 'locked' | 'over-budget' | 'no-group' | 'failed';

const dayOf = (now: Date): string => now.toISOString().slice(0, 10);
const safeName = (name: string): string => name.replace(/[^A-Za-z0-9._-]/g, '_');

/** Runs the board archive of the project (or of the plan outside a project) the role belongs to, unless it already ran today. */
export function runDailyArchive({ base, stateDir, role, sessionId, now = new Date(), budgetMs = DAILY_ARCHIVE_BUDGET_MS, clock = Date.now }: DailyArchiveOptions): DailyArchiveResult {
	const deadline = clock() + budgetMs;
	try {
		const project = role.kind === 'project' ? role.id : projectOf(base, role.id);
		const group = archiveGroups(base).find((entry) => entry.scopes.some((scope) => (project ? scope.kind === 'project' && scope.id === project : scope.kind === 'plan' && scope.id === role.id)));
		if (!group) return 'no-group';
		const dir = path.join(stateDir, 'archive-daily');
		mkdirSync(dir, { recursive: true });
		const stamp = path.join(dir, `${safeName(group.name)}.day`);
		const today = dayOf(now);
		const ranToday = (): boolean => existsSync(stamp) && readFileSync(stamp, 'utf8').trim() === today;
		if (ranToday()) return 'already-today';
		// timeoutMs 0: a second session starting at the same moment skips instead of waiting.
		return withFileLock(
			`${stamp}.lock`,
			(): DailyArchiveResult => {
				if (ranToday()) return 'already-today';
				const trace = newTraceId();
				for (const scope of group.scopes) {
					const left = deadline - clock();
					if (left <= 0) return 'over-budget';
					let own: ArchiveMoveRecord[];
					try {
						// The plan's lock is waited on for what is left of the budget only; a plan.ts that holds it longer makes this start skip, unstamped.
						own = archiveGroup(group, { onlyFolder: scope.folder, lockTimeoutMs: left }).moves;
					} catch (err) {
						if (/could not get the lock .*\.plan\.lock/.test(errorMessage(err))) return 'over-budget';
						throw err;
					}
					if (own.length) appendTraceEvent(scope.folder, { trace, plan: scope.id, actor: 'agent', session: sessionId, action: 'archive.run', target: 'archive', detail: `moved ${own.length}: ${own.slice(0, 20).map((move) => `${move.kind} ${move.id} -> ${move.month}`).join(', ')}` });
				}
				writeFileAtomic(stamp, `${today}\n`);
				return 'ran';
			},
			{ timeoutMs: 0 },
		);
	} catch (err) {
		const message = errorMessage(err);
		if (/could not get the lock/.test(message)) return 'locked';
		console.error(`[dashboard] daily archive skipped: ${message}`);
		return 'failed';
	}
}
