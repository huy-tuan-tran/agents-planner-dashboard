// The harness a run measures: a copy of the repo the runner runs in, taken once per content into
// ~/.cache/agent-planner/evals/harness/<fingerprint>/ (DASHBOARD_EVAL_CACHE names another cache folder). It holds every file git would commit
// (`git ls-files -co --exclude-standard`), so the git-ignored cases (skills/*/evals/) never reach it; an evals path git does list is dropped too,
// so a session can never read a grader through its AGENT_PLANNER_HOME. Editing the repo while a run goes on changes nothing the run measures.
// The fingerprint covers every exported file, so two runs with the same one ran the same code; `files` lists only the harness sources (the
// text that steers an agent), so `compare` can name what changed between two runs.

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, symlinkSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const VARIANTS = ['current', 'without-skill'] as const;
export type Variant = (typeof VARIANTS)[number];
export const isVariant = (value: string): value is Variant => VARIANTS.some((variant) => variant === value);

/** The harness sources: the skills, the hooks, the CLIs an agent runs, the workflow spec (who is who, the channels, the rules). */
export const HARNESS_GLOBS = ['skills/**', 'apps/hooks/**', 'apps/cli/*.ts', 'specs/core/workflow.md'];
/**
 * The modules outside those globs that build text a session reads (a refusal, a hint, a brief, a generated command): a change to one changes
 * the harness. Sorted; test/addons/harness-eval/harness-files.test.ts fails for a module that builds such text and is not listed.
 */
export const HARNESS_MODULES: readonly string[] = [
	'apps/cli/src/addons/autopilot/click-proof.ts',
	'apps/cli/src/addons/autopilot/decision.ts',
	'apps/cli/src/addons/autopilot/merge-cli.ts',
	'apps/cli/src/addons/autopilot/merge-run.ts',
	'apps/cli/src/addons/chat-engine/brainstorm-call.ts',
	'apps/cli/src/addons/chat-engine/brainstorm-cli.ts',
	'apps/cli/src/addons/chat-visuals/add.ts',
	'apps/cli/src/addons/improvement/decide.ts',
	'apps/cli/src/addons/improvement/gate.ts',
	'apps/cli/src/addons/improvement/main.ts',
	'apps/cli/src/addons/improvement/propose.ts',
	'apps/cli/src/addons/improvement/start.ts',
	'apps/cli/src/addons/improvement/store.ts',
	'apps/cli/src/addons/installed.ts',
	'apps/cli/src/addons/library/context-cli.ts',
	'apps/cli/src/addons/library/library-checks.ts',
	'apps/cli/src/addons/library/library-session.ts',
	'apps/cli/src/addons/peers/delegate-plan.ts',
	'apps/cli/src/addons/peers/delegate.ts',
	'apps/cli/src/addons/peers/main.ts',
	'apps/cli/src/addons/peers/open.ts',
	'apps/cli/src/ask-guard.ts',
	'apps/cli/src/brainstorm-workspace/world.ts',
	'apps/cli/src/cli-caller.ts',
	'apps/cli/src/comment-close.ts',
	'apps/cli/src/dashboard-flag.ts',
	'apps/cli/src/dashboard-open.ts',
	'apps/cli/src/dashboard-port.ts',
	'apps/cli/src/every-repo.ts',
	'apps/cli/src/init-project.ts',
	'apps/cli/src/merge-record-guard.ts',
	'apps/cli/src/pending-answered.ts',
	'apps/cli/src/plan-arg.ts',
	'apps/cli/src/plan-cap-io.ts',
	'apps/cli/src/plan-edit.ts',
	'apps/cli/src/plan-scope.ts',
	'apps/cli/src/plan-store.ts',
	'apps/cli/src/review-code-link.ts',
	'apps/cli/src/spec-import.ts',
	'apps/cli/src/task-link.ts',
	'apps/cli/src/user-msg.ts',
	'apps/cli/src/worktree-run.ts',
	'packages/core/src/domain/addon-switch.ts',
	'packages/core/src/domain/ask-prompt.ts',
	'packages/core/src/domain/ask.ts',
	'packages/core/src/domain/autopilot-wait.ts',
	'packages/core/src/domain/cap-markers.ts',
	'packages/core/src/domain/commands.ts',
	'packages/core/src/domain/comment-groups.ts',
	'packages/core/src/domain/commit-refs.ts',
	'packages/core/src/domain/conflict-markers.ts',
	'packages/core/src/domain/dashboard-guard.ts',
	'packages/core/src/domain/delegate-guard.ts',
	'packages/core/src/domain/handoff.ts',
	'packages/core/src/domain/improvement-propose.ts',
	'packages/core/src/domain/peer-brief.ts',
	'packages/core/src/domain/peer-close.ts',
	'packages/core/src/domain/plan-cap.ts',
	'packages/core/src/domain/plan-delete.ts',
	'packages/core/src/domain/plan-drift.ts',
	'packages/core/src/domain/plan-rework.ts',
	'packages/core/src/domain/project-context-lines.ts',
	'packages/core/src/domain/project-doc-lines.ts',
	'packages/core/src/domain/question-card.ts',
	'packages/core/src/domain/session-lessons.ts',
	'packages/core/src/domain/session-summary.ts',
	'packages/core/src/domain/trace.ts',
	'packages/core/src/domain/verify-board.ts',
	'packages/core/src/domain/verify-cards.ts',
	'packages/core/src/domain/worktree-lifecycle.ts',
	'packages/core/src/domain/worktree-line.ts',
	'packages/core/src/integrations/ask-baseline.ts',
	'packages/core/src/integrations/daemon.ts',
	'packages/core/src/integrations/handoff-facts.ts',
	'packages/core/src/integrations/handoff-write.ts',
	'packages/core/src/integrations/machine-server.ts',
	'packages/core/src/integrations/network-view.ts',
	'packages/core/src/integrations/project-manage.ts',
	'packages/core/src/integrations/project-setup.ts',
	'packages/core/src/integrations/project-transfer.ts',
	'packages/core/src/integrations/session-summary-write.ts',
	'packages/core/src/integrations/transports.ts',
	'packages/core/src/integrations/worktree-sweep.ts',
	'packages/core/src/storage/addons-file.ts',
	'packages/core/src/storage/ask-delete.ts',
	'packages/core/src/storage/dashboard-list.ts',
	'packages/core/src/storage/docs-core.ts',
	'packages/core/src/storage/fs-safe.ts',
	'packages/core/src/storage/library-index.ts',
	'packages/core/src/storage/library.ts',
	'packages/core/src/storage/locations.ts',
	'packages/core/src/storage/pending-core.ts',
	'packages/core/src/storage/pending-store.ts',
	'packages/core/src/storage/plans.ts',
	'packages/core/src/storage/project-adopt.ts',
	'packages/core/src/storage/project-docs.ts',
	'packages/core/src/storage/project-repos.ts',
	'packages/core/src/storage/projects.ts',
	'packages/core/src/storage/sessions.ts',
	'packages/core/src/storage/subplans.ts',
	'packages/core/src/storage/worktree-pointer.ts',
];
/** Matches a harness glob but is not one: sessions are denied it (session.ts), so no session reads or runs it. The paths affectsSessions leaves
 * out (this repo's own harness-eval skill among them) are never harness either. */
