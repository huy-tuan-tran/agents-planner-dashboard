#!/usr/bin/env bun
// The worktree lifecycle (specs/setup/worktrees.md, "Worktree lifecycle"): every git worktree an agent makes is recorded with its owner, leased with
// `git worktree lock` while a worker holds it, and removed by the dashboard once the owner is done, so nobody has to ask for the cleanup.
//   bun $AGENT_PLANNER_HOME/apps/cli/worktree.ts create (--plan <id> | --project <id>) --task <id>[,<id>...] --kind <kind> --branch <name> --path <absolute folder>
//        [--from <commit|branch>] [--parent-kind <kind> --parent-id <id> [--parent-task <id>]] [--repo-dir <checkout>] --trace <id|new>
//        git worktree add -b <branch> <path>, then register it (below). The branch and the folder must be new.
//   bun $AGENT_PLANNER_HOME/apps/cli/worktree.ts register (--plan <id> | --project <id>) --task <id>[,<id>...] --kind <kind> --path <absolute folder>
//        [--parent-kind <kind> --parent-id <id> [--parent-task <id>]] [--no-lease] [--via orca] [--repo-dir <checkout>] --trace <id|new>
//        records a worktree git already lists (one a subagent, a nested worker or Claude Code made) with its owner task and parent, and locks it
//        (`git worktree lock --reason "agent-planner: <task>"`, the lease; --no-lease to leave Orca's own handling). Run it in the brief's first step.
//        The record's repo is the one that owns --path (a worktree of a project's member repo is recorded with that repo, run from any folder), when the
//        dashboard works in it; --repo-dir, if given, must be that same repo.
//   bun $AGENT_PLANNER_HOME/apps/cli/worktree.ts sweep [--dry-run] [--plan <id> | --project <id>] --trace <id|new>
//        looks at every recorded worktree (of one scope with --plan or --project): removes the ones whose owner is done and that hold nothing
//        unique, files a destructive card for the ones that hold work, keeps the rest, and prints each with its reason, then (when it removed, kept or carded one) a `tell the user: ...` line the session repeats in its final message
//        (tellUserLine, domain/worktree-line.ts). Idempotent. --dry-run
//        prints the same and changes nothing (and needs no --trace).
//   bun $AGENT_PLANNER_HOME/apps/cli/worktree.ts list [--json]
//        the records, with what each one would do now (read only).
// <kind> is peer, subagent, nested-subagent, plan-session, orca-worker, workflow-agent or any other lowercase word. Never removed: the main checkout, a worktree
// git does not list in the recorded repo, a locked one, one whose task is still running, one with a commit outside main or a change that is not
// untracked root `.temp/` scratch and ignored `.temp` scratch at any depth. Forced only when an ignored nested `.temp` is in the way; ignored files that are not setup output (a real `.env`, a database) are a card (imp-54, imp-58); no branch is ever deleted. Exit codes: 0 done, 1 refused, 2 bad usage.

import path from 'node:path';
import { flagValue } from '@agent-planner/core/domain/cli-args.ts';
import { unfinishedTasksOnDisk } from '@agent-planner/core/domain/peer-state.ts';
import { parseCaller } from '@agent-planner/core/domain/trace.ts';
import { createWorktree, registerWorktree } from '@agent-planner/core/integrations/worktree-sweep.ts';
import type { RegisterInput } from '@agent-planner/core/integrations/worktree-sweep.ts';
import { errorMessage } from '@agent-planner/core/storage/fs-safe.ts';
import { dataDir, projectRoot, projectScope } from '@agent-planner/core/storage/locations.ts';
import { PLAN_ID_RE, listPlanIds } from '@agent-planner/core/storage/plans.ts';
import { PROJECT_ID_RE, projectExists } from '@agent-planner/core/storage/projects.ts';
import { readWorktreeRecords } from '@agent-planner/core/storage/worktree-records.ts';
import { requireCaller } from './src/cli-caller.ts';
import { dashboardRepos, printSummary, runTeardown, summaryOf } from './src/worktree-run.ts';

const USAGE = 'usage: worktree.ts create|register (--plan <id> | --project <id>) --task <id>[,<id>...] --kind <kind> --path <abs> [--branch <name> (create)] ... | sweep [--dry-run] [--plan <id> | --project <id>] | list [--json]   (every change needs --trace <id|new>; session: $CLAUDE_CODE_SESSION_ID or --session <id>)';
const [command, ...rawArgs] = process.argv.slice(2);
const caller = parseCaller(rawArgs);
const args = caller.args;

function usage(message?: string): never {
	console.error(message ? `${message}\n${USAGE}` : USAGE);
	process.exit(2);
}

function refuse(message: string): never {
	console.error(message);
	process.exit(1);
}

let base: string;
try {
	base = dataDir();
} catch (err) {
	usage(errorMessage(err));
}

/** The scope the flags name: a plan id, or `project:<id>`, checked against the dashboard. */
function scopeFlag(required: boolean): string | undefined {
	const plan = flagValue(args, '--plan');
	const project = flagValue(args, '--project');
	if (plan !== undefined && project !== undefined) usage('--plan and --project are exclusive');
	if (plan !== undefined) {
		if (!PLAN_ID_RE.test(plan) || !listPlanIds(base).includes(plan)) refuse(`unknown plan "${plan}" (plans.ts list shows them)`);
		return plan;
	}
	if (project !== undefined) {
		if (!PROJECT_ID_RE.test(project) || !projectExists(base, project)) refuse(`unknown project "${project}" (projects.ts list shows them)`);
		return projectScope(project);
	}
	return required ? usage('name the task\'s owner: --plan <id> or --project <id>') : undefined;
}

