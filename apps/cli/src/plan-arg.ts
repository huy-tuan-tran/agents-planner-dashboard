// Side-effect module, import it FIRST in a CLI: strips `--plan <id>` from process.argv and points the CLI at that plan's
// folder (plans/<id>/ in the data folder) through the env vars the CLIs already honour. `--global` points it at the data folder's
// global/ folder instead (docs and review items that belong to no single plan; activePlanId is then GLOBAL_ID), and `--project <id>` at the project's
// folder projects/<id>/ (its docs and its own review items; activePlanId is then `project:<id>`). There is no built-in plan: the plan comes
// from --plan, else the optional AGENT_PLANNER_PLAN / DASHBOARD_PLAN, else the command stops and lists the plans that exist.

import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { errorMessage } from '@agent-planner/core/storage/fs-safe.ts';
import { dataDir, defaultPlanId, projectDir, projectOfScope, projectScope } from '@agent-planner/core/storage/locations.ts';
import { homeRepo } from '@agent-planner/core/storage/project-repos.ts';
import { projectExists } from '@agent-planner/core/storage/membership.ts';
import { GLOBAL_ID, PLAN_ID_RE, globalPaths, listPlanIds, planPaths } from '@agent-planner/core/storage/plans.ts';

function fail(message: string): never {
	console.error(message);
	process.exit(2);
}

let base: string;
try {
	base = dataDir();
} catch (err) {
	fail(errorMessage(err));
}

let planId = defaultPlanId() ?? '';
const flagAt = process.argv.indexOf('--plan');
if (flagAt !== -1) {
	planId = process.argv[flagAt + 1] ?? '';
	process.argv.splice(flagAt, 2);
}
const globalAt = process.argv.indexOf('--global');
if (globalAt !== -1) {
	if (flagAt !== -1) fail('--plan and --global cannot be used together');
	process.argv.splice(globalAt, 1);
	const paths = globalPaths(base);
	mkdirSync(paths.root, { recursive: true });
	process.env.DASHBOARD_ROOT = paths.root;
	process.env.DASHBOARD_COMMENTS_PATH = paths.commentsPath;
	process.env.DASHBOARD_REPO_ROOT ||= homeRepo();
	planId = GLOBAL_ID;
}
// Only the CLIs that work on a docs folder and a review inbox take a project, and those of the project's main session: session.ts (its own tmux
// session) and chat-visual.ts (its chat's visuals). plan.ts takes one only for the tasks that live on the project itself (its own subset of
// commands, enforced in plan.ts).
const PROJECT_CLIS = ['docs.ts', 'pending.ts', 'ask.ts', 'comments.ts', 'close.ts', 'session.ts', 'chat-visual.ts', 'plan.ts'];
const projectAt = process.argv.indexOf('--project');
if (projectAt !== -1) {
	if (!PROJECT_CLIS.includes(path.basename(process.argv[1] ?? ''))) fail(`--project is not an option of ${path.basename(process.argv[1] ?? 'this command')}: it takes --plan <id>`);
	if (flagAt !== -1 || globalAt !== -1) fail('--project cannot be used together with --plan or --global');
	const id = process.argv[projectAt + 1] ?? '';
	process.argv.splice(projectAt, 2);
	if (!PLAN_ID_RE.test(id) || !projectExists(base, id)) fail(`unknown project "${id}" (projects.ts list shows them)`);
	const dir = projectDir(base, id);
	process.env.DASHBOARD_ROOT = dir;
	process.env.DASHBOARD_COMMENTS_PATH = path.join(dir, 'comments.jsonl');
	process.env.DASHBOARD_REPO_ROOT ||= homeRepo();
	planId = projectScope(id);
}

// `pending.ts list --all` reads every repo on the machine's list (apps/cli/src/every-repo.ts) and needs no plan. Only that CLI: on comments.ts,
// `--all` means closed comments too, and still needs its plan.
const ALL_REPO_CLIS = ['pending.ts'];
export const listsEveryRepo = !planId && process.argv.includes('--all') && ALL_REPO_CLIS.includes(path.basename(process.argv[1] ?? ''));

if (!planId && !listsEveryRepo) {
	const existing = listPlanIds(base);
	fail(`no plan named: pass --plan <id>${existing.length ? ` (plans: ${existing.join(', ')})` : ' (none exists yet: an agent session creates one with plans.ts create <id> "<title>" --trace new)'}`);
}
if (planId && planId !== GLOBAL_ID && !projectOfScope(planId) && !PLAN_ID_RE.test(planId)) fail(`invalid plan id "${planId}"`);

// Tests (and one-off use) can point the configured default plan at any folder with DASHBOARD_ROOT; otherwise the folder is plans/<id>/.
const overridden = !planId || planId === GLOBAL_ID || projectOfScope(planId) || (planId === defaultPlanId() && process.env.DASHBOARD_ROOT);
if (!overridden) {
	const dir = planPaths(base, planId).root;
	if (!existsSync(dir)) fail(`unknown plan "${planId}"${listPlanIds(base).length ? ` (plans: ${listPlanIds(base).join(', ')})` : ''}: an agent session creates one with plans.ts create ${planId} "<title>" --trace new`);
	process.env.DASHBOARD_ROOT = dir;
	// A comments file named in the env wins for the configured default plan (tests, one-off use).
	if (planId !== defaultPlanId() || !process.env.DASHBOARD_COMMENTS_PATH) process.env.DASHBOARD_COMMENTS_PATH = path.join(dir, 'comments.jsonl');
}
const repoRoot = process.env.DASHBOARD_REPO_ROOT || homeRepo();
process.env.DASHBOARD_REPO_ROOT = repoRoot;

export const activePlanId = planId;
/** The project of `--project <id>`, or '' (then activePlanId is a plan id or GLOBAL_ID). */
export const activeProjectId = projectOfScope(planId);

// Every branch above set DASHBOARD_ROOT (the global folder, plans/<id>/, or the configured default plan's override), stopped, or is `--all`.
// With no plan (`--all`), the folder is empty and the command reads none of these.
const planRoot = process.env.DASHBOARD_ROOT || (listsEveryRepo ? '' : undefined);
if (planRoot === undefined) fail('no plan folder');

/** The active plan's folder (DASHBOARD_ROOT): plans/<id>/, the global folder, or the folder DASHBOARD_ROOT names for the default plan. */
export const activePlanDir: string = planRoot;
/** The project root (DASHBOARD_REPO_ROOT): plan.json's planFile, historyFile and verifyLogFile are relative to it. */
export const activeRepoRoot: string = repoRoot;
/** The plan's comments file (DASHBOARD_COMMENTS_PATH, else comments.jsonl in its folder). */
export const activeCommentsPath: string = process.env.DASHBOARD_COMMENTS_PATH || path.join(planRoot, 'comments.jsonl');
