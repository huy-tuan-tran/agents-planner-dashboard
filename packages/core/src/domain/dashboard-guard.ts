// The pure decision of the dashboard guards: which tool calls a session that must not reach back into the dashboard may not make. Used by
// the chat host's PreToolUse hook (apps/server/src/addons/chat-engine/chat-host/guard-hook.ts) and by apps/hooks/tool-guard.ts, the hook any `claude` the repo
// starts can be given through `--settings`. It reads a call's input as text, so it is a tripwire, not a boundary: a command that builds the
// address or path at run time (a variable, arithmetic, a script it writes first) gets past it.
//
// With a port (or several): every tool is denied a loopback host in any spelling followed by the port; tools that run or connect (Bash, WebFetch, any
// mcp__ tool) also the port after any host or standing alone, /dev/tcp and /dev/udp. With a socket folder: any tool naming it or a
// chat-hosts socket, and a tool that runs or connects also any mention of chat-hosts. Read, Edit, Write, Grep and Glob get only the
// first check of each, so a session can still edit docs that mention the port or chat-hosts.
// With denied paths: Read, Glob, Grep and Bash naming a path under one. With denied CLIs: Bash naming one of those repo CLIs. With hosts
// (the network view's `<ip>:<port>`): every tool naming one, its port given as a guarded port too.
// Always, whatever the rules: the add-on switch (a data folder's addons.json, written only by addons.ts on the user's words) is not written by
// Write, Edit, MultiEdit or NotebookEdit, nor its proof (global/addons-trace.jsonl), and a Bash command may not name either with a data folder.
// Likewise the autopilot switch's proof: a data folder's trace files (trace.jsonl under .agents/dashboard, .agents/planner, .runtime/ or AGENT_PLANNER_DATA)
// and .runtime/autopilot/<id>.json, and the ledger of the user's words (.runtime/user-messages/: the HMAC .key, the day files, the claims) are not written by those four tools. A Bash command, read per segment (; & && || | newline, quotes never count), may not
// redirect onto one (>, >>, >|, 2>, &>), run an interpreter in a segment naming one, aim tee, cp, mv, rsync, install, ln, dd of=, sed -i or truncate at one,
// or replace a data folder's projects/<id>, .runtime or .runtime/autopilot (cp, mv, rsync, install, ln onto it, rm -r). Reading or copying one out is allowed.
// A data folder counts by its .agents name, AGENT_PLANNER_DATA and its siblings, a registered dashboard's data folder or the hook state folder; a cd (also after ( { builtin command) moves where a relative path lands.

import { lstatSync, readlinkSync, statSync } from 'node:fs';
import path from 'node:path';
import { dashboardsFile, readDashboards } from '../storage/dashboard-list.ts';
import { objectFields } from '../storage/json-fields.ts';

export interface GuardRules {
	/** The dashboard's port. */
	port?: number;
	/** More ports guarded the same way (tool-guard.ts's repeated --port: the live dashboard's and an eval's stand-in; the network view's). */
	ports?: readonly number[];
	/** Addresses (`<ip>:<port>`) that are the dashboard too, outside loopback: the network view's. Every tool is denied naming one. */
	hosts?: readonly string[];
	/** The folder holding the chat hosts' sockets (the runtime folder's chat-hosts/). */
	socketDir?: string;
	/** Files and folders (absolute, or a repo-relative tail such as `skills/agent-planner/evals`) that Read, Glob, Grep and Bash may not name. */
	denyPaths?: readonly string[];
	/** Repo CLI file names (`plan.ts`, `pending.ts`) that a Bash command may not run. */
	denyClis?: readonly string[];
	/** Absolute folders the file-writing tools (Write, Edit, MultiEdit, NotebookEdit) may not write under; Bash is held by the sandbox. */
	denyWrites?: readonly string[];
	/** Who is guarded, as the messages name it: "the chat session" gives "the chat session may not reach the chat hosts". */
	caller: string;
}

// Inputs are read this deep and this long; a bigger input is still checked, on the part read.
const MAX_DEPTH = 8;
const MAX_CHARS = 1024 * 1024;
const BROWSER_TOOL_RE = /^mcp__.*(?:chrome|browser|playwright|puppeteer)|^WebFetch$/i;
const PATH_READING_TOOLS = new Set(['Read', 'Glob', 'Grep', 'Bash']);
const FILE_WRITING_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);

const MAX_LINKS = 40;

/** The files of a data folder (`.agents/dashboard` or `.agents/planner`) only a CLI writes, by their path inside it: the add-on switch and its proof (storage/addons-file.ts). */
export const CLI_ONLY_DATA_FILES = ['addons.json', 'global/addons-trace.jsonl'] as const;
const DATA_FOLDER_RE = /(?:^|[\\/])\.agents[\\/](?:dashboard|planner)$/i;
/** A path that is one of CLI_ONLY_DATA_FILES in a data folder, as spelled or where its symlinks land. */
const isCliOnlyDataFile = (file: string): boolean =>
	[path.resolve(file), landingPath(file) ?? path.resolve(file)].some((candidate) =>
		CLI_ONLY_DATA_FILES.some((inside) => {
			const parts = inside.split('/');
			const tail = folded(candidate).split(/[\\/]/).slice(-parts.length);
			const folder = candidate.split(/[\\/]/).slice(0, -parts.length).join(path.sep);
			return tail.join('/') === inside && DATA_FOLDER_RE.test(folder);
		}),
	);
