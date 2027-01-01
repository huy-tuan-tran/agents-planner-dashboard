// Verify tasks: a task of kind 'verify' that checks the gates of the tasks it names. The main session hands a ready card to a fresh subagent
// (`plan.ts start <card> --agent <name>`), the subagent reports a verdict per gate, and `plan.ts verify <card> --results <file>` records it.
// The rules here are pure so plan.ts, the hooks and the server share them: the card's gate list, the loop limit that stops a card and asks
// the user, the results format, and what a recorded round does to the card and its checked tasks. specs/core/plans-and-sessions.md "Verify tasks".

import { withHowToAnswer } from './question-card.ts';
import { createHash } from 'node:crypto';
import type { GateVerdict, ManifestTask, VerifyCard, VerifyRound } from '../types/plans.ts';
import { isRecord } from '../storage/json-fields.ts';

export const DEFAULT_VERIFY_ROUNDS = 3;
export const MAX_VERIFY_ROUNDS = 20;
const EVIDENCE_LINES_MAX = 20;
const EVIDENCE_LINE_CHARS = 300;
const GATE_VERDICTS: readonly GateVerdict[] = ['pass', 'fail', 'unsure'];

/** The fields of a task the card rules read (a plan.json task, or one being edited whose status is not checked yet). */
type CardTask = Pick<ManifestTask, 'id' | 'kind' | 'verify' | 'acceptance_gates'>;

/** A card whose status only `plan.ts start` and `plan.ts verify` change. */
export const isVerifyCard = (task: Pick<ManifestTask, 'kind'> | undefined): boolean => task?.kind === 'verify';

/** A new card's state. */
export const newVerifyCard = (checks: readonly string[], maxRounds = DEFAULT_VERIFY_ROUNDS): VerifyCard => ({ checks: [...checks], max_rounds: maxRounds, round: 0, state: 'open', rounds: [] });

/** One gate the card checks: `g1..gN` in order (each checked task's gates, then the card's own), and its command when one is backticked. */
export interface CardGate {
	id: string;
	/** The task the gate belongs to (the card itself for its own gates). */
	task: string;
	text: string;
	/** The first `backticked` span: a command the subagent runs. null for a gate judged by reading. */
	command: string | null;
}

