// What a card says about why autopilot handed it to the user (specs/addons/autopilot.md, "Why a card was handed to the user"): the words every place
// uses (the CLI's printed line, the card's badge and reason line, the banner, the session summary), so they read the same everywhere. No file, no clock.

/** `necessary`: a harness rule requires the user. `needs-check`: the session settles it. `harness-fail`: a false stop, which becomes an improvement ticket. */
export type WaitVerdict = 'necessary' | 'needs-check' | 'harness-fail';

/** The front matter fields of a card autopilot gave to the user (`pending.ts add` and `autopilot-check` write them, `pending.ts verdict` settles them). */
export interface WaitedFields {
	autopilotWaited?: string | undefined;
	autopilotWaitedRule?: string | undefined;
	autopilotWaitedVerdict?: string | undefined;
	autopilotWaitedMatched?: string | undefined;
	autopilotVerdictWhy?: string | undefined;
	autopilotVerdictTicket?: string | undefined;
}

/** The badge in the card's header, in the Pending review row and in the attention banner. */
export const REQUEST_LABEL = 'Request for you · autopilot';

const VERDICTS: readonly string[] = ['necessary', 'needs-check', 'harness-fail'];
export const isWaitVerdict = (value: unknown): value is WaitVerdict => typeof value === 'string' && VERDICTS.includes(value);

const trimmed = (text: string): string => text.replace(/\s+/g, ' ').trim().replace(/[.\s]+$/, '');

/** "(rule: stop-word-soft, needs-check)", or '' for a card written before the rule was recorded. */
export function ruleSuffix(item: WaitedFields): string {
	const parts = [item.autopilotWaitedRule ? `rule: ${item.autopilotWaitedRule}` : '', isWaitVerdict(item.autopilotWaitedVerdict) ? item.autopilotWaitedVerdict : ''].filter(Boolean);
	return parts.length ? `(${parts.join(', ')})` : '';
}

/** The line under the title: "Autopilot stopped: <reason> (rule: <id>, <verdict>)"; null when autopilot never handed the card over. */
export function autopilotStopLine(item: WaitedFields): string | null {
	const reason = trimmed(item.autopilotWaited ?? '');
	if (!reason) return null;
	return [`Autopilot stopped: ${reason}`, ruleSuffix(item)].filter(Boolean).join(' ');
}

/** The improvement ticket's source for a card (`improve.ts propose --source`): the card's own id. */
export const proposeSource = (cardId: string): string => cardId.slice(0, 80);

/** The exact command a harness-fail is followed by; `improveCommand` is `cliCommand('improve', ...)`. */
export const proposeCommandFor = (improveCommand: string, cardId: string): string =>
	`${improveCommand} propose --ticket-file <ticket.md> --cause "<what the harness got wrong for this card>" --source "${proposeSource(cardId)}" --task "<the fix>" --trace new`;

/** What a gate said when it handed a card to the user. */
export interface HandedOver {
	reason: string;
	rule: string;
	verdict: string;
	matched: string;
}

/**
 * "<id> waits for the user: <reason> (rule: <id>, <verdict>)", and for a needs-check the step that settles it: the session decides it right away
 * (`pendingCommand` is `cliCommand('pending', ...)` of the scope the card is in).
 */
export function handedOverLine(id: string, why: HandedOver, pendingCommand: string): string {
	const line = `${id} waits for the user: ${why.reason} (rule: ${why.rule}, ${why.verdict})`;
	if (why.verdict !== 'needs-check') return line;
	return `${line}. NEEDS CHECK: decide it now, ${pendingCommand} verdict ${id} necessary|harness-fail --why "<one line>" --trace new (necessary names the harness rule that requires the user; harness-fail is a false stop and is followed by a ticket)`;
}

/** The trace line's own tail, "(rule: <id>, <verdict>[, matched: <text>])": the fields the card may lack (an older card), read back. */
export function parseTracedWait(detail: string): { reason: string; rule: string; verdict: string } {
	const match = /^(.*?)\s*\(rule: ([A-Za-z0-9_-]+), (necessary|needs-check|harness-fail)(?:, matched: .*)?\)$/s.exec(detail);
	return match ? { reason: match[1] ?? '', rule: match[2] ?? '', verdict: match[3] ?? '' } : { reason: detail, rule: '', verdict: '' };
}

