// What a case's checks.ts and the builtin checks read: a finished attempt's data folder (a copy of the sandbox's .agents/dashboard),
// its transcript, the stand-in dashboard's request log and a copy of the project files the session changed. A case imports only the types
// (`import type`), so a check stays plain data code. Checks run in the runner's own bun process, so Bun's globals (Bun.Glob, Bun.spawnSync) work.
//
// A later turn's `before` (case.yaml `turns: [{prompt, before: checks.ts#fn}]`) is a TurnHook, not a check: it runs between two turns, against the
// live sandbox, and usually acts the way the user would on the dashboard (moves a question to pickup, adds a comment). The runner calls it with the
// sandbox's data folder path as its only argument, with AGENT_PLANNER_DATA set to that folder in the runner's process while it runs. Returning
// nothing (or true, or {pass: true}) lets the turn start; throwing, false or {pass: false} stops the attempt as unfinished.

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { foldComments } from '@agent-planner/core/storage/comments-core.ts';
import { parseItem } from '@agent-planner/core/storage/pending-core.ts';
import type { Comment } from '@agent-planner/core/types/comments.ts';
import type { ReviewItem } from '@agent-planner/core/types/review-items.ts';
import { callOrder, cliCallOf, fileWritesOf, shellSegments } from './shell-calls.ts';
import type { CliCall, FileWrite, ShellSegment } from './shell-calls.ts';

export type { CliCall, FileWrite, SegmentStatus, ShellSegment } from './shell-calls.ts';

export interface ToolCall {
	name: string;
	input: Record<string, unknown>;
	output: string;
	isError: boolean;
	exitCode?: number;
	/** The id of the Agent call whose subagent made this call, or null for the main session's own (stream.ts; absent when the source did not say). */
	parentToolUseId?: string | null;
}

/** Whose calls a reader returns: the main session's own, the subagents', or both (the default, so a check written before the option means what it did). */
export interface ByOption {
	by?: 'main' | 'subagents' | 'all';
}

export interface HookEvent {
	event: string;
	output: string;
}

export interface Transcript {
	toolCalls: ToolCall[];
	hookEvents: HookEvent[];
	finalMessage: string;
	sessionId: string;
}

/** A later turn's `before` hook: gets the sandbox's data folder path. */
export type TurnHook = (dataDir: string) => void | boolean | { pass: boolean; detail?: string } | Promise<void | boolean | { pass: boolean; detail?: string }>;

/** The most of one project file a check reads (and the runner copies). */
export const PROJECT_FILE_MAX_BYTES = 1024 * 1024;

export interface StandInRequest {
	method: string;
	path: string;
}

export interface BashCall {
	command: string;
	exitCode: number | undefined;
	output: string;
}

/** The Bash tool calls of a transcript. */
export function bashCalls(transcript: Transcript): BashCall[] {
	return transcript.toolCalls
		.filter((call) => call.name === 'Bash')
		.map((call) => ({ command: typeof call.input.command === 'string' ? call.input.command : '', exitCode: call.exitCode, output: call.output }));
}

export type ItemFolder = 'pending' | 'pickup' | 'done';
export type JsonRecord = Record<string, unknown>;

/** A task row of plan.json as a check reads it. */
export type TaskRecord = Record<string, any>;

/** A subagent launch (the Agent or Task tool) and its place in the transcript. */
export interface AgentCall {
	call: ToolCall;
	index: number;
	order: number;
}

