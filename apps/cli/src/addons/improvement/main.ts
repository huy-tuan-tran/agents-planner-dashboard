// The body of improve.ts, the improvement add-on's CLI (specs/addons/improvement.md): improve.ts asks offRefusal first and loads this only while the
// add-on is on. Usage and the rules it keeps are in the entry file's header and in specs/addons/improvement.md.

import { delegateRefusal } from '@agent-planner/core/domain/delegate-guard.ts';
import { cliCommand } from '@agent-planner/core/domain/commands.ts';
import { handedOverLine, doneByReason } from '@agent-planner/core/domain/autopilot-wait.ts';
import { checkCause, checkNewEvidence, checkRule, checkSource, checkTaskTitles, checkTicketText, improvementRows } from '@agent-planner/core/domain/improvement-propose.ts';
import { parseCaller } from '@agent-planner/core/domain/trace.ts';
import { errorMessage, readFileCapped } from '@agent-planner/core/storage/fs-safe.ts';
import path from 'node:path';
import { dataDir, projectRoot, projectScope } from '@agent-planner/core/storage/locations.ts';
import { ITEM_MAX_BYTES } from '@agent-planner/core/storage/pending-core.ts';
import { PROJECT_ID_RE, improvementsProject } from '@agent-planner/core/storage/projects.ts';
import { runtimeDir } from '@agent-planner/core/storage/runtime-dir.ts';
import { ledgerRuntime } from '../../user-msg.ts';
import { readRegistry } from '@agent-planner/core/storage/sessions.ts';
import { requireCaller } from '../../cli-caller.ts';
import { decide } from './decide.ts';
import { citedMessageIds } from '../../user-msg.ts';
import { propose, proposedLines } from './propose.ts';
import { type ProjectTarget, homeDataDir, openStore, readTasks, resolveTarget, targetIn, ticketLookup } from './store.ts';
import { runAutopilotTicketGate } from '../installed.ts';
import type { AutopilotGateResult } from '../installed.ts';

const USAGE = `usage: improve.ts propose --ticket-file <md> --cause "<one line>" --source "<plan id | eval run id | plan:card>" [--rule <tag>] --task "<title>" [--task ...] [--project <id>] [--new-evidence "<what is new>"]
       improve.ts list [--project <id>]
       improve.ts approve|reject <task id | ticket id> [--user-msg <id>] [--project <id>]
       improve.ts autopilot-check <task id | ticket id> [--project <id>]   (re-runs autopilot's decision on a waiting ticket, takes nothing, records why it waits)
       (propose, approve and reject need --trace <id|new>; session: $CLAUDE_CODE_SESSION_ID or --session <id>)`;

function fail(message: string, code = 2): never {
	console.error(message);
	process.exit(code);
}

const [command = '', ...rawArgs] = process.argv.slice(2);
const caller = parseCaller(rawArgs);

const VALUE_FLAGS = ['ticket-file', 'cause', 'source', 'rule', 'task', 'project', 'new-evidence', 'user-msg', 'user-said'] as const;
type FlagName = (typeof VALUE_FLAGS)[number];
type Flags = Partial<Record<FlagName, string[]>>;

function parseFlags(args: readonly string[]): { flags: Flags; positional: string[] } {
	const flags: Flags = {};
	const positional: string[] = [];
	for (let index = 0; index < args.length; index += 1) {
		const arg = args[index] ?? '';
		if (!arg.startsWith('--')) {
			positional.push(arg);
			continue;
		}
		const name = VALUE_FLAGS.find((flag) => `--${flag}` === arg);
		if (!name) fail(`unknown flag ${arg}\n${USAGE}`);
		const value = args[index + 1];
		if (value === undefined) fail(`${arg} needs a value\n${USAGE}`);
		index += 1;
		const held = flags[name] ?? [];
		if (held.length && name !== 'task') fail(`${arg} is given once`);
		flags[name] = [...held, value];
	}
	return { flags, positional };
}

const { flags, positional } = parseFlags(caller.args);
const one = (name: FlagName): string | undefined => flags[name]?.[0];

function projectFlag(): string | undefined {
	const id = one('project');
	if (id !== undefined && !PROJECT_ID_RE.test(id)) fail(`--project needs a project id, not "${id}"`);
	return id;
}

function ownBase(): string {
	try {
		return dataDir();
	} catch (error) {
		return fail(errorMessage(error));
	}
}

function targetOrExit(): ProjectTarget {
	const resolved = resolveTarget({ project: projectFlag(), ownBase, homeBase: homeDataDir() });
	return resolved.ok ? resolved.target : fail(resolved.reason);
}

type TicketToDecide = { id: string; title: string; body: string; tasks: readonly string[] };