/** One card autopilot handed to the user, as the summaries list it. */
export interface HandedEntry {
	item: string;
	title: string;
	rule: string;
	verdict: string;
	/** The improvement ticket proposed for a harness-fail ('' when none). */
	ticket: string;
}

export interface HandedCounts {
	necessary: number;
	harnessFailTicketed: number;
	harnessFailOpen: number;
	needsCheckOpen: number;
}

export function handedCounts(entries: readonly HandedEntry[]): HandedCounts {
	return {
		necessary: entries.filter((entry) => entry.verdict === 'necessary').length,
		harnessFailTicketed: entries.filter((entry) => entry.verdict === 'harness-fail' && entry.ticket).length,
		harnessFailOpen: entries.filter((entry) => entry.verdict === 'harness-fail' && !entry.ticket).length,
		needsCheckOpen: entries.filter((entry) => entry.verdict === 'needs-check').length,
	};
}

/** A card id with only the characters one can hold: safe inside a link or a line. */
export const safeId = (id: string): string => id.replace(/[^A-Za-z0-9._-]/g, '');

/**
 * The summary's lines for the cards autopilot handed to the user: the counts, one row per card with its rule and verdict, and the open items (a
 * harness-fail with no ticket, a needs-check nobody settled). Empty when there is none. `cell` makes a text safe for a table cell.
 */
export function handedLines(entries: readonly HandedEntry[], cell: (text: string) => string): string[] {
	if (entries.length === 0) return [];
	const counts = handedCounts(entries);
	const open = entries.filter((entry) => (entry.verdict === 'harness-fail' && !entry.ticket) || entry.verdict === 'needs-check');
	return [
		`${entries.length} card${entries.length === 1 ? '' : 's'} autopilot handed to you: ${counts.necessary} necessary, ${counts.harnessFailTicketed} harness fail with a ticket, ${counts.needsCheckOpen} needs-check still open${counts.harnessFailOpen ? `, ${counts.harnessFailOpen} harness fail with no ticket yet` : ''}.`,
		'',
		'| Card | Rule | Verdict | Ticket |',
		'| --- | --- | --- | --- |',
		...entries.map((entry) => `| ${cell(entry.title)} (\`${safeId(entry.item)}\`) | ${cell(entry.rule || 'not recorded')} | ${cell(entry.verdict || 'not recorded')} | ${cell(entry.ticket || '-')} |`),
		...(open.length
			? ['', 'Open items for the session:', ...open.map((entry) => `- ${entry.verdict === 'needs-check' ? 'Settle' : 'Propose a ticket for'} \`${safeId(entry.item)}\`: ${entry.verdict === 'needs-check' ? 'its rule is needs-check, so `pending.ts verdict` decides it' : 'a harness fail with no improvement ticket yet (`improve.ts propose --source` the card)'}.`)]
			: []),
	];
}

// The reason a card autopilot archived keeps: written by the CLIs and read back by the task trail, the session summary and the page, so the
// words are here once. Old cards hold these strings: a change to one must still read them.

/** A question (or an ask, or a stopped verify) archived with the option autopilot took. */
export const takenReason = (option: string): string => `taken by autopilot: ${option}`;
/** A merge record autopilot kept, by its merge commit. */
export const mergedReason = (sha: string): string => `merged by autopilot: ${sha}`;
/** A card archived by what autopilot did with it: "kept as a record", "approved". */
export const doneByReason = (done: string): string => `${done} by autopilot`;

/** What a taken or merge reason says, else null. */
export function parseAutopilotReason(reason: string): { kind: 'taken'; option: string } | { kind: 'merged'; sha: string } | null {
	const sha = /^merged by autopilot: ([0-9a-f]{7,40})/.exec(reason)?.[1];
	if (sha) return { kind: 'merged', sha };
	const option = /^taken by autopilot: (.+)$/.exec(reason)?.[1];
	return option === undefined ? null : { kind: 'taken', option };
}
