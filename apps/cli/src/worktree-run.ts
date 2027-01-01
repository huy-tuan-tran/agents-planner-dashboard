// The CLI side of the worktree lifecycle (specs/setup/worktrees.md, "Worktree lifecycle"): the dependencies the core engine needs (the destructive
// card through pending.ts, the trace line, Orca's removal for a worktree Orca made, the repos the dashboard works in), and the one call every
// terminal event makes: worktree.ts sweep, plan.ts finish and task remove, merge.ts after a kept merge, peers.ts close.

import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cliPath } from '@agent-planner/core/domain/commands.ts';
import { unfinishedTasksOnDisk } from '@agent-planner/core/domain/peer-state.ts';
import { tellUserLine } from '@agent-planner/core/domain/worktree-line.ts';
import { ownerIsDone } from '@agent-planner/core/domain/worktree-lifecycle.ts';
import { appendTraceEvent } from '@agent-planner/core/domain/trace.ts';
import { allowedRepos, registerWorktree, removeWithGit, teardownWorktrees, worktreeOfBranch } from '@agent-planner/core/integrations/worktree-sweep.ts';
import type { TeardownDeps, TeardownOptions, TeardownReport } from '@agent-planner/core/integrations/worktree-sweep.ts';
import { orcaManages, removeWorktree } from '@agent-planner/core/integrations/orca-orchestration.ts';
import { extraPlanDir } from '@agent-planner/core/storage/plans.ts';
import { gitCheckoutOf, projectDir, projectOfScope, projectRoot } from '@agent-planner/core/storage/locations.ts';
import { projectRepos } from '@agent-planner/core/storage/project-repos.ts';
import { listProjectIds } from '@agent-planner/core/storage/projects.ts';
import { readWorktreeRecords } from '@agent-planner/core/storage/worktree-records.ts';
import type { WorktreeRecord } from '@agent-planner/core/types/worktrees.ts';
import type { CallerIds } from './cli-caller.ts';
import { errorMessage } from '@agent-planner/core/storage/fs-safe.ts';

/** The repos the dashboard works in: the checkout the command runs in (its main checkout) and every repo any project lists. */
export function dashboardRepos(base: string): string[] {
	const here = gitCheckoutOf(projectRoot())?.mainCheckout;
	const listed = listProjectIds(base).flatMap((id) => projectRepos(id, base).map((repo) => repo.path));
	return allowedRepos([...(here ? [here] : []), ...listed]);
}

/** The folder a scope's trace lines go to: a project's folder, or a plan's. */
const traceFolder = (base: string, scope: string): string => (projectOfScope(scope) ? projectDir(base, projectOfScope(scope)) : extraPlanDir(base, scope));

/** Files the destructive question card with `pending.ts add question --kind destructive`, returning its id. */
function fileCard(base: string, ids: CallerIds, card: { scope: string; title: string; body: string }): string | null {
	const folder = mkdtempSync(path.join(os.tmpdir(), 'worktree-card-'));
	try {
		const bodyFile = path.join(folder, 'body.md');
		writeFileSync(bodyFile, card.body);
		const project = projectOfScope(card.scope);
		const run = spawnSync('bun', [cliPath('pending'), project ? '--project' : '--plan', project || card.scope, 'add', 'question', card.title, '--kind', 'destructive', '--body-file', bodyFile, '--session', ids.session, '--trace', 'new', '--from', ids.trace], { encoding: 'utf8', timeout: 60000, env: { ...process.env, AGENT_PLANNER_DATA: base } });
		const id = /^added (\S+)/m.exec(run.stdout)?.[1];
		if (run.status !== 0 || !id) {
			console.error(`worktree card for ${card.title} was not filed: ${(run.stderr || run.stdout).trim().slice(0, 300)}`);
			return null;
		}
		return id;
	} finally {
		rmSync(folder, { recursive: true, force: true });
	}
}