const NOT_HARNESS = new Set(['apps/cli/harness-eval.ts']);
const HARNESS_MATCHERS = HARNESS_GLOBS.map((glob) => new Bun.Glob(glob));
const EVALS_PATH_RE = /^skills\/[^/]+\/evals(?:\/|$)/;
// Never exported: installed packages (a linked node_modules is a file to git) and a data folder.
const SKIPPED_PATH_RE = /(?:^|\/)node_modules(?:\/|$)|^\.agents\//;
// Exported, but left out of the fingerprint: what a session neither runs nor reads. The real server and the pages (the stand-in answers
// for the dashboard), the tests and this repo's own harness-eval skill (init.ts links only PROJECT_SKILLS, in
// packages/core/src/integrations/project-setup.ts, into a project). Work on them between two runs would otherwise split runs of one harness,
// so their numbers could not be pooled. An export is cached by fingerprint, so a reused one may hold an older copy of these paths, which no session uses.
const OUTSIDE_SESSIONS_RE = /^(?:apps\/server|apps\/web|e2e|skills\/harness-eval)\/|(?:^|\/)test\/|\.test\.ts$/;
export const affectsSessions = (relativePath: string): boolean => !OUTSIDE_SESSIONS_RE.test(relativePath);

export const isHarnessFile = (relativePath: string): boolean =>
	!NOT_HARNESS.has(relativePath) && affectsSessions(relativePath) && (HARNESS_MODULES.includes(relativePath) || HARNESS_MATCHERS.some((matcher) => matcher.match(relativePath)));
export const isEvalsPath = (relativePath: string): boolean => EVALS_PATH_RE.test(relativePath);

/** The folder holding the harness exports (and nothing a session reads but its own export). */
export const evalCacheDir = (env: NodeJS.ProcessEnv = process.env): string => env.DASHBOARD_EVAL_CACHE || path.join(os.homedir(), '.cache', 'agent-planner', 'evals');