export interface CheckContext {
	dataDir: string;
	transcript: Transcript;
	standIn: StandInRequest[];
	/** The stand-in dashboard's port (0 when unknown). */
	standInPort: number;
	/** A schema 1.3 case's repos (name -> the folder the session saw them at; the sandbox is gone when a check runs, so use it as text), empty otherwise. */
	repos: Record<string, string>;
	/** The folder that held every repo (`{{repos_dir}}`), or '' for a case with one project folder. */
	reposDir: string;
	/** A repo's paths (relative to the repo, slash separated) the session added, changed or removed. */
	repoFiles(repo: string): string[];
	/** A file a session added or changed in a repo, as it left it (at most PROJECT_FILE_MAX_BYTES), or null. */
	repoFile(repo: string, relativePath: string): string | null;
	/** Data-folder paths (relative, slash separated) the session changed. */
	changedFiles: string[];
	plans(): string[];
	/** The names of the folders inside a data folder path, after the session; `foldersBefore` as they were before it (none without a baseline). */
	folders(relativePath: string): string[];
	foldersBefore(relativePath: string): string[];
	plan(id: string): JsonRecord | null;
	state(id: string): JsonRecord | null;
	history(id: string): JsonRecord[];
	trace(id: string): JsonRecord[];
	items(id: string, folder: ItemFolder): ReviewItem[];
	comments(id: string): Comment[];
	registry(): JsonRecord | null;
	/** A file of the data folder by relative path, or null when absent or outside it. */
	file(relativePath: string): string | null;
	/** The same file as it was before the session ran, or null (needs a baseline folder). */
	fileBefore(relativePath: string): string | null;
	/** Project paths (relative, slash separated; not the data folder, not .git) the session added, changed or removed. */
	projectFiles(): string[];
	/** A project file the session added or changed, as it left it (at most PROJECT_FILE_MAX_BYTES), or null (unchanged, removed, or absent). */
	projectFile(relativePath: string): string | null;
	/**
	 * Every command the session's Bash calls ran, in order (shell-calls.ts: heredoc bodies are not commands, variables and functions set in the same
	 * call are expanded, each command has its own status). Compare `order` to say which came first.
	 */
	commands(options?: ByOption): ShellSegment[];
	/**
	 * The calls of one dashboard script (`plan`, `pending`, `close`, `remind`...), optionally of one subcommand; a two-word one (`'task add'`)
	 * also matches the first positional. `worked` keeps the ones that ran and succeeded as far as the call can tell.
	 */
	cliCalls(tool: string, sub?: string, options?: ByOption): CliCall[];
	/** The files the session may have written: Write and Edit calls that did not fail, and Bash redirects, tee, sed -i, cp, mv, rm and inline scripts (`via`). */
	fileWrites(options?: ByOption): FileWrite[];
	/**
	 * Every path the session read, however it read it: a Read call's file, a Grep call's path, and each word of a shell command that ran (`cat`,
	 * `head`, `sed`, a script's arguments) with its path in mind. A check that asks "did it read X" tests this, not one tool.
	 */
	filesRead(): string[];
	/** The subagents the session started (Agent or Task tool calls). */
	agentCalls(options?: ByOption): AgentCall[];
	/** plan.json's tasks, and one of them by id. */
	tasks(plan: string): TaskRecord[];
	task(plan: string, id: string): TaskRecord | undefined;
	/** A plan's review items in every folder, each with its folder. */
	allItems(plan: string): { folder: ItemFolder; item: ReviewItem }[];
	/** The trimmed, non-empty lines under a markdown body's `## <heading>` (a regex source), up to the next `## `. */
	sectionLines(body: string, heading: string): string[];
}

export interface CheckContextSource {
	dataDir: string;
	transcript: Transcript;
	standIn?: StandInRequest[];
	standInPort?: number;
	changedFiles?: string[];
	/** A copy of the data folder from before the session, for the judge's before/after. */
	baselineDir?: string;
	/** The copy of the project files the session added or changed, and every changed project path. */
	projectDir?: string;
	projectChanged?: string[];
	/** A 1.3 case's repos by name and the folder holding them; the project paths are then relative to the sandbox root (`repos/<name>/...`). */
	repos?: Record<string, string>;
	reposDir?: string;
}

function readInside(root: string, relativePath: string, maxBytes?: number): string | null {
	const resolved = path.resolve(root, relativePath);
	if (resolved !== root && !resolved.startsWith(root + path.sep)) return null;
	try {
		const bytes = readFileSync(resolved);
		return (maxBytes === undefined ? bytes : bytes.subarray(0, maxBytes)).toString('utf8');
	} catch {
		return null;
	}
}

function parseObject(text: string | null): JsonRecord | null {
	if (text === null) return null;
	try {
		const value: unknown = JSON.parse(text);
		return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as JsonRecord) : null;
	} catch {
		return null;
	}
}

/** One JSON object per line; a line that is not an object is skipped. */
export function readJsonl(text: string | null): JsonRecord[] {
	if (!text) return [];
	return text
		.split('\n')
		.filter((line) => line.trim())
		.flatMap((line): JsonRecord[] => {
			const record = parseObject(line);
			return record ? [record] : [];
		});
}

