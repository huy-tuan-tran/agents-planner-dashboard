// `--all` on the read commands (plans.ts list, pending.ts list): every repo on the machine's list of dashboards, and this one when it is not on
// the list, read only through the capped readers of packages/core/src/domain/dashboard-summary.ts (nothing is created, no index is opened).
// Each line starts with `[<repo name>]`, and every text from a repo's files is cleaned to one line first.

import { listRepoItems, summarizeDashboard } from '@agent-planner/core/domain/dashboard-summary.ts';
import { nameFromFolder, readDashboards } from '@agent-planner/core/storage/dashboard-list.ts';
import { dataDir } from '@agent-planner/core/storage/locations.ts';
import { homeRepo } from '@agent-planner/core/storage/project-repos.ts';
import { realOrNull } from '@agent-planner/core/storage/fs-safe.ts';

/** A repo `--all` reads: its list name and data folder. */
export interface ListedRepo {
	name: string;
	dataDir: string;
	/** This repo (the data folder the command runs against), whether or not it is on the list. */
	own: boolean;
}

/** The repos on the list, then this repo when it is not on it; the list's skipped entries go to stderr. `context.ts search --all` puts this repo first. */
export function everyRepo(): ListedRepo[] {
	const list = readDashboards();
	if (list.problem) console.error(`warning: ${list.file}: ${list.problem}`);
	for (const skipped of list.skipped) console.error(`skipped list entry ${skipped.index}${skipped.name ? ` (${skipped.name})` : ''}: ${skipped.reason}`);
	const repos: ListedRepo[] = list.entries.map(({ name, dataDir: folder }) => ({ name, dataDir: folder, own: false }));
	try {
		const data = dataDir();
		const own = realOrNull(data) ?? data;
		const listed = repos.find((repo) => repo.dataDir === own);
		if (listed) listed.own = true;
		else repos.unshift({ name: nameFromFolder(homeRepo()), dataDir: own, own: true });
	} catch {
		// run outside any repo: the list alone
	}
	return repos;
}

/** plans.ts list --all: one line per plan of every repo. */
export function printEveryRepoPlans(): void {
	let printed = 0;
	for (const repo of everyRepo()) {
		const summary = summarizeDashboard(repo);
		const plans = [...summary.projects.flatMap((project) => project.plans.map((plan) => ({ plan, project: project.id }))), ...summary.loosePlans.map((plan) => ({ plan, project: '' }))];
		for (const { plan, project } of plans.sort((a, b) => a.plan.id.localeCompare(b.plan.id))) {
			const tags = [plan.status !== 'active' ? ` (${plan.status})` : '', project ? `  [project ${project}]` : '', plan.parent ? `  [sub plan of ${plan.parent}]` : ''].join('');
			console.log(`[${repo.name}] ${plan.id}  ${plan.title}${tags}  | ${plan.tasks.done}/${plan.tasks.total} done  | ${plan.items.toReview} to review`);
			printed += 1;
		}
		if (summary.truncated) console.error(`[${repo.name}] some plans were left out (the list stops at a cap)`);
	}
	if (printed === 0) console.log('No plans in any listed repo.');
}

/** pending.ts list --all: one line per review item of every repo's plans, projects and global folder. */
export function printEveryRepoItems(): void {
	let printed = 0;
	for (const repo of everyRepo()) {
		const { items, truncated } = listRepoItems(repo);
		for (const item of items) {
			console.log(`[${repo.name}] [${item.status}] ${item.scope}  ${item.id}  ${item.kind}  ${item.title}${item.created ? `  created ${item.created}` : ''}`);
			printed += 1;
		}
		if (truncated) console.error(`[${repo.name}] some items were left out (the list stops at a cap)`);
	}
	if (printed === 0) console.log('No pending or pickup items in any listed repo.');
}