/** The owner fields shared by create and register; the tasks must be on the owner's board and not done yet. */
function ownerInput(): Omit<RegisterInput, 'folder' | 'lock'> & { lock: boolean; folder: string } {
	const scope = scopeFlag(true) ?? '';
	const tasks = (flagValue(args, '--task') ?? '').split(',').map((task) => task.trim()).filter(Boolean);
	if (!tasks.length) usage('--task <id>[,<id>...] is needed: the task the worktree is made for');
	const open = unfinishedTasksOnDisk(base)(scope);
	if (open === null || open === 'gone') refuse(`the board of ${scope} cannot be read`);
	for (const task of tasks) if (!(open as ReadonlySet<string>).has(task)) refuse(`task ${task} is not an unfinished task of ${scope}: register a worktree with the task it works for (plan.ts tasks lists them)`);
	const kind = flagValue(args, '--kind') ?? '';
	if (!/^[a-z][a-z0-9-]{0,39}$/.test(kind)) usage('--kind <kind> is needed: a lowercase word such as peer, subagent, nested-subagent, orca-worker or workflow-agent');
	const folder = flagValue(args, '--path') ?? '';
	if (!path.isAbsolute(folder)) usage('--path <absolute folder> is needed');
	const parentId = flagValue(args, '--parent-id');
	const parentKind = flagValue(args, '--parent-kind') ?? 'unknown';
	const parentTask = flagValue(args, '--parent-task');
	if (parentTask !== undefined && !(open as ReadonlySet<string>).has(parentTask) && parentId === undefined) usage('--parent-task needs --parent-id');
	const via = flagValue(args, '--via');
	if (via !== undefined && via !== 'orca' && via !== 'git') usage('--via is git or orca');
	const ids = requireCaller(caller);
	return {
		base,
		repo: flagValue(args, '--repo-dir') ?? projectRoot(),
		repoExplicit: flagValue(args, '--repo-dir') !== undefined,
		folder,
		scope,
		tasks,
		kind,
		session: ids.session,
		parent: parentId ? { kind: parentKind, id: parentId, ...(parentTask && { task: parentTask }) } : null,
		via: via === 'orca' ? 'orca' : 'git',
		lock: !args.includes('--no-lease') && via !== 'orca',
		allowed: dashboardRepos(base),
	};
}

function printRegistered(result: ReturnType<typeof registerWorktree>, verb: string): void {
	if (!result.ok) refuse(`worktree ${verb} refused: ${result.message}`);
	const { record } = result;
	console.log(`${verb} ${record.path} (branch ${record.branch}): owner ${record.ownerKind} ${record.ownerSession}, task${record.ownerTasks.length === 1 ? '' : 's'} ${record.ownerTasks.join(', ')} of ${record.scope}${record.lock ? `, leased: ${record.lock}` : ', no lease'}${result.note}`);
	console.log(`the dashboard removes it once ${record.ownerTasks.length ? 'its task is done' : 'its owner is done'} and it holds nothing that is not in main; worktree.ts sweep does it on demand.`);
}

function list(): void {
	const { records, skipped } = readWorktreeRecords(base);
	if (args.includes('--json')) {
		console.log(JSON.stringify({ worktrees: records, unreadable: skipped }, null, 2));
		return;
	}
	if (!records.length) console.log('no worktree is recorded.');
	for (const record of records) console.log(`${record.path}  branch ${record.branch}  ${record.ownerKind} ${record.ownerSession}  ${record.scope}: ${record.ownerTasks.join(', ') || '(no task)'}${record.parentOwner ? `  parent ${record.parentOwner.kind} ${record.parentOwner.id}` : ''}${record.lock ? `  leased (${record.lock})` : ''}${record.card ? `  card ${record.card.id}` : ''}`);
	if (skipped) console.log(`${skipped} unreadable record${skipped === 1 ? '' : 's'} skipped.`);
}

async function sweep(): Promise<void> {
	const scope = scopeFlag(false);
	const dryRun = args.includes('--dry-run');
	const ids = dryRun ? null : requireCaller(caller);
	const report = await runTeardown(base, ids, { dryRun, ...(scope && { select: (record) => record.scope === scope }) });
	if (!report.entries.length) console.log('no recorded worktree to look at.');
	else if (dryRun) console.log(`dry run: ${summaryOf(report)}.`);
	else printSummary(report, '', '.');
}

try {
	if (command === 'create') {
		const input = ownerInput();
		const branch = flagValue(args, '--branch') ?? usage('--branch <name> is needed for create');
		const from = flagValue(args, '--from');
		printRegistered(createWorktree({ ...input, branch, ...(from && { from }) }), 'created and registered');
	} else if (command === 'register') {
		printRegistered(registerWorktree(ownerInput()), 'registered');
	} else if (command === 'sweep') await sweep();
	else if (command === 'list') list();
	else usage();
} catch (err) {
	console.error(errorMessage(err));
	process.exit(1);
}