export interface HarnessExport {
	/** The copy: a session's AGENT_PLANNER_HOME. */
	dir: string;
	/** 16 hex characters of sha256 over every exported path and its content. */
	fingerprint: string;
	/** The harness sources only: path -> sha256 of the content. */
	files: Record<string, string>;
	/** Every exported path. */
	paths: string[];
	/** True when an export with this fingerprint was already in the cache. */
	reused: boolean;
}

function git(repoRoot: string, args: string[]): { ok: boolean; stdout: string; stderr: string } {
	const result = spawnSync('git', ['-C', repoRoot, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
	return { ok: result.status === 0, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

/** The repo paths the export copies: tracked and untracked-but-not-ignored files that exist, no evals path, sorted. */
export function exportedPaths(repoRoot: string): string[] {
	const listed = git(repoRoot, ['ls-files', '-co', '--exclude-standard', '-z']);
	if (!listed.ok) throw new Error(`git ls-files failed in ${repoRoot}: ${listed.stderr.trim()}`);
	const present = (relative: string) => {
		try {
			const stat = lstatSync(path.join(repoRoot, relative));
			return stat.isFile() || stat.isSymbolicLink();
		} catch {
			return false;
		}
	};
	return [...new Set(listed.stdout.split('\0').filter(Boolean))].filter((relative) => !isEvalsPath(relative) && !SKIPPED_PATH_RE.test(relative) && present(relative)).sort();
}

/** sha256 of a file's content, or of `link:<target>` for a symbolic link (the link is copied as a link). */
function contentHash(file: string): string {
	const hash = createHash('sha256');
	if (lstatSync(file).isSymbolicLink()) hash.update(`link:${readlinkSync(file)}`);
	else hash.update(readFileSync(file));
	return hash.digest('hex');
}

export function fingerprintOf(hashes: ReadonlyMap<string, string>): string {
	const hash = createHash('sha256');
	for (const [relative, sha] of [...hashes].sort(([a], [b]) => a.localeCompare(b))) hash.update(`${relative}\0${sha}\n`);
	return hash.digest('hex').slice(0, 16);
}

function copyInto(repoRoot: string, target: string, paths: readonly string[]): void {
	for (const relative of paths) {
		const from = path.join(repoRoot, relative);
		const to = path.join(target, relative);
		mkdirSync(path.dirname(to), { recursive: true });
		if (lstatSync(from).isSymbolicLink()) symlinkSync(readlinkSync(from), to);
		else {
			copyFileSync(from, to);
			chmodSync(to, statSync(from).mode & 0o777);
		}
	}
}

/**
 * Exports the harness of `repoRoot` into `<cacheRoot>/harness/<fingerprint>/`, or reuses the export already there. The copy is made in a
 * temporary folder and renamed into place, so a folder under its fingerprint is always complete.
 */
export function exportHarness(repoRoot: string, cacheRoot: string = evalCacheDir()): HarnessExport {
	const paths = exportedPaths(repoRoot);
	const hashes = new Map(paths.map((relative) => [relative, contentHash(path.join(repoRoot, relative))]));
	const fingerprint = fingerprintOf(new Map([...hashes].filter(([relative]) => affectsSessions(relative))));
	const files = Object.fromEntries(paths.filter(isHarnessFile).map((relative) => [relative, hashes.get(relative) ?? '']));
	// The real path: init.ts and the hooks name their own folder by it, so AGENT_PLANNER_HOME compares equal.
	mkdirSync(path.join(cacheRoot, 'harness'), { recursive: true });
	const dir = path.join(realpathSync(path.join(cacheRoot, 'harness')), fingerprint);
	if (existsSync(dir)) return { dir, fingerprint, files, paths, reused: true };
	const staging = `${dir}.partial-${process.pid}`;
	rmSync(staging, { recursive: true, force: true });
	copyInto(repoRoot, staging, paths);
	try {
		renameSync(staging, dir);
	} catch (err) {
		// Another run exported the same content meanwhile: theirs is just as good.
		rmSync(staging, { recursive: true, force: true });
		if (!existsSync(dir)) throw err;
	}
	return { dir, fingerprint, files, paths, reused: false };
}

/** The commit the repo is on (short), and whether its working tree differs from it. */
export function gitState(repoRoot: string): { sha: string; dirty: boolean } {
	const head = git(repoRoot, ['rev-parse', '--short', 'HEAD']);
	const status = git(repoRoot, ['status', '--porcelain']);
	return { sha: head.ok ? head.stdout.trim() : 'nogit', dirty: status.ok && status.stdout.trim() !== '' };
}

/** The run's harness fingerprint: the export's plus the variant, so runs of two variants are never pooled as the same harness. */
export const runFingerprint = (exportFingerprint: string, variant: string): string => `${exportFingerprint}-${variant}`;
