// The dashboard's own checkout (the folder that holds this file's apps/cli), and the one `--repo` value that names it.
// A harness improvement proposed from a project session is merged into this repo, which is not one of the project's repos: `pending.ts add review --repo @dashboard`
// reads the review's commits there. The folder comes from where the running code is installed, never from a flag, so no other folder can be named this way.

import path from 'node:path';
import { realOrResolved } from '@agent-planner/core/storage/fs-safe.ts';

export const DASHBOARD_REPO_FLAG = '@dashboard';

/** The checkout the running CLI belongs to (apps/cli/src/dashboard-repo.ts, three folders below its root). */
export function dashboardHome(): string {
	return path.resolve(import.meta.dir, '..', '..', '..');
}

/** A folder by its real path, or its resolved path when it is not on disk. */
export const realFolder = realOrResolved;

export const sameFolder = (a: string, b: string): boolean => realFolder(a) === realFolder(b);