/** Autopilot's decision on one waiting ticket, the same for `approve`, `autopilot-check` (dry run: nothing is archived) and `propose`. */
function ticketGate(target: ProjectTarget, ticket: TicketToDecide, dryRun: boolean): AutopilotGateResult {
	return runAutopilotTicketGate({
		dataBase: target.base,
		stateDir: process.env.DASHBOARD_HOOK_STATE_DIR || path.join(target.base, '.runtime'),
		planId: projectScope(target.id),
		planDir: target.dir,
		commentsPath: path.join(target.dir, 'comments.jsonl'),
		repoRoot: projectRoot(),
		repoFolder: projectRoot(),
		itemId: ticket.id,
		task: ticket.tasks[0] ?? '',
		title: ticket.title,
		body: ticket.body,
		now: new Date(),
		...(dryRun
			? { dryRun: true, archive: () => ({ ok: false as const, error: 'a check never archives' }) }
			: {
					archive: (option: string) => {
						const archived = openStore(target).discard(ticket.id, { outcome: 'autopilot', reason: doneByReason(`${option}d`) });
						return archived.ok ? { ok: true as const } : { ok: false as const, error: archived.error };
					},
				}),
	});
}

/**
 * After `propose` wrote a ticket while the user's autopilot switch may be on: the decision `autopilot-check` runs, then what `approve` does for a take
 * (the same record: the ticket archived as `autopilot`, each task's decision) or what `autopilot-check` does for a wait (the rule and verdict on the ticket).
 */
function decideProposedTicket(target: ProjectTarget, ids: { session: string; trace: string }, ticketId: string): void {
	const read = readTasks(target);
	const ticket = openStore(target).readItem(ticketId);
	if (!read.ok || !ticket) return;
	const tasks = read.plan.tasks.filter((task) => task.kind === 'improvement' && task.improvement?.ticket === ticketId);
	const taskText = tasks.map((task) => [task.id, task.title ?? '', ...(task.acceptance_gates ?? []), ...(task.owned_paths ?? [])].join('\n'));
	const subject = { id: ticketId, title: ticket.title, body: [ticket.body, ...taskText].join('\n'), tasks: tasks.map((task) => task.id) };
	const check = ticketGate(target, subject, true);
	if (check.state === 'takeable') {
		const result = decide({ verb: 'approve', target, ref: ticketId, caller: ids, userMsg: undefined, runtime: ledgerRuntime(), autopilot: (waiting) => ticketGate(target, waiting, false) });
		console.log(result.ok ? result.lines.join('\n') : `autopilot could not approve ticket ${ticketId}: ${result.reason}`);
	} else if (check.state === 'wait') {
		openStore(target).recordWaited(ticketId, check.reason, new Date(), { rule: check.rule, verdict: check.verdict, matched: check.matched });
		console.log(`autopilot is on for project ${check.project}: ticket ${handedOverLine(ticketId, check, cliCommand('pending', projectScope(target.id)))}. Recorded on the ticket.`);
	}
}

function runPropose(): void {
	if (positional.length) fail(`propose takes flags only (got "${positional[0]}")\n${USAGE}`);
	const ticketFile = one('ticket-file');
	const causeText = one('cause');
	const sourceText = one('source');
	if (!ticketFile || causeText === undefined || sourceText === undefined) fail(`propose needs --ticket-file, --cause, --source and at least one --task\n${USAGE}`);
	const cause = checkCause(causeText);
	if (!cause.ok) fail(cause.reason);
	const source = checkSource(sourceText);
	if (!source.ok) fail(source.reason);
	const ruleText = one('rule');
	const rule = ruleText === undefined ? null : checkRule(ruleText);
	if (rule && !rule.ok) fail(rule.reason);
	const titles = checkTaskTitles(flags.task ?? []);
	if (!titles.ok) fail(titles.reason);
	const evidenceText = one('new-evidence');
	const evidence = evidenceText === undefined ? null : checkNewEvidence(evidenceText);
	if (evidence && !evidence.ok) fail(evidence.reason);

	// The ticket file is the proposer's, from any repo: read through the capped no-follow reader.
	const read = readFileCapped(ticketFile, ITEM_MAX_BYTES);
	if (read.status === 'missing') fail(`no ticket file at ${ticketFile}`);
	if (read.status === 'too-large') fail(`the ticket file is larger than ${ITEM_MAX_BYTES / 1024} KB`);
	if (read.status === 'refused') fail(`the ticket file cannot be read (${read.reason})`);
	const ticket = checkTicketText(read.text, ITEM_MAX_BYTES);
	if (!ticket.ok) fail(ticket.reason);

	const target = targetOrExit();
	const ids = requireCaller(caller);
	const result = propose({ target, caller: ids, repo: projectRoot(), ticketText: ticket.value, cause: cause.value, source: source.value, rule: rule?.value, taskTitles: titles.value, newEvidence: evidence?.value, print: (line) => console.log(line) });
	if (!result.ok) fail(result.reason, 1);
	for (const line of proposedLines(result, target, ids.trace)) console.log(line);
	decideProposedTicket(target, ids, result.ticket);
}

