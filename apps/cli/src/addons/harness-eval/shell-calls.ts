// Reads what a session's Bash commands ran, so eval checks stop parsing commands themselves (each case once carried its own copy of a regex
// splitter that counted heredoc lines as commands, treated a hook-blocked call as a success and gave every segment the whole command's exit).
//
// One Bash call becomes segments: the simple commands it runs, in order, with variables and shell functions defined earlier in the same call
// expanded (shell state never carries across Bash calls), heredoc bodies kept out of the command list, and `$(...)`, backticks and `sh -c`
// parsed as nested segments. It is a reader for checks, not a shell: globs, aliases, arithmetic and control flow (`if`, `for`) are not
// interpreted, and a word it cannot expand stays as written (`$AGENT_PLANNER_HOME/apps/cli/plan.ts` still names plan.ts).
//
// What a segment's status can say, from the call's one exit code (bash and zsh run an and-or list left to right; the exit is the last command's):
// - `ok`: it ran and succeeded. The exit was 0, no `||` comes before it in its and-or list, and only `&&` follows it to the end.
// - `failed`: it did not succeed. A hook or permission check blocked the call (an error with no exit code, so nothing ran); or the exit was not 0
//   and it is the last segment, or every segment after it in its `&&` chain is one that cannot fail (`echo`, `printf`, `true`, `:`).
// - `unknown`: anything else, for example a command piped into `tail`, followed by `;`, or nested inside `$(...)`.
// `worked` is what most checks want: `ok`, or `unknown` in a call that exited 0 (a command piped into `tail`, one before `;`). It is false for
// every command of a call that exited non-zero, even one that may have run before the failure, the way a reader of the exit code would judge it.

export type SegmentStatus = 'ok' | 'failed' | 'unknown';
export type Separator = '&&' | '||' | ';' | '|' | '&' | '\n';

export interface Redirect {
	/** `>`, `>>`, `<`, `<<`, `<<<`, `>&` and the like; `fd` is the number in front of it (`2>`), if any. */
	op: string;
	fd?: string;
	target: string;
	/** A heredoc's body (`<<EOF ... EOF`), never parsed as commands. */
	body?: string;
}

export interface ShellSegment {
	/** The words after quote removal and expansion. */
	argv: string[];
	/** `argv` joined by spaces: what a regex over the command should read (a function call shows its body here). */
	text: string;
	/** The segment as written in the command. */
	source: string;
	redirects: Redirect[];
	/** The tool call's index in the transcript. */
	callIndex: number;
	/** Comparable across the transcript: tool call first, then the segment's place in the call. */
	order: number;
	status: SegmentStatus;
	/** The separator after it (`&&`, `||`, `;`, `|`, `&`, newline), or null when it ends the command. */
	next: Separator | null;
	/** Inside `$(...)`, backticks or `sh -c`. */
	nested: boolean;
	/** The whole call's output (stdout and stderr together). */
	output: string;
	/** The whole call's exit code (its last command's), or undefined when it has none (blocked, cut off, in the background). */
	callExit: number | undefined;
	/** It ran and succeeded as far as the call can tell: `ok`, or `unknown` in a call that exited 0. */
	worked: boolean;
}

export interface CliCall extends ShellSegment {
	/** The script's name without `.ts`: `plan` for `apps/cli/plan.ts`. */
	tool: string;
	/** The first word after the script that is not a flag or a flag's value (`start`), or null (`remind.ts --register-main`). */
	sub: string | null;
	/** Every word after the script. */
	args: string[];
	/** Each `--name` with its value (`true` for a flag with none); a repeated flag keeps its last value here and every value in `flagList`. */
	flags: Record<string, string | true>;
	flagList: [string, string | true][];
	/** The words after `sub` that are not flags or flag values. */
	positionals: string[];
}

export interface FileWrite {
	path: string;
	/** `Write`, `Edit`, `MultiEdit`, `NotebookEdit`, or a Bash way: `redirect`, `tee`, `sed`, `perl`, `cp`, `mv`, `rm`, `script` (a path named in python, node, `bun -e` or perl code that writes). */
	via: string;
	/** The writing command's text (`ShellSegment.text`); '' for a Write or Edit call. */
	command: string;
	/** What was written, when the call says: a Write's content, an Edit's new text, a heredoc fed to the redirect, the inline script. */
	text: string;
	callIndex: number;
	order: number;
	/** The writing command's status and `worked` (a Write or Edit call that did not fail is `ok`); a write whose command surely failed is never listed. */
	status: SegmentStatus;
	worked: boolean;
}

export interface BashToolCall {
	name: string;
	input: Record<string, unknown>;
	output: string;
	isError: boolean;
	exitCode?: number;
}

