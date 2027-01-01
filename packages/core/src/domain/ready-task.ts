// Which tasks of a board can start: plan.ts's ready list and the hooks' count of one read it the same way.
import type { ManifestTask } from '../types/plans.ts';

/** The tasks not started, not done, not waiting and not a draft, whose every dependency is done. */
export function readyTasks(tasks: readonly ManifestTask[]): ManifestTask[] {
	const byId = new Map(tasks.map((task) => [task.id, task]));
	return tasks.filter((task) => !['done', 'running', 'waiting-user', 'draft'].includes(task.status) && (task.depends_on ?? []).every((id) => byId.get(id)?.status === 'done'));
}
