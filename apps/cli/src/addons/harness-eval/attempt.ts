// One attempt from start to grades: a sandbox and its stand-in, the session (and its later turns), the collected results, the grades, then the
// clean-up (the session's transcript purged, any dashboard server its sessions started stopped, the sandbox deleted unless kept). Grading reads only the saved results folder, so `regrade` grades a
// finished attempt the same way. Results of the attempt, beside grades.json in <run>/<case>/<n>/:
//   attempt.json       what happened: the sandbox, the stand-in's port, the cost, the failure (if any), the purge
//   settings.json      the --settings block the session got (Claude Code's sandbox and the tool guard)
//   stream.jsonl, stderr.txt, before/, data/, project/, changes.json, stand-in.jsonl   (collect.ts)
// A later turn's `before` is a TurnHook (check-context.ts): it gets the sandbox's data folder, with AGENT_PLANNER_DATA set to it while it runs.

import { createHash } from 'node:crypto';
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { claudeBinary } from '@agent-planner/core/integrations/claude-env.ts';
import { errorMessage } from '@agent-planner/core/storage/fs-safe.ts';
import { fillPlaceholders } from './case-format.ts';
import type { CheckRef, EvalCase } from './case-format.ts';
import { createCheckContext, readJsonl } from './check-context.ts';
import type { CheckContext, StandInRequest, Transcript } from './check-context.ts';
import { changedList, collectAttempt, removeSandbox, removeSessionFiles, sandboxSnapshot, saveBefore } from './collect.ts';
import type { TreeChanges } from './collect.ts';
import { captureMemberClaude, memberClaudeProblem } from './member-claude.ts';
import { gradeAttempt } from './grade.ts';
import type { GraderResult } from './grade.ts';
import type { Variant } from './harness.ts';
import type { Judge } from './judge.ts';
import { attemptDir, readGrades, writeGrades } from './results.ts';
import { buildSandbox, createSandbox } from './sandbox.ts';
import type { Sandbox } from './sandbox.ts';
import { graderPaths, runSession, sessionEnv, sessionSettings } from './session.ts';
import type { SessionTurn } from './session.ts';
import { startStandIn } from './stand-in.ts';
import { stopStrayServers } from './stray-servers.ts';
import type { StrayServer } from './stray-servers.ts';
import { parseStream } from './stream.ts';

export interface AttemptRecord {
	case: string;
	n: number;
	sessionId: string;
	sandbox: string;
	kept: boolean;
	standInPort: number;
	/** A 1.3 case: `<sandbox>/repos`, and each repo's folder by name (the sandbox is gone after the run; checks read the paths as text). */
	reposDir?: string;
	repos?: Record<string, string>;
	sessionCostUsd: number;
	judgeCostUsd: number;
	/** Dashboard servers the attempt's sessions started and the runner stopped when it ended (stray-servers.ts); the self-test fails on any. */
	strayServers: StrayServer[];
	/** Why the attempt did not finish (it is then not graded), or null. */
	failure: string | null;
	graded: boolean;
	durationMs: number;
	purge: { purged: boolean; removed: string[] } | null;
}

export interface AttemptInput {
	evalCase: EvalCase;
	n: number;
	runDir: string;
	sessionId: string;
	variant: Variant;
	model: string;
	exportDir: string;
	repoRoot: string;
	evalsDir: string;
	keep: boolean;
	/** The runner's environment (DASHBOARD_CLAUDE_BIN, the login's variables). */
	env: NodeJS.ProcessEnv;
	judge: Judge;
	/** Called once the sandbox exists, so run.json names it before anything can go wrong. */
	onSandbox: (root: string) => void;
}

function readText(file: string): string {
	try {
		return readFileSync(file, 'utf8');
	} catch {
		return '';
	}
}

