// Which project a plan belongs to, read only: the `project` field of its root plan's plan-meta.json, when it names a project that exists.
// Kept apart from projects.ts (which writes membership and moves docs) so the doc store can ask it without importing the writer.

import { existsSync } from 'node:fs';
import path from 'node:path';
import { projectDir } from './locations.ts';
import { PLAN_ID_RE, extraPlanDir, readPlanMeta } from './plans.ts';
import { rootPlanOf } from './subplans.ts';

export const PROJECT_FILE = 'project.json';

export const projectExists = (base: string, id: string): boolean => PLAN_ID_RE.test(id) && existsSync(path.join(projectDir(base, id), PROJECT_FILE));

/** The project a plan belongs to: its root plan's field, when that names a project that exists; else ''. */
export function projectOf(base: string, planId: string): string {
	const project = readPlanMeta(extraPlanDir(base, rootPlanOf(base, planId))).project;
	return project && projectExists(base, project) ? project : '';
}
