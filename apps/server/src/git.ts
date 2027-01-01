// The repo's working tree: `git status` / `git diff --stat` snapshots and the file watcher behind Live activity.

import { execFileAsync, pushActivity } from './state.ts';
import type { DashboardContext } from './context.ts';
import { broadcastAll } from './payload.ts';
import { existsSync, watch as watchTree } from 'node:fs';
import path from 'node:path';
import { shouldIgnore } from './activity.ts';
import { errorMessage } from '@agent-planner/core/storage/fs-safe.ts';

export async function refreshGit(ctx: DashboardContext): Promise<void> {
	const [statusRes, diffRes] = await Promise.all([
		execFileAsync('git', ['status', '--short'], { cwd: ctx.repoRoot }),
		execFileAsync('git', ['diff', '--stat'], { cwd: ctx.repoRoot }),
	]);
	if (!statusRes.ok || !diffRes.ok) {
		ctx.live.git = {
			status: ctx.live.git.status,
			diffStat: ctx.live.git.diffStat,
			updatedAt: new Date().toISOString(),
			error: !statusRes.ok ? statusRes.error : !diffRes.ok ? diffRes.error : null,
		};
	} else {
		ctx.live.git = {
			status: statusRes.stdout,
			diffStat: diffRes.stdout,
			updatedAt: new Date().toISOString(),
			error: null,
		};
	}
	broadcastAll(ctx);
}

// ---------------------------------------------------------------------------
// Repo watcher, then per-plan polling (docs, comments, inbox, state) and git.
// ---------------------------------------------------------------------------

/** What stops a repo watch: the watcher and its pending flush. */
export interface RepoWatch {
	close(): void;
}

/** What a watch tags its entries with, and which of its paths it publishes (a repo nested inside it publishes its own). */
export interface RepoWatchOptions {
	repo?: string | undefined;
	owns?: (absolutePath: string) => boolean;
}

// Coalesce raw fs events per path for 150ms, then publish one entry per path. -> null when the folder cannot be watched.
export function startRepoWatcher(ctx: DashboardContext, root: string, { repo, owns }: RepoWatchOptions = {}): RepoWatch | null {
	const queued = new Map<string, boolean>();
	let timer: ReturnType<typeof setTimeout> | null = null;
	const flush = () => {
		timer = null;
		for (const rel of queued.keys()) {
			const absolute = path.join(root, rel);
			if (owns && !owns(absolute)) continue;
			pushActivity(ctx, { kind: existsSync(absolute) ? 'changed' : 'removed', path: rel, ...(repo ? { repo } : {}) });
		}
		queued.clear();
		scheduleGitRefresh(ctx);
	};
	try {
		const watcher = watchTree(root, { recursive: true }, (_event, filename) => {
			if (!filename) return;
			const rel = String(filename).split(path.sep).join('/');
			if (shouldIgnore(rel)) return;
			queued.set(rel, true);
			if (!timer) timer = setTimeout(flush, 150);
		});
		watcher.on('error', (err) => console.error('[dashboard] repo watch stopped:', err.message));
		return {
			close: () => {
				watcher.close();
				if (timer) clearTimeout(timer);
				timer = null;
			},
		};
	} catch (err) {
		console.error('[dashboard] could not watch repo:', errorMessage(err));
		return null;
	}
}

export function scheduleGitRefresh(ctx: DashboardContext): void {
	if (ctx.git.refreshTimer || process.env.DASHBOARD_NO_POLL === '1') return;
	ctx.git.refreshTimer = setTimeout(() => {
		ctx.git.refreshTimer = null;
		void refreshGit(ctx);
	}, 800);
}