const commandOf = (text: string): string | null => /`([^`]+)`/.exec(text)?.[1]?.trim() || null;

export function cardGates(plan: { tasks: readonly CardTask[] }, card: CardTask): CardGate[] {
	const byId = new Map(plan.tasks.map((task) => [task.id, task]));
	const owners = [...(card.verify?.checks ?? []).map((id) => byId.get(id)), card];
	const gates: CardGate[] = [];
	for (const owner of owners) {
		if (!owner) continue;
		for (const text of owner.acceptance_gates ?? []) gates.push({ id: `g${gates.length + 1}`, task: owner.id, text, command: commandOf(text) });
	}
	return gates;
}

/** A hash of the gate list: a gate added, removed, reworded or moved to another task changes it. */
export const gatesHash = (gates: readonly CardGate[]): string =>
	createHash('sha256')
		.update(JSON.stringify(gates.map((gate) => [gate.task, gate.text])))
		.digest('hex')
		.slice(0, 16);

/** Is the card still being verified (not passed, accepted or stopped)? */
export const isOpenCard =(card: VerifyCard): boolean => card.state === 'open' || card.state === 'running' || card.state === 'waiting-user';

/**
 * Tasks whose gates are locked: those a card checks, and the card itself, once the card recorded a round and is still open. After round 1 only
 * the user's answer (`plan.ts verify <card> --reset --item <question>`) unlocks them, so a failing gate is never weakened to make a card pass.
 * -> task id -> the card that locks it.
 */
export function lockedGateTasks(plan: { tasks: readonly CardTask[] }): Map<string, string> {
	const locked = new Map<string, string>();
	for (const task of plan.tasks) {
		const card = task.verify;
		if (!isVerifyCard(task) || !card || card.round === 0 || !isOpenCard(card)) continue;
		locked.set(task.id, task.id);
		for (const id of card.checks) if (!locked.has(id)) locked.set(id, task.id);
	}
	return locked;
}

/** Why a card must not take another round and must ask the user, or null. `allowUnchanged` comes from the user's own `--rounds` or `--reset`. */
export function stopBeforeStart(card: VerifyCard, current: { gates: string; code: string | null }): string | null {
	if (card.round >= card.max_rounds) return `it used all ${card.max_rounds} rounds`;
	const last = card.rounds.at(-1);
	if (card.round > 0 && last && last.verdict !== 'pass' && !card.allow_unchanged && last.code !== null && last.code === current.code && last.gates === current.gates) {
		return `nothing changed since round ${last.round} (same code, same gates), so another round would ${last.verdict === 'fail' ? 'fail' : 'stay unsure'} the same way`;
	}
	return null;
}

/** Why a card must stop after the round it just recorded, or null. */
export function stopAfterRound(card: VerifyCard): string | null {
	const last = card.rounds.at(-1);
	if (!last || last.verdict === 'pass') return null;
	if (card.round >= card.max_rounds) return `round ${card.round} of ${card.max_rounds} ${last.verdict === 'fail' ? 'failed' : 'could not check every gate'}`;
	const previous = card.rounds.at(-2);
	const unsureRound = (round: VerifyRound) => round.verdict === 'unsure' || round.unsure.length > 0;
	if (previous && previous.round === last.round - 1 && unsureRound(previous) && unsureRound(last)) return `two rounds in a row could not check every gate (rounds ${previous.round} and ${last.round})`;
	return null;
}

// --- the subagent's results ---------------------------------------------------------------------------------------------

/** One gate's result as `--results` gives it, after the checks. */
export interface GateResult {
	gate: string;
	verdict: GateVerdict;
	evidence: string[];
}

export type ResultsCheck = { ok: true; results: GateResult[] } | { ok: false; error: string };

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();

/**
 * Checks a results file against the card's gates: `{ "results": [ { "gate": "g1", "verdict": "pass|fail|unsure", "evidence": ["..."] } ] }`
 * (or the list alone). Every gate needs exactly one result with at least one evidence line; lines are cut to 300 characters, at most 20.
 */
export function checkResults(json: unknown, gates: readonly CardGate[]): ResultsCheck {
	const list = Array.isArray(json) ? json : isRecord(json) ? json.results : undefined;
	if (!Array.isArray(list)) return { ok: false, error: 'the results file needs { "results": [ { "gate": "g1", "verdict": "pass|fail|unsure", "evidence": ["<command and output, or what was read>"] } ] }' };
	const known = new Set(gates.map((gate) => gate.id));
	const seen = new Map<string, GateResult>();
	const problems: string[] = [];
	list.forEach((entry, index) => {
		if (!isRecord(entry)) return problems.push(`result ${index + 1} is not an object`);
		const gate = typeof entry.gate === 'string' ? entry.gate : '';
		if (!known.has(gate)) return problems.push(`result ${index + 1}: unknown gate "${gate}" (this card has ${gates.map((g) => g.id).join(', ') || 'no gates'})`);
		if (seen.has(gate)) return problems.push(`gate ${gate} has two results`);
		const verdict = GATE_VERDICTS.find((value) => value === entry.verdict);
		if (!verdict) return problems.push(`gate ${gate}: verdict must be pass, fail or unsure`);
		const lines = Array.isArray(entry.evidence) ? entry.evidence : typeof entry.evidence === 'string' ? [entry.evidence] : [];
		const evidence = lines.filter((line): line is string => typeof line === 'string').map(oneLine).filter(Boolean).slice(0, EVIDENCE_LINES_MAX).map((line) => line.slice(0, EVIDENCE_LINE_CHARS));
		if (evidence.length === 0) return problems.push(`gate ${gate}: evidence is empty (name the command and its output lines, or the files read)`);
		seen.set(gate, { gate, verdict, evidence });
		return undefined;
	});
	const missing = gates.filter((gate) => !seen.has(gate.id)).map((gate) => gate.id);
	if (missing.length) problems.push(`no result for ${missing.join(', ')}`);
	if (problems.length) return { ok: false, error: problems.join('\n') };
	return { ok: true, results: gates.map((gate) => seen.get(gate.id)).filter((result): result is GateResult => result !== undefined) };
}

// --- recording a round ----------------------------------------------------------------------------------------------------

/** What a recorded round changes: the card (always) and the checked tasks a failing gate sends back to needs-rerun. */
export interface RoundOutcome {
	round: VerifyRound;
	/** The card's new status: done (all passed), pending (another round may follow) or waiting-user (it stops and asks the user). */
	cardStatus: 'done' | 'pending' | 'waiting-user';
	cardEvidence: string;
	/** Checked task id -> the note it gets as it goes back to needs-rerun. */
	rerun: Map<string, string>;
	/** Why the card stops and asks the user, or null. */
	stop: string | null;
}

/**
 * Records one round on `card` (mutated: round, rounds, state, snapshot cleared). `treeChanged` says the code changed while the round ran:
 * the round then counts as unsure as a whole, whatever the gates said.
 */
export function recordRound(card: ManifestTask & { verify: VerifyCard }, gates: readonly CardGate[], results: readonly GateResult[], { at, code, treeChanged }: { at: string; code: string | null; treeChanged: boolean }): RoundOutcome {
	const verify = card.verify;
	const failing = results.filter((result) => result.verdict === 'fail').map((result) => result.gate);
	const unsure = results.filter((result) => result.verdict === 'unsure').map((result) => result.gate);
	const verdict: GateVerdict = failing.length ? 'fail' : unsure.length || treeChanged ? 'unsure' : 'pass';
	verify.round += 1;
	const round: VerifyRound = { round: verify.round, at, verdict, failing, unsure, gates: gatesHash(gates), code, ...(treeChanged ? { note: 'the code changed while the round ran' } : {}) };
	verify.rounds.push(round);
	verify.last_results = results.map((result) => ({ gate: result.gate, verdict: result.verdict, text: gates.find((gate) => gate.id === result.gate)?.text.slice(0, 300) ?? '' }));
	delete verify.snapshot;
	delete verify.allow_unchanged;

	const byGate = new Map(gates.map((gate) => [gate.id, gate]));
	const rerun = new Map<string, string>();
	for (const result of results) {
		const gate = byGate.get(result.gate);
		if (result.verdict !== 'fail' || !gate || gate.task === card.id) continue;
		const line = `${gate.id} ${gate.text}: ${result.evidence[0] ?? ''}`;
		const earlier = rerun.get(gate.task);
		rerun.set(gate.task, earlier ? `${earlier}; ${line}` : line);
	}
	for (const [task, lines] of rerun) rerun.set(task, `failed verification (card ${card.id}, round ${verify.round} of ${verify.max_rounds}): ${lines}`.slice(0, 1000));

	const stop = stopAfterRound(verify);
	verify.state = verdict === 'pass' ? 'passed' : stop ? 'waiting-user' : 'open';
	const counts = GATE_VERDICTS.map((value) => `${results.filter((result) => result.verdict === value).length} ${value}`).join(', ');
	const detail = results.map((result) => `${result.gate} ${result.verdict} (${byGate.get(result.gate)?.task ?? '?'}) ${byGate.get(result.gate)?.text ?? ''}: ${result.evidence[0] ?? ''}`).join('; ');
	const cardEvidence = `verify round ${verify.round} of ${verify.max_rounds}: ${counts}${treeChanged ? ', the code changed while it ran' : ''}. ${detail}`.slice(0, 2000);
	return { round, cardStatus: verdict === 'pass' ? 'done' : stop ? 'waiting-user' : 'pending', cardEvidence, rerun, stop };
}

/** What a task the card checked records when a round passes every gate: `verified_by`. */
export const verifiedByLabel = (cardId: string, round: number): string => `${cardId} round ${round}`;

// --- the user's answer ---------------------------------------------------------------------------------------------------------

/** The four answers a stopped card's question offers, as `plan.ts verify` flags name them. */
export type CardAnswer = 'accept' | 'stop' | 'rounds' | 'reset';

const ANSWER_WORDS: Readonly<Record<CardAnswer, RegExp>> = {
	accept: /\baccept/i,
	stop: /\bstop/i,
	rounds: /\b(rounds?|more|again|retry|rerun)\b/i,
	reset: /\b(gates?|reset)\b/i,
};

/**
 * Why the main session may not carry out `chosen` as the user's answer, or null. `words` are the user's own (their Complete note and their
 * comments on the question, both written only by the server on the user's click). No words is the bold default, one more round; otherwise
 * the words must name the chosen answer and no other, so an agent cannot turn "one more round" into "accept".
 */
export function answerRefusal(words: string, chosen: CardAnswer, rounds: string | undefined): string | null {
	const text = words.trim();
	if (!text) return chosen === 'rounds' && rounds === '+1' ? null : 'the user completed the question with no note, which picks its default: one more round (--rounds +1)';
	const named = (Object.keys(ANSWER_WORDS) as CardAnswer[]).filter((answer) => ANSWER_WORDS[answer].test(text));
	if (named.length === 1 && named[0] === chosen) return null;
	const quoted = `"${oneLine(text).slice(0, 200)}"`;
	return named.length > 1
		? `the user's answer ${quoted} names more than one option (${named.join(', ')}): send the question back and ask which one`
		: `the user's answer ${quoted} does not name "${chosen}": carry out what it says, or send the question back and ask`;
}