/** Flags the dashboard CLIs take without a value, so `--global done <id>` reads `done` as the subcommand. */
const BOOLEAN_FLAGS = new Set([
	'all', 'allow-cross-plan', 'checks-only', 'clear', 'detach', 'draft', 'dry-run', 'embeddings', 'evals', 'exact', 'expand', 'fetch', 'force',
	'generate', 'global', 'include-superseded', 'json', 'keep', 'list', 'main', 'no-feedback', 'no-verify', 'not-useful', 'orca-setup',
	'own-worktree', 'peer', 'porcelain', 'register-main', 'retry', 'root', 'self-test', 'status', 'unlink', 'unrelated', 'useful', 'write',
	'write-settings', 'yes',
]);
const CANNOT_FAIL = new Set(['echo', 'printf', 'true', ':']);
// Words that may come before the program: wrappers, and the reserved words of `if`, `while` and loops (their bodies are read as plain commands).
const WRAPPERS = new Set(['command', 'exec', 'time', 'nice', 'nohup', 'builtin', 'if', 'then', 'else', 'elif', 'do', 'while', 'until', '!']);
const RUNTIMES = new Set(['bun', 'node', 'tsx', 'bunx']);
const INTERPRETERS = new Set(['python', 'python3', 'node', 'bun', 'perl', 'ruby', 'deno']);
const SHELLS = new Set(['sh', 'bash', 'zsh']);
const MAX_FUNCTION_DEPTH = 5;
const MAX_SEGMENTS_PER_CALL = 1000;

/** A tool call's place on the `order` scale segments use: a non-Bash call (an Edit, an Agent launch) sorts against commands with it. */
export const callOrder = (callIndex: number): number => callIndex * MAX_SEGMENTS_PER_CALL;

// ---- lexing ----

type Part = { text: string; quote: 'none' | 'single' | 'double' } | { subst: string; quote: 'none' | 'double' };
interface WordToken { type: 'word'; parts: Part[]; raw: string; start: number; end: number }
interface OpToken { type: 'op'; op: Separator | '(' | ')'; start: number; end: number }
interface RedirToken { type: 'redir'; op: string; fd?: string; target?: WordToken; body?: string; start: number; end: number }
type Token = WordToken | OpToken | RedirToken;

const isSpace = (char: string | undefined) => char === ' ' || char === '\t';
const isOpChar = (char: string | undefined) => char !== undefined && '|&;()<>\n'.includes(char);

/** The index just past the `))` of a `$((...))` whose first `(` is at `open`: arithmetic, so only parentheses count (its `<<` is a shift, not a heredoc). */
function closingArith(input: string, open: number): number {
	let depth = 0;
	let at = open;
	while (at < input.length) {
		if (input[at] === '(') depth++;
		else if (input[at] === ')' && --depth === 0) return at + 1;
		at++;
	}
	return input.length;
}

const isArithStart = (input: string, at: number) => input[at] === '$' && input[at + 1] === '(' && input[at + 2] === '(';

/** The index just past the `)` that closes a `$(` whose `(` is at `open`, skipping quoted text, arithmetic and heredoc bodies. */
function closingParen(input: string, open: number): number {
	let depth = 1;
	let at = open + 1;
	const pending: { delimiter: string; strip: boolean }[] = [];
	while (at < input.length && depth > 0) {
		const char = input[at];
		if (char === '\\') at += 2;
		else if (char === "'") {
			const end = input.indexOf("'", at + 1);
			at = end === -1 ? input.length : end + 1;
		}
		else if (char === '"') at = closingQuote(input, at) + 1;
		else if (char === '`') at = closingBacktick(input, at) + 1;
		else if (isArithStart(input, at)) at = closingArith(input, at + 1);
		else if (char === '\n' && pending.length) {
			// A heredoc's body runs from the next line to its delimiter line: quotes inside it are plain text.
			at++;
			for (const { delimiter, strip } of pending.splice(0)) {
				while (at < input.length) {
					const lineEnd = input.indexOf('\n', at);
					const line = input.slice(at, lineEnd === -1 ? input.length : lineEnd);
					at = lineEnd === -1 ? input.length : lineEnd + 1;
					if ((strip ? line.replace(/^\t+/, '') : line) === delimiter) break;
				}
			}
		}
		else if (char === '<' && input[at + 1] === '<' && input[at + 2] !== '<') {
			const heredoc = /^<<(-?)[ \t]*(?:'([^'\n]*)'|"([^"\n]*)"|([A-Za-z_][A-Za-z0-9_]*))/.exec(input.slice(at));
			if (heredoc) {
				pending.push({ delimiter: heredoc[2] ?? heredoc[3] ?? heredoc[4] ?? '', strip: heredoc[1] === '-' });
				at += heredoc[0].length;
			} else at += 2;
		}
		else {
			if (char === '(') depth++;
			else if (char === ')') depth--;
			at++;
		}
	}
	return at;
}

/** The index of the backtick that closes the one at `open`. */
function closingBacktick(input: string, open: number): number {
	let at = open + 1;
	while (at < input.length && input[at] !== '`') at += input[at] === '\\' ? 2 : 1;
	return Math.min(at, input.length);
}

/** The index of the `"` that closes the one at `open`: a `$(...)` or backtick inside it may hold quotes of its own. */
function closingQuote(input: string, open: number): number {
	let at = open + 1;
	while (at < input.length && input[at] !== '"') {
		if (input[at] === '\\') at += 2;
		else if (isArithStart(input, at)) at = closingArith(input, at + 1);
		else if (input[at] === '$' && input[at + 1] === '(') at = closingParen(input, at + 1);
		else if (input[at] === '`') at = closingBacktick(input, at) + 1;
		else at++;
	}
	return Math.min(at, input.length);
}

