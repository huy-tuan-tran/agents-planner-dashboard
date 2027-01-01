// Where the dashboard keeps its local runtime state (the session registry, daemon bookkeeping and settings, the hooks' "seen"
// markers, the daemon log): `.runtime/` in the project's data folder (packages/core/src/storage/locations.ts), gitignored as a whole.
// DASHBOARD_HOOK_STATE_DIR points everything at another folder (the tests use it).

import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { dataDir } from './locations.ts';

/** The runtime state folder (created). */
export function runtimeDir(env: NodeJS.ProcessEnv = process.env): string {
	if (env.DASHBOARD_HOOK_STATE_DIR) return env.DASHBOARD_HOOK_STATE_DIR;
	const dir = path.join(dataDir(env), '.runtime');
	mkdirSync(dir, { recursive: true });
	return dir;
}
