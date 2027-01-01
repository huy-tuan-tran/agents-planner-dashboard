// Constants and environment the server reads once at start. Nothing here changes while it runs.

import path from 'node:path';
import { HOME_DIR } from '@agent-planner/core/storage/locations.ts';

export const PUBLIC_DIR = path.join(HOME_DIR, 'apps', 'web', 'public');

export const HOST = '127.0.0.1';
export const PORT = Number(process.env.DASHBOARD_PORT || 4173);
export const ALLOWED_HOSTS = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`]);

export const GIT_POLL_MS = 5000;
export const STATE_DEBOUNCE_MS = 300;
export const EXEC_TIMEOUT_MS = 8000;
export const EXEC_MAX_BUFFER = 2 * 1024 * 1024; // 2 MiB
// Test-only knobs (production never sets them, the defaults are today's values): DASHBOARD_POLL_MS shortens the poll of the files on disk, and
// DASHBOARD_RATE_LIMIT_SCALE (0.01 to 1) shrinks every rate limit's gap, so a test can exercise a limit without waiting seconds.
const envNumber = (name: string, fallback: number, { min, max }: { min: number; max: number }) => {
	const value = Number(process.env[name]);
	return Number.isFinite(value) && value >= min && value <= max ? value : fallback;
};
export const DOCS_POLL_MS = envNumber('DASHBOARD_POLL_MS', 2000, { min: 20, max: 2000 });
export const RATE_LIMIT_SCALE = envNumber('DASHBOARD_RATE_LIMIT_SCALE', 1, { min: 0.01, max: 1 });
/** A rate limit's gap in ms, scaled for tests. */
export const gap = (ms: number): number => Math.max(1, Math.round(ms * RATE_LIMIT_SCALE));
// Together the docs in a snapshot stay under this; later (older) ones then list without a body.
export const DOCS_BODY_BUDGET = 8 * 1024 * 1024;
export const PLAN_DOC_MAX_BYTES = 512 * 1024;
export const COMMENT_TEXT_MAX = 2000;
export const COMMENT_QUOTE_MAX = 300;
export const COMMENTS_FILE_MAX_BYTES = 512 * 1024;
export const COMMENT_BODY_MAX_BYTES = 16 * 1024;
export const MAX_SSE_CLIENTS = 20;
export const MAX_WS_CLIENTS = 20;
// A dashboard's folders (its data folder, its .runtime/ and its home repo) are on its context, apps/server/src/context.ts.