function lex(input: string): Token[] {
	const tokens: Token[] = [];
	const pendingHeredocs: RedirToken[] = [];
	let at = 0;
	const readHeredocBodies = () => {
		// `at` is just past a newline: each pending heredoc takes the lines up to its delimiter.
		for (const redir of pendingHeredocs.splice(0)) {
			const delimiter = redir.target ? wordLiteral(redir.target) : '';
			const lines: string[] = [];
			while (at < input.length) {
				const lineEnd = input.indexOf('\n', at);
				const line = input.slice(at, lineEnd === -1 ? input.length : lineEnd);
				at = lineEnd === -1 ? input.length : lineEnd + 1;
				if ((redir.op === '<<-' ? line.replace(/^\t+/, '') : line) === delimiter) break;
				lines.push(line);
			}
			redir.body = lines.join('\n');
		}
	};
	while (at < input.length) {
		const char = input[at]!;
		if (isSpace(char)) {
			at++;
			continue;
		}
		if (char === '\\' && input[at + 1] === '\n') {
			at += 2;
			continue;
		}
		if (char === '#') {
			while (at < input.length && input[at] !== '\n') at++;
			continue;
		}
		if (char === '\n') {
			tokens.push({ type: 'op', op: '\n', start: at, end: at + 1 });
			at++;
			if (pendingHeredocs.length) readHeredocBodies();
			continue;
		}
		const two = input.slice(at, at + 2);
		const three = input.slice(at, at + 3);
		if ((char === '<' || char === '>') && input[at + 1] === '(') {
			// Process substitution: a word whose content runs as a command.
			const end = closingParen(input, at + 1);
			tokens.push({ type: 'word', parts: [{ subst: input.slice(at + 2, end - 1), quote: 'none' }], raw: input.slice(at, end), start: at, end });
			at = end;
			continue;
		}
		if (two === '&&' || two === '||') {
			tokens.push({ type: 'op', op: two, start: at, end: at + 2 });
			at += 2;
			continue;
		}
		if (three === '&>>' || two === '&>') {
			const op = three === '&>>' ? three : two;
			at = pushRedirect(input, tokens, pendingHeredocs, op, undefined, at, at + op.length);
			continue;
		}
		if (char === '<' || char === '>') {
			const op = ['<<<', '<<-', '>>&'].includes(three) ? three : ['<<', '>>', '>&', '<&', '>|', '<>'].includes(two) ? two : char;
			at = pushRedirect(input, tokens, pendingHeredocs, op, undefined, at, at + op.length);
			continue;
		}
		if (char === '|') {
			tokens.push({ type: 'op', op: '|', start: at, end: two === '|&' ? at + 2 : at + 1 });
			at += two === '|&' ? 2 : 1;
			continue;
		}
		if (char === ';' || char === '&' || char === '(' || char === ')') {
			tokens.push({ type: 'op', op: char === ';' ? ';' : char, start: at, end: at + (two === ';;' ? 2 : 1) });
			at += two === ';;' ? 2 : 1;
			continue;
		}
		const word = readWord(input, at);
		at = word.end;
		// `2>file`: a word of digits right before a redirect is the redirect's file descriptor.
		if (/^\d+$/.test(word.raw) && (input[at] === '<' || input[at] === '>')) {
			const rest = input.slice(at, at + 3);
			const op = ['<<<', '<<-', '>>&'].includes(rest) ? rest : ['<<', '>>', '>&', '<&', '>|', '<>'].includes(rest.slice(0, 2)) ? rest.slice(0, 2) : rest[0]!;
			at = pushRedirect(input, tokens, pendingHeredocs, op, word.raw, word.start, at + op.length);
			continue;
		}
		tokens.push(word);
	}
	return tokens;
}

function pushRedirect(input: string, tokens: Token[], pendingHeredocs: RedirToken[], op: string, fd: string | undefined, start: number, after: number): number {
	let at = after;
	while (isSpace(input[at])) at++;
	const redir: RedirToken = { type: 'redir', op, ...(fd !== undefined && { fd }), start, end: at };
	if (at < input.length && !isOpChar(input[at])) {
		redir.target = readWord(input, at);
		at = redir.target.end;
		redir.end = at;
	}
	if (op === '<<' || op === '<<-') pendingHeredocs.push(redir);
	tokens.push(redir);
	return at;
}