/** A data folder's trace file or autopilot switch file (the proof of the user's own autopilot click), as spelled or where its symlinks land. A folder counts by its `.agents/dashboard` or `.agents/planner` name, a `.runtime` folder, or AGENT_PLANNER_DATA. */
const AUTOPILOT_PROOF_PATH_RES = [
	/\.agents\/(?:dashboard|planner)\/(?:[^/]+\/)*trace(?:\/\d{4}-\d{2})?\.jsonl$/,
	/\/\.runtime\/(?:[^/]+\/)*trace(?:\/\d{4}-\d{2})?\.jsonl$/,
	/\/\.runtime\/autopilot\/[^/]+\.json$/,
	// The ledger of the user's words and its HMAC key: a session never writes either (reads stay allowed).
	/\/\.runtime\/user-messages\/(?:[^/]+\/)*[^/]+$/,
	// The record of the user's handoff clicks, and its lock: the dashboard alone writes them.
	/\/\.runtime\/(?:handoff-runs\.json|\.handoff-runs\.lock)$/,
];
/** The folders whose replacement replaces the proof inside: a project's folder (holds trace.jsonl), .runtime and .runtime/autopilot. */
const AUTOPILOT_PROOF_FOLDER_RES = [/\.agents\/(?:dashboard|planner)\/(?:projects\/[^/]+|\.runtime(?:\/autopilot|\/user-messages)?)$/];
/**
 * Data and runtime folders protected by where they are, not by an `.agents/` name: the data folder the environment names (AGENT_PLANNER_DATA,
 * DASHBOARD_DATA_DIR, DASHBOARD_PLANS_BASE), each registered dashboard's data folder (the machine's list, a file read, no network or process) and the hook state folder
 * (DASHBOARD_HOOK_STATE_DIR, a runtime folder itself). Read again when the list file, or one of those variables, changes.
 */
interface ProtectedRoot {
	dir: string;
	/** The folder is a `.runtime` folder itself (the hook state folder), not the data folder holding one. */
	runtimeOnly: boolean;
}
let protectedRootsCache: { key: string; roots: ProtectedRoot[] } | null = null;
const protectedRoots = (): ProtectedRoot[] => {
	const env = process.env;
	let listFile = '';
	let stamp = '';
	try {
		listFile = dashboardsFile(env);
		const info = statSync(listFile);
		stamp = `${info.mtimeMs}:${info.size}`;
	} catch {
		// no list file: the environment's folders still count
	}
	const key = [listFile, stamp, env.DASHBOARD_HOOK_STATE_DIR, env.AGENT_PLANNER_DATA, env.DASHBOARD_DATA_DIR, env.DASHBOARD_PLANS_BASE].join('\0');
	if (protectedRootsCache?.key === key) return protectedRootsCache.roots;
	const roots: ProtectedRoot[] = [];
	for (const dir of [env.AGENT_PLANNER_DATA, env.DASHBOARD_DATA_DIR, env.DASHBOARD_PLANS_BASE]) if (dir) roots.push({ dir: path.resolve(dir), runtimeOnly: false });
	if (env.DASHBOARD_HOOK_STATE_DIR) roots.push({ dir: path.resolve(env.DASHBOARD_HOOK_STATE_DIR), runtimeOnly: true });
	try {
		for (const entry of readDashboards(env).entries) roots.push({ dir: path.resolve(entry.dataDir), runtimeOnly: false });
	} catch {
		// an unreadable list protects nothing more
	}
	protectedRootsCache = { key, roots };
	return roots;
};
const matchesProofPath = (candidate: string, res: readonly RegExp[], inEnvData: RegExp): boolean => {
	const normal = folded(candidate).split(path.sep).join('/').replace(/\/+$/, '');
	if (res.some((re) => re.test(normal))) return true;
	// Inside a protected folder the path is read as it would be under a data folder's `.runtime`: its tail decides.
	return protectedRoots().some(({ dir, runtimeOnly }) => {
		if (!isInside(candidate, dir)) return false;
		const tail = path.relative(folded(dir), folded(candidate)).split(path.sep).join('/');
		const inside = `/${runtimeOnly ? '.runtime/' : ''}${tail}`.replace(/\/+$/, '');
		return res.some((re) => re.test(inside)) || inEnvData.test(inside);
	});
};
const isAutopilotProofFile = (file: string): boolean =>
	[path.resolve(file), landingPath(file) ?? path.resolve(file)].some((candidate) => matchesProofPath(candidate, AUTOPILOT_PROOF_PATH_RES, /\/trace(?:\/\d{4}-\d{2})?\.jsonl$|\/\.runtime\/user-messages\/(?:[^/]+\/)*[^/]+$|\/\.runtime\/(?:handoff-runs\.json|\.handoff-runs\.lock)$/));

/** Any path at or under a data folder's `.runtime/user-messages` (the ledger of the user's words: the key, day files, claims): nothing removes, moves out or replaces it. */
const LEDGER_PATH_RE = /\.runtime\/user-messages(?:\/.*)?$/;
const namesLedger = (text: string): boolean => LEDGER_PATH_RE.test(text.replace(/\\/g, '/').replace(/\/+$/, ''));
/**
 * Whether an operand names the ledger or a path under it, the way the autopilot proof files are resolved: as spelled, where `path.resolve` puts it and where its symlinks land. Fail closed where the
 * place cannot be worked out: a `$` variable, `~`, a backtick or a glob in a path that mentions `.runtime`, the ledger's names or a data-folder variable, and a relative path after a `cd` that
 * names the ledger or its key or claims.
 */
