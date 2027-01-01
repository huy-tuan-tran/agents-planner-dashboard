// Per-dashboard state lives on a dashboard's context (apps/server/src/context.ts), never in a module of apps/server/src: a module-level Map, Set,
// `let` or activity log there would be shared by every dashboard one server serves (plan j-one-port). The few allowed below hold process-wide
// facts or caches keyed by an absolute path, each with its reason.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'bun:test';

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const serverSrc = path.join('apps', 'server', 'src');

/** A top-level declaration that makes mutable state: `let`/`var`, or a const holding an empty new collection (one filled as the server runs; a
 * `new Set([...])` of fixed values is a table), a chat host pool or an activity log. */
const MODULE_STATE_RE = /^(?:export\s+)?(?:(?:let|var)\s+(\w+)|const\s+(\w+)\b[^=]*=\s*(?:new\s+(?:Map|Set|WeakMap)\b(?:<[^(]*>)?\(\s*\)|new\s+ChatHostPool\b|createActivityLog\b))/gm;

/** file -> the names allowed there, and why. */
const ALLOWED: Readonly<Record<string, { names: readonly string[] | 'all'; why: string }>> = {
	'context.ts': { names: 'all', why: 'the home of per-dashboard state' },
	[path.join('addons', 'chat-engine', 'chat-host', 'host.ts')]: { names: 'all', why: 'its own process, one per chat session' },
	[path.join('addons', 'map', 'map-times.ts')]: { names: ['cache'], why: 'keyed by the absolute path of a history file' },
	[path.join('addons', 'chat-engine', 'chat-host', 'ask-policy.ts')]: { names: ['walkedFolders'], why: 'keyed by the absolute path of a git folder, checked by mtime and inode before it is trusted' },
	'subagents.ts': { names: ['caches'], why: 'keyed by the absolute path of a subagents folder' },
	'listener.ts': { names: ['verdict'], why: 'a process-wide fact: the machine has one network listener, and its verdict covers every dashboard it serves' },
	'dashboards.ts': { names: ['summaries'], why: 'keyed by the absolute path of each listed data folder' },
};

function serverFiles(): string[] {
	return readdirSync(path.join(repoRoot, serverSrc), { recursive: true, withFileTypes: true })
		.filter((entry) => entry.isFile() && entry.name.endsWith('.ts'))
		.map((entry) => path.relative(path.join(repoRoot, serverSrc), path.join(entry.parentPath, entry.name)));
}

test('apps/server/src keeps no per-dashboard state outside context.ts', () => {
	const found: string[] = [];
	for (const file of serverFiles()) {
		const allowed = ALLOWED[file];
		if (allowed?.names === 'all') continue;
		const text = readFileSync(path.join(repoRoot, serverSrc, file), 'utf8');
		for (const match of text.matchAll(MODULE_STATE_RE)) {
			const name = match[1] ?? match[2] ?? '';
			if (!allowed?.names.includes(name)) found.push(`${path.join(serverSrc, file)}: ${name}`);
		}
	}
	assert.deepEqual(found, [], 'module-level state that belongs on DashboardContext (apps/server/src/context.ts)');
});

test('the scan catches the shapes it looks for', () => {
	const sample = 'export const seen = new Map<string, number>();\nlet timer = null;\nconst log = createActivityLog({ max: 1 });\n\tconst inner = new Set();\nconst FIXED = new Set([1]);\nconst nested = new Map<string, Set<string>>();';
	assert.deepEqual([...sample.matchAll(MODULE_STATE_RE)].map((match) => match[1] ?? match[2]), ['seen', 'timer', 'log', 'nested']);
});

// A dashboard's folders come from its context. Only single mode's factory reads them from the environment; the chat host is its own process,
// started with the environment of the dashboard it serves (switches.ts dashboardEnv), and so is every other process the server starts for one.
const ENV_FOLDER_RE = /\b(?:dataDir|runtimeDir|homeRepo|connectEmbedder)\(\)|\b(?:PLANS_BASE|HOOK_STATE_DIR|REPO_ROOT|DASHBOARD_ID)\b/g;
const ENV_FOLDER_ALLOWED = new Set(['context.ts', path.join('addons', 'chat-engine', 'chat-host', 'host.ts')]);

test('apps/server reads no dashboard folder from the environment outside single mode\'s context factory', () => {
	const found: string[] = [];
	for (const file of [...serverFiles(), path.join('..', 'server.ts')]) {
		if (ENV_FOLDER_ALLOWED.has(file)) continue;
		const code = readFileSync(path.join(repoRoot, serverSrc, file), 'utf8').replace(/^\s*(?:\/\/|\*).*$/gm, '');
		for (const match of code.matchAll(ENV_FOLDER_RE)) found.push(`${path.join(serverSrc, file)}: ${match[0]}`);
	}
	assert.deepEqual(found, [], 'take the folder from the DashboardContext the code serves');
});

test('only server.ts builds the single-mode context; every other module gets a context from its caller', () => {
	const users = serverFiles().filter((file) => file !== 'context.ts' && readFileSync(path.join(repoRoot, serverSrc, file), 'utf8').includes('singleModeContext'));
	assert.deepEqual(users, []);
	assert.match(readFileSync(path.join(repoRoot, serverSrc, '..', 'server.ts'), 'utf8'), /singleModeContext\(\)/);
});