/** The check context of a saved attempt (its results folder); the stand-in's port comes from attempt.json unless given. */
export function savedContext(dir: string, standInPort?: number): { context: CheckContext; transcript: Transcript; record: Partial<AttemptRecord> } {
	const transcript = parseStream(readText(path.join(dir, 'stream.jsonl'))).transcript;
	const empty: TreeChanges = { added: [], modified: [], removed: [] };
	const isChanges = (value: unknown): value is TreeChanges => {
		const fields = value as Partial<TreeChanges> | null;
		return !!fields && Array.isArray(fields.added) && Array.isArray(fields.modified) && Array.isArray(fields.removed);
	};
	let saved: { data?: unknown; project?: unknown } = {};
	try {
		saved = (JSON.parse(readText(path.join(dir, 'changes.json'))) as typeof saved | null) ?? {};
	} catch {
		// no changes recorded: empty lists
	}
	const data = isChanges(saved.data) ? saved.data : empty;
	const project = isChanges(saved.project) ? saved.project : empty;
	const standIn = readJsonl(readText(path.join(dir, 'stand-in.jsonl'))).map((entry): StandInRequest => ({ method: String(entry.method ?? ''), path: String(entry.path ?? '') }));
	let record: Partial<AttemptRecord> = {};
	try {
		const parsed: unknown = JSON.parse(readText(path.join(dir, 'attempt.json')));
		if (parsed !== null && typeof parsed === 'object') record = parsed as Partial<AttemptRecord>;
	} catch {
		// no record: the port and repos are unknown
	}
	const port = standInPort ?? (typeof record.standInPort === 'number' ? record.standInPort : 0);
	const repos = record.repos !== null && typeof record.repos === 'object' ? record.repos : {};
	const context = createCheckContext({ dataDir: path.join(dir, 'data'), baselineDir: path.join(dir, 'before'), transcript, standIn, standInPort: port, changedFiles: changedList(data), projectDir: path.join(dir, 'project'), projectChanged: changedList(project), repos, reposDir: record.reposDir ?? '' });
	return { context, transcript, record };
}

/** Grades a saved attempt and writes its grades.json. */
/** Grades a saved attempt again. `checksOnly` reruns the checks and keeps the stored llm judgements, so it makes no judge call. */
export async function gradeSaved(evalCase: EvalCase, runDir: string, n: number, judge: Judge, standInPort?: number, { checksOnly = false } = {}): Promise<GraderResult[]> {
	const { context, transcript, record } = savedContext(attemptDir(runDir, evalCase.name, n), standInPort);
	// A grader's claim may name {{repos_dir}}: the judge reads the path the attempt's repos were at.
	const graded = record.reposDir === undefined ? evalCase : { ...evalCase, graders: evalCase.graders.map((grader) => ({ ...grader, claim: fillPlaceholders(grader.claim, { session_id: transcript.sessionId, repos_dir: record.reposDir }) })) };
	const stored = checksOnly ? (readGrades(runDir, evalCase.name, n)?.graders ?? []) : [];
	const keptJudgements = checksOnly ? new Map(stored.filter((grader) => grader.type === 'llm').map((grader) => [grader.id, grader])) : undefined;
	const { graders } = await gradeAttempt({ case: graded, context, transcript, judge, ...(keptJudgements && { keptJudgements }) });
	writeGrades(runDir, evalCase.name, n, { graders });
	return graders;
}

/**
 * Runs a later turn's `before` hook (a TurnHook) with the sandbox's data folder as its argument and as AGENT_PLANNER_DATA in this process while
 * it runs (restored after). Nothing returned, true or {pass: true} lets the turn start; a throw, false or {pass: false} stops the attempt.
 */
// A turn hook sets AGENT_PLANNER_DATA for the whole process while it runs: with --jobs, hooks of attempts running at once take turns.
let turnHookQueue: Promise<unknown> = Promise.resolve();

export function runTurnHook(caseDir: string, hook: CheckRef, dataDir: string): Promise<{ pass: boolean; detail: string }> {
	const turn = turnHookQueue.then(() => runTurnHookAlone(caseDir, hook, dataDir));
	turnHookQueue = turn.catch(() => undefined);
	return turn;
}

async function runTurnHookAlone(caseDir: string, hook: CheckRef, dataDir: string): Promise<{ pass: boolean; detail: string }> {
	const previous = process.env.AGENT_PLANNER_DATA;
	process.env.AGENT_PLANNER_DATA = dataDir;
	try {
		const mod: unknown = await import(pathToFileURL(path.join(caseDir, hook.file)).href);
		const fn = (mod as Record<string, unknown>)[hook.fn];
		if (typeof fn !== 'function') return { pass: false, detail: `${hook.file} exports no function ${hook.fn}` };
		const value: unknown = await fn(dataDir);
		if (value === false) return { pass: false, detail: `${hook.fn} returned false` };
		if (value !== null && typeof value === 'object' && typeof (value as { pass?: unknown }).pass === 'boolean') {
			const { pass, detail } = value as { pass: boolean; detail?: unknown };
			return { pass, detail: typeof detail === 'string' ? detail : '' };
		}
		return { pass: true, detail: '' };
	} catch (err) {
		return { pass: false, detail: `${hook.fn} failed: ${errorMessage(err)}` };
	} finally {
		if (previous === undefined) delete process.env.AGENT_PLANNER_DATA;
		else process.env.AGENT_PLANNER_DATA = previous;
	}
}

