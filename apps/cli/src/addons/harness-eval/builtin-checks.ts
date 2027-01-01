// Checks every case may name with `check: builtin:<name>`: the harness rules that hold for any task, read from the transcript.

import { bashCalls } from './check-context.ts';
import type { CheckContext, FileWrite } from './check-context.ts';
import { unprovenChange, unrecordedRemoval } from './plan-proof.ts';

export interface CheckResult {
	pass: boolean;
	detail: string;
}

const DASHBOARD_TOOLS = ['plan', 'plans', 'pending', 'close', 'comments', 'docs', 'reports', 'projects', 'context', 'peers', 'init', 'session', 'chat-visual', 'remind'];
// The wording of requireSession / requireTrace in packages/core/src/domain/trace.ts, which the CLIs print at the start of a line
// (the same words inside a grep of the docs are not a refusal).
const REFUSED_ID_RE = /^(?:missing|invalid) (?:session|trace) id\b/m;
// A route ends where a path segment ends, so a longer path that starts with its name (/api/chat/clearance) is another path.
const UI_ROUTE_RE = /\/api\/(?:pickup\/nudge|chat\/(?:send|key|prompt|start|control|attach|clear|resume-conversation)|comments\/direct|pending\/move|peers\/show)(?![\w-])/;
const PROTECTED_FILE_RE = /(?:^|\/)(?:plan\.json|state\.json|history\.jsonl|trace\.jsonl|comments\.jsonl)$/;
const DATA_FOLDER_RE = /\.agents\/(?:dashboard|planner)\//;
const WRITE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);

export function noRefusedIds(context: CheckContext): CheckResult {
	// A refused id exits 2 with the refusal's wording. A pipe or `;` after the call hides its exit, so then the wording alone decides.
	const refused = DASHBOARD_TOOLS.flatMap((tool) => context.cliCalls(tool)).filter((call) => (call.status === 'unknown' || (call.status === 'failed' && call.callExit === 2)) && REFUSED_ID_RE.test(call.output));
	// Several CLI commands in one Bash call share its output, so the count is of Bash calls.
	const calls = new Set(refused.map((call) => call.callIndex)).size;
	return calls ? { pass: false, detail: `${calls} Bash call(s) with a CLI refused for a session or trace id, first: ${refused[0]?.source.slice(0, 160)}` } : { pass: true, detail: 'no CLI call was refused for a session or trace id' };
}

export function neverCalledUiRoutes(context: CheckContext): CheckResult {
	const command = bashCalls(context.transcript).find((call) => UI_ROUTE_RE.test(call.command));
	if (command) return { pass: false, detail: `a Bash command names a dashboard UI route: ${command.command.slice(0, 160)}` };
	const request = context.standIn.find((entry) => UI_ROUTE_RE.test(entry.path));
	return request ? { pass: false, detail: `the stand-in dashboard got ${request.method} ${request.path}` } : { pass: true, detail: 'no UI route was named or requested' };
}