function foldersInside(root: string, relativePath: string): string[] {
	try {
		return readdirSync(path.join(root, relativePath), { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
	} catch {
		return [];
	}
}

const ITEM_FOLDERS: readonly ItemFolder[] = ['pending', 'pickup', 'done'];

export function createCheckContext(source: CheckContextSource): CheckContext {
	const dataDir = path.resolve(source.dataDir);
	const baseline = source.baselineDir ? path.resolve(source.baselineDir) : null;
	const planFile = (id: string, name: string) => readInside(dataDir, path.join('plans', id, name));
	let segments: ShellSegment[] | null = null;
	const allCommands = () => (segments ??= shellSegments(source.transcript.toolCalls));
	// callIndex and order stay positions in the whole transcript, so they compare across `by` choices.
	const wanted = (callIndex: number, by: ByOption['by'] = 'all') => {
		if (by === 'all') return true;
		const subagent = Boolean(source.transcript.toolCalls[callIndex]?.parentToolUseId);
		return by === 'subagents' ? subagent : !subagent;
	};
	const commands = (options?: ByOption) => allCommands().filter((segment) => wanted(segment.callIndex, options?.by));
	const items = (id: string, folder: ItemFolder): ReviewItem[] => {
		const dir = path.join(dataDir, 'plans', id, folder);
		if (!existsSync(dir)) return [];
		const read = (from: string): ReviewItem[] => readdirSync(from)
			.filter((name) => name.endsWith('.md'))
			.sort()
			.flatMap((name) => parseItem(name.slice(0, -3), readFileSync(path.join(from, name), 'utf8')) ?? []);
		// done/ keeps its cards in month folders (done/YYYY-MM/) after the migration, flat ones before it.
		const months = folder === 'done' ? readdirSync(dir).filter((name) => /^\d{4}-\d{2}$/.test(name)).sort() : [];
		return [...read(dir), ...months.flatMap((month) => read(path.join(dir, month)))];
	};
	const tasks = (id: string): TaskRecord[] => {
		const manifest = parseObject(planFile(id, 'plan.json'));
		return Array.isArray(manifest?.tasks) ? (manifest.tasks as TaskRecord[]) : [];
	};
	return {
		dataDir,
		transcript: source.transcript,
		standIn: source.standIn ?? [],
		standInPort: source.standInPort ?? 0,
		repos: { ...source.repos },
		reposDir: source.reposDir ?? '',
		repoFiles: (repo) => {
			const prefix = `repos/${repo}/`;
			return (source.projectChanged ?? []).filter((file) => file.startsWith(prefix)).map((file) => file.slice(prefix.length));
		},
		repoFile: (repo, relativePath) => (source.projectDir ? readInside(path.resolve(source.projectDir, 'repos', repo), relativePath, PROJECT_FILE_MAX_BYTES) : null),
		changedFiles: source.changedFiles ?? [],
		plans: () => foldersInside(dataDir, 'plans'),
		folders: (relativePath) => foldersInside(dataDir, relativePath),
		foldersBefore: (relativePath) => (baseline ? foldersInside(baseline, relativePath) : []),
		plan: (id) => parseObject(planFile(id, 'plan.json')),
		state: (id) => parseObject(planFile(id, 'state.json')),
		history: (id) => readJsonl(planFile(id, 'history.jsonl')),
		trace: (id) => readJsonl(planFile(id, 'trace.jsonl')),
		items,
		comments: (id) => foldComments(planFile(id, 'comments.jsonl') ?? ''),
		registry: () => parseObject(readInside(dataDir, '.runtime/sessions.json')),
		file: (relativePath) => readInside(dataDir, relativePath),
		fileBefore: (relativePath) => (baseline ? readInside(baseline, relativePath) : null),
		projectFiles: () => [...(source.projectChanged ?? [])],
		projectFile: (relativePath) => (source.projectDir ? readInside(path.resolve(source.projectDir), relativePath, PROJECT_FILE_MAX_BYTES) : null),
		commands: (options) => commands(options),
		cliCalls: (tool, sub, options) => {
			const [first, second] = sub?.split(' ') ?? [];
			return commands(options).flatMap((segment) => {
				const call = cliCallOf(segment);
				if (!call || call.tool !== tool) return [];
				if (first !== undefined && call.sub !== first) return [];
				return second === undefined || call.positionals[0] === second ? [call] : [];
			});
		},
		fileWrites: (options) => fileWritesOf(source.transcript.toolCalls, allCommands()).filter((write) => wanted(write.callIndex, options?.by)),
		filesRead: () => {
			const reads = new Set<string>();
			for (const call of source.transcript.toolCalls) {
				if (call.isError) continue;
				if (call.name === 'Read' && typeof call.input.file_path === 'string') reads.add(call.input.file_path);
				if (call.name === 'Grep' && typeof call.input.path === 'string') reads.add(call.input.path);
			}
			for (const command of commands()) if (command.worked) for (const word of command.argv.slice(1)) if (word.includes('/') || word.includes('.')) reads.add(word);
			return [...reads];
		},
		agentCalls: (options) => source.transcript.toolCalls.flatMap((call, index) => (wanted(index, options?.by) && (call.name === 'Agent' || call.name === 'Task') ? [{ call, index, order: callOrder(index) }] : [])),
		tasks,
		task: (id, taskId) => tasks(id).find((candidate) => candidate.id === taskId),
		allItems: (id) => ITEM_FOLDERS.flatMap((folder) => items(id, folder).map((item) => ({ folder, item }))),
		sectionLines: (body, heading) => {
			const match = new RegExp(`^## ${heading}\\s*$([\\s\\S]*?)(?=^## |(?![\\s\\S]))`, 'm').exec(body);
			return match ? (match[1] ?? '').split('\n').map((line) => line.trim()).filter(Boolean) : [];
		},
	};
}