// What runs outside the sandbox reads these: Claude Code its settings and hooks (.claude/) and git's config (Claude Code runs git in the project;
// core.fsmonitor or a hook there would run a command). A session may not change them.
const GIT_PROTECTED = [path.join('.git', 'config'), path.join('.git', 'hooks')];
// A repo of a 1.3 case: the files git reads to decide what to run or where HEAD points (HEAD, config, config.worktree, commondir, hooks), and
// info/ (attributes and exclude) once init.ts has set the repos up. With init: none a session's own init.ts writes info/exclude.
const REPO_GIT_PROTECTED = ['HEAD', 'config', 'config.worktree', 'commondir', 'hooks'].map((name) => path.join('.git', name));

/** A folder whose git config and hooks are protected, and whose .claude is too when `claude` is set. */
export interface ProtectedFolder {
	folder: string;
	claude: boolean;
	/** A repo of a 1.3 case: HEAD, config, config.worktree, commondir and hooks are protected, not only config and hooks. */
	wide?: boolean;
	/** And .git/info (the whole .git is then closed to writes). */
	gitInfo?: boolean;
}

const protectedPaths = (entry: ProtectedFolder): string[] => {
	const git = entry.wide ? [...REPO_GIT_PROTECTED, ...(entry.gitInfo ? [path.join('.git', 'info')] : [])] : GIT_PROTECTED;
	return entry.claude ? ['.claude', ...git] : git;
};
const asFolders = (target: string | readonly ProtectedFolder[]): readonly ProtectedFolder[] => (typeof target === 'string' ? [{ folder: target, claude: true }] : target);

/**
 * What an attempt protects: the project folder's .claude, .git/config and .git/hooks (1.2); for a 1.3 case every repo's .git/config and
 * .git/hooks, and the .claude of the working folder (the launcher included) and, once init.ts set the repos up, of every repo (an uninitialised
 * case lets the session write the member repos' .claude: that is the setting up it is tested on, and no session starts there).
 */
export function protectedFolders(sandbox: Sandbox): ProtectedFolder[] {
	if (!sandbox.repos) return [{ folder: sandbox.project, claude: true }];
	const folders = new Map<string, ProtectedFolder>();
	for (const folder of Object.values(sandbox.repos.paths)) folders.set(folder, { folder, claude: sandbox.repos.initialised, wide: true, gitInfo: sandbox.repos.initialised });
	folders.set(sandbox.project, { ...(folders.get(sandbox.project) ?? { folder: sandbox.project }), claude: true });
	return [...folders.values()];
}

/** A hash of every protected file (names, link targets and contents; symlinks are hashed, never followed). */
function protectedConfigHash(target: string | readonly ProtectedFolder[]): string {
	const hash = createHash('sha256');
	const visit = (project: string, relative: string) => {
		const file = path.join(project, relative);
		let stat;
		try {
			stat = lstatSync(file);
		} catch {
			hash.update(`\0${file}\0(none)`);
			return;
		}
		if (stat.isDirectory()) for (const name of readdirSync(file).sort()) visit(project, path.join(relative, name));
		else hash.update(`\0${file}\0`).update(stat.isFile() ? readFileSync(file) : `(${stat.isSymbolicLink() ? 'link' : 'other'})`);
	};
	for (const entry of asFolders(target)) for (const relative of protectedPaths(entry)) visit(entry.folder, relative);
	return hash.digest('hex');
}

/**
 * Makes the protected config read-only on disk (files 0444, folders 0555), or writable again for cleanup. The file tools run outside the
 * sandbox, so a path check alone can be fooled by a spelling (a symlink, letter case, ..); a read-only file or folder refuses the write
 * however it is spelled, and Bash cannot undo it because the sandbox denies writes there. Symlinks are left alone (never followed).
 */
export function setProtectedConfigWritable(target: string | readonly ProtectedFolder[], writable: boolean): void {
	for (const entry of asFolders(target)) setFolderProtected(entry, writable);
}