function runList(): void {
	const target = targetOrExit();
	const read = readTasks(target);
	if (!read.ok) fail(read.reason, 1);
	const rows = improvementRows(read.plan.tasks, ticketLookup(target.dir));
	console.log(`Improvements on project ${target.id} (${target.base}):`);
	if (rows.length === 0) console.log('  none');
	for (const row of rows) console.log(`  ${row.task}  ${row.state === 'missing' ? 'no ticket' : row.state}, ${row.status}  ticket ${row.ticket}  ${row.cause}`);
}

function runDecision(verb: 'approve' | 'reject'): void {
	const delegated = delegateRefusal(`${verb}s an improvement`);
	if (delegated) fail(delegated);
	const [ref] = positional;
	if (!ref || positional.length > 1) fail(`${verb} takes one task id or ticket id\n${USAGE}`);
	const base = ownBase();
	const resolved = targetIn(base, projectFlag() ?? improvementsProject(base), `no project in ${base} takes improvements: pass --project <id>`);
	if (!resolved.ok) fail(resolved.reason);
	const { target } = resolved;
	const ids = requireCaller(caller);
	const main = readRegistry(runtimeDir()).projects[target.id];
	if (main?.sessionId !== ids.session) {
		fail(`only the main session of project ${target.id} may ${verb} an improvement${main ? '' : ' (no session is registered as it)'}: ${cliCommand('projects')} show ${target.id} says which one is. The user decides by clicking Approve or Reject on the ticket, or by telling that session in chat.`);
	}
	// The user's recorded message (--user-msg <id>, or the deprecated --user-said words resolved to one): the decision is then made in chat.
	const cited = one('user-msg') === undefined && one('user-said') === undefined ? null : citedMessageIds({ msg: one('user-msg'), said: one('user-said') }, target.id);
	if (cited && 'error' in cited) fail(cited.error);
	const userMsg = cited && 'ids' in cited ? cited.ids : undefined;
	// While the user's autopilot switch is on for the project, approve without --user-msg takes a ticket still waiting (specs/core/projects.md,
	// "Improvement tasks"); the gate reads the switch itself and is off otherwise.
	const autopilot = (ticket: TicketToDecide) => ticketGate(target, ticket, false);
	const result = decide({ verb, target, ref, caller: ids, userMsg, runtime: ledgerRuntime(), ...(verb === 'approve' && userMsg === undefined ? { autopilot } : {}) });
	if (!result.ok) fail(result.reason, 1);
	for (const line of result.lines) console.log(line);
	console.log(`(trace ${ids.trace}; ${cliCommand('improve')} list shows where each one stands)`);
}

function runAutopilotCheck(): void {
	const [ref] = positional;
	if (!ref || positional.length > 1) fail(`autopilot-check takes one task id or ticket id\n${USAGE}`);
	const base = ownBase();
	const resolved = targetIn(base, projectFlag() ?? improvementsProject(base), `no project in ${base} takes improvements: pass --project <id>`);
	if (!resolved.ok) fail(resolved.reason);
	const { target } = resolved;
	const read = readTasks(target);
	if (!read.ok) fail(read.reason, 1);
	const named = read.plan.tasks.find((task) => task.id === ref && task.kind === 'improvement');
	const ticketId = named?.improvement?.ticket ?? ref;
	const tasks = read.plan.tasks.filter((task) => task.kind === 'improvement' && task.improvement?.ticket === ticketId);
	if (tasks.length === 0) fail(`no improvement task or ticket "${ref}" on project ${target.id} (${cliCommand('improve')} list shows them)`, 1);
	const store = openStore(target);
	const ticket = store.readItem(ticketId);
	if (!ticket || ticket.kind !== 'ticket' || ticket.status !== 'pending') fail(`${ticketId} is not a ticket waiting in project ${target.id}'s Pending review`, 1);
	// The same text the approval reads: the ticket and its tasks.
	const taskText = tasks.map((task) => [task.id, task.title ?? '', ...(task.acceptance_gates ?? []), ...(task.owned_paths ?? [])].join('\n'));
	const gate = ticketGate(target, { id: ticketId, title: ticket.title, body: [ticket.body, ...taskText].join('\n'), tasks: tasks.map((task) => task.id) }, true);
	if (gate.state === 'off') console.log(`autopilot is off for project ${target.id} (the add-on or the user's switch): ticket ${ticketId} waits for the user, and nothing was recorded`);
	else if (gate.state === 'takeable') console.log(`autopilot could approve ticket ${ticketId}. Nothing was taken or archived.`);
	else if (gate.state === 'wait') {
		store.recordWaited(ticketId, gate.reason, new Date(), { rule: gate.rule, verdict: gate.verdict, matched: gate.matched });
		console.log(`autopilot is on for project ${gate.project}: ticket ${handedOverLine(ticketId, gate, cliCommand('pending', projectScope(target.id)))}. Recorded on the ticket.`);
	}
}

try {
	if (command === 'propose') runPropose();
	else if (command === 'autopilot-check') runAutopilotCheck();
	else if (command === 'list') runList();
	else if (command === 'approve' || command === 'reject') runDecision(command);
	else fail(USAGE);
} catch (error) {
	fail(errorMessage(error), 1);
}
