// Every fenced `bun ...` command line in the docs (README.md, every specs/*.md, specs/core/*.md and specs/addons/*.md page,
// specs/templates/*.md) and in the agent skills (skills/**/*.md)
// must name a real script under cli/ or hooks/ and, when it looks like it is calling a subcommand, a
// subcommand that script actually implements -- so a typo or a removed/renamed command in the docs fails
// here instead of surprising whoever follows it next. A command shown in the docs that does not exist is
// a bug in the docs.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'bun:test';
import { captured, defined } from '@agent-planner/test-support/values.ts';

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

const specsDir = path.join(repoRoot, 'specs');
const templatesDir = path.join(specsDir, 'templates');
const skillsDir = path.join(repoRoot, 'skills');
const TARGET_FILES = [
	path.join(repoRoot, 'README.md'),
	...readdirSync(specsDir)
		.filter((name) => name.endsWith('.md'))
		.sort()
		.map((name) => path.join(specsDir, name)),
	...readdirSync(path.join(specsDir, 'core'))
		.filter((name) => name.endsWith('.md'))
		.sort()
		.map((name) => path.join(specsDir, 'core', name)),
	...readdirSync(path.join(specsDir, 'addons'))
		.filter((name) => name.endsWith('.md'))
		.sort()
		.map((name) => path.join(specsDir, 'addons', name)),
	...readdirSync(templatesDir)
		.filter((name) => name.endsWith('.md'))
		.map((name) => path.join(templatesDir, name)),
	// Skills are copied or linked into projects as agent instructions, so their commands are held to the same check.
	...readdirSync(skillsDir, { recursive: true, encoding: 'utf8' })
		.filter((name) => name.endsWith('.md'))
		.sort()
		.map((name) => path.join(skillsDir, name)),
];

// Only a concrete, lowercase-with-hyphens script name counts (so a placeholder like
// "$AGENT_PLANNER_HOME/apps/cli/<name>.ts" is correctly left unmatched, not mistaken for a real script).
const SCRIPT_RE = /^\$AGENT_PLANNER_HOME\/apps\/(cli|hooks)\/([a-z][a-z0-9-]*)\.ts$/;
// A bare subcommand word: no leading "-" (a flag), "<" (a placeholder) or "/" (a path).
const BARE_WORD_RE = /^[a-z][a-z0-9-]*$/;