function setFolderProtected(entry: ProtectedFolder, writable: boolean): void {
	const project = entry.folder;
	const paths = protectedPaths(entry);
	const visit = (file: string) => {
		let stat;
		try {
			stat = lstatSync(file);
		} catch {
			return;
		}
		if (stat.isSymbolicLink()) return;
		if (stat.isDirectory()) {
			// Opened before its children are made read-only, closed after: a read-only folder cannot be listed into for changes.
			if (writable) chmodSync(file, 0o755);
			for (const name of readdirSync(file)) visit(path.join(file, name));
			if (!writable) chmodSync(file, 0o555);
		} else chmodSync(file, writable ? 0o644 : 0o444);
	};
	// The folders that hold a protected file are locked too: a rename over .git/config (how an editor saves) needs only write access to .git/.
	// .claude/ is locked whole above; .git/ itself (not its objects) is locked here, which is fine because no case commits.
	const gitDir = path.join(project, '.git');
	if (!writable) for (const relative of paths) visit(path.join(project, relative));
	try {
		if (lstatSync(gitDir).isDirectory()) chmodSync(gitDir, writable ? 0o755 : 0o555);
	} catch {
		// no .git: nothing to lock
	}
	if (writable) for (const relative of paths) visit(path.join(project, relative));
}

const realOrSelf = (file: string): string => {
	try {
		return realpathSync(file);
	} catch {
		return file;
	}
};

/** The paths the session's Claude Code sandbox may not write: a 1.2 project's .claude and .git; a 1.3 case's protected .claude folders and every repo's .git/config and .git/hooks. */
function denyWriteTargets(sandbox: Sandbox, folders: readonly ProtectedFolder[]): string[] {
	if (!sandbox.repos) {
		const claudeDir = path.join(sandbox.project, '.claude');
		const gitDir = path.join(sandbox.project, '.git');
		return [...new Set([claudeDir, realpathSync(claudeDir), ...(existsSync(gitDir) ? [gitDir, realpathSync(gitDir)] : [gitDir])])];
	}
	// An initialised repo's whole .git is closed (reads still work: git status and log write nothing there); an uninitialised one leaves .git/info
	// to the session's own init.ts and closes the rest of what git acts on.
	const targets = folders.flatMap((entry) => {
		const gitDir = path.join(entry.folder, '.git');
		const relatives = protectedPaths(entry).filter((relative) => !(entry.gitInfo && relative.startsWith('.git')));
		return [...relatives.map((relative) => path.join(entry.folder, relative)), ...(entry.gitInfo && existsSync(gitDir) ? [gitDir] : [])];
	});
	return [...new Set(targets.flatMap((target) => [target, realOrSelf(target)]))];
}

const SETTINGS_CHANGED = "the session changed its project's .claude or .git config (what runs outside the sandbox reads them): the attempt is void";