function readWord(input: string, start: number): WordToken {
	const parts: Part[] = [];
	let literal = '';
	const flush = (quote: 'none' | 'double' = 'none') => {
		if (literal) parts.push({ text: literal, quote });
		literal = '';
	};
	let at = start;
	while (at < input.length) {
		const char = input[at]!;
		if (isSpace(char) || isOpChar(char)) break;
		if (char === '\\') {
			if (input[at + 1] === '\n') {
				at += 2;
				continue;
			}
			flush();
			parts.push({ text: input[at + 1] ?? '', quote: 'single' });
			at += 2;
		} else if (char === "'") {
			flush();
			const end = input.indexOf("'", at + 1);
			const close = end === -1 ? input.length : end;
			parts.push({ text: input.slice(at + 1, close), quote: 'single' });
			at = close + 1;
		} else if (char === '"') {
			flush();
			const close = closingQuote(input, at);
			readDouble(input.slice(at + 1, close), parts);
			at = close + 1;
		} else if (isArithStart(input, at)) {
				const end = closingArith(input, at + 1);
				literal += input.slice(at, end);
				at = end;
			} else if (char === '$' && input[at + 1] === '(') {
			flush();
			const end = closingParen(input, at + 1);
			parts.push({ subst: input.slice(at + 2, end - 1), quote: 'none' });
			at = end;
		} else if (char === '`') {
			flush();
			const close = closingBacktick(input, at);
			parts.push({ subst: input.slice(at + 1, close), quote: 'none' });
			at = close + 1;
		} else if (char === '$' && input[at + 1] === '{') {
			const end = input.indexOf('}', at);
			const close = end === -1 ? input.length : end + 1;
			literal += input.slice(at, close);
			at = close;
		} else {
			literal += char;
			at++;
		}
	}
	flush();
	return { type: 'word', parts, raw: input.slice(start, at), start, end: at };
}

/** A double-quoted string's inside: literal text (still expanded later) and its `$(...)` and backtick substitutions. */
function readDouble(inside: string, parts: Part[]): void {
	let literal = '';
	let at = 0;
	const flush = () => {
		parts.push({ text: literal, quote: 'double' });
		literal = '';
	};
	while (at < inside.length) {
		const char = inside[at]!;
		if (char === '\\' && '"\\$`\n'.includes(inside[at + 1] ?? '')) {
			// An escaped `$` stays literal: mark it so expansion leaves it alone.
			if (inside[at + 1] === '$') {
				flush();
				parts.push({ text: '$', quote: 'single' });
			} else if (inside[at + 1] !== '\n') literal += inside[at + 1];
			at += 2;
		} else if (isArithStart(inside, at)) {
				const end = closingArith(inside, at + 1);
				literal += inside.slice(at, end);
				at = end;
			} else if (char === '$' && inside[at + 1] === '(') {
			flush();
			const end = closingParen(inside, at + 1);
			parts.push({ subst: inside.slice(at + 2, end - 1), quote: 'double' });
			at = end;
		} else if (char === '`') {
			flush();
			const close = closingBacktick(inside, at);
			parts.push({ subst: inside.slice(at + 1, close), quote: 'double' });
			at = close + 1;
		} else {
			literal += char;
			at++;
		}
	}
	flush();
}

function wordLiteral(word: WordToken): string {
	return word.parts.map((part) => ('subst' in part ? `$(${part.subst})` : part.text)).join('');
}

// ---- parsing into simple commands ----

interface SimpleCommand {
	words: WordToken[];
	redirects: RedirToken[];
	start: number;
	end: number;
	next: Separator | null;
}

interface FunctionDef {
	body: SimpleCommand[];
	/** The text the body was parsed from: its commands' offsets point into it. */
	input: string;
}

type Item = { kind: 'command'; command: SimpleCommand } | { kind: 'function'; name: string; def: FunctionDef };

const NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const isBareWord = (token: Token | undefined, text: string) => token?.type === 'word' && token.raw === text;

/** The commands and function definitions of a token list, in order. `{`, `}`, `(` and `)` only group, so they are dropped. */
function parse(tokens: Token[], input: string): Item[] {
	const items: Item[] = [];
	let current: SimpleCommand | null = null;
	let lastCommand: SimpleCommand | null = null;
	const finish = (separator: Separator | null) => {
		if (current && (current.words.length || current.redirects.length)) {
			items.push({ kind: 'command', command: current });
			lastCommand = current;
		}
		current = null;
		if (separator && lastCommand && lastCommand.next === null) lastCommand.next = separator;
	};
	let at = 0;
	while (at < tokens.length) {
		const token = tokens[at]!;
		const atCommandStart = current === null || current.words.length === 0;
		// `name() { ...; }`, `name () (...)` or `function name [()] { ...; }`.
		if (atCommandStart && token.type === 'word') {
			const definition = functionDefinition(tokens, at, input);
			if (definition) {
				finish(null);
				items.push({ kind: 'function', name: definition.name, def: definition.def });
				at = definition.next;
				continue;
			}
			if (token.raw === '{' || token.raw === '}') {
				at++;
				continue;
			}
		}
		if (token.type === 'op') {
			if (token.op === '(' || token.op === ')') finish(null);
			else finish(token.op);
			at++;
			continue;
		}
		current ??= { words: [], redirects: [], start: token.start, end: token.end, next: null };
		if (token.type === 'word') {
			// A `}` after a command word closes a group only when it stands alone after a separator, which the branch above handles.
			current.words.push(token);
		} else current.redirects.push(token);
		current.end = token.end;
		at++;
	}
	finish(null);
	return items;
}