export function teardownDeps(base: string, ids: CallerIds | null, log: (line: string) => void = console.log): TeardownDeps {
	return {
		base,
		allowed: dashboardRepos(base),
		openTasks: unfinishedTasksOnDisk(base),
		fileCard: (card) => (ids ? fileCard(base, ids, card) : null),
		remove: async (record: WorktreeRecord, folder: string, force?: boolean) => {
			const git = removeWithGit();
			// Orca's own answer decides whether Orca removes it (its own bookkeeping, without its branch), never the record's `via`; if Orca fails git is asked, with --force only when an ignored nested `.temp` is left (imp-54).
			if (await orcaManages(folder).catch(() => false)) {
				const orca = await removeWorktree(folder).catch(() => null);
				if (orca && orca.exitCode === 0) return { ok: true, message: '' };
			}
			return git(record, folder, force);
		},
		trace: (scope, action, target, detail) => {
			if (ids) appendTraceEvent(traceFolder(base, scope), { trace: ids.trace, session: ids.session, actor: 'agent', plan: scope, action, target, detail });
		},
		log,
	};
}

export async function runTeardown(base: string, ids: CallerIds | null, options: TeardownOptions, log: (line: string) => void = console.log): Promise<TeardownReport> {
	return teardownWorktrees(teardownDeps(base, ids, log), options);
}

export const summaryOf = (report: TeardownReport): string => `${report.removed} removed, ${report.kept} kept, ${report.cards} card${report.cards === 1 ? '' : 's'} filed, ${report.dropped} record${report.dropped === 1 ? '' : 's'} dropped`;

/** The counts line, then the `tell the user:` line when a worktree was removed, kept or carded (the existing `worktree:` lines stay as they are: tests and hooks read them). */
export function printSummary(report: TeardownReport, prefix = 'worktree: ', suffix = ''): void {
	console.log(`${prefix}${summaryOf(report)}${suffix}`);
	const tell = tellUserLine(report.entries);
	if (tell) console.log(tell);
}

/** After a task finishes or is removed: tear down the records of its scope whose owner is now done (never fails the command that called it). */
export async function teardownScope(base: string, ids: CallerIds, scope: string): Promise<void> {
	try {
		const open = unfinishedTasksOnDisk(base);
		const mine = (record: WorktreeRecord) => record.scope === scope && ownerIsDone(record, open);
		if (!readWorktreeRecords(base).records.some(mine)) return;
		const report = await runTeardown(base, ids, { dryRun: false, select: mine }, (line) => console.log(`worktree: ${line}`));
		if (report.entries.length) printSummary(report);
	} catch (err) {
		console.error(`worktree: teardown skipped: ${errorMessage(err)}`);
	}
}

/** After merge.ts kept a merge: the linked worktree that has the merged branch checked out is torn down (found in git by the branch, recorded first when it was never registered). */
export async function teardownAfterMerge({ base, ids, scope, task, branch, repoDir }: { base: string; ids: CallerIds; scope: string; task: string; branch: string; repoDir: string }): Promise<void> {
	const log = (line: string) => console.log(`worktree: ${line}`);
	try {
		const folder = worktreeOfBranch(repoDir, branch);
		if (!folder) return;
		const known = readWorktreeRecords(base).records.some((record) => record.path === folder);
		if (!known) {
			const registered = registerWorktree({ base, repo: repoDir, folder, scope, tasks: [task], kind: 'merge-found', session: ids.session, lock: false, allowed: dashboardRepos(base) });
			if (!registered.ok) {
				log(`${folder} holds merged branch ${branch} but was not removed: ${registered.message}`);
				return;
			}
		}
		const report = await runTeardown(base, ids, { dryRun: false, select: (record) => record.path === folder, event: () => 'merge-kept' }, log);
		printSummary(report);
	} catch (err) {
		console.error(`worktree: teardown after the merge skipped: ${errorMessage(err)}`);
	}
}
