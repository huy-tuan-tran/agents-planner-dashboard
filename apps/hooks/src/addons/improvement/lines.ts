// The improvement add-on's hook line (specs/addons/improvement.md): what the project's main session is told about its improvement tickets.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { improvementCounts } from '@agent-planner/core/domain/improvement-state.ts';
import { projectDir } from '@agent-planner/core/storage/locations.ts';
import { createPendingStore } from '@agent-planner/core/storage/pending-store.ts';
import type { ManifestTask } from '@agent-planner/core/types/plans.ts';

/**
 * The project's improvement tasks as its main session needs them: how many wait on the user's ticket, are approved and ready to start,
 * run, or were rejected (improvementCounts). A Reject click needs no session step: the dashboard shows that task as rejected from its ticket,
 * so the line only counts it.
 * '' when the project has none of those, and for every session that is not the project's main session (the caller only asks for that one).
 */
export function improvementsLine(base: string, project: string): string {
	let tasks: ManifestTask[] = [];
	try {
		const parsed: unknown = JSON.parse(readFileSync(path.join(projectDir(base, project), 'plan.json'), 'utf8'));
		const listed = typeof parsed === 'object' && parsed !== null && 'tasks' in parsed ? parsed.tasks : [];
		tasks = Array.isArray(listed) ? (listed as ManifestTask[]) : [];
	} catch {
		return '';
	}
	if (!tasks.some((task) => task.kind === 'improvement')) return '';
	const store = createPendingStore({ root: projectDir(base, project), useDb: false });
	const counts = improvementCounts(tasks, (id) => store.readItem(id));
	if (counts.waiting + counts.ready + counts.running + counts.rejected === 0) return '';
	return `improvements: ${counts.waiting} waiting on the user's ticket, ${counts.ready} approved and ready (plan.ts --project ${project} start <task>), ${counts.running} running, ${counts.rejected} rejected`;
}