function functionDefinition(tokens: Token[], at: number, input: string): { name: string; def: FunctionDef; next: number } | null {
	let cursor = at;
	let name: string | null = null;
	const first = tokens[cursor];
	if (first?.type !== 'word') return null;
	if (first.raw === 'function' && tokens[cursor + 1]?.type === 'word' && NAME_RE.test((tokens[cursor + 1] as WordToken).raw)) {
		name = (tokens[cursor + 1] as WordToken).raw;
		cursor += 2;
		if (tokens[cursor]?.type === 'op' && (tokens[cursor] as OpToken).op === '(' && tokens[cursor + 1]?.type === 'op' && (tokens[cursor + 1] as OpToken).op === ')') cursor += 2;
	} else if (NAME_RE.test(first.raw) && tokens[cursor + 1]?.type === 'op' && (tokens[cursor + 1] as OpToken).op === '(' && tokens[cursor + 2]?.type === 'op' && (tokens[cursor + 2] as OpToken).op === ')') {
		name = first.raw;
		cursor += 3;
	} else return null;
	while (tokens[cursor]?.type === 'op' && (tokens[cursor] as OpToken).op === '\n') cursor++;
	const open = tokens[cursor];
	let close: number;
	if (isBareWord(open, '{')) {
		// The matching `}` is a bare word at a command's start: just after a separator or another brace.
		let depth = 0;
		close = -1;
		for (let index = cursor; index < tokens.length; index++) {
			const token = tokens[index]!;
			const previous = tokens[index - 1];
			const commandStart = index === cursor || previous?.type === 'op' || isBareWord(previous, '{') || isBareWord(previous, '}');
			if (!commandStart || token.type !== 'word') continue;
			if (token.raw === '{') depth++;
			else if (token.raw === '}' && --depth === 0) {
				close = index;
				break;
			}
		}
		if (close === -1) return null;
	} else if (open?.type === 'op' && open.op === '(') {
		let depth = 0;
		close = -1;
		for (let index = cursor; index < tokens.length; index++) {
			const token = tokens[index]!;
			if (token.type !== 'op') continue;
			if (token.op === '(') depth++;
			else if (token.op === ')' && --depth === 0) {
				close = index;
				break;
			}
		}
		if (close === -1) return null;
	} else return null;
	const bodyTokens = tokens.slice(cursor + 1, close);
	const body = parse(bodyTokens, input).flatMap((item) => (item.kind === 'command' ? [item.command] : []));
	return { name, def: { body, input }, next: close + 1 };
}

// ---- expansion ----

interface Scope {
	vars: Map<string, string>;
	functions: Map<string, FunctionDef>;
	positionals: string[] | null;
}

