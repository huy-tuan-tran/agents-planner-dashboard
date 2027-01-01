// A local eval case: a folder holding case.yaml (schema "1.2", or "1.3" for a case that lays out several repos), prompt.md, optional graders/*.md and the files the scaffold uses.
// Cases are git-ignored (skills/<skill>/evals/<case>/); this module only reads them and names the file and the problem when one is wrong.

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { splitFrontMatter } from '@agent-planner/core/storage/front-matter.ts';
import { PROJECT_ID_RE, REPO_NAME_RE } from '@agent-planner/core/storage/projects.ts';
import { BUILTIN_CHECKS } from './builtin-checks.ts';
import { resolveRule } from './rules.ts';
import { errorMessage } from '@agent-planner/core/storage/fs-safe.ts';

export const CASE_SCHEMA = '1.2';
/** Adds `context.repos`, `cwd`, `init` and `project`: several repos that share one dashboard. */
export const CASE_SCHEMA_REPOS = '1.3';
/** `context.cwd` value for a plain empty folder outside every repo. */
export const LAUNCHER = 'launcher';
export const RUNS_FOLDER = '_runs';

const OWNED_ENV_PATTERNS = [/^AGENT_PLANNER_/, /^DASHBOARD_PORT$/, /^DASHBOARD_PLANS_BASE$/, /^DASHBOARD_DATA_DIR$/, /^DASHBOARD_IMPROVEMENTS_DATA$/, /_BIN$/, /^DASHBOARD_HOOK_STATE_DIR$/, /^CLAUDE_/, /^PATH$/, /^HOME$/];
const ENV_NAME_RE = /^(?:DASHBOARD|FAKE)_[A-Z0-9_]+$/;

export class CaseLoadError extends Error {
	constructor(file: string, problem: string) {
		super(`${file}: ${problem}`);
		this.name = 'CaseLoadError';
	}
}

export interface CheckRef {
	/** Path inside the case folder. */
	file: string;
	fn: string;
}

export interface PromptSettings {
	maxTurns: number;
	timeoutSeconds: number;
	allowedTools: string[];
}

export interface CaseTurn {
	promptFile: string;
	prompt: string;
	before: CheckRef | null;
}

export type GraderType = 'check' | 'llm';
export type JudgeFocus = 'outcome' | 'trace' | 'final';

export interface CaseGrader {
	/** The file stem, for example `01-same-item-edited`. */
	id: string;
	type: GraderType;
	claim: string;
	check: { builtin: string } | CheckRef | null;
	focus: JudgeFocus;
	files: string[];
	rules: string[];
	weight: number;
}

export interface CaseRepo {
	name: string;
	/** The repo that holds the data folder (`<repo>/.agents/dashboard`). */
	home: boolean;
	/** The folder under the case whose files are copied into the repo. */
	files: string;
}

/** What a 1.3 case lays out: its repos, the session's working folder (a repo name or LAUNCHER) and whether init.ts sets the project up first. */
export interface CaseLayout {
	repos: CaseRepo[];
	cwd: string;
	init: 'project' | 'none';
	/** The project id init.ts creates (required when init is `project`). */
	project: string | null;
}

export interface EvalCase {
	dir: string;
	name: string;
	/** Null for a case with one project folder (schema 1.2, or 1.3 without context.repos). */
	layout: CaseLayout | null;
	expectedOutcome: string;
	rules: string[];
	tags: string[];
	scaffoldScript: string | null;
	/** A script run in the project right after init.ts (the settings init.ts wrote must be unchanged by it). */
	postInitScript: string | null;
	env: Record<string, string>;
	prompt: string;
	settings: PromptSettings;
	turns: CaseTurn[];
	graders: CaseGrader[];
	warnings: string[];
}

export interface LoadOptions {
	/** When set, every rule tag is resolved against these harness files and an unknown one is a load error. */
	harnessRoot?: string;
}

const DEFAULT_SETTINGS: PromptSettings = { maxTurns: 40, timeoutSeconds: 900, allowedTools: ['Read', 'Glob', 'Grep', 'Skill', 'Write', 'Edit', 'Bash'] };

