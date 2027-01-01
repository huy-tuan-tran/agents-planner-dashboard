// The runtime of <data folder>/global/ (see packages/core/src/storage/plans.ts globalPaths): docs and review items that belong to no single plan. It exists once the folder
// does (`docs.ts add --global` creates it), and a change in it reaches every plan page, since every plan page can show it (apps/server/src/shared-view.ts).

import { existsSync } from 'node:fs';
import { GLOBAL_ID, globalPaths } from '@agent-planner/core/storage/plans.ts';
import { broadcastAll } from './payload.ts';
import { createPlanRuntime } from './plan-runtime.ts';
import { startPlanPolling } from './plans.ts';
import type { DashboardContext } from './context.ts';

export function syncGlobal(ctx: DashboardContext): void {
	const paths = globalPaths(ctx.dataDir);
	if (ctx.live.global || !existsSync(paths.root)) return;
	ctx.live.global = createPlanRuntime({ ctx, id: GLOBAL_ID, title: 'Global docs', stateDir: paths.stateDir, docsDir: paths.docsDir, commentsPath: paths.commentsPath, pendingRoot: paths.pendingRoot, dbPath: paths.dbPath, global: true, notify: () => broadcastAll(ctx) });
	if (ctx.live.started) startPlanPolling(ctx.live.global);
}