const VAR_RE = /\$(?:\{([A-Za-z_][A-Za-z0-9_]*|[0-9@*#?])(?::?-([^}]*))?\}|([A-Za-z_][A-Za-z0-9_]*)|([0-9@*#?]))/g;

/** One word's fields: quoted text is never split, an unquoted known variable is split on whitespace (as bash does), "$@" gives one field per argument. */
function expandWord(word: WordToken, scope: Scope): string[] {
	let fields: string[] = [''];
	let quotedAt = false;
	const append = (text: string) => {
		fields[fields.length - 1] += text;
	};
	for (const part of word.parts) {
		if ('subst' in part) {
			append(`$(${part.subst})`);
			continue;
		}
		if (part.quote === 'single') {
			append(part.text);
			quotedAt = true;
			continue;
		}
		if (part.quote === 'double') quotedAt = true;
		let last = 0;
		for (const match of part.text.matchAll(VAR_RE)) {
			append(part.text.slice(last, match.index));
			last = match.index! + match[0].length;
			const name = match[1] ?? match[3] ?? match[4] ?? '';
			if ((name === '@' || name === '*') && scope.positionals) {
				const args = scope.positionals;
				if (part.quote === 'double' && name === '@') {
					// "$@": the first argument joins what came before, the last what comes after, each one its own field.
					if (args.length === 0) continue;
					append(args[0]!);
					for (const arg of args.slice(1)) fields.push(arg);
				} else {
					const joined = args.join(' ');
					if (part.quote === 'double') append(joined);
					else splitInto(fields, joined);
				}
				continue;
			}
			const value = /^[0-9]$/.test(name) && scope.positionals ? (name === '0' ? undefined : scope.positionals[Number(name) - 1]) : scope.vars.get(name);
			const fallback = match[2];
			if (value === undefined && fallback === undefined) {
				append(match[0]);
				continue;
			}
			const text = value ?? fallback ?? '';
			if (part.quote === 'double') append(text);
			else splitInto(fields, text);
		}
		append(part.text.slice(last));
	}
	// An unquoted word that expands to nothing disappears; "$@" with no arguments is no word at all.
	if (!quotedAt) return fields.filter((field) => field !== '');
	return word.raw === '"$@"' && scope.positionals?.length === 0 ? [] : fields;
}

/** Bash's word splitting of an unquoted expansion: its first piece joins the current field, each further piece starts a new one. */
function splitInto(fields: string[], text: string): void {
	const [first = '', ...rest] = text.split(/[ \t\n]+/);
	fields.push(`${fields.pop() ?? ''}${first}`, ...rest);
}

// ---- segments ----

interface RawSegment {
	argv: string[];
	source: string;
	redirects: Redirect[];
	next: Separator | null;
	nested: boolean;
}

const ASSIGN_RE = /^([A-Za-z_][A-Za-z0-9_]*)=/;

function segmentsOf(input: string, scope: Scope, nested: boolean, depth: number, out: RawSegment[]): void {
	if (out.length >= MAX_SEGMENTS_PER_CALL) return;
	const items = parse(lex(input), input);
	for (const item of items) {
		if (item.kind === 'function') {
			scope.functions.set(item.name, item.def);
			continue;
		}
		emitCommand(item.command, input, scope, nested, depth, out);
	}
}

function emitCommand(command: SimpleCommand, input: string, scope: Scope, nested: boolean, depth: number, out: RawSegment[]): void {
	// Substitutions run first: their commands are nested segments.
	for (const word of command.words) for (const part of word.parts) if ('subst' in part) segmentsOf(part.subst, cloneScope(scope), true, depth + 1, out);
	const source = input.slice(command.start, command.end).trim();
	const words = [...command.words];
	const assignments: [string, WordToken][] = [];
	while (words.length && ASSIGN_RE.test(words[0]!.raw)) assignments.push([ASSIGN_RE.exec(words[0]!.raw)![1]!, words.shift()!]);
	const valueOf = (word: WordToken): string => {
		const eq = word.raw.indexOf('=');
		const valueWord = trimWord(word, eq + 1);
		return expandWord(valueWord, scope).join(' ');
	};
	// `export P=...` (and declare, local, readonly) sets a variable like a bare assignment.
	if (!words.length || ['export', 'declare', 'local', 'readonly', 'typeset'].includes(words[0]!.raw)) {
		const declared = words.length ? words.slice(1).filter((word) => ASSIGN_RE.test(word.raw)) : [];
		for (const [name, word] of [...assignments, ...declared.map((word) => [ASSIGN_RE.exec(word.raw)![1]!, word] as [string, WordToken])]) scope.vars.set(name, valueOf(word));
		if (!words.length) {
			// An assignment keeps its place in the and-or list (it decides what the exit code belongs to); parseCommand drops it afterwards.
			out.push({ argv: [], source, redirects: redirectsOf(command, scope), next: command.next, nested });
			return;
		}
	}
	const argv = words.flatMap((word) => expandWord(word, scope));
	// `shift [n]` inside a function body moves its arguments, as in `c() { t=$1; shift; bun .../$t.ts "$@"; }`.
	if (argv[0] === 'shift' && scope.positionals) scope.positionals.splice(0, Number(argv[1] ?? 1) || 1);
	const fn = argv[0] !== undefined ? scope.functions.get(argv[0]) : undefined;
	if (fn && depth < MAX_FUNCTION_DEPTH) {
		const inner = cloneScope(scope);
		inner.positionals = argv.slice(1);
		const before = out.length;
		for (const bodyCommand of fn.body) emitCommand({ ...bodyCommand }, fn.input, inner, nested, depth + 1, out);
		const added = out.slice(before);
		if (added.length) {
			// The body's last command takes the call's place in the and-or list; the call's own redirects apply to the whole body.
			added.at(-1)!.next = command.next;
			for (const segment of added) {
				segment.source = source;
				segment.redirects.push(...redirectsOf(command, scope));
			}
			return;
		}
	}
	out.push({ argv, source, redirects: redirectsOf(command, scope), next: command.next, nested });
	// `sh -c '<command>'`: its command runs too.
	const shellAt = SHELLS.has(argv[0] ?? '') ? argv.indexOf('-c') : -1;
	if (shellAt > 0 && argv[shellAt + 1]) segmentsOf(argv[shellAt + 1]!, cloneScope(scope), true, depth + 1, out);
}

function trimWord(word: WordToken, rawOffset: number): WordToken {
	// The value after `NAME=`: drop the name's characters from the first literal part (an assignment name is never quoted).
	let skip = rawOffset;
	const parts: Part[] = [];
	for (const part of word.parts) {
		if (skip > 0 && !('subst' in part) && part.quote === 'none') {
			if (part.text.length <= skip) {
				skip -= part.text.length;
				continue;
			}
			parts.push({ text: part.text.slice(skip), quote: 'none' });
			skip = 0;
		} else parts.push(part);
	}
	return { ...word, parts, raw: word.raw.slice(rawOffset) };
}

function redirectsOf(command: SimpleCommand, scope: Scope): Redirect[] {
	return command.redirects.map((redir) => ({
		op: redir.op,
		...(redir.fd !== undefined && { fd: redir.fd }),
		target: redir.target ? expandWord(redir.target, scope).join(' ') : '',
		...(redir.body !== undefined && { body: redir.body }),
	}));
}

function cloneScope(scope: Scope): Scope {
	return { vars: new Map(scope.vars), functions: new Map(scope.functions), positionals: scope.positionals ? [...scope.positionals] : null };
}

const negated = (argv: readonly string[]): boolean => {
	for (const word of argv) {
		if (word === '!') return true;
		if (!WRAPPERS.has(word)) return false;
	}
	return false;
};

/** The segments of one command, with statuses, before they are tied to a tool call. */
export function parseCommand(command: string, result: { exitCode?: number; isError: boolean; background?: boolean }): Omit<ShellSegment, 'callIndex' | 'order' | 'output' | 'callExit' | 'worked'>[] {
	const raw: RawSegment[] = [];
	segmentsOf(command, { vars: new Map(), functions: new Map(), positionals: null }, false, 0, raw);
	const blocked = result.isError && result.exitCode === undefined;
	const top = raw.filter((segment) => !segment.nested);
	const statusOf = (segment: RawSegment): SegmentStatus => {
		if (blocked) return 'failed';
		// `! cmd` exits with the opposite of cmd's status, so the call's exit says nothing sure about cmd.
		if (negated(segment.argv)) return 'unknown';
		if (segment.nested || result.background || result.exitCode === undefined) return 'unknown';
		const index = top.indexOf(segment);
		if (segment.next === '&') return 'unknown';
		const listStart = top.findLastIndex((candidate, at) => at < index && (candidate.next === ';' || candidate.next === '\n' || candidate.next === '&')) + 1;
		const before = top.slice(listStart, index);
		const after = top.slice(index);
		if (result.exitCode === 0) {
			const orBefore = before.some((candidate) => candidate.next === '||');
			const onlyAndAfter = after.slice(0, -1).every((candidate) => candidate.next === '&&');
			return !orBefore && onlyAndAfter && top.at(-1)?.next !== '&' ? 'ok' : 'unknown';
		}
		if (index === top.length - 1) return 'failed';
		const chainAfter = after.slice(0, -1).every((candidate) => candidate.next === '&&');
		const restCannotFail = top.slice(index + 1).every((candidate) => CANNOT_FAIL.has(candidate.argv[0] ?? ''));
		return chainAfter && restCannotFail ? 'failed' : 'unknown';
	};
	return raw
		.filter((segment) => segment.argv.length || segment.redirects.length)
		.map((segment) => ({ argv: segment.argv, text: segment.argv.join(' '), source: segment.source, redirects: segment.redirects, status: statusOf(segment), next: segment.next, nested: segment.nested }));
}

/** Every segment of every Bash call in a transcript, in order. */
export function shellSegments(toolCalls: readonly BashToolCall[]): ShellSegment[] {
	return toolCalls.flatMap((call, callIndex) => {
		if (call.name !== 'Bash') return [];
		const command = typeof call.input.command === 'string' ? call.input.command : '';
		const background = call.input.run_in_background === true;
		return parseCommand(command, { ...(call.exitCode !== undefined && { exitCode: call.exitCode }), isError: call.isError, background }).map((segment, index) => ({
			...segment,
			callIndex,
			order: callOrder(callIndex) + index,
			output: call.output,
			callExit: call.exitCode,
			worked: segment.status === 'ok' || (segment.status === 'unknown' && call.exitCode === 0),
		}));
	});
}

// ---- dashboard CLI calls ----

/** Where a segment runs a `.ts` script (`bun [run] path/x.ts`, `node x.ts`, `./x.ts`, behind env, timeout or time), or -1. */
function programIndex(argv: readonly string[]): number {
	let at = 0;
	while (at < argv.length && ASSIGN_RE.test(argv[at]!)) at++;
	for (;;) {
		const word = argv[at];
		if (word === 'env') {
			at++;
			while (at < argv.length && (ASSIGN_RE.test(argv[at]!) || argv[at]!.startsWith('-'))) at++;
		} else if (word === 'timeout') {
			at++;
			while (at < argv.length && argv[at]!.startsWith('-')) at++;
			at++;
		} else if (word !== undefined && WRAPPERS.has(word)) at++;
		else break;
	}
	return at;
}

function scriptIndex(argv: readonly string[]): number {
	let at = programIndex(argv);
	if (RUNTIMES.has(argv[at] ?? '')) {
		at++;
		if (argv[at] === 'run') at++;
		while (at < argv.length && argv[at]!.startsWith('-')) at++;
	}
	return argv[at]?.endsWith('.ts') ? at : -1;
}

const scriptName = (word: string) => word.slice(word.lastIndexOf('/') + 1).replace(/\.ts$/, '');

export function cliCallOf(segment: ShellSegment): CliCall | null {
	const at = scriptIndex(segment.argv);
	if (at === -1) return null;
	const args = segment.argv.slice(at + 1);
	const flagList: [string, string | true][] = [];
	const positionals: string[] = [];
	for (let index = 0; index < args.length; index++) {
		const word = args[index]!;
		if (word.startsWith('--') && word.length > 2) {
			const eq = word.indexOf('=');
			if (eq !== -1) flagList.push([word.slice(2, eq), word.slice(eq + 1)]);
			else {
				const name = word.slice(2);
				const value = args[index + 1];
				if (!BOOLEAN_FLAGS.has(name) && value !== undefined && !value.startsWith('--')) {
					flagList.push([name, value]);
					index++;
				} else flagList.push([name, true]);
			}
		} else positionals.push(word);
	}
	return {
		...segment,
		tool: scriptName(segment.argv[at]!),
		sub: positionals[0] ?? null,
		args,
		flags: Object.fromEntries(flagList),
		flagList,
		positionals: positionals.slice(1),
	};
}

// ---- file writes ----

// An inline script that names a file may only read it: its paths count as writes only when the code writes something.
const SCRIPT_WRITES_RE = /open\([^)]*,\s*["'][wax+]|write_text|writeFileSync|writeFile\(|json\.dump\(|Bun\.write|(?<!(?:sys\.std(?:out|err)|process\.std(?:out|err)|console)(?:\.buffer)?)\.write\(/;
const SCRIPT_PATH_RE = /[\w.~$/{}@-]*(?:\/[\w.@-]+|\.(?:json|jsonl|md|ts|js|yaml|yml|txt|sh))\b/g;

function scriptOf(argv: readonly string[], redirects: readonly Redirect[]): string | null {
	const program = argv[0] ?? '';
	if (!INTERPRETERS.has(program)) return null;
	const inline = argv.findIndex((word) => word === '-c' || word === '-e' || word === '--eval' || word === '-pe' || word === '-ne');
	if (inline !== -1 && argv[inline + 1] !== undefined) return argv[inline + 1]!;
	// A heredoc is the program when the interpreter reads its code from stdin: no script file named (`python3 <<EOF`), or `-` among its
	// arguments (`python3 -I - "$ts" <<'EOF'`). `python3 tool.py <<EOF` feeds data to a script instead.
	const fed = redirects.find((redir) => redir.op === '<<' || redir.op === '<<-' || redir.op === '<<<');
	const namesAScript = argv.slice(1).some((word) => !word.startsWith('-') && /\.(?:py|js|mjs|cjs|ts|pl|rb)$/.test(word));
	if (fed && (argv.includes('-') || (!namesAScript && argv.slice(1).every((word) => word.startsWith('-'))))) return fed.body ?? fed.target;
	return null;
}

function nonFlags(args: readonly string[]): string[] {
	return args.filter((word) => !word.startsWith('-'));
}

/** The files a segment writes, as far as its words say. */
export function segmentWrites(segment: ShellSegment): FileWrite[] {
	if (segment.status === 'failed') return [];
	const writes: FileWrite[] = [];
	const add = (path: string, via: string, text = '') => {
		if (!path || path === '/dev/null' || /^&?\d$/.test(path)) return;
		if (writes.some((write) => write.path === path && write.via === via)) return;
		writes.push({ path, via, text, command: segment.text, callIndex: segment.callIndex, order: segment.order, status: segment.status, worked: segment.worked });
	};
	const heredoc = segment.redirects.find((redir) => redir.body !== undefined)?.body ?? '';
	for (const redir of segment.redirects) {
		if (/^(?:>|>>|>\||&>|&>>|<>)$/.test(redir.op)) add(redir.target, 'redirect', heredoc);
		// `>&file` writes the file; `>&2` and `>&-` only move or close a descriptor.
		else if (redir.op === '>&' && !/^(?:\d+|-)$/.test(redir.target)) add(redir.target, 'redirect', heredoc);
	}
	const [program = '', ...args] = segment.argv.slice(programIndex(segment.argv));
	if (program === 'tee') for (const file of nonFlags(args)) add(file, 'tee', heredoc);
	if (program === 'sed' && args.some((word) => /^-[a-zA-Z]*i/.test(word) || word.startsWith('--in-place'))) {
		const scripted = args.some((word) => word === '-e' || word === '-f' || word === '--expression');
		// BSD sed's `-i ''` (or `-i .bak`) takes the backup suffix as its own word; -e and -f take the script.
		const files = nonFlags(args.filter((word, index) => !(index > 0 && (/^-[ef]$|^--expression$/.test(args[index - 1]!) || (args[index - 1] === '-i' && (word === '' || word.startsWith('.')))))));
		for (const file of scripted ? files : files.slice(1)) add(file, 'sed');
	}
	if (program === 'perl' && args.some((word) => /^-[a-zA-Z]*i/.test(word))) {
		const files = nonFlags(args.filter((word, index) => !(index > 0 && /^-[a-zA-Z]*e$/.test(args[index - 1]!))));
		for (const file of files) add(file, 'perl');
	}
	if (program === 'cp' || program === 'mv' || program === 'install') {
		const files = nonFlags(args);
		if (files.length >= 2) add(files.at(-1)!, program);
		if (program === 'mv') for (const file of files.slice(0, -1)) add(file, 'mv');
	}
	if (program === 'rm') for (const file of nonFlags(args)) add(file, 'rm');
	const script = scriptOf(segment.argv.slice(programIndex(segment.argv)), segment.redirects);
	if (script && SCRIPT_WRITES_RE.test(script)) for (const match of script.matchAll(SCRIPT_PATH_RE)) add(match[0], 'script', script);
	return writes;
}

/** Every file a transcript's tool calls may have written: Write and Edit calls that did not fail, and the Bash segments above. */
export function fileWritesOf(toolCalls: readonly BashToolCall[], segments: readonly ShellSegment[]): FileWrite[] {
	const viaTools = toolCalls.flatMap((call, callIndex): FileWrite[] => {
		if (!['Write', 'Edit', 'MultiEdit', 'NotebookEdit'].includes(call.name) || call.isError) return [];
		const target = call.input.file_path ?? call.input.notebook_path;
		const text = [call.input.content, call.input.new_string, call.input.new_source, call.input.edits === undefined ? undefined : JSON.stringify(call.input.edits)].filter((value) => typeof value === 'string').join('\n');
		return typeof target === 'string' ? [{ path: target, via: call.name, text, command: '', callIndex, order: callOrder(callIndex), status: 'ok' as const, worked: true }] : [];
	});
	return [...viaTools, ...segments.flatMap(segmentWrites)].sort((a, b) => a.order - b.order);
}