/** Lines inside ``` fenced blocks only (the fence delimiter lines themselves are not returned). */
function fencedLines(content: string): { line: string; lineNumber: number }[] {
	const result: { line: string; lineNumber: number }[] = [];
	let inFence = false;
	content.split('\n').forEach((line, index) => {
		if (/^\s*```/.test(line)) {
			inFence = !inFence;
			return;
		}
		if (inFence) result.push({ line, lineNumber: index + 1 });
	});
	return result;
}

/** A small shell-like tokenizer: a double- or single-quoted span becomes (part of) one token with
 * the quote characters stripped; everything else splits on whitespace. No escaping, no nesting --
 * good enough for hand-written doc commands, not a real shell parser. A `#` that starts a token (so
 * it was preceded by unquoted whitespace, or is the first character of the line) marks a trailing
 * comment: tokens from there on are dropped by the caller. */
function tokenize(text: string): string[] {
	const tokens: string[] = [];
	let current = '';
	let quote: string | null = null;
	for (const ch of text) {
		if (quote) {
			if (ch === quote) quote = null;
			else current += ch;
		} else if (ch === '"' || ch === "'") {
			quote = ch;
		} else if (/\s/.test(ch)) {
			if (current) {
				tokens.push(current);
				current = '';
			}
		} else {
			current += ch;
		}
	}
	if (current) tokens.push(current);
	return tokens;
}

/** The script's leading `//` comment block (its usage header), as plain text, stopping at the first
 * non-comment, non-blank line (a shebang line is skipped, not counted as ending it). */
function usageHeader(source: string): string {
	const header: string[] = [];
	for (const rawLine of source.split('\n')) {
		const line = rawLine.trim();
		if (line.startsWith('#!')) continue;
		if (line.startsWith('//')) {
			header.push(line.slice(2));
			continue;
		}
		if (line === '') continue;
		break;
	}
	return header.join('\n');
}

type ScriptEntry = { file: string; exists: boolean; source: string };
const scriptCache = new Map<string, ScriptEntry>();
/** { file, exists, source } for apps/cli/<name>.ts or apps/hooks/<name>.ts, cached across test cases. */
// A CLI whose body is an add-on's (context.ts runs src/addons/library/context-cli.ts through src/addons/installed.ts) is read with the
// add-on files it reaches, statically or by import(), so its subcommands are found where they are implemented.
const RELATIVE_IMPORT_RE = /(?:\bfrom\s+|\bimport\s*\(\s*)'(\.{1,2}\/[^']+\.ts)'/g;

function withAddonSources(file: string, source: string, seen: Set<string>): string {
	let all = source;
	for (const match of source.matchAll(RELATIVE_IMPORT_RE)) {
		const target = path.resolve(path.dirname(file), match[1] ?? '');
		if (seen.has(target) || !target.split(path.sep).includes('addons')) continue;
		seen.add(target);
		all += `\n${withAddonSources(target, readFileSync(target, 'utf8'), seen)}`;
	}
	return all;
}

function readScript(kind: string, name: string): ScriptEntry {
	const key = `${kind}/${name}`;
	const cached = scriptCache.get(key);
	if (cached) return cached;
	const file = path.join(repoRoot, 'apps', kind, `${name}.ts`);
	let entry: ScriptEntry;
	try {
		entry = { file, exists: true, source: withAddonSources(file, readFileSync(file, 'utf8'), new Set([file])) };
	} catch {
		entry = { file, exists: false, source: '' };
	}
	scriptCache.set(key, entry);
	return entry;
}

for (const file of TARGET_FILES) {
	const relFile = path.relative(repoRoot, file);
	const content = readFileSync(file, 'utf8');

	for (const { line, lineNumber } of fencedLines(content)) {
		const trimmed = line.trim();
		const stripped = trimmed.startsWith('$ ') ? trimmed.slice(2).trim() : trimmed;
		if (!/^bun\s+/.test(stripped)) continue; // scope: only a fenced line starting with `bun ` (after an optional leading "$ ")
		const where = `${relFile}:${lineNumber}`;

		test(`${where}: ${stripped.slice(0, 100)}`, () => {
			// (c) the dashboard's own code never lives under the project's data folder: cli/ and hooks/
			// are in the code repo (AGENT_PLANNER_HOME), never under <project>/.agents/dashboard/.
			assert.ok(
				!line.includes('.agents/dashboard/cli'),
				`${where}: the cli/ scripts live in the code repo (AGENT_PLANNER_HOME), never under the ` +
					`project's .agents/dashboard/ data folder -- found ".agents/dashboard/cli" in: ${line}`,
			);

			const tokens = [];
			for (const token of tokenize(stripped)) {
				if (token.startsWith('#')) break; // a trailing comment: stop collecting tokens, keep what came before
				tokens.push(token);
			}

			const scriptIndex = tokens.findIndex((token) => SCRIPT_RE.test(token));
			if (scriptIndex === -1) return; // no concrete cli/hooks script named here (e.g. a "<name>.ts" placeholder): nothing more to check

			const scriptToken = defined(tokens[scriptIndex], 'the script token');
			const kind = captured(SCRIPT_RE, scriptToken, 1);
			const name = captured(SCRIPT_RE, scriptToken, 2);
			const script = readScript(kind, name);
			// (a) the script file exists
			assert.ok(
				script.exists,
				`${where}: apps/${kind}/${name}.ts does not exist under ${repoRoot} (referenced as ${tokens[scriptIndex]})`,
			);

			const candidate = tokens[scriptIndex + 1];
			if (!candidate || !BARE_WORD_RE.test(candidate)) return; // the next argument is a flag, a <placeholder> or a path, not a bare subcommand word

			const header = usageHeader(script.source);
			const listedInHeader = new RegExp(`\\b${candidate}\\b`).test(header);
			if (!listedInHeader) return; // the script's usage header does not present this word as a subcommand (likely a plain positional argument)

			// (b) a word the usage header lists as a subcommand must actually be implemented in the script
			assert.ok(
				script.source.includes(`'${candidate}'`),
				`${where}: ${kind}/${name}.ts's usage header lists "${candidate}" but it never appears as ` +
					`'${candidate}' in the script's own source -- the docs may document a removed or renamed subcommand`,
			);
		});
	}
}