// --- the texts the main session and the user read ------------------------------------------------------------------------------

/** The brief `plan.ts spec <card>` prints for the fresh subagent that checks the card. */
export function cardBrief({ planId, card, gates, tasks, resultsCommand }: { planId: string; card: ManifestTask; gates: readonly CardGate[]; tasks: readonly ManifestTask[]; resultsCommand: string }): string {
	const verify = card.verify;
	const byId = new Map(tasks.map((task) => [task.id, task]));
	const last = verify?.rounds.at(-1);
	const lines = [
		`# Verify task ${card.id}: ${card.title ?? ''}`,
		'',
		`Plan ${planId}, round ${(verify?.round ?? 0) + 1} of ${verify?.max_rounds ?? DEFAULT_VERIFY_ROUNDS}.`,
		'You check finished work against its gates. You do not fix anything: no edits, no commits, no dashboard commands (plan.ts, pending.ts, close.ts, comments.ts, docs.ts, peers.ts).',
		'',
		'## Checked tasks',
		...(verify?.checks ?? []).map((id) => `- ${id}: ${byId.get(id)?.title ?? '(unknown task)'}${byId.get(id)?.evidence ? ` (reported: ${byId.get(id)?.evidence})` : ''}`),
		'',
		'## Gates',
		...(gates.length ? gates.map((gate) => `- ${gate.id} [task ${gate.task}] ${gate.text}${gate.command ? `\n  Run \`${gate.command}\` from the project root and quote the command with its last output lines.` : '\n  Judge it by reading the files and the plan\'s docs it concerns; say which ones you read.'}`) : ['- (no gates: the card and its tasks have none, so there is nothing to check; tell the main session)']),
		'',
		...(last && last.verdict !== 'pass' ? [`## Last round (${last.round})`, `Failing: ${last.failing.join(', ') || 'none'}; unsure: ${last.unsure.join(', ') || 'none'}${last.note ? `; ${last.note}` : ''}. Check those gates as carefully as the rest.`, ''] : []),
		'## Verdicts',
		'- pass: you ran the command and it succeeded, or what you read meets the gate.',
		'- fail: the command failed, or what you read does not meet the gate.',
		'- unsure: you could not check it (a command you may not run, a missing tool, nothing to read). Say why.',
		'',
		'## Report',
		'End your final message with this JSON, one result per gate:',
		'```json',
		JSON.stringify({ results: gates.map((gate) => ({ gate: gate.id, verdict: 'pass|fail|unsure', evidence: [gate.command ? `$ ${gate.command}` : 'read <file>', '<output line or finding>'] })) }, null, 2),
		'```',
		`The main session saves it to a file and records it with: ${resultsCommand}`,
	];
	return `${lines.join('\n')}\n`;
}

/** The body of the question a card asks the user when it stops looping; `commands` builds each answer's command for this card and item. */
export function stopQuestionBody({ card, reason, gates, command }: { card: ManifestTask & { verify: VerifyCard }; reason: string; gates: readonly CardGate[]; command: (args: string) => string }): string {
	const verify = card.verify;
	const byGate = new Map(gates.map((gate) => [gate.id, gate]));
	const last = verify.rounds.at(-1);
	const lines = [
		'## Question',
		`Verify task ${card.id} (${card.title ?? ''}) stopped: ${reason}. What should happen next?`,
		'',
		'## Context',
		`A verify task checks its tasks' gates in fresh rounds, each run by a new subagent; it stops when its rounds are used up or a round cannot go on. The rounds so far:`,
		'',
		'| Round | Verdict | Failing | Unsure |',
		'| --- | --- | --- | --- |',
		...verify.rounds.slice(-6).map((round) => `| ${round.round} | ${round.verdict}${round.note ? ` (${round.note})` : ''} | ${round.failing.join(', ') || '-'} | ${round.unsure.join(', ') || '-'} |`),
		'',
		...(last ? [...last.failing, ...last.unsure].map((id) => `- ${id} [task ${byGate.get(id)?.task ?? '?'}] ${byGate.get(id)?.text ?? ''}`) : []),
		'',
		'## Options',
		`- **One more round (recommended)**: the main session fixes the failing work first, then runs \`${command('--rounds +1')}\`.`,
		`- Accept the work as it is: \`${command("--accept '<why>'")}\` (the verify task is done; tasks it sent back are done again).`,
		`- Change the gates: \`${command('--reset')}\`, then the gates are edited and the verify task runs again from round 1.`,
		`- Stop verifying: \`${command("--stop '<why>'")}\` (the verify task closes; the plan can finish without it).`,
		'',
		'## Recommendation',
		'One more round: the failing gates name work that is not done yet, and fixing it with one more check costs less than accepting work the gates call wrong; pick another option when a gate itself is wrong (change the gates) or the check no longer matters (stop).',
	];
	return withHowToAnswer(`${lines.join('\n')}\n`);
}