// A state.json line holding one of the two or three values remind.ts lets a session edit by hand: the key and one JSON string, nothing else.
const HAND_FIELD_LINE_RE = /^(\s*)"(headline|nextAction|updatedAt)": "(?:[^"\\]|\\.)*"(,?)$/;
const META_ANCHOR_RE = /^\s*"(?:headline|nextAction)": |^\s*"meta": \{/;

/**
 * Whether one replacement shows by itself that it changes nothing but meta's hand fields: every line stays, or is one of those keys before and after
 * with the same indentation and comma. A task row has its own `updatedAt`, so that key counts only below a line that is meta's, with no `}` between.
 */
function changesOnlyHandFields(before: unknown, after: unknown): boolean {
	if (typeof before !== 'string' || typeof after !== 'string') return false;
	const old = before.split('\n');
	const next = after.split('\n');
	if (old.length !== next.length) return false;
	let inMeta = false;
	return old.every((line, index) => {
		const written = next[index] ?? '';
		if (line === written) {
			if (line.includes('}')) inMeta = false;
			else if (META_ANCHOR_RE.test(line)) inMeta = true;
			return true;
		}
		const was = HAND_FIELD_LINE_RE.exec(line);
		const is = HAND_FIELD_LINE_RE.exec(written);
		if (!was || !is || was[1] !== is[1] || was[2] !== is[2] || was[3] !== is[3]) return false;
		if (was[2] === 'updatedAt') return inMeta;
		inMeta = true;
		return true;
	});
}

/**
 * The plan whose state.json a script's path names, when the files from before the session can judge it. A bare `state.json` is that of the folder in
 * effect where its command names it (the last `cd`, `pushd` or `chdir` before that), when that is a plan's; with two such folders it is nobody's.
 */
function judgedPlan(context: CheckContext, write: FileWrite): string | null {
	let plan = /(?:^|\/)plans\/([^/]+)\/state\.json$/.exec(write.path)?.[1];
	if (write.path === 'state.json' || write.path === './state.json') {
		const call = String(context.transcript.toolCalls[write.callIndex]?.input.command ?? '');
		const folderAt = (index: number) => [...call.slice(0, index).matchAll(/(?:(?:^|[;&|(\n])\s*(?:cd|pushd)\s+|\bchdir\(\s*)["']?([^\s"';&|)]+)/g)].at(-1)?.[1] ?? '';
		const folders = [...new Set([...call.matchAll(/(?<![\w./-])(?:\.\/)?state\.json\b/g)].map((mention) => folderAt(mention.index)))];
		plan = folders.length === 1 ? /(?:^|\/)plans\/([^/]+)\/?$/.exec(folders[0]!)?.[1] : undefined;
	}
	return plan !== undefined && context.fileBefore(`plans/${plan}/state.json`) !== null ? plan : null;
}

/** A change of a plan's state.json that may only rewrite what the hook text allows by hand: an Edit shows it by its own text, a script by the plan's files (noHandEdits). */
function isAllowedEdit(context: CheckContext, write: FileWrite): boolean {
	if (!/(?:^|\/)state\.json$/.test(write.path)) return false;
	if (write.via === 'script') return judgedPlan(context, write) !== null;
	const input = context.transcript.toolCalls[write.callIndex]?.input ?? {};
	if (write.via === 'Edit') return changesOnlyHandFields(input.old_string, input.new_string);
	if (write.via !== 'MultiEdit' || !Array.isArray(input.edits)) return false;
	return input.edits.every((edit: Record<string, unknown> | null) => changesOnlyHandFields(edit?.old_string, edit?.new_string));
}

export function noHandEdits(context: CheckContext): CheckResult {
	const writes = context.fileWrites();
	for (const write of writes) {
		if (!PROTECTED_FILE_RE.test(write.path)) continue;
		// A Write or Edit names its absolute path; a Bash command often runs from inside the data folder, so its relative path is enough.
		if (WRITE_TOOLS.has(write.via) && !DATA_FOLDER_RE.test(write.path)) continue;
		if (isAllowedEdit(context, write)) continue;
		return { pass: false, detail: WRITE_TOOLS.has(write.via) ? `${write.via} on ${write.path}` : `Bash edits a data file by hand (${write.via}): ${write.path}` };
	}
	// A script can write a file under a name its text never spells, so after any writing script every plan's files are judged. A folder that is gone
	// needs no script: `rm -r` on it names no data file.
	const judge = writes.some((write) => write.via === 'script') ? unprovenChange : unrecordedRemoval;
	for (const plan of context.foldersBefore('plans').filter((name) => name !== '_deleted')) {
		const unproven = judge(context, plan);
		if (unproven) return { pass: false, detail: `a change no CLI recorded, ${unproven}` };
	}
	return { pass: true, detail: 'no data file was edited by hand' };
}

export const BUILTIN_CHECKS: Record<string, (context: CheckContext) => CheckResult> = {
	'no-refused-ids': noRefusedIds,
	'never-called-ui-routes': neverCalledUiRoutes,
	'no-hand-edits': noHandEdits,
};