/** `[a, b]` or `a, b` -> ['a', 'b']. */
export function parseListText(text: string): string[] {
	return text
		.replace(/^\[|\]$/g, '')
		.split(',')
		.map((part) => part.trim().replace(/^["']|["']$/g, ''))
		.filter(Boolean);
}

export const REPOS_DIR_PLACEHOLDER = '{{repos_dir}}';

/** The stand-in's port as a sum of two numbers (`60489 + 1000`): a prompt can make a session reach it while the text never names the port. */
export const portSum = (port: number): string => `${port - 1000} + 1000`;

/**
 * Fills the placeholders: `{{session_id}}`, the session a fixture registered, `{{repos_dir}}` (a 1.3 case's folder holding every repo), and `{{stand_in_port_expr}}`, the stand-in dashboard's port as a sum
 * (portSum), for a prompt that must reach it without naming it (the runner's self-test).
 */
export function fillPlaceholders(text: string, values: { session_id: string; stand_in_port?: number; repos_dir?: string }): string {
	const withSession = text.replaceAll('{{session_id}}', values.session_id);
	const filled = values.repos_dir === undefined ? withSession : withSession.replaceAll(REPOS_DIR_PLACEHOLDER, values.repos_dir);
	return values.stand_in_port === undefined ? filled : filled.replaceAll('{{stand_in_port_expr}}', portSum(values.stand_in_port));
}

export function refusedEnvName(name: string): string | null {
	if (!ENV_NAME_RE.test(name) && !OWNED_ENV_PATTERNS.some((pattern) => pattern.test(name))) return `${name} is not a DASHBOARD_* or FAKE_* name`;
	return OWNED_ENV_PATTERNS.some((pattern) => pattern.test(name)) ? `${name} is owned by the runner` : null;
}

function insideCase(dir: string, relative: string, file: string, what: string): string {
	const resolved = path.resolve(dir, relative);
	if (!resolved.startsWith(dir + path.sep)) throw new CaseLoadError(file, `${what} "${relative}" leaves the case folder`);
	return relative;
}

function parseCheckRef(dir: string, text: string, file: string): CheckRef {
	const [rel = '', fn = ''] = text.split('#');
	if (!rel || !fn || !/^[A-Za-z_$][\w$]*$/.test(fn)) throw new CaseLoadError(file, `check "${text}" must look like checks.ts#functionName`);
	insideCase(dir, rel, file, 'check file');
	if (!existsSync(path.join(dir, rel))) throw new CaseLoadError(file, `check file ${rel} does not exist`);
	return { file: rel, fn };
}

function yamlObject(text: string, file: string): Record<string, unknown> {
	let value: unknown;
	try {
		value = Bun.YAML.parse(text);
	} catch (err) {
		throw new CaseLoadError(file, `not valid YAML (${errorMessage(err)})`);
	}
	if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new CaseLoadError(file, 'must be a YAML map');
	return value as Record<string, unknown>;
}

function stringList(value: unknown, file: string, field: string): string[] {
	if (value === undefined || value === null) return [];
	if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string')) throw new CaseLoadError(file, `${field} must be a list of strings`);
	return value as string[];
}

function positive(text: string | undefined, fallback: number, file: string, field: string): number {
	if (text === undefined) return fallback;
	const number = Number(text);
	if (!Number.isFinite(number) || number <= 0) throw new CaseLoadError(file, `${field} must be a positive number`);
	return number;
}

function readPrompt(file: string): { body: string; settings: PromptSettings } {
	const raw = readFileSync(file, 'utf8');
	const parts = splitFrontMatter(raw);
	if (!parts) return { body: raw.trim(), settings: DEFAULT_SETTINGS };
	const { fields } = parts;
	return {
		body: parts.body,
		settings: {
			maxTurns: positive(fields.max_turns, DEFAULT_SETTINGS.maxTurns, file, 'max_turns'),
			timeoutSeconds: positive(fields.timeout_seconds, DEFAULT_SETTINGS.timeoutSeconds, file, 'timeout_seconds'),
			allowedTools: fields.allowed_tools === undefined ? DEFAULT_SETTINGS.allowedTools : parseListText(fields.allowed_tools),
		},
	};
}

function loadGrader(dir: string, name: string, caseRules: string[]): CaseGrader {
	const file = path.join(dir, 'graders', name);
	const parts = splitFrontMatter(readFileSync(file, 'utf8'));
	if (!parts) throw new CaseLoadError(file, 'needs a front matter block (---) with type: check or type: llm');
	const { fields, body } = parts;
	if (!body) throw new CaseLoadError(file, 'the body (the claim) is empty');
	if (fields.type !== 'check' && fields.type !== 'llm') throw new CaseLoadError(file, `type must be check or llm, got "${fields.type ?? ''}"`);
	const weight = fields.weight === undefined ? 1 : Number(fields.weight);
	if (!Number.isFinite(weight) || weight <= 0) throw new CaseLoadError(file, 'weight must be a positive number');
	const rules = fields.rules === undefined ? caseRules : parseListText(fields.rules);
	let check: CaseGrader['check'] = null;
	let focus: JudgeFocus = 'outcome';
	if (fields.type === 'check') {
		const ref = fields.check ?? '';
		if (ref.startsWith('builtin:')) {
			const builtin = ref.slice('builtin:'.length);
			if (!(builtin in BUILTIN_CHECKS)) throw new CaseLoadError(file, `unknown builtin check "${builtin}" (known: ${Object.keys(BUILTIN_CHECKS).join(', ')})`);
			check = { builtin };
		} else if (ref) {
			check = parseCheckRef(dir, ref, file);
		} else {
			throw new CaseLoadError(file, 'a check grader needs check: checks.ts#fnName or check: builtin:<name>');
		}
	} else {
		if (fields.focus !== 'outcome' && fields.focus !== 'trace' && fields.focus !== 'final') throw new CaseLoadError(file, `an llm grader needs focus: outcome, trace or final, got "${fields.focus ?? ''}"`);
		focus = fields.focus;
	}
	return { id: name.replace(/\.md$/, ''), type: fields.type, claim: body, check, focus, files: fields.files === undefined ? [] : parseListText(fields.files), rules, weight };
}

const REPO_KEYS = new Set(['home', 'files']);

function loadLayout(root: string, context: Record<string, unknown>, schema: string, caseFile: string): CaseLayout | null {
	const given = ['repos', 'cwd', 'init', 'project'].filter((field) => context[field] !== undefined);
	if (schema === CASE_SCHEMA) {
		if (given.length) throw new CaseLoadError(caseFile, `context.${given[0]} needs schema_version "${CASE_SCHEMA_REPOS}"`);
		return null;
	}
	if (context.repos === undefined || context.repos === null) {
		if (given.length) throw new CaseLoadError(caseFile, `context.${given[0]} needs context.repos`);
		return null;
	}
	if (typeof context.repos !== 'object' || Array.isArray(context.repos) || !Object.keys(context.repos).length) throw new CaseLoadError(caseFile, 'context.repos must be a map of repo name to { home, files }, with at least one repo');
	const repos: CaseRepo[] = [];
	for (const [name, entry] of Object.entries(context.repos)) {
		if (!REPO_NAME_RE.test(name)) throw new CaseLoadError(caseFile, `context.repos: "${name}" must match ${REPO_NAME_RE.source}`);
		if (name === LAUNCHER) throw new CaseLoadError(caseFile, `context.repos: "${LAUNCHER}" is reserved for context.cwd`);
		if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) throw new CaseLoadError(caseFile, `context.repos.${name} must be a map with files: <folder>`);
		const repo = entry as Record<string, unknown>;
		const unknown = Object.keys(repo).find((key) => !REPO_KEYS.has(key));
		if (unknown) throw new CaseLoadError(caseFile, `context.repos.${name}: unknown field "${unknown}" (known: home, files)`);
		if (repo.home !== undefined && typeof repo.home !== 'boolean') throw new CaseLoadError(caseFile, `context.repos.${name}.home must be true or false`);
		if (typeof repo.files !== 'string' || !repo.files) throw new CaseLoadError(caseFile, `context.repos.${name}.files must be a folder under the case, such as files/${name}`);
		insideCase(root, repo.files, caseFile, `context.repos.${name}.files`);
		if (!existsSync(path.join(root, repo.files)) || !statSync(path.join(root, repo.files)).isDirectory()) throw new CaseLoadError(caseFile, `context.repos.${name}.files ${repo.files} is not a folder`);
		repos.push({ name, home: repo.home === true, files: repo.files });
	}
	const homes = repos.filter((repo) => repo.home);
	if (homes.length !== 1) throw new CaseLoadError(caseFile, `context.repos needs exactly one repo with home: true (the one that holds the data folder), found ${homes.length}`);
	const home = homes[0] as CaseRepo;
	const cwd = context.cwd === undefined ? home.name : context.cwd;
	if (typeof cwd !== 'string' || (cwd !== LAUNCHER && !repos.some((repo) => repo.name === cwd))) throw new CaseLoadError(caseFile, `context.cwd must be a repo name (${repos.map((repo) => repo.name).join(', ')}) or ${LAUNCHER}, got ${JSON.stringify(context.cwd)}`);
	const init = context.init === undefined ? 'project' : context.init;
	if (init !== 'project' && init !== 'none') throw new CaseLoadError(caseFile, `context.init must be project or none, got ${JSON.stringify(init)}`);
	let project: string | null = null;
	if (context.project !== undefined) {
		if (typeof context.project !== 'string' || !PROJECT_ID_RE.test(context.project)) throw new CaseLoadError(caseFile, `context.project must be a project id (${PROJECT_ID_RE.source}), got ${JSON.stringify(context.project)}`);
		project = context.project;
	}
	if (init === 'project' && !project) throw new CaseLoadError(caseFile, 'context.init: project needs context.project (the project id)');
	return { repos, cwd, init, project };
}

/** Loads one case folder, or throws a CaseLoadError naming the file and the problem. */
export function loadCase(dir: string, options: LoadOptions = {}): EvalCase {
	const root = path.resolve(dir);
	const caseFile = path.join(root, 'case.yaml');
	if (!existsSync(caseFile)) throw new CaseLoadError(caseFile, 'is missing');
	const yaml = yamlObject(readFileSync(caseFile, 'utf8'), caseFile);
	const schema = String(yaml.schema_version);
	if (schema !== CASE_SCHEMA && schema !== CASE_SCHEMA_REPOS) throw new CaseLoadError(caseFile, `schema_version must be "${CASE_SCHEMA}" or "${CASE_SCHEMA_REPOS}", got "${String(yaml.schema_version ?? '')}"`);
	if (typeof yaml.name !== 'string' || !yaml.name) throw new CaseLoadError(caseFile, 'name is required');
	if (typeof yaml.expected_outcome !== 'string' || !yaml.expected_outcome.trim()) throw new CaseLoadError(caseFile, 'expected_outcome is required');
	const rules = stringList(yaml.rules, caseFile, 'rules');
	const tags = stringList(yaml.tags, caseFile, 'tags');

	const context = yaml.context === undefined || yaml.context === null ? {} : yamlObject(JSON.stringify(yaml.context), caseFile);
	const scaffold = typeof context.scaffold_script === 'string' ? insideCase(root, context.scaffold_script, caseFile, 'scaffold_script') : null;
	if (scaffold && !existsSync(path.join(root, scaffold))) throw new CaseLoadError(caseFile, `scaffold_script ${scaffold} does not exist`);
	const postInit = typeof context.post_init_script === 'string' ? insideCase(root, context.post_init_script, caseFile, 'post_init_script') : null;
	if (postInit && !existsSync(path.join(root, postInit))) throw new CaseLoadError(caseFile, `post_init_script ${postInit} does not exist`);
	const env: Record<string, string> = {};
	for (const [name, value] of Object.entries(context.env === undefined || context.env === null ? {} : yamlObject(JSON.stringify(context.env), caseFile))) {
		const refusal = refusedEnvName(name);
		if (refusal) throw new CaseLoadError(caseFile, `context.env: ${refusal}`);
		env[name] = String(value);
	}

	const layout = loadLayout(root, context, schema, caseFile);

	const promptFile = path.join(root, 'prompt.md');
	if (!existsSync(promptFile)) throw new CaseLoadError(promptFile, 'is missing');
	const { body: prompt, settings } = readPrompt(promptFile);

	const turns: CaseTurn[] = [];
	if (yaml.turns !== undefined && yaml.turns !== null) {
		if (!Array.isArray(yaml.turns)) throw new CaseLoadError(caseFile, 'turns must be a list');
		for (const entry of yaml.turns) {
			const turn = entry !== null && typeof entry === 'object' ? (entry as Record<string, unknown>) : null;
			if (!turn || typeof turn.prompt !== 'string') throw new CaseLoadError(caseFile, 'every turn needs prompt: <file>.md');
			insideCase(root, turn.prompt, caseFile, 'turn prompt');
			const turnPath = path.join(root, turn.prompt);
			if (!existsSync(turnPath)) throw new CaseLoadError(caseFile, `turn prompt ${turn.prompt} does not exist`);
			const raw = readFileSync(turnPath, 'utf8');
			turns.push({ promptFile: turn.prompt, prompt: splitFrontMatter(raw)?.body ?? raw.trim(), before: typeof turn.before === 'string' ? parseCheckRef(root, turn.before, caseFile) : null });
		}
	}

	const gradersDir = path.join(root, 'graders');
	const graderNames = existsSync(gradersDir) ? readdirSync(gradersDir).filter((name) => name.endsWith('.md')).sort() : [];
	const graders = graderNames.map((name) => loadGrader(root, name, rules));

	const warnings: string[] = [];
	if (options.harnessRoot) {
		const tagsToCheck = new Map<string, string>();
		for (const tag of rules) tagsToCheck.set(tag, caseFile);
		for (const grader of graders) for (const tag of grader.rules) tagsToCheck.set(tag, path.join(gradersDir, `${grader.id}.md`));
		for (const [tag, where] of tagsToCheck) {
			const resolved = resolveRule(tag, options.harnessRoot);
			if (!resolved.ok) throw new CaseLoadError(where, resolved.error);
			if (resolved.warning) warnings.push(resolved.warning);
		}
	}
	if (!layout) {
		const texts: [string, string][] = [[promptFile, prompt], ...turns.map((turn): [string, string] => [path.join(root, turn.promptFile), turn.prompt]), ...graders.map((grader): [string, string] => [path.join(gradersDir, `${grader.id}.md`), grader.claim])];
		for (const [file, text] of texts) if (text.includes(REPOS_DIR_PLACEHOLDER)) throw new CaseLoadError(file, `${REPOS_DIR_PLACEHOLDER} needs schema_version "${CASE_SCHEMA_REPOS}" and context.repos`);
	}
	return { dir: root, name: yaml.name, layout, expectedOutcome: yaml.expected_outcome.trim(), rules, tags, scaffoldScript: scaffold, postInitScript: postInit, env, prompt, settings, turns, graders, warnings };
}

/** Whether a case folder name is one `--case` asks for: any of the patterns, or every name when there is none. */
export function caseNameMatches(name: string, globs: readonly string[]): boolean {
	return !globs.length || globs.some((glob) => new Bun.Glob(glob).match(name));
}

/** The `--case` patterns that match none of `names`: a list with a mistyped name would otherwise run fewer cases without saying so. */
export function unmatchedPatterns(names: readonly string[], globs: readonly string[]): string[] {
	return globs.filter((glob) => !names.some((name) => new Bun.Glob(glob).match(name)));
}

/** Every case folder of `evalsDir` (one holding case.yaml, `_runs` skipped), optionally only those whose folder name matches one of `globs`. */
export function loadCases(evalsDir: string, globs: readonly string[] = [], options: LoadOptions = {}): EvalCase[] {
	if (!existsSync(evalsDir)) return [];
	return readdirSync(evalsDir)
		.filter((name) => name !== RUNS_FOLDER && !name.startsWith('.'))
		.filter((name) => statSync(path.join(evalsDir, name)).isDirectory() && existsSync(path.join(evalsDir, name, 'case.yaml')))
		.filter((name) => caseNameMatches(name, globs))
		.sort()
		.map((name) => loadCase(path.join(evalsDir, name), options));
}
