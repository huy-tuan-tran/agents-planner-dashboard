// Live activity's watches: one per repo of the dashboard's projects (the home alone when no project lists repos), kept in step with the
// project.json files. Each file event is tagged with its repo's name when the projects list repos, and is published by the deepest watched repo
// that holds it, so a member repo inside the home's tree shows its files once, under its own name.

import path from 'node:path';
import { realOrResolved } from '@agent-planner/core/storage/fs-safe.ts';
import { validateReposOnDisk } from '@agent-planner/core/storage/repo-checkout.ts';
import type { ProjectRepo } from '@agent-planner/core/types/projects.ts';
import type { DashboardContext } from './context.ts';
import { type RepoWatch, startRepoWatcher } from './git.ts';

/** One watched repo: its name (undefined when no project lists repos) and its watch. */
export interface WatchedRepo {
	name: string | undefined;
	watch: RepoWatch;
}

/** The watches of one dashboard, on its context: the home folder (null: no watching), the repo list they were made for, and each watch by real path. */
export interface RepoWatches {
	home: string | null;
	listKey: string;
	byPath: Map<string, WatchedRepo>;
}

export const noRepoWatches = (): RepoWatches => ({ home: null, listKey: '', byPath: new Map() });

const inside = (folder: string, target: string): boolean => {
	const rel = path.relative(folder, target);
	return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

/** The repos to watch: the home (named after the home repo a project lists) and every other listed repo, once each. */
function wantedRepos(ctx: DashboardContext, home: string): { name: string | undefined; path: string }[] {
	const listed = [...ctx.projectFiles.values()].flatMap((file) => file.repos ?? []);
	const wanted = [{ name: listed.find((repo) => repo.home)?.name, path: home }];
	for (const repo of listed) if (!repo.home && !wanted.some((known) => known.path === repo.path)) wanted.push({ name: repo.name, path: repo.path });
	return wanted;
}

/** Whether `root`'s watch publishes an event at `absolute`: no other watched repo nested deeper holds it. */
function ownsPath(ctx: DashboardContext, root: string, absolute: string): boolean {
	for (const other of ctx.handles.repoWatches.byPath.keys()) {
		if (other !== root && other.length > root.length && inside(root, other) && inside(other, absolute)) return false;
	}
	return true;
}

/**
 * Starts and stops watches so they match the projects' repo lists. An unchanged list does nothing, so the on-disk check of the listed repos runs
 * only when a list changes; a listed repo that is not a git checkout root on disk is left unwatched (and logged).
 */
export function syncRepoWatches(ctx: DashboardContext): void {
	const state = ctx.handles.repoWatches;
	if (!state.home) return;
	const wanted = wantedRepos(ctx, state.home);
	const listKey = JSON.stringify(wanted);
	if (listKey === state.listKey) return;
	state.listKey = listKey;
	const resolved = new Map<string, string | undefined>([[realOrResolved(state.home), wanted[0]?.name]]);
	for (const repo of wanted.slice(1)) {
		const check = validateReposOnDisk([{ name: repo.name ?? '', path: repo.path } satisfies ProjectRepo]);
		if (!check.ok) {
			console.error(`[dashboard] not watching ${check.reason}`);
			continue;
		}
		const real = check.repos[0]?.path;
		if (real && !resolved.has(real)) resolved.set(real, repo.name);
	}
	for (const [root, watched] of state.byPath) {
		if (resolved.has(root) && resolved.get(root) === watched.name) continue;
		watched.watch.close();
		state.byPath.delete(root);
	}
	for (const [root, name] of resolved) {
		if (state.byPath.has(root)) continue;
		const watch = startRepoWatcher(ctx, root, { repo: name, owns: (absolute) => ownsPath(ctx, root, absolute) });
		if (watch) state.byPath.set(root, { name, watch });
	}
}

/** Starts watching from `home` (the home repo, or the folder a test names); the other repos follow at each syncRepoWatches. */
export function startRepoWatches(ctx: DashboardContext, home: string): void {
	ctx.handles.repoWatches.home = home;
	syncRepoWatches(ctx);
}

/** Closes every watch; the dashboard watches nothing until startRepoWatches runs again. */
export function closeRepoWatches(ctx: DashboardContext): void {
	for (const watched of ctx.handles.repoWatches.byPath.values()) watched.watch.close();
	ctx.handles.repoWatches = noRepoWatches();
}