/** Where a path can land: itself if absolute, else from each working directory a `cd` may have left the command in. */
const resolvedFrom = (text: string, bases: readonly string[]): string[] => [...new Set(bases.map((base) => path.resolve(base, text)))];
const namesLedgerPath = (text: string, cwdUnknown: boolean, bases: readonly string[] = [process.cwd()]): boolean => {
	const plain = text.trim().replace(/\\/g, '/');
	if (!plain) return false;
	if (namesLedger(plain)) return true;
	if (/[$~`*?[{]/.test(plain)) return /\.run|runtime|user-|messages|\.key|\.claims/i.test(plain) || (/^[$~]/.test(plain) && /DATA|RUNTIME|LEDGER|STATE/i.test(plain));
	if (cwdUnknown && !path.isAbsolute(plain)) return /user-messages|\.key\b|\.claims/.test(plain) || resolvedFrom(plain, bases).some((candidate) => namesLedger(candidate) || namesLedger(landingPath(candidate) ?? candidate));
	return resolvedFrom(plain, bases).some((candidate) => namesLedger(candidate) || namesLedger(landingPath(candidate) ?? candidate));
};
/** A pipeline in which an earlier piece names a ledger path and a later piece deletes or moves what it is fed (`ls ledger | xargs rm`, `find ledger | xargs mv`). */
const pipesLedgerToDelete = (command: string): boolean => {
	const pieces = command.split(/(?<!\|)\|(?!\|)/);
	return pieces.some((piece, index) => index < pieces.length - 1 && /user-messages|\.runtime[\\/]+user-/.test(piece) && pieces.slice(index + 1).some((later) => /(?:^|[\s;&(\/])(?:rm|unlink|rmdir|shred|mv)(?=\s|$)/.test(later)));
};

// Bash: a command is cut into segments at ; & && || | and newlines outside quotes, each into words. A quote's content is one word and never a verb or flag.
interface ShellWord {
	text: string;
	/** Any part of it was quoted. */
	quoted: boolean;
	/** The text before its first quoted part: where a redirect operator can stand. */
	plain: string;
}
const parseShellSegments = (command: string): ShellWord[][] => {
	const segments: ShellWord[][] = [[]];
	let word: ShellWord | null = null;
	let quote = '';
	const endWord = () => {
		if (word) segments[segments.length - 1]?.push(word);
		word = null;
	};
	const endSegment = () => {
		endWord();
		if (segments[segments.length - 1]?.length) segments.push([]);
	};
	const open = (): ShellWord => {
		word ??= { text: '', quoted: false, plain: '' };
		return word;
	};
	const add = (char: string, quoted: boolean) => {
		const current = open();
		current.text += char;
		if (quoted) current.quoted = true;
		else if (!current.quoted) current.plain += char;
	};
	for (let index = 0; index < command.length; index++) {
		const char = command[index] ?? '';
		const next = command[index + 1];
		const previous = command[index - 1];
		if (quote) {
			if (char === quote) quote = '';
			else if (char === '\\' && quote === '"' && next !== undefined) add(command[++index] ?? '', true);
			else add(char, true);
			continue;
		}
		if (char === "'" || char === '"') {
			quote = char;
			open().quoted = true;
		} else if (char === '\\' && next !== undefined) add(command[++index] ?? '', true);
		else if (/\s/.test(char)) {
			if (char === '\n') endSegment();
			else endWord();
		} else if (char === ';') endSegment();
		else if (char === '|' && previous !== '>') {
			if (next === '|') index++;
			endSegment();
		} else if (char === '&' && next !== '>' && previous !== '>') {
			if (next === '&') index++;
			endSegment();
		} else add(char, false);
	}
	endSegment();
	return segments.filter((segment) => segment.length);
};

const SHELL_ENV_ASSIGN_RE = /^[A-Za-z_]\w*=/;
const WRAPPER_COMMANDS = new Set(['builtin', 'sudo', 'env', 'command', 'nice', 'time', 'nohup', 'exec', 'timeout', 'xargs', 'stdbuf', 'ionice', 'doas', 'flock']);
/** What a wrapper takes before its command: flags, a duration or number, a `{}` placeholder (flock also its lock file). */
const WRAPPER_OPTION_RE = /^(?:-.*|\d+(?:\.\d+)?[smhd]?|\{\}|[A-Z]{2,7})$/;
/** Shell words that run the command after them, which the stripping of a group's opening did not remove: such a segment is read as an unknown verb. */
const SHELL_KEYWORD_VERBS = new Set(['if', 'then', 'else', 'elif', 'do', 'while', 'until', 'time', 'coproc', 'case', 'in', 'esac', 'select', 'function', '!', '{', '(']);
const INTERPRETER_RE = /^(?:python[\d.]*|node|bun|deno|perl|ruby|sh|bash|zsh|dash|eval|source|\.)$/;
/** A segment that runs code it builds or finds at run time: a substitution, a backtick, find -exec. */
const RUNS_CODE_RE = /\$\(|`|(?:^|\s)-exec(?:dir)?(?:\s|$)/;
/** The old raw-text redirect, kept as a fallback for what the word split misses (`echo x>/path/trace.jsonl`). */
const RAW_REDIRECT_RE = /(?<![<>])>>?\|?(?!&)\s*["']?([^\s;|&"'<>()]*)/g;
const PROOF_MARKER_RE = /\.agents[\\/](?:dashboard|planner)|\.runtime|AGENT_PLANNER_DATA|DASHBOARD_PLANS_BASE|DASHBOARD_DATA_DIR/;
const PROOF_NAME_IN_TEXT_RE = /trace\.jsonl|trace[\\/]+\d{4}-\d{2}\.jsonl|\.runtime[\\/]+autopilot[\\/]+[\w.-]+\.json|\.runtime[\\/]+user-messages(?:[\\/]|$)|\.runtime[\\/]+(?:handoff-runs\.json|\.handoff-runs\.lock)/;
const REDIRECT_RE = /^(?:\d+|&)?(?:>>|>\||>)(?!&)/;
const MARKED_PROOF_FILE_RE = /(?:^|\/)trace(?:\/\d{4}-\d{2})?\.jsonl$|\.runtime\/autopilot\/[^/]+\.json$|\.runtime\/user-messages\/(?:[^/]+\/)*[^/]+$|\.runtime\/(?:handoff-runs\.json|\.handoff-runs\.lock)$/;
const MARKED_PROOF_FOLDER_RE = /(?:\.agents\/(?:dashboard|planner)|AGENT_PLANNER_DATA\}?|DASHBOARD_\w+\}?)\/(?:projects\/[^/]+|\.runtime(?:\/autopilot|\/user-messages)?)$/;

/** A relative folder name that is a proof folder wherever the command stands: `.runtime`, `autopilot`, `user-messages`, `projects/<id>` (used only after a `cd` whose target cannot be worked out). */
const RELATIVE_PROOF_FOLDER_RE = /^(?:\.runtime(?:\/(?:autopilot|user-messages))?|autopilot|user-messages|projects\/[^/]+)$/;

/** After a `cd` whose folder is lost, a relative name can be anything: a parent of a proof folder (`dashboard`, `.agents`) or a `../` path into one, so each is a possible proof path. */
const possibleProofTarget = (text: string, lost: boolean): boolean => lost && !path.isAbsolute(text.replace(/\)+$/, ''));

const usablePath = (word: string, quoted: boolean): boolean => !(quoted && /\s/.test(word));
/**
 * A word that names a proof file (or, with `folder`, a proof folder): by a data-folder marker in its text, or where it lands from the working directory,
 * which is each of `bases` (the starting folder and where each `cd` could have left the command). `cwdUnknown`: a cd came before, so a relative proof file
 * name fails closed; `lost`: a cd whose target could not be worked out came before, so a relative proof folder name fails closed too.
 */
const namesProofPath = (text: string, folder: boolean, cwdUnknown = false, bases: readonly string[] = [process.cwd()], lost = false): boolean => {
	const trimmed = text.replace(/\)+$/, '').replace(/[\\/]+$/, '');
	if (!trimmed) return false;
	if (PROOF_MARKER_RE.test(trimmed) && (folder ? MARKED_PROOF_FOLDER_RE : MARKED_PROOF_FILE_RE).test(trimmed.replace(/\\/g, '/'))) return true;
	// Fail closed where the place cannot be worked out: a variable or ~ in a path that names a proof file, or a relative one after a cd.
	if (!folder && PROOF_NAME_IN_TEXT_RE.test(trimmed) && (/[$~`]/.test(trimmed) || (cwdUnknown && !path.isAbsolute(trimmed)))) return true;
	if (folder && lost && !path.isAbsolute(trimmed) && RELATIVE_PROOF_FOLDER_RE.test(trimmed.replace(/\\/g, '/').replace(/^(?:\.\/)+/, ''))) return true;
	if (/[$~`]/.test(trimmed)) return false;
	return folder
		? resolvedFrom(trimmed, bases).some((resolved) => [resolved, landingPath(resolved) ?? resolved].some((candidate) => matchesProofPath(candidate, AUTOPILOT_PROOF_FOLDER_RES, /\/(?:projects\/[^/]+|\.runtime(?:\/autopilot|\/user-messages)?)$/)))
		: resolvedFrom(trimmed, bases).some((resolved) => isAutopilotProofFile(resolved));
};

/** Verbs a `coproc NAME` may be followed by: when the word after the optional NAME is one of these, the NAME is dropped so the verb is read. */
const COPROC_KNOWN_VERBS = new Set(['rm', 'mv', 'cp', 'rsync', 'install', 'ln', 'tee', 'dd', 'truncate', 'sed', 'unlink', 'rmdir', 'shred', 'find']);
/** A `case` arm's end: `pat)`, `(pat)`, or a quoted pattern ending in `)`. */
const isArmEnd = (word: ShellWord): boolean => (word.quoted ? word.text.endsWith(')') : /^\(?[^\s()]+\)$/.test(word.text));
/** Drops a group's opening from a segment's words: `(`, `{`, `!` and the compound keywords (`if`, `then`, `else`, `elif`, `do`, `while`, `until`, `time` with its `-p` and `--`, `coproc` with its NAME when a known verb follows), a `case` arm's `pattern)` (also `(pattern)`, a quoted pattern and a glued `)cmd`) and leading parentheses (`(cd d`), so the verb is what runs. What it cannot read stays as a keyword verb, which the caller treats as unknown. */
const withoutGroupOpening = (words: ShellWord[]): ShellWord[] => {
	let rest = words;
	let afterTime = false;
	for (;;) {
		const head = rest[0];
		if (!head) return rest;
		if (!head.quoted && /^(?:\(+|\{|!|if|then|else|elif|do|while|until|time)$/.test(head.text)) {
			afterTime = head.text === 'time';
			rest = rest.slice(1);
		} else if (!head.quoted && head.text === 'coproc') {
			if (rest[1] && COPROC_KNOWN_VERBS.has(rest[1].text)) rest = rest.slice(1);
			else if (rest[2] && COPROC_KNOWN_VERBS.has(rest[2].text)) rest = rest.slice(2);
			else return rest;
		} else if (afterTime && !head.quoted && /^(?:-p|--)$/.test(head.text)) rest = rest.slice(1);
		// `case x in pat) cmd`: the command after the first arm end runs.
		else if (!head.quoted && head.text === 'case' && rest.some(isArmEnd)) rest = rest.slice(rest.findIndex(isArmEnd) + 1);
		// A `case` arm's pattern (`pat) rm -rf x`): the command after it runs.
		else if (rest.length > 1 && isArmEnd(head)) rest = rest.slice(1);
		else if (!head.quoted && /^\(?[^\s()]+\)[^\s()]+$/.test(head.text)) return [{ text: head.text.replace(/^\(?[^\s()]+\)/, ''), quoted: false, plain: head.plain.replace(/^\(?[^\s()]+\)/, '') }, ...rest.slice(1)];
		else if (!head.quoted && /^\(+./.test(head.text)) {
			rest = [{ text: head.text.replace(/^\(+/, ''), quoted: head.quoted, plain: head.plain.replace(/^\(+/, '') }, ...rest.slice(1)];
			// `(x)` alone is an arm pattern or a group of one word: loop again only when the unwrapped head is an arm end with more words after it.
			if (!(rest.length > 1 && isArmEnd(rest[0] as ShellWord))) return rest;
		} else return rest;
	}
};
/** The target of a `cd` or `pushd` (also after `builtin`, `command`, `(`, `{`): the word after it ('' for none, null when the segment is no cd). */
const cdTargetOf = (words: ShellWord[]): string | null => {
	const rest = withoutGroupOpening(words);
	let start = 0;
	while (rest[start] && (SHELL_ENV_ASSIGN_RE.test(rest[start]?.text ?? '') || ['builtin', 'command'].includes(rest[start]?.text ?? ''))) start++;
	const verb = (rest[start]?.text ?? '').split('/').pop();
	if (verb !== 'cd' && verb !== 'pushd') return null;
	return rest.slice(start + 1).find((word) => word.quoted || !word.text.startsWith('-'))?.text.replace(/\)+$/, '') ?? '';
};

/** Whether one command writes a proof file, or replaces a proof folder, by a redirect, an interpreter, or a verb aimed at it. Reading or copying one out is not. */
/** How many folders a chain of cds may leave the command in before the guard stops tracking them. */
const MAX_CD_BASES = 16;

const namesProofWrite = (command: string): boolean => {
	for (const match of command.matchAll(RAW_REDIRECT_RE)) if (match[1] && namesProofPath(match[1], false)) return true;
	if (pipesLedgerToDelete(command)) return true;
	let cwdUnknown = false;
	let lost = false;
	let bases = [process.cwd()];
	return parseShellSegments(command).some((rawWords) => {
		const words = withoutGroupOpening(rawWords);
		const moved = cwdUnknown;
		const wasLost = lost;
		const here = bases;
		const target = cdTargetOf(rawWords);
		if (target !== null) {
			cwdUnknown = true;
			if (!target || target === '-' || /[$~`*?[{]/.test(target)) lost = true;
			else {
				const widened = [...new Set([...bases, ...bases.map((base) => path.resolve(base, target))])];
				// Past the cap the places the command can be in are no longer tracked, so it fails closed like an unknown target (dropping some would hide a folder).
				if (widened.length > MAX_CD_BASES) lost = true;
				else bases = widened;
			}
		}
		const args: ShellWord[] = [];
		for (let index = 0; index < words.length; index++) {
			const entry = words[index];
			if (!entry) continue;
			if (/^\d*<(?![<>(])/.test(entry.plain)) {
				if (entry.text.replace(/^\d*</, '') === '') index++;
				continue;
			}
			const match = REDIRECT_RE.exec(entry.plain);
			if (!match) {
				args.push(entry);
				continue;
			}
			const target = entry.text.length > match[0].length ? { text: entry.text.slice(match[0].length), quoted: entry.quoted } : words[++index];
			if (target && usablePath(target.text, target.quoted) && (namesProofPath(target.text, false, moved, here, wasLost) || possibleProofTarget(target.text, wasLost))) return true;
		}
		let start = 0;
		let wrapped = false;
		while (start < args.length) {
			const word = args[start]?.text ?? '';
			if (SHELL_ENV_ASSIGN_RE.test(word) || WRAPPER_COMMANDS.has(word)) {
				wrapped = true;
				start++;
				if (word === 'flock' && args[start] && !args[start]?.text.startsWith('-')) start++;
			} else if (wrapped && !args[start]?.quoted && WRAPPER_OPTION_RE.test(word)) start++;
			else break;
		}
		const verb = (args[start]?.text ?? '').split('/').pop() ?? '';
		const rest = args.slice(start + 1);
		const raw = words.map((word) => word.text).join(' ');
		if (INTERPRETER_RE.test(verb) || RUNS_CODE_RE.test(raw)) {
			if (PROOF_MARKER_RE.test(raw) && PROOF_NAME_IN_TEXT_RE.test(raw)) return true;
			if (INTERPRETER_RE.test(verb)) return false;
		}
		const isFlag = (word: ShellWord) => !word.quoted && word.text.startsWith('-');
		const operands = rest.filter((word) => !isFlag(word) && usablePath(word.text, word.quoted)).map((word) => word.text);
		// `-t DIR`, `-tDIR`, `--target-directory DIR` and `--target-directory=DIR` name the destination folder of cp, mv, install and ln (every operand is then a source);
		// for rsync `-t` is "preserve times" and it has no such long flag, so there the last operand is the destination.
		const targetVerb = ['cp', 'mv', 'install', 'ln'].includes(verb);
		let targetDir: string | undefined;
		let targetWord: ShellWord | undefined;
		for (let index = 0; targetVerb && index < rest.length; index++) {
			const word = rest[index];
			if (!word || !isFlag(word)) continue;
			const long = /^(--[a-z-]+)(?:=(.*))?$/.exec(word.text);
			const cluster = /^-([a-zA-Z]*?)t(.*)$/.exec(word.text);
			// `--t` is already unambiguous for these verbs; any other `--t...` long flag fails closed the same way (its `=` value or next word is a possible destination).
			if (long && long[1] && long[1].startsWith('--t')) {
				if (long[2] !== undefined) targetDir = long[2];
				else {
					targetWord = rest[index + 1];
					targetDir = targetWord?.text;
				}
			} else if (cluster && !word.text.startsWith('--')) {
				if (cluster[2]) targetDir = cluster[2];
				else {
					targetWord = rest[index + 1];
					targetDir = targetWord?.text;
				}
			}
		}
		const destinationVerb = ['cp', 'mv', 'rsync', 'install', 'ln'].includes(verb);
		const sources = targetWord && destinationVerb ? operands.filter((operand, index, all) => !(operand === targetWord?.text && index === all.indexOf(operand))) : operands;
		const lastOperand = operands[operands.length - 1];
		const last = destinationVerb && targetDir !== undefined ? targetDir : lastOperand;
		const sourceList = destinationVerb && targetDir !== undefined ? sources : operands.slice(0, -1);
		// The values of a flag that is not a file: `truncate -s 0`, `sed -e script`. Glued forms (`-s0`, `--size=0`, `-es/a/b/`) are single words that start with `-`.
		const valueFlags = verb === 'truncate' ? /^(?:-[a-zA-Z]*[sr]|--size|--reference)$/ : /^(?:-e|-f|--expression|--file)$/;
		const flagValues = new Set<ShellWord>();
		rest.forEach((word, index) => {
			const value = rest[index + 1];
			if (isFlag(word) && valueFlags.test(word.text) && value) flagValues.add(value);
		});
		const fileOperands = rest.filter((word) => !isFlag(word) && !flagValues.has(word) && usablePath(word.text, word.quoted)).map((word) => word.text);
		// Any flag that may carry the script (`-e`, `-f`, glued, in a cluster, or a long name): then the first operand may be a file, so every operand is checked.
		const hasScriptFlag = rest.some((word) => isFlag(word) && /^(?:-[a-zA-Z]*[ef]|--(?:e|f))/.test(word.text));
		const isSedInPlace = verb === 'sed' && rest.some((word) => isFlag(word) && /^(?:-[a-zA-Z]*i|--in-place)/.test(word.text));
		// The first operand is skipped only as the script: no script flag, and it looks like one (an `s` or `y` command, an address, a `/regex/`, with a `/`). Otherwise every operand counts as a written file.
		const looksLikeScript = /^(?:[sy]|[\d$]|\/).*\//.test(fileOperands[0] ?? '');
		const written = verb === 'sed' && !hasScriptFlag && looksLikeScript ? fileOperands.slice(1) : fileOperands;
		// A verb the stripping could not reach (`time -x rm -rf dashboard`, a keyword left over): its words are read as the operands of a destructive verb.
		const unknownVerb = verb.startsWith('-') || SHELL_KEYWORD_VERBS.has(verb);
		const unknownWords = unknownVerb ? [verb, ...rest.map((word) => word.text)].filter((text) => !text.startsWith('-') && text !== '') : [];
		if (unknownVerb) {
			if (wasLost && unknownWords.some((text) => possibleProofTarget(text, true))) return true;
			if (unknownWords.some((text) => namesProofPath(text, false, moved, here, wasLost) || namesProofPath(text, true, moved, here, wasLost) || namesLedgerPath(text, moved, here))) return true;
		}
		if (wasLost) {
			if (verb === 'tee' && operands.some((operand) => possibleProofTarget(operand, true))) return true;
			if (verb === 'dd' && rest.some((word) => word.text.startsWith('of=') && possibleProofTarget(word.text.slice(3), true))) return true;
			if ((verb === 'truncate' || isSedInPlace) && written.some((operand) => possibleProofTarget(operand, true))) return true;
		}
		if (verb === 'tee') return operands.some((operand) => namesProofPath(operand, false, moved, here, wasLost));
		if (verb === 'dd') return rest.some((word) => word.text.startsWith('of=') && namesProofPath(word.text.slice(3), false, moved, here, wasLost));
		if (verb === 'truncate' || isSedInPlace) return written.some((operand) => namesProofPath(operand, false, moved, here, wasLost));
		const ledgerOperand = (word: string): boolean => namesLedgerPath(word, moved, here);
		if (['rm', 'unlink', 'rmdir', 'shred'].includes(verb) && operands.some(ledgerOperand)) return true;
		if (verb === 'find' && /(?:^|\s)-(?:delete|exec|execdir|ok|okdir|fprint|fprint0|fprintf|fls)(?:\s|$)/.test(raw) && operands.some(ledgerOperand)) return true;
		if (['mv', 'rsync', 'ln'].includes(verb) && sourceList.some(ledgerOperand)) return true;
		if (wasLost) {
			const recursive = rest.some((word) => isFlag(word) && /^-[a-zA-Z]*[rR]|^--recursive/.test(word.text));
			if (verb === 'mv' && [...operands, ...(targetDir === undefined ? [] : [targetDir])].some((operand) => possibleProofTarget(operand, true))) return true;
			if (verb === 'rm' && recursive && operands.some((operand) => possibleProofTarget(operand, true))) return true;
			if (['cp', 'rsync', 'install', 'ln'].includes(verb) && [last, lastOperand].some((dest) => dest !== undefined && possibleProofTarget(dest, true))) return true;
		}
		if (verb === 'rm') return rest.some((word) => isFlag(word) && /^-[a-zA-Z]*[rR]|^--recursive/.test(word.text)) && operands.some((operand) => namesProofPath(operand, true, moved, here, wasLost));
		if (destinationVerb && last !== undefined) {
			// The last operand is checked as a destination too, even when a target folder was read: if the parse is wrong, the real destination is still looked at.
			const hits = (dest: string, from: string[]): boolean => {
				if (namesProofPath(dest, false, moved, here, wasLost) || namesProofPath(dest, true, moved, here, wasLost) || namesLedgerPath(dest, moved, here)) return true;
				const folder = dest.replace(/\/+$/, '');
				return from.length >= 1 && from.some((source) => namesProofPath(`${folder}/${path.basename(source)}`, false, moved, here, wasLost));
			};
			if (hits(last, sourceList)) return true;
			return targetDir !== undefined && lastOperand !== undefined && hits(lastOperand, operands.slice(0, -1));
		}
		return false;
	});
};
// A command naming one of them and a data folder (or the variable that holds one): a tripwire, the proof file is the check that holds.
/** The user's-words ledger and its one-use claims (prune and delete gates): only the dashboard server writes them. A tripwire for sessions the guard wraps, not a wall (a main session is not wrapped). */
const WORDS_LEDGER_NAMED_RE = /(?<![\w.-])ask-user-words(?:-claims|\.jsonl)(?![\w.-])/i;
const CLI_ONLY_NAMED_RE = /(?<![\w.-])(?:addons\.json|addons-trace\.jsonl)(?![\w.-])/i;
const DATA_FOLDER_NAMED_RE = /\.agents[\\/]+(?:dashboard|planner)|AGENT_PLANNER_DATA|DASHBOARD_PLANS_BASE|DASHBOARD_DATA_DIR/i;

/**
 * Where a write to `file` lands, the way the kernel walks a path: one part at a time, `..` stepping up from the folder reached so far (links
 * already followed), and a symlink's target put back in front of the parts still to walk, also when it points at something not made yet (a
 * dangling link to .claude/settings.json would create that file). null on a link loop or a part that cannot be read: the caller denies then.
 */
function landingPath(file: string): string | null {
	const toWalk = path.resolve(file).split(path.sep).filter(Boolean);
	const reached: string[] = [];
	let linksFollowed = 0;
	while (toWalk.length) {
		const part = toWalk.shift() ?? '';
		if (part === '.') continue;
		if (part === '..') {
			reached.pop();
			continue;
		}
		const next = path.join(path.sep, ...reached, part);
		let isLink = false;
		try {
			isLink = lstatSync(next).isSymbolicLink();
		} catch (err) {
			if (!(err instanceof Error && 'code' in err && err.code === 'ENOENT')) return null;
		}
		if (!isLink) {
			reached.push(part);
			continue;
		}
		if (++linksFollowed > MAX_LINKS) return null;
		let target: string;
		try {
			target = readlinkSync(next);
		} catch {
			return null;
		}
		if (path.isAbsolute(target)) reached.length = 0;
		toWalk.unshift(...target.split(path.sep).filter(Boolean));
	}
	return path.join(path.sep, ...reached);
}

// macOS and Windows disks ignore case and Unicode composition by default: .CLAUDE/settings.json lands in .claude/. Comparing folded names can
// only deny more on a case-sensitive disk, never less.
const FOLDS_NAMES = process.platform === 'darwin' || process.platform === 'win32';
const folded = (file: string): string => (FOLDS_NAMES ? file.normalize('NFC').toLowerCase() : file);

const isInside = (file: string, folder: string): boolean => {
	const relative = path.relative(folded(folder), folded(file));
	return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
};

/**
 * Does a write to `file` land in the folder `folder`, as spelled or once every symlink is followed? A session can make a symlink in its project
 * that points into a denied folder, existing or not, then write through it. A path whose landing place cannot be worked out counts as inside.
 */
const isUnder = (file: string, folder: string): boolean => {
	if (isInside(path.resolve(file), path.resolve(folder))) return true;
	const landing = landingPath(file);
	const deniedLanding = landingPath(folder) ?? path.resolve(folder);
	return landing === null || isInside(landing, deniedLanding);
};

// The loopback host in every spelling an address parser takes: 127.x.x.x and its short forms (127.1, 127.0.1), with hex or octal parts
// (0x7f.1, 0177.0.0.1), as one number (2130706433, 0x7f000001); 0 and 0.0.0.0; localhost, `localhost.` and any *.localhost; ip6-localhost
// and ip6-loopback; and in brackets ::1 and its long forms, ::, and the IPv4-mapped forms (::ffff:127.0.0.1, ::ffff:7f00:1).
export const LOOPBACK_HOST = [
	'(?:127|0x0*7f|0+177)(?:\\.(?:0x[0-9a-f]{1,8}|\\d{1,10})){0,3}',
	'0x0*7f[0-9a-f]{6}',
	'21[34]\\d{7}',
	'0(?:\\.0+){0,3}',
	'(?:[\\w-]+\\.)*localhost\\.?',
	'ip6-(?:localhost|loopback)',
	'\\[[0:]*:0{0,3}1\\]',
	'\\[[0:]+\\]',
	'\\[[0:]*ffff:(?:127\\.[\\d.]+|7f[0-9a-f]{0,2}:[0-9a-f]{1,4})\\]',
].join('|');

/** The text, and its URL-decoded forms (twice, for a doubly encoded address); a malformed escape stays as it is. */
function decodedForms(text: string): string[] {
	const decode = (value: string) => value.replace(/%([0-9a-f]{2})/gi, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)));
	const once = decode(text);
	return [...new Set([text, once, decode(once)])];
}

/** A tool that runs a command or opens a connection: a shell, a fetch, a browser, any MCP server's tool. */
const runsOrConnects = (toolName: string): boolean => toolName === 'Bash' || toolName.startsWith('mcp__') || BROWSER_TOOL_RE.test(toolName);

/** Every string (and number, as text) in a tool input, depth first, up to the caps. */
export function inputTexts(input: unknown): string[] {
	const texts: string[] = [];
	let total = 0;
	const walk = (value: unknown, depth: number) => {
		if (total > MAX_CHARS || depth > MAX_DEPTH) return;
		if (typeof value === 'string' || typeof value === 'number') {
			const text = String(value);
			texts.push(text);
			total += text.length;
			return;
		}
		const fields = objectFields(value);
		if (fields) for (const item of Object.values(fields)) walk(item, depth + 1);
	};
	walk(input, 0);
	return texts;
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Why the call is denied, or null to let it go on to the normal permission checks. */
export function guardDenial(toolName: string, toolInput: unknown, { port, ports = [], hosts = [], socketDir, denyPaths = [], denyClis = [], denyWrites = [], caller }: GuardRules): string | null {
	const texts = inputTexts(toolInput).flatMap(decodedForms);
	const guardedPorts = [...new Set([...(port === undefined ? [] : [port]), ...ports])];
	for (const guarded of guardedPorts) {
		const loopback = new RegExp(`(?<![\\w.-])(?:${LOOPBACK_HOST}):0*${guarded}(?!\\d)`, 'i');
		if (texts.some((text) => loopback.test(text))) return `${caller} may not call the dashboard that drives it (port ${guarded})`;
	}
	for (const host of hosts) {
		const [address = '', hostPort = ''] = host.split(':');
		const named = new RegExp(`(?<![\\w.-])${escapeRegExp(address)}:0*${hostPort}(?!\\d)`, 'i');
		if (texts.some((text) => named.test(text))) return `${caller} may not call the dashboard's network view (${host})`;
	}
	if (socketDir !== undefined) {
		const socket = new RegExp(`${escapeRegExp(socketDir)}|chat-hosts[\\\\/][^\\s'"]*\\.sock`);
		if (texts.some((text) => socket.test(text))) return `${caller} may not reach the chat hosts`;
	}
	if (runsOrConnects(toolName)) {
		for (const guarded of guardedPorts) {
			const anyPort = new RegExp(`(?<![\\w.])0*${guarded}(?!\\d)`);
			if (texts.some((text) => anyPort.test(text))) return `a command may not name the dashboard's port (${guarded}) from ${caller}`;
		}
		if (guardedPorts.length && texts.some((text) => /\/dev\/(?:tcp|udp)\//i.test(text))) return `a command may not open a raw socket (/dev/tcp, /dev/udp) from ${caller}`;
		if (socketDir !== undefined && texts.some((text) => /chat-hosts/i.test(text))) return `${caller} may not reach the chat hosts`;
	}
	if (PATH_READING_TOOLS.has(toolName)) {
		const deniedPath = denyPaths.find((denied) => texts.some((text) => text.includes(denied.replace(/\/+$/, ''))));
		if (deniedPath) return `${caller} may not read ${deniedPath}`;
	}
	if (FILE_WRITING_TOOLS.has(toolName) && denyWrites.length) {
		const fields = objectFields(toolInput);
		const target = [fields?.file_path, fields?.notebook_path].find((value): value is string => typeof value === 'string');
		// A `..` part is resolved by the kernel after the links before it, which a path check can get wrong: a guarded write never needs one.
		if (target !== undefined && target.split(/[\\/]/).includes('..')) return `${caller} may not write through a path with .. while writes are guarded (${target})`;
		const denied = target === undefined ? undefined : denyWrites.find((folder) => isUnder(target, folder));
		if (denied) return `${caller} may not write under ${denied} (its own settings and hooks)`;
	}
	if (FILE_WRITING_TOOLS.has(toolName)) {
		const fields = objectFields(toolInput);
		const target = [fields?.file_path, fields?.notebook_path].find((value): value is string => typeof value === 'string');
		if (target !== undefined && isCliOnlyDataFile(target)) return `${caller} may not write ${path.basename(target)}: only addons.ts changes it, on the user's own words`;
	}
	if (FILE_WRITING_TOOLS.has(toolName)) {
		const fields = objectFields(toolInput);
		const target = [fields?.file_path, fields?.notebook_path].find((value): value is string => typeof value === 'string');
		if (target !== undefined && WORDS_LEDGER_NAMED_RE.test(target.split(path.sep).join('/'))) return `${caller} may not write the user's-words ledger (${path.basename(target)}): only the dashboard server records the user's words`;
		if (target !== undefined && isAutopilotProofFile(target)) return `${caller} may not write ${path.basename(target)}: it is the proof of the user's own ${/handoff-runs/.test(target) ? 'handoff' : 'autopilot'} click, written only by the dashboard server and CLIs`;
	}
	if (toolName === 'Bash' && texts.some((text) => WORDS_LEDGER_NAMED_RE.test(text) && DATA_FOLDER_NAMED_RE.test(text))) return `${caller} may not name the user's-words ledger (ask-user-words.jsonl, ask-user-words-claims) in a command: only the dashboard server records the user's words`;
	if (toolName === 'Bash' && texts.some(namesProofWrite)) return `${caller} may not write a trace file, an autopilot switch file or the handoff run record, or replace their folder, from a command (redirect, interpreter, tee, cp, mv, rsync, install, ln, dd, sed -i, truncate, rm -r): they are the proof of the user's own autopilot click and handoff click`;
	if (toolName === 'Bash' && texts.some((text) => CLI_ONLY_NAMED_RE.test(text) && DATA_FOLDER_NAMED_RE.test(text))) return `${caller} may not name the add-on switch (addons.json, addons-trace.jsonl) in a command: read it with addons.ts list, change it only with addons.ts on|off on the user's own words`;
	if (toolName === 'Bash') {
		const deniedCli = denyClis.find((name) => texts.some((text) => new RegExp(`(?<![\\w.-])${escapeRegExp(name)}(?![\\w.-])`).test(text)));
		if (deniedCli) return `${caller} may not run ${deniedCli}`;
	}
	return null;
}

const DEFAULT_CALLER = 'this session';

/**
 * The rules apps/hooks/tool-guard.ts takes from its flags (`--port`, `--socket-dir`, `--deny-path`, `--deny-cli`, `--caller`; all but the
 * socket folder and the caller repeatable: the first --port is `port`, any more are `ports`), or what is wrong with them. A flag without a
 * value, a port that is not 1 to 65535 and an unknown flag are problems, so a mistyped guard fails loudly instead of guarding nothing.
 */
export function guardRulesFromArgs(args: readonly string[]): GuardRules | { problem: string } {
	const rules: { port?: number; ports?: number[]; socketDir?: string; denyPaths: string[]; denyClis: string[]; denyWrites: string[]; caller: string } = { denyPaths: [], denyClis: [], denyWrites: [], caller: DEFAULT_CALLER };
	for (let index = 0; index < args.length; index += 2) {
		const flag = args[index] ?? '';
		const value = args[index + 1];
		if (value === undefined || value === '') return { problem: `${flag} needs a value` };
		if (flag === '--port') {
			const port = /^\d+$/.test(value) ? Number(value) : Number.NaN;
			if (!(port >= 1 && port <= 65535)) return { problem: `--port needs a port number (1 to 65535), not ${value}` };
			if (rules.port === undefined) rules.port = port;
			else rules.ports = [...(rules.ports ?? []), port];
		} else if (flag === '--socket-dir') rules.socketDir = value;
		else if (flag === '--deny-path') rules.denyPaths.push(value);
		else if (flag === '--deny-cli') rules.denyClis.push(value);
		else if (flag === '--deny-write') rules.denyWrites.push(value);
		else if (flag === '--caller') rules.caller = value;
		else return { problem: `unknown flag ${flag}` };
	}
	return rules;
}