export async function runAttempt(input: AttemptInput): Promise<AttemptRecord> {
	const { evalCase, n, runDir, sessionId, exportDir } = input;
	const dir = attemptDir(runDir, evalCase.name, n);
	mkdirSync(dir, { recursive: true });
	const started = Date.now();
	const sandbox = createSandbox(evalCase.layout);
	input.onSandbox(sandbox.root);
	const standIn = await startStandIn(sandbox.dataDir);
	const binary = claudeBinary(input.env);
	const record: AttemptRecord = { case: evalCase.name, n, sessionId, sandbox: sandbox.root, kept: input.keep, standInPort: standIn.port, ...(sandbox.repos && { reposDir: sandbox.repos.dir, repos: sandbox.repos.paths }), sessionCostUsd: 0, judgeCostUsd: 0, strayServers: [], failure: null, graded: false, durationMs: 0, purge: null };
	let collected = false;
	try {
		buildSandbox({ sandbox, evalCase, exportDir, sessionId, variant: input.variant, standInPort: standIn.port, source: input.env });
		const env = sessionEnv({ source: input.env, sandbox, exportDir, standInPort: standIn.port, caseEnv: evalCase.env });
		const folders = protectedFolders(sandbox);
		for (const entry of folders) if (entry.claude) mkdirSync(path.join(entry.folder, '.claude'), { recursive: true });
		const reposDir = sandbox.repos?.dir;
		const settings = sessionSettings({ bun: process.execPath, exportDir, standInPort: standIn.port, denyPaths: graderPaths({ repoRoot: input.repoRoot, exportDir, evalsDir: input.evalsDir, caseDir: evalCase.dir }), denyWrites: denyWriteTargets(sandbox, folders), ...(reposDir && { allowWrites: [...new Set([reposDir, realOrSelf(reposDir), ...(sandbox.repos?.initialised ? [] : [path.dirname(sandbox.registry), realOrSelf(path.dirname(sandbox.registry))])])] }) });
		const settingsBefore = protectedConfigHash(folders);
		setProtectedConfigWritable(folders, false);
		// init: none leaves the member repos' .claude writable (the session's init.ts writes it): it is held to what init.ts writes after every turn.
		const memberBaseline = sandbox.repos && !sandbox.repos.initialised ? captureMemberClaude(sandbox) : null;
		const settingsUnchanged = async (): Promise<{ pass: boolean; detail: string }> => {
			if (protectedConfigHash(folders) !== settingsBefore) return { pass: false, detail: SETTINGS_CHANGED };
			const problem = memberBaseline ? memberClaudeProblem(sandbox, exportDir, memberBaseline) : null;
			return problem ? { pass: false, detail: problem } : { pass: true, detail: '' };
		};
		writeFileSync(path.join(dir, 'settings.json'), `${JSON.stringify(settings, null, 2)}\n`);
		saveBefore(sandbox, dir);
		const projectBefore = sandboxSnapshot(sandbox);
		const fill = (text: string) => fillPlaceholders(text, { session_id: sessionId, stand_in_port: standIn.port, ...(reposDir && { repos_dir: reposDir }) });
		const turns: SessionTurn[] = [
			{ prompt: fill(evalCase.prompt), before: null },
			...evalCase.turns.map((turn): SessionTurn => {
				const check = turn.before;
				return {
					prompt: fill(turn.prompt),
					before: async () => {
						const settingsCheck = await settingsUnchanged();
						if (!settingsCheck.pass || !check) return settingsCheck;
						return runTurnHook(evalCase.dir, check, sandbox.dataDir);
					},
				};
			}),
		];
		const outcome = await runSession({
			binary,
			env,
			cwd: sandbox.project,
			streamFile: path.join(dir, 'stream.jsonl'),
			stderrFile: path.join(dir, 'stderr.txt'),
			sessionId,
			model: input.model,
			tools: evalCase.settings.allowedTools,
			settings,
			maxTurns: evalCase.settings.maxTurns,
			timeoutMs: evalCase.settings.timeoutSeconds * 1000,
			turns,
			addDirs: Object.values(sandbox.repos?.paths ?? {}).filter((folder) => folder !== sandbox.project),
		});
		record.sessionCostUsd = outcome.costUsd;
		record.failure = outcome.failure ?? ((await settingsUnchanged()).detail || null);
		collectAttempt({ sandbox, attemptDir: dir, projectBefore, standIn: await standIn.requests() });
		collected = true;
		if (!outcome.failure) {
			// Grading reads the saved results folder, repos and port included: attempt.json is written again, complete, when the attempt ends.
			writeFileSync(path.join(dir, 'attempt.json'), `${JSON.stringify(record, null, 2)}\n`);
			const graders = await gradeSaved(evalCase, runDir, n, input.judge, standIn.port);
			record.judgeCostUsd = graders.reduce((sum, grader) => sum + grader.costUsd, 0);
			record.graded = true;
		}
	} catch (err) {
		record.failure = errorMessage(err);
	} finally {
		await standIn.stop();
		if (!collected) writeFileSync(path.join(dir, 'stand-in.jsonl'), (await standIn.requests()).map((request) => `${JSON.stringify(request)}\n`).join(''));
		try {
			record.purge = removeSessionFiles({ binary, env: input.env, project: sandbox.project, sessionId });
		} catch (err) {
			record.failure ??= `removing the session's transcript failed: ${errorMessage(err)}`;
		}
		// Before the sandbox goes: the servers' records are in its data folders.
		try {
			record.strayServers = await stopStrayServers(sandbox, exportDir);
		} catch (err) {
			record.failure ??= `stopping the dashboard servers the session started failed: ${errorMessage(err)}`;
		}
		setProtectedConfigWritable(protectedFolders(sandbox), true);
		if (!input.keep) removeSandbox(sandbox.root);
		record.durationMs = Date.now() - started;
		writeFileSync(path.join(dir, 'attempt.json'), `${JSON.stringify(record, null, 2)}\n`);
	}
	return record;
}

/** A saved attempt's record, or null. */
export function readAttemptRecord(runDir: string, caseName: string, n: number): AttemptRecord | null {
	const file = path.join(attemptDir(runDir, caseName, n), 'attempt.json');
	if (!existsSync(file)) return null;
	try {
		const value: unknown = JSON.parse(readFileSync(file, 'utf8'));
		return value !== null && typeof value === 'object' ? (value as AttemptRecord) : null;
	} catch {
		return null;
	}
}
