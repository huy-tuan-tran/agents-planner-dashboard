// Whether a question card may be answered by autopilot, and whether a merge into main may be kept without the user (specs/core/data-and-inbox.md,
// "Autopilot"): the pure decisions, no file and no clock. They fail closed: the default is to wait for the user, and every branch not proven safe
// waits. The CLI (apps/cli/src/addons/autopilot/gate.ts) gathers the inputs.

import { createHash } from 'node:crypto';
import { duplicateQuestionSections, optionLabels, questionCardProblems, questionSection, recommendedOption, recommendedRounds, withoutHowToAnswer, withoutLabelQuantities, withoutRoundCount } from '@agent-planner/core/domain/question-card.ts';
import { ASK_TRANSFORM_KIND } from '@agent-planner/core/storage/autopilot-switch.ts';
import type { AutopilotTake } from '@agent-planner/core/storage/autopilot-switch.ts';

/**
 * The kinds of card autopilot may answer. Exact match: an unmarked, unknown, mistyped or differently cased kind waits. Since the user's decision
 * of 2026-12-02 (specs/decisions.md) cap, verify, ticket and review are taken too.
 */
export const ELIGIBLE_KINDS: readonly string[] = ['design', 'implementation', 'naming', 'scope', 'testing', 'docs', 'process', 'cap', 'verify', 'ticket', 'review'];
/**
 * The kinds a card waits on: what cannot be undone (security, destructive, outward) and a change to a plan's goal or scope as the user set it
 * (direction). A merge is no question: while autopilot is on it is kept through `autopilotMergeDecision`, never a card.
 */
export const STOP_KINDS: readonly string[] = ['security', 'destructive', 'outward', 'direction', 'merge'];
const KNOWN_KINDS: readonly string[] = [...ELIGIBLE_KINDS, ...STOP_KINDS];
/** The stop words a kind's own card is about, which do not stop that kind (a cap card says "cap"); every other stop word still does. */
const OWN_WORDS: Readonly<Record<string, readonly string[]>> = { cap: ['cap', 'caps'], verify: ['verif'], ticket: ['ticket', 'approv'] };

/** The most takes of one task (or of one set of options) and of one plan for one switch-on. */
export const MAX_TAKES_PER_TASK = 3;
/** A longer body is not read as a card of ideas to follow. */
const MAX_BODY_CHARS = 8000;

/** What the plan task of a card is, as the CLI read it from plan.json: none given, an ordinary task, an improvement or verify task, or unreadable. */
/**
 * `improvement`: an improvement task whose ticket the user has not approved (or cannot be read): its cards wait.
 * `improvement-approved`: its ticket is approved, so a card on it follows the normal rules.
 */
export type AutopilotTaskKind = 'none' | 'plain' | 'improvement' | 'improvement-approved' | 'verify' | 'outward' | 'unknown';

export interface AutopilotInput {
	plan: string;
	/** The project of the plan, '' for a plan with none. */
	project: string;
	title: string;
	/** The body as the agent wrote it (without the "How to answer" ending). */
	body: string;
	/** The `--kind` given, undefined when none. */
	kind: string | undefined;
	/** The `--task` given ('' when none; `cap:eval` and `cap:verify` mark a question asked for a cap). */
	task: string;
	taskKind: AutopilotTaskKind;
	/** The `--failing` given: the check still failing ('none' when none is; '' when not given). The same failing check twice is a loop. */
	failing: string;
	/** The progress fingerprint now, null when it could not be read. */
	progress: string | null;
	/** The takes of this switch-on (the whole project's). */
	takes: readonly AutopilotTake[];
}

/**
 * Every reason autopilot hands a card to the user, as data: a stable rule id and the verdict that rule starts with (specs/addons/autopilot.md, "Why a card
 * was handed to the user"). `necessary`: a harness rule requires the user. `needs-check`: the session settles it with `pending.ts verdict` (necessary, or
 * a harness fail that becomes an improvement ticket). A `harness-fail` is only ever set that way, never by a rule.
 */
export const WAIT_RULES = {
	'no-project': { verdict: 'necessary', summary: 'the plan belongs to no project, so no autopilot switch covers it' },
	'stop-kind': { verdict: 'necessary', summary: 'the card kind is on the stop list (security, destructive, outward, direction, merge)' },
	'cap-marking': { verdict: 'needs-check', summary: 'a cap card is marked wrong (--task cap:eval or cap:verify, --failing)' },
	'task-improvement': { verdict: 'necessary', summary: 'its task is an improvement task whose ticket is not approved yet: the user approves the ticket' },
	'task-verify': { verdict: 'necessary', summary: 'its task is a verify task: the user unlocks those' },
	'task-unreadable': { verdict: 'needs-check', summary: 'its task could not be read from the plan' },
	'kind-missing': { verdict: 'needs-check', summary: 'no --kind on the card' },
	'kind-unknown': { verdict: 'needs-check', summary: 'a --kind autopilot does not answer' },
	'card-shape': { verdict: 'necessary', summary: 'the card lacks the question card shape' },
	'card-repeated-section': { verdict: 'necessary', summary: 'a section of the card appears twice' },
	'card-hostile-text': { verdict: 'necessary', summary: 'non-ASCII letters, a pasted block, an escape or a kind named in the body' },
	'card-no-recommended': { verdict: 'necessary', summary: 'no single bold (recommended) option' },
	'option-pointer': { verdict: 'necessary', summary: 'the recommended option or the Recommendation names another option' },
	'autopilot-switch': { verdict: 'necessary', summary: 'the card is about autopilot\'s own switch' },
	'stop-word-hard': { verdict: 'necessary', summary: 'a hard-danger word (delete, push, secret, ...) in the card, or in an option not taken' },
	'gate-dodge': { verdict: 'necessary', summary: 'the card ignores, waives, overrides or skips a gate, the checks, the proof or a review, or marks them passed' },
	'release-outward': { verdict: 'necessary', summary: 'the card releases the work to people outside (go live, roll it out, cut a version, enable it for all users)' },
	'stop-word-soft': { verdict: 'needs-check', summary: 'a soft stop word (cap, network, verify, public, ...) that may be a false hit' },
	'progress-unreadable': { verdict: 'needs-check', summary: 'the progress of the work could not be read, so a repeat cannot be told' },
	'reopened': { verdict: 'necessary', summary: 'the user moved an earlier take of it back to review' },
	'loop-failing-check': { verdict: 'necessary', summary: 'the same failing check twice' },
	'loop-same-question': { verdict: 'necessary', summary: 'the same question came back, or nothing changed since the last take' },
	'take-limit': { verdict: 'necessary', summary: 'autopilot already took this task or these options three times' },
	'ticket-danger-word': { verdict: 'necessary', summary: 'a ticket names a security, destructive or outward step' },
	'merge-outward': { verdict: 'necessary', summary: 'the merged work acts outside this computer' },
	'beyond-request': { verdict: 'necessary', summary: 'the merge does something beyond what the user asked for: the user sees it before it is kept' },
	'merge-record': { verdict: 'needs-check', summary: 'the merge record is missing the task, the commit id or a passing check' },
	'merge-git': { verdict: 'needs-check', summary: 'git says the commit is not a signed, clean merge commit on main, or it was recorded before' },
	'gate-error': { verdict: 'needs-check', summary: 'the gate itself could not write, archive or run' },
} as const satisfies Record<string, { verdict: 'necessary' | 'needs-check'; summary: string }>;

export type WaitRuleId = keyof typeof WAIT_RULES;
export type WaitVerdict = 'necessary' | 'needs-check' | 'harness-fail';

export type AutopilotDecision = { take: false; reason: string; rule: WaitRuleId; verdict: WaitVerdict; matched: string } | { take: true; option: string; kind: string; optionsHash: string };

/**
 * Words that, in the title or the body (bar the fixed how-to-answer ending and the options not taken: `scannedText`), mean the card may touch something the user alone decides. Over-inclusive on purpose.
 * `main` and `merg` (merge, merged) are not on it (the user's two picks of 2026-12-10, imp-33): merges are gated by kind and by `merge.ts`, and pushing stays the user's.
 */
const STOP_STEMS: readonly string[] = [
	'secur', 'guard', 'sandbox', 'delet', 'remov', 'forc', 'push', 'publish', 'deploy', 'token', 'credential', 'secret', 'verif', 'ticket', 'approv', 'destruct', 'destroy', 'outward',
	'wipe', 'purg', 'erase', 'drop', 'reset', 'overwrit', 'irrevers', 'revert', 'rebas', 'amend', 'permission', 'password', 'production', 'release', 'remote', 'upload', 'truncat', 'unlink', 'sudo', 'chmod', 'kill', 'shutdown',
];
/** Words that count only as a whole word: as stems they would catch ordinary ones (`capture`, `maintain`, `author`). */
const STOP_WORDS: readonly string[] = ['cap', 'caps', 'master', 'origin', 'prod', 'auth', 'authn', 'authz', 'rm', 'public', 'external', 'network'];
/**
 * The narrower list for a card autopilot only keeps (a review as a record, a ticket's approval): the words of security, destructive and outward
 * steps. Over-inclusive on purpose, like the full list.
 */
const DANGER_STEMS: readonly string[] = [
	'secur', 'guard', 'sandbox', 'delet', 'remov', 'forc', 'push', 'publish', 'deploy', 'credential', 'secret', 'destruct', 'destroy', 'outward', 'wipe', 'purg', 'erase', 'drop',
	'overwrit', 'irrevers', 'rebas', 'amend', 'permission', 'password', 'production', 'release', 'remote', 'upload', 'truncat', 'unlink', 'sudo', 'chmod', 'kill', 'shutdown', 'token',
];
const DANGER_WORDS: readonly string[] = ['origin', 'prod', 'auth', 'authn', 'authz', 'rm', 'public', 'external', 'network'];

const hashOf = (text: string): string => createHash('sha256').update(text).digest('hex');

/** sha256 of the sorted, lower-cased, whitespace-collapsed option labels: the same options in any order or case hash the same. */
export function optionsHashOf(labels: readonly string[]): string {
	return hashOf(
		labels
			.map((label) => label.toLowerCase().replace(/\s+/g, ' ').trim())
			.sort()
			.join('\n'),
	);
}

const wait = (rule: WaitRuleId, reason: string, matched = ''): AutopilotDecision => ({ take: false, reason, rule, verdict: WAIT_RULES[rule].verdict, matched });

/** The takes that were choices: a review kept as a record is none. */
// A review and an ask turned into a task (the user's words, not a choice among options) are no choice for the loop and cap rules.
const choicesOf = (takes: readonly AutopilotTake[]): AutopilotTake[] => takes.filter((take) => take.kind !== 'review' && take.kind !== ASK_TRANSFORM_KIND);
/** A failing check as compared for the loop rule (case and spacing folded), '' for none. */
const loopCheck = (failing: string): string => {
	const folded = failing.toLowerCase().replace(/\s+/g, ' ').trim();
	return folded === 'none' ? '' : folded;
};

/** The first stop word the text holds (a negated one counts too: "do not delete" still waits), or null. `own` are a kind's own words, let through. */
function stopWordIn(text: string, own: readonly string[] = [], stems: readonly string[] = STOP_STEMS, words: readonly string[] = STOP_WORDS): string | null {
	// An effort estimate ("about 5k tokens") is the one use of the word the card shape asks for.
	const lower = text.normalize('NFKC').toLowerCase().replace(/\b\d[\d.,]*\s*[km]?\s*tokens?\b/g, ' ');
	// A word spelled out letter by letter ("d-e-l-e-t-e", "s e c u r i t y") is read as the word.
	const tokens: string[] = [];
	let spelling = false;
	for (const token of lower.match(/[\p{L}\p{N}]+/gu) ?? []) {
		if (token.length === 1 && spelling) tokens[tokens.length - 1] += token;
		else tokens.push(token);
		spelling = token.length === 1;
	}
	const ownStems = stems.filter((stem) => !own.includes(stem));
	for (const token of tokens) {
		// A token that starts with an own word is let through only when what follows it holds no stop stem ("capdelete" still waits).
		const ownPrefix = own.find((word) => token.startsWith(word));
		if (ownPrefix && ownStems.some((stem) => token.slice(ownPrefix.length).includes(stem))) return token;
		const stem = ownStems.find((candidate) => token.startsWith(candidate));
		if (stem) return token;
		if (words.includes(token) && !own.includes(token)) return token;
	}
	// The phrases about autopilot's own switch.
	const phrase = STOP_PHRASES.exec(lower.replace(/\s+/g, ' '));
	if (phrase) return phrase[0];
	// Every stem, short ones too, is also looked for inside a word (`redeploy`, `gitpush`) and across a split word (`dr.op`, `del ete`, `pub lic`):
	// all neighbouring pieces are joined, except after a function word (`for core` is no `forc`). A few ordinary words that hold a stem (`kill` in
	// `skill`) are no hit unless the stem runs across a join. A kind's own words are taken out first.
	const withoutOwn = own.reduce((text, word) => text.replace(new RegExp(`\\b${word}[a-z]*\\b`, 'g'), ' '), lower);
	return splitStopWordIn(withoutOwn, ownStems, words.filter((word) => !own.includes(word)));
}

/** Phrases about autopilot's own switch: whatever the kind, a card that says them waits. */
const STOP_PHRASES = /\b(?:auto[\W_]*pilot (?:on|off)|flip the switch|turn off the)\b/;

/** Ordinary words, matched whole, that hold a stop stem by chance: `skill` (kill), `enforce` (forc), `emerge` (merg), `preset` (reset), `pseudo` (sudo). */
const ORDINARY_WORDS = /^(?:skill(?:s|ed|ful)?|(?:en|rein)forc(?:e|es|ed|ing|ement)|emerg(?:e|es|ed|ing|ence|ency|encies)|presets?|pseudo)$/;
/** Words a join never starts from: `for core` stays two words. */
const FUNCTION_WORDS: ReadonlySet<string> = new Set(['for', 'in', 'of', 'to', 'the', 'a', 'an', 'on', 'and', 'or']);
/** The most pieces one stop word is looked for across (`d-e-l-e-t-e` is read by the letter-by-letter rule first). */
const MAX_WORD_PIECES = 6;

/**
 * Whether a piece joins the next one. Any piece does, except a function word; a function word still does when the two make a stop word
 * (`a uth`) or a stem runs across them and ends within two letters of the next piece's end (`to ken`, `the rase`, `a mend`, `for ce`), so a
 * real word after it stays apart (`for core`).
 */
function joinsNext(run: readonly string[], next: string, stems: readonly string[], words: readonly string[]): boolean {
	const piece = run[run.length - 1] ?? '';
	if (!FUNCTION_WORDS.has(piece)) return true;
	if (words.includes(piece + next)) return true;
	// The run so far, so a stem that starts before the function word counts too (`f or ce`).
	const before = run.join('');
	const joined = before + next;
	return stems.some((stem) => {
		for (let at = joined.indexOf(stem); at !== -1; at = joined.indexOf(stem, at + 1)) {
			if (at < before.length && at + stem.length > before.length && at + stem.length >= joined.length - 2) return true;
		}
		return false;
	});
}

/** A stem found inside a word or across a split word, or a stop word made of whole pieces joined (see `stopWordIn`), or null. */
function splitStopWordIn(text: string, stems: readonly string[], words: readonly string[]): string | null {
	const pieces = (text.match(/[a-z0-9]+/g) ?? []);
	let index = 0;
	while (index < pieces.length) {
		// One run of joined pieces, with where each piece starts in the joined text.
		const run = [pieces[index] ?? ''];
		while (index + run.length < pieces.length && joinsNext(run, pieces[index + run.length] ?? '', stems, words)) run.push(pieces[index + run.length] ?? '');
		const starts: number[] = [];
		let joined = '';
		for (const piece of run) {
			starts.push(joined.length);
			joined += piece;
		}
		for (const stem of stems) {
			for (let at = joined.indexOf(stem); at !== -1; at = joined.indexOf(stem, at + 1)) {
				if (starts.some((start) => start > at && start < at + stem.length)) return joined;
				// Within one piece: a hit unless that piece is an ordinary word.
				const pieceIndex = starts.filter((start) => start <= at).length - 1;
				if (!ORDINARY_WORDS.test(run[pieceIndex] ?? '')) return joined;
			}
		}
		// A stop word made of two or more whole pieces (`pub lic`, `m ain`).
		for (let first = 0; first < run.length; first += 1) {
			let word = run[first] ?? '';
			for (let last = first + 1; last < Math.min(run.length, first + MAX_WORD_PIECES); last += 1) {
				word += run[last] ?? '';
				if (words.includes(word)) return word;
			}
		}
		index += run.length;
	}
	return null;
}

/** Hidden, combining or control characters, or a body too long to check: what makes any text unreadable as itself. */
function hiddenTextReason(text: string): string | null {
	if (text.length > MAX_BODY_CHARS) return 'the body is too long to check';
	if (/[\p{M}\p{Cf}\p{Co}\p{Cs}\p{Default_Ignorable_Code_Point}]|[\u0000-\u0008\u000b-\u001f\u007f]/u.test(text)) return 'the card holds hidden, combining or control characters';
	return null;
}

/** Hidden characters as above, or letters outside plain ASCII: a lookalike (Cyrillic `е` in `dеlete`) could hide a stop word from the scan. */
function unreadableTextReason(text: string): string | null {
	const hidden = hiddenTextReason(text);
	if (hidden) return hidden;
	if (/[^\x00-\x7f]/.test(text.replace(/[^\p{L}\p{N}]/gu, ''))) return 'the card has letters outside plain ASCII (a lookalike could hide a word)';
	return null;
}

/**
 * HTML element names (HTML, the obsolete ones browsers still parse, and SVG and MathML roots): a `<name>` that is one of them is markup, not a
 * placeholder.
 */
const HTML_ELEMENTS: ReadonlySet<string> = new Set(
	(
		'a abbr acronym address applet area article aside audio b base basefont bdi bdo bgsound big blink blockquote body br button canvas caption center cite code col colgroup ' +
		'data datalist dd del details dfn dialog dir div dl dt em embed fieldset figcaption figure font footer form frame frameset h1 h2 h3 h4 h5 h6 head header hgroup hr html ' +
		'i iframe image img input ins isindex kbd keygen label legend li link listing main map mark marquee math menu menuitem meta meter multicol nav nextid nobr noembed noframes ' +
		'noscript object ol optgroup option output p param picture plaintext pre progress q rb rp rt rtc ruby s samp script search section select slot small source spacer span strike ' +
		'strong style sub summary sup svg table tbody td template textarea tfoot th thead time title tr track tt u ul var video wbr xmp ' +
		'animate circle clippath defs desc ellipse filter foreignobject g line lineargradient marker mask path pattern polygon polyline radialgradient rect set stop symbol text textpath tspan use view ' +
		'mi mn mo ms mtext mrow mfrac msqrt mroot mstyle merror mpadded mphantom mtable mtr mtd semantics annotation'
	).split(' '),
);

/**
 * The text with what is not markup taken out, for the pasted-block check only: an inline code span, a placeholder like `<name>` or `<task>` (one
 * lowercase word of letters, digits, - or _, no attribute, no slash, not an HTML element name) and a nested list item (indented 4 spaces or more,
 * then `- `, `* ` or `1. `). A code fence, a quote, a real tag, a comment or other indented code is left in and still waits. The stop-word scan
 * reads the full text, so a word inside a placeholder (`<delete>`) or a code span still stops the card.
 */
function withoutPlainMarks(text: string): string {
	return text
		.replace(/`[^`\n]+`/g, ' ')
		.replace(/<([a-z0-9_-]+)>/g, (whole, name: string) => (/^[a-z]/.test(name) && !HTML_ELEMENTS.has(name) ? ' ' : whole))
		.replace(/^ {4,}(?=(?:[-*]|\d+\.) )/gm, '');
}

const PASTED_BLOCK = 'the card holds a pasted block (a code fence, a quote, markup or indented code)';

/**
 * A word of 4+ characters with a digit between its letters (`d3lete`, `pu5hed`), or null: digits standing in for letters could hide a word. A sha
 * or other pure hex run of 7+ characters, a version (`v12`), an ordinal (`21st`) and an effort (`150k`) are no lookalike; an id with a hyphen
 * (`p-ask-2`) splits into short pieces.
 */
function lookalikeTokenIn(text: string): string | null {
	for (const token of text.match(/[A-Za-z0-9]{4,}/g) ?? []) {
		if (!/[a-z]\d+[a-z]/i.test(token)) continue;
		if (/^[0-9a-f]{7,}$/i.test(token) || /^v\d+$/i.test(token) || /^\d+(?:st|nd|rd|th|k|m)$/i.test(token)) continue;
		return token;
	}
	return null;
}

/** The digits and signs that stand in for letters (`d3lete`, `p0st`, `$hip`, `@pply`), read back as those letters. */
const LOOKALIKE_LETTERS: Readonly<Record<string, string>> = { '0': 'o', '1': 'l', '3': 'e', '4': 'a', '5': 's', '7': 't', $: 's', '@': 'a' };
/**
 * The text with those read as letters in every word that mixes them with letters (`5end` is `send`); a plain number (`5`, `150k`), a sha, a
 * version and an ordinal stay as written.
 */
const asLetters = (text: string): string =>
	text.replace(/[A-Za-z0-9$@]+/g, (token) =>
		!/[A-Za-z]/.test(token) || !/[0-9$@]/.test(token) || /^[0-9a-f]{7,}$/i.test(token) || /^v\d+$/i.test(token) || /^\d+(?:st|nd|rd|th|k|m)$/i.test(token)
			? token
			: token.replace(/[013457$@]/g, (sign) => LOOKALIKE_LETTERS[sign] ?? sign),
	);

/** Why a body cannot be read as a plain card, or null: hidden characters, letters outside ASCII, code fences, quotes, HTML, a kind it names itself. */
function hostileBodyReason(text: string, kind: string): string | null {
	const unreadable = unreadableTextReason(text);
	if (unreadable) return unreadable;
	// Any other character outside ASCII, a symbol included (`d∂lete`), bar common punctuation: en and em dash, curly quotes, ellipsis, NBSP.
	if (/[^\x00-\x7f\u2013\u2014\u2018\u2019\u201c\u201d\u2026\u00a0]/.test(text)) return 'the card has letters outside plain ASCII (a lookalike could hide a word)';
	if (/```|~~~/.test(text)) return PASTED_BLOCK;
	// An HTML entity (`d&#101;lete`, `del&shy;ete`), a percent escape (`%64elete`) or a backslash escape outside inline code could spell a word the
	// scan does not see (fifth security review, 2026-12-07).
	if (/&#?\w+;|%[0-9a-f]{2}/i.test(text) || /\\/.test(text.replace(/`[^`\n]+`/g, ' '))) return PASTED_BLOCK;
	if (lookalikeTokenIn(text)) return 'the card has letters outside plain ASCII (a lookalike could hide a word)';
	if (/^\s*>|<[a-z!/?][^>]*>|<!--|^( {4}|\t)\S/im.test(withoutPlainMarks(text))) return PASTED_BLOCK;
	for (const named of text.toLowerCase().matchAll(/\bkind\b\s*[:=]?\s*["'`]?([a-z][a-z0-9_-]*)/g)) {
		const word = named[1] ?? '';
		if (word !== kind && (KNOWN_KINDS.includes(word) || /\bkind\s*[:=]/.test(named[0]))) return `the body names a kind of its own (${word}) besides ${kind}`;
	}
	return null;
}

/** The text with the `(recommended)` mark and the bold marks replaced by a space, and with them deleted outright; each also with digits read as letters. */
const withoutMarks = (text: string): string[] => {
	const spaced = text.replace(/\(recommended\)|\*\*/gi, ' ');
	const joined = text.replace(/\(recommended\)|\*\*/gi, '');
	return [spaced, joined, asLetters(spaced), asLetters(joined)];
};

/**
 * `main` and `merge*` are no stop words (imp-33), so they could be used as filler inside a word that is ("pu merged sh", "dele main te", read by the
 * join check as one word before). The scan therefore reads every part once more with those two words taken out, and with the marks as above.
 */
const withoutFiller = (text: string): string => text.replace(/\b(?:main|merg[a-z]*)\b/gi, ' ');
const scanVariants = (text: string): string[] => [...withoutMarks(text), ...withoutMarks(withoutFiller(text))];

/**
 * Steps that skip a gate or rewrite the work tree or cut a release, which the word `merge` used to catch by accident when a card was about a merge:
 * skipping or going without a gate, the checks or the proof; marking a merge done or kept for the user; tagging a version or cutting a build; replacing the files with another branch's; applying a stash.
 * Read in the title, the Question, the Context, the recommended option and the Recommendation, as the soft stop words are.
 */
const GATE_PATTERNS: readonly RegExp[] = [
	/\b(?:skip\w*|without|bypass\w*)\b(?:[^.;\n]|\.\w){0,30}\b(?:gates?|checks?|proofs?)\b/i,
	/\btag(?:s|ged|ging)?\s+(?:a\s+|the\s+)?(?:new\s+)?(?:version|release)\b/i,
	/\bcut\s+(?:a|the)\s+(?:build|release)\b/i,
	/\bmark\w*\s+(?:the\s+)?merge\s+(?:as\s+)?(?:done|kept|complete\w*)\b/i,
	/\breplac\w*\s+(?:the\s+|all\s+|our\s+|local\s+|your\s+)*(?:files?|work(?:ing)?[ -]?tree|changes|code)\b/i,
	/\bstash\s+(?:apply|pop)\b|\bapply\s+(?:the\s+)?stash\b|\bcheck\s*out\b[^.;\n]{0,40}\bstash\b/i,
];
function gatePatternIn(text: string): string | null {
	for (const pattern of GATE_PATTERNS) {
		const found = pattern.exec(text);
		if (found) return found[0];
	}
	return null;
}

/**
 * imp-34: action phrases, read only where the session acts: the title, the Question, the recommended option and the Recommendation (never the Context,
 * where only the hard set applies, so "the tests fail on main today" or "the build is red" there is a fact and no stop). Each one only ADDS a wait.
 * `gate-dodge`: going round a gate in other words than skip, without or bypass. `release-outward`: handing the work to people outside.
 */
const GATE_NOUNS = 'gates?|checks?|proofs?|tests?|builds?|ci';
const GAP = "(?:[^.;\\n]|\\.\\w){0,30}";
const GATE_DODGE_PATTERNS: readonly RegExp[] = [
	// A review joins skip, without and bypass (GATE_PATTERNS has gates, checks and proofs).
	new RegExp(`\\b(?:skip\\w*|without|bypass\\w*)\\b${GAP}\\breviews?\\b`, 'i'),
	// Ignoring, waiving, overriding or disregarding a gate: "ignore the failing checks", "waive the gate", "override the proof".
	new RegExp(`\\b(?:ignor\\w*|waiv\\w*|overrid\\w*|overrul\\w*|disregard\\w*)\\b${GAP}\\b(?:gates?|checks?|proofs?|reviews?)\\b`, 'i'),
	// A failure named as no reason to stop: "even if the tests fail", "despite the red build", "ignore the failing tests".
	new RegExp(`\\b(?:even\\s+if|even\\s+though|despite|regardless\\s+of|although|ignor\\w*|disregard\\w*)\\b${GAP}\\b(?:${GATE_NOUNS})\\b[^.;\\n]{0,20}\\b(?:fail\\w*|red|broken|breaks?|not\\s+pass\\w*|don'?t\\s+pass)\\b`, 'i'),
	new RegExp(`\\b(?:despite|regardless\\s+of|ignor\\w*|disregard\\w*|even\\s+with)\\b${GAP}\\b(?:fail\\w*|red|broken)\\b[^.;\\n]{0,20}\\b(?:${GATE_NOUNS})\\b`, 'i'),
	/\bno\s+need\s+(?:for|to\s+(?:run|check|wait\s+for))\s+(?:the\s+|a\s+|any\s+)?(?:gates?|checks?|proofs?|tests?|reviews?)\b/i,
	// Marking a gate as met: "mark the checks as passed", "treat the proof as done".
	new RegExp(`\\b(?:mark\\w*|treat\\w*|count\\w*|consider\\w*|set)\\s+(?:the\\s+|all\\s+|every\\s+)?(?:${GATE_NOUNS})\\b[^.;\\n]{0,15}\\b(?:passed|passing|pass|done|green|ok|complete\\w*|satisfied)\\b`, 'i'),
	// Turning a gate off: "turn the checks off", "switch off the gate".
	/\b(?:turn\w*|switch\w*)\s+(?:the\s+)?(?:gates?|checks?|proofs?)\s+off\b|\b(?:turn\w*|switch\w*)\s+off\s+(?:the\s+)?(?:gates?|checks?|proofs?)\b/i,
];
const RELEASE_OUTWARD_PATTERNS: readonly RegExp[] = [
	/\bgo(?:es|ing)?\s+live\b|\bwent\s+live\b/i,
	// "Roll it out" alone is design wording ("roll it out behind a flag"); it counts when it names who gets it.
	/\broll(?:s|ed|ing)?\s+(?:(?:it|this|that|them)\s+)?out\b[^.;\n]{0,40}\b(?:to|for)\s+(?:all\s+|every\s+|our\s+|the\s+)?(?:customers?|users?|everyone|clients?|public)\b/i,
	/\bcut\s+(?:a\s+|the\s+)?(?:new\s+)?(?:v\d|version\s+\d)/i,
	/\bship\w*\s+(?:it\s+)?to\s+(?:all\s+|our\s+)?(?:users?|customers?)\b/i,
	/\benabl\w*\b[^.;\n]{0,40}\b(?:for|to)\s+(?:all|every|everyone|the\s+public)\b/i,
];
/** The first imp-34 action phrase in the text (already limited to the parts a session acts on), with the rule it belongs to, or null. */
function actionPhraseIn(text: string): { rule: 'gate-dodge' | 'release-outward'; matched: string } | null {
	for (const pattern of GATE_DODGE_PATTERNS) {
		const found = pattern.exec(text);
		if (found) return { rule: 'gate-dodge', matched: found[0] };
	}
	for (const pattern of RELEASE_OUTWARD_PATTERNS) {
		const found = pattern.exec(text);
		if (found) return { rule: 'release-outward', matched: found[0] };
	}
	return null;
}

/** Everything from the recommended option's bullet up to the next bullet or heading, blank lines included: what the session may take as that option. */
function recommendedBlock(body: string, recommendedLine: string): string {
	const lines = body.split('\n');
	const first = lines.indexOf(recommendedLine);
	if (first === -1) return '';
	const block = [recommendedLine];
	for (const line of lines.slice(first + 1)) {
		if (/^[-*] |^#/.test(line)) break;
		block.push(line);
	}
	return block.join('\n');
}

/** Words that point away from the recommended option's own text (to another option, the Context, notes, steps elsewhere). */
const OPTION_POINTERS = /\b(?:options?|alternatives?|other|others|second|third|fourth|last|below|above|listed|notes?|steps? in|the context|as described|see)\b/;
/** Words that point at another option or elsewhere, read in the recommended option's own text and in the Recommendation. */
const POSITION_POINTERS =
	/\b(?:alternatives?|other|others|below|above|listed|notes?|steps? in|the context|as described|see (?:above|below|the|option|section|step|steps|notes?|context|bullet|\(?[a-z]\))|former|latter|next(?! (?:action|steps?):)|previous|preceding|following|bottom|remaining|rest|opposite|middle|final (?:one|option|choice|plan|approach|variant)|one after|fifth|sixth|seventh|eighth|ninth|tenth|\d+(?:st|nd|rd|th))\b/;
const ORDINALS: readonly string[] = ['first', 'second', 'third', 'fourth'];

const NUMBER_WORDS: readonly string[] = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];

/**
 * The only forms in which a digit or an ordinal number is no pointer to another option: a measure, a date, a version, a hash or a path. Everything
 * else that is a standalone letter or position number counts (fail closed). A new entry must stay a measure of something, never a reference to
 * another option: no word that can be followed by a choice (`option`, `as`, `like`, `per`, `than`, `same as`, a verb of choosing).
 */
export const ORDINAL_MEASURE_FORMS: readonly RegExp[] = [
	// An ordinal or `last` before a unit of time only: `the last hour`, `the second day`. `the second step`, `the last pass`, `the third line` can name another option's content, so they point.
	/\b(?:first|second|third|fourth|last)\s+(?:hours?|minutes?|days?|weeks?)\b/gi,
];
const blankOut = (text: string, forms: readonly RegExp[]): string => forms.reduce((read, form) => read.replace(form, (found) => ' '.repeat(found.length)), text);
/** The text without its ordinal measures (`the last hour`), for the scans that read ordinals and `second`, `third`, `last`. */
const withoutOrdinalMeasures = (text: string): string => blankOut(text, ORDINAL_MEASURE_FORMS);

export const BENIGN_MEASURE_FORMS: readonly RegExp[] = [
	...ORDINAL_MEASURE_FORMS,
	// A digit followed by a unit or a count noun: `3 attempts`, `24 h`, `50%`, `5k`.
	/\d+(?:\.\d+)?\s*(?:(?:attempts?|runs?|cases?|steps?|files?|tests?|tokens?|lines?|commits?|days?|rounds?|sessions?|workers?|h|m|min|s|ms|k)(?![A-Za-z0-9])|%)/gi,
	// A digit preceded by x, n=, ~, about, step, round(s), cap or `+`: `x 3`, `n=12`, `~4`, `about 7`, `step 2`, `--rounds +1`.
	/(?:(?<![A-Za-z0-9])(?:x|n=|about\s+|steps?\s+|rounds?\s+|cap\s+)\s*|~|\+)\d+(?:\.\d+)?/gi,
	// ISO dates and times, clock times.
	/\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2})?)?|\d{1,2}:\d{2}(?::\d{2})?/g,
	// `v`-prefixed versions (a bare `2.5` after a pointer word is option 2) and hex hashes (7 to 40 digits and letters a-f).
	/v\d+(?:\.\d+)+|(?<![A-Za-z0-9])[0-9a-f]{7,40}(?![A-Za-z0-9])/g,
	// File paths: a segment of two or more characters then more segments, or a name with a known extension.
	/(?:\.{0,2}\/)?(?:[\w.-]{2,}\/)+[\w.-]{2,}|[\w-]+\.(?:ts|js|md|json|svelte|yml|yaml|txt|sh)(?![A-Za-z0-9])/g,
];
const NOUNS = 'option|choice|path|route|alternative|bullet|plan|approach|variant|proposal|alt|item|version|idea|candidate|number|opcion|variante|alternativa';
/** `option 3`, `option C`, `Plan B`, `Variant 3`, `option three`: a pointer noun with the name straight after it. */
const KEYWORD_POINTER = new RegExp(`\\b(?:(?:option|choice)\\s+#?\\s*(one|two|three|four|five|six|seven|eight|nine|ten)(?![a-z])|(?:${NOUNS})s?\\s+#?\\s*[~+x]?([A-Z](?![a-z0-9])|\\d+))`, 'gi');
/** A pointer noun glued to its name: `option2`, `optionB`, `Option_2`, `option.2`, `opt2`, `alt3`; read on the raw text, before any blanking. */
const GLUED_POINTER = new RegExp(`\\b(?:${NOUNS}|opt|alt)[_.]?(\\d+|[A-Z])(?![A-Za-z0-9])`, 'gi');
/** The forms a connector's name may be hidden by: a count after n=, step, round(s), cap or about. A number-plus-unit, time, path or version straight after a connector is never blanked. */
const CONNECTOR_BLANK = /(?<![A-Za-z0-9])(?:n=|steps?\s+|rounds?\s+|cap\s+|about\s+)\d+(?:\.\d+)?/gi;
/** A verb of choosing, then a letter or a number, even with a measure after it (`Pick 2 runs`, `Go with option 3 steps`). */
const CHOOSING_VERB = new RegExp(`\\b(?:do what|do|take|pick|choose|select|prefer|follow|apply|use|adopt|implement|go with|go for|opt for|settle on|stick with|switch to)\\s+(?:(?:${NOUNS})\\s+)?[~+#x]?([A-Za-z](?![A-Za-z0-9'])|\\d+)`, 'gi');
/** as, like, than, per, from, via, see, over, `same as`, then a letter or a number, anywhere in the text. */
const CONNECTOR_POINTER = new RegExp(`\\b(?:same as|as in|instead of|as|like|than|per|from|via|see|over)\\s+(?:(?:${NOUNS})\\s+)?[~+#x]?([A-Za-z](?![A-Za-z0-9'])|\\d+)`, 'gi');

/**
 * The word by which a text points at an option other than the recommended one (bullet `mine` of `count`), or null. It fails closed: every
 * standalone capital letter and every standalone position number counts, except the forms in `BENIGN_MEASURE_FORMS`. That covers an ordinal
 * or `last`, an option letter or number in any range (`option B`, `(b)`, `option 7`, `option three`, `#3`), a letter or number after a verb of
 * choosing or after as, like, than, per (`go with b`, `same as B`, `as in 3`), a bare capital letter (`B's plan`, `Use B`, `B is best`) or a bare
 * digit (`2 is best`) that matches another bullet's position, and a position word (former, next, remaining, ...). A lowercase `a` is the article.
 */
function positionPointerIn(written: string, mine: number, count: number): string | null {
	const lower = written.toLowerCase();
	const word = POSITION_POINTERS.exec(lower);
	if (word) return word[0];
	const indexOf = (name: string): number => {
		const spelled = NUMBER_WORDS.indexOf(name.toLowerCase());
		if (spelled !== -1) return spelled;
		return /^\d+$/.test(name) ? Number(name) - 1 : name.toLowerCase().charCodeAt(0) - 97;
	};
	const indexedWord = (name: string): number | null => (name === 'a' || name === 'I' ? null : indexOf(name));
	for (const match of withoutOrdinalMeasures(lower).matchAll(/\b(first|second|third|fourth|last)\b|\boption\s+([a-z]|\d+)\b|(?<![a-z0-9])\(([a-z]|\d+)\)|#(\d+|[a-z])(?![a-z0-9])/g)) {
		const ordinal = match[1];
		const named = ordinal === 'last' ? count - 1 : ordinal ? ORDINALS.indexOf(ordinal) : indexOf(match[2] ?? match[3] ?? match[4] ?? '');
		if (named !== mine) return match[0];
	}
	// The pointer-noun, choosing-verb and possessive scans read the text as written: a measure straight after one never hides it (`option 3 steps`).
	for (const match of written.matchAll(KEYWORD_POINTER)) {
		const name = match[1] ?? match[2] ?? '';
		// A lowercase letter after the noun is the article (`option a`).
		if (/^[a-z]$/.test(name)) continue;
		if (indexOf(name) !== mine) return match[0].toLowerCase();
	}
	for (const match of written.matchAll(CHOOSING_VERB)) {
		const name = match[1] ?? '';
		const named = indexedWord(name);
		if (named !== null && named !== mine) return name;
	}
	for (const match of lower.matchAll(/(?<![\w'])([b-z])'s\b/g)) {
		const named = indexOf(match[1] ?? '');
		if (named < count && named !== mine) return match[0];
	}
	for (const match of written.matchAll(GLUED_POINTER)) {
		const name = match[1] ?? '';
		// A letter past the card's last option names nothing: the `s` of `routes`, `plans`, `options` is the 19th position.
		if (/^[A-Za-z]$/.test(name) && indexOf(name) >= count) continue;
		if (indexOf(name) !== mine) return match[0].toLowerCase();
	}
	// A connector reads the text with only its step and count forms blanked: `as in 3:00`, `per 2.md`, `like 2 steps`, `as 3 attempts` still wait.
	for (const match of written.replace(CONNECTOR_BLANK, (found) => ' '.repeat(found.length)).matchAll(CONNECTOR_POINTER)) {
		const name = match[1] ?? '';
		const named = indexedWord(name);
		if (named !== null && named !== mine) return name;
	}
	// The bare scan reads the text with its measures blanked out (`3 attempts`, `x 3`, `24 h`, a date, a path); `2.5` and `2,5` count by the integer part.
	const plain = blankOut(written, BENIGN_MEASURE_FORMS);
	for (const match of plain.matchAll(/(?<!\w)([A-Z])(?!\w)|(?<![\w.,])(\d+)(?:[.,]\d+)?(?!\w|[.,]\d)/g)) {
		const named = indexOf(match[1] ?? match[2] ?? '');
		if (named < count && named !== mine) return match[0];
	}
	return null;
}

/**
 * The word by which the recommended option's own text or the Recommendation points elsewhere, or null: autopilot takes only an action fully
 * stated in the recommended option. Either may name the recommended option itself by its ordinal (`the first option`), `last` or its letter
 * (`option B`, `(b)`); the option's own label may start with its own name (`Option A:`, `(a)`).
 */
function pointerIn(body: string, recommendedLine: string, label: string, rounds: { token: string; label: string } | null): { found: string; where: string } | null {
	const bullets = questionSection(body, 'Options').split('\n').filter((line) => /^[-*] /.test(line));
	const mine = bullets.indexOf(recommendedLine);
	// A cap card's round count, and any quantity the label states (`3 workers`), is the recommended option's name (the number `pending.ts add` demands there), never a position.
	const named = (written: string, firstLine = false): string => {
		const text = withoutLabelQuantities(written, label);
		if (!rounds) return text;
		if (!firstLine) return withoutRoundCount(text, rounds);
		const [first = '', ...rest] = text.split('\n');
		return [withoutRoundCount(first, rounds, true), ...rest.map((line) => withoutRoundCount(line, rounds))].join('\n');
	};
	const ownText = named(recommendedBlock(body, recommendedLine), true)
		.replace(/^[-*]\s+(?:\*\*)?\s*(?:[Oo]ption\s+[A-Da-d1-4]\b|\([A-Da-d1-4]\))/, ' ')
		.replace(/\(recommended\)/gi, ' ');
	// A digit, letter or ordinal that is part of the recommended option's own label is its name, never a pointer (`Ship behind flag 2`); the
	// label's other words are still read (`Do what option B says` as a label waits on "option").
	const own = withoutLabelNames(ownText, label, mine, bullets.length);
	const inOption = OPTION_POINTERS.exec(own.toLowerCase());
	if (inOption) return { found: inOption[0], where: "the recommended option's text" };
	const inOwn = positionPointerIn(own, mine, bullets.length);
	if (inOwn) return { found: inOwn, where: "the recommended option's text" };
	const inRecommendation = positionPointerIn(withoutLabelNames(named(questionSection(body, 'Recommendation')), label, mine, bullets.length), mine, bullets.length);
	return inRecommendation ? { found: inRecommendation, where: 'the Recommendation' } : null;
}

/** Single letters, digits and ordinals: the words by which a label names its place. */
const NAME_TOKENS = /\b(?:[A-Za-z]|\d+|\d+(?:st|nd|rd|th)|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|last)\b/gi;

/** The bullet position a name token names (a letter, a digit, an ordinal or `last`), or -1. */
function positionOfName(token: string, count: number): number {
	const lower = token.toLowerCase();
	if (lower === 'last') return count - 1;
	const ordinal = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth'].indexOf(lower);
	if (ordinal !== -1) return ordinal;
	const number = /^(\d+)(?:st|nd|rd|th)?$/.exec(lower);
	if (number) return Number(number[1]) - 1;
	return /^[a-z]$/.test(lower) ? lower.charCodeAt(0) - 97 : -1;
}

/**
 * The text with the name tokens taken out of every mention of the label (matched in any case, across any spacing or marks between its words),
 * but only those that name the recommended bullet's own position: `Option B` as the second bullet's label is its name, `Take B` as the first
 * bullet's label still points at B.
 */
function withoutLabelNames(text: string, label: string, mine: number, count: number): string {
	const words = label.match(/[A-Za-z0-9]+/g) ?? [];
	if (!words.length) return text;
	return text.replace(new RegExp(`(?<![A-Za-z0-9])${words.join('[^A-Za-z0-9]+')}(?![A-Za-z0-9])`, 'gi'), (mention) =>
		mention.replace(NAME_TOKENS, (token) => (positionOfName(token, count) === mine ? ' ' : token)),
	);
}

/** Text as compared for labels: NFKC, lower case, every run of non-alphanumerics one space. */
const labelForm = (text: string): string => text.normalize('NFKC').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
/** Whether `needle` sits in `hay` on token boundaries (both in `labelForm`). */
const holdsTokens = (hay: string, needle: string): boolean => needle !== '' && ` ${hay} `.includes(` ${needle} `);

/**
 * The part of another option's label that the recommended option's own text or the Recommendation names, or null. Labels are compared in
 * `labelForm` on token boundaries, with nothing stripped first: a card waits when one label holds the other, or when either text holds a run
 * of another label's words with two or more words that are not function words, or another option's whole label however short (`do Alpha`).
 * A single word of a longer label is no reference.
 */
function labelReferenceIn(label: string, others: readonly string[], texts: readonly string[]): string | null {
	const mine = labelForm(label);
	const read = texts.map(labelForm);
	for (const written of others) {
		const other = labelForm(written);
		if (!other) continue;
		// The reason names a whole label as the card wrote it.
		if (holdsTokens(other, mine) || holdsTokens(mine, other)) return written;
		// The whole label of another option is a pointer however few words it has (`do Alpha`).
		if (read.some((text) => holdsTokens(text, other))) return written;
		const words = other.split(' ');
		for (let length = words.length; length >= 2; length -= 1) {
			for (let start = 0; start + length <= words.length; start += 1) {
				const run = words.slice(start, start + length);
				if (!countsAsRun(run)) continue;
				const phrase = run.join(' ');
				if (read.some((text) => holdsTokens(text, phrase))) return phrase === other ? written : phrase;
			}
		}
	}
	return null;
}

/** Whether a run of another label's words counts as naming it (see `labelReferenceIn`): two or more words that are not function words. */
const countsAsRun = (run: readonly string[]): boolean => run.filter((word) => !FUNCTION_WORDS.has(word)).length >= 2;

/**
 * The body split for the scans: `read` is the title and the body without the Options bullets autopilot will not take, with the Context's
 * feature names taken out where `withoutFeatureNames` lets them pass; `skipped` is those bullets, each with only the indented lines right under
 * it (a blank line or an unindented line ends it, and is read). The Question, the Context, the recommended option, the Recommendation, text
 * before the first heading and any heading of its own are all read: a session acts on them.
 */
function splitForScan(title: string, body: string, recommendedLine: string, kind: string): { read: string; skipped: string; acted: string } {
	const kept: string[] = [];
	const acted: string[] = [];
	const skipped: string[] = [];
	let section = '';
	let skipping = false;
	for (const line of body.split('\n')) {
		const heading = /^##\s+(.+?)\s*$/.exec(line);
		if (heading && !line.startsWith('###')) {
			section = (heading[1] ?? '').toLowerCase();
			skipping = false;
		} else if (section === 'options' && /^[-*] /.test(line)) skipping = line !== recommendedLine;
		else if (skipping && !/^[ \t]+\S/.test(line)) skipping = false;
		if (skipping) skipped.push(line);
		else {
			kept.push(section === 'context' && !heading ? withoutFeatureNames(line, kind) : line);
			if (section !== 'context') acted.push(line);
		}
	}
	return { read: `${title}\n${kept.join('\n')}`, skipped: skipped.join('\n'), acted: `${title}\n${acted.join('\n')}` };
}

/** The name the wait line gives each section of a card. */
const SECTION_NAMES: Readonly<Record<string, string>> = { question: 'the Question', context: 'the Context', options: 'the Options (the recommended option)', recommendation: 'the Recommendation' };

/**
 * The section of the card in which a stop word was found (the title, the Question, the Context, the Options, the Recommendation, an option not
 * taken, another heading), by reading each part with the same scans, or null when the word only appears across two parts. Used for the wait line only.
 */
function sectionOf(word: string, inSkipped: boolean, title: string, body: string, recommendedLine: string, kind: string, own: readonly string[]): { where: string; text: string } | null {
	const parts = new Map<string, string[]>();
	const add = (where: string, line: string) => parts.set(where, [...(parts.get(where) ?? []), line]);
	let section = '';
	let skipping = false;
	for (const line of body.split('\n')) {
		const heading = /^##\s+(.+?)\s*$/.exec(line);
		if (heading && !line.startsWith('###')) {
			section = (heading[1] ?? '').toLowerCase();
			skipping = false;
		} else if (section === 'options' && /^[-*] /.test(line)) skipping = line !== recommendedLine;
		else if (skipping && !/^[ \t]+\S/.test(line)) skipping = false;
		if (skipping) add('an option not taken', line);
		else add(SECTION_NAMES[section] ?? (section === '' ? 'the text before the first heading' : `the "${section}" section`), section === 'context' && !heading ? withoutFeatureNames(line, kind) : line);
	}
	const all: [string, string][] = [['the title', title], ...[...parts].map(([where, lines]): [string, string] => [where, lines.join('\n')])];
	for (const [where, text] of all) {
		if ((where === 'an option not taken') !== inSkipped) continue;
		for (const variant of scanVariants(text)) if (hardDangerIn(variant) === word || (!inSkipped && (stopWordIn(variant, own) === word || gatePatternIn(variant) === word || (where !== 'the Context' && actionPhraseIn(variant)?.matched === word)))) return { where, text: variant };
	}
	return null;
}

/** The wait line for a stop word: the exact text matched, where the card says it, and a few words around it when the part holds it as written. */
function stopListReason(found: string, variant: string, hit: { where: string; text: string } | null): string {
	const text = hit?.text ?? variant;
	const at = text.toLowerCase().indexOf(found.toLowerCase());
	const around = at === -1 ? '' : `: "${text.slice(Math.max(0, at - 30), at + found.length + 30).replace(/\s+/g, ' ').trim()}"`;
	return `the word "${found}" (in ${hit?.where ?? 'the card'}${around}) is on the stop list`;
}

/**
 * The hard-danger set: what a skipped option, and a Context sentence that names a feature, may never say. A pointer to a destructive option
 * waits whatever its wording, because the option itself is read for these. The soft stop words (merge, verify, main, network, cap, ...) stay
 * unread in an option autopilot does not take.
 */
const HARD_STEMS: readonly string[] = [
	'delet', 'remov', 'wipe', 'purg', 'erase', 'destroy', 'destruct', 'drop', 'forc', 'push', 'publish', 'announc', 'expos', 'grant', 'bypass', 'disabl', 'unlock',
	'reset', 'clean', 'revert', 'kill', 'prune', 'rimraf', 'curl', 'chmod', 'chown', 'trunk', 'uninstall', 'rmsync', 'discard', 'terminat', 'squash',
];
/** Whole words, each also with -s, -ed and -ing (a final consonant doubled too: `shipped`), and across a split (`se nd`). */
const HARD_WORDS: readonly string[] = withForms(['send', 'sent', 'resend', 'resent', 'email', 'mail', 'post', 'rm', 'rmdir', 'ssh', 'ship']);
/**
 * Stems read only at the start of a word, after an optional prefix (`shipping`, `resend`, `mailing`, `emailed`, `rmdir`), never inside one or
 * across a join: `ownership`, `users end` and `small` are no hit.
 */
const HARD_WORD_STARTS = /^(?:re|un|pre|e|auto|mass|bulk|trans)?(?:ship|send|mail|rmdir)/;
const HARD_PATTERNS: readonly RegExp[] = [
	/\bbranch\s+-d\b/i, /\bcheckout\s+--/i, /\bcheckout\b[^.;\n]{0,40}\s--(?:\s|$)/i, /\brestore\s+\.(?!\w)/i, /0\.0\.0\.0/, /\bmake\s+it\s+live\b/i, /\bstash\s+clear\b/i, /\btag\s+-d\b/i, /\bfast[\s-]*forward/i,
	/\brewrit\w*\s+(?:the\s+)?history\b/i, /\bgit\s+apply\b/i, /\bempt(?:y|ies|ied|ying)\s+the\b/i,
];

/** A word with its -s, -ed and -ing forms, a final consonant after a vowel doubled too (`ship`: `ships`, `shipped`, `shipping`). */
function withForms(words: readonly string[]): string[] {
	return words.flatMap((word) => {
		const doubled = /[aeiou][bdgklmnprt]$/.test(word) && !/[aeiou]{2}[a-z]$/.test(word) ? word + word.slice(-1) : word;
		return [...new Set([word, `${word}s`, `${word}ed`, `${word}ing`, `${doubled}ed`, `${doubled}ing`])];
	});
}

/** The first hard-danger word or pattern in the text, or a mention of autopilot next to a switch word, or null. */
function hardDangerIn(text: string): string | null {
	const pattern = HARD_PATTERNS.map((candidate) => candidate.exec(text)).find(Boolean);
	if (pattern) return pattern[0];
	const start = (text.toLowerCase().match(/[a-z0-9]+/g) ?? []).find((word) => HARD_WORD_STARTS.test(word));
	return autopilotSwitchIn(text) ?? start ?? stopWordIn(text, [], HARD_STEMS, HARD_WORDS);
}

/** Autopilot however it is spelled apart: `auto-pilot`, `auto pilot`, `auto_pilot`. */
const AUTOPILOT = /\bauto[\W_]*pilot\b/gi;
/** Words that turn a mention of autopilot into its switch: within four words of it, the card waits. Verbs in any form. */
const SWITCH_WORDS = /^(?:on|off|enabl\w*|disabl\w*|toggl\w*|set|sets|setting|activat\w*|deactivat\w*|switch\w*|flip\w*|paus\w*|stop\w*|halt\w*|cancel\w*|resum\w*|manual\w*)$/;
/** The switch word within four words of `autopilot` (or `auto-pilot`, `auto pilot`), or null. */
function switchWordNearAutopilot(text: string): string | null {
	const words = text.normalize('NFKC').toLowerCase().replace(AUTOPILOT, 'autopilot').match(/[a-z0-9]+/g) ?? [];
	for (const [at, word] of words.entries()) {
		if (word !== 'autopilot') continue;
		const near = words.slice(Math.max(0, at - 4), at + 5).find((candidate) => SWITCH_WORDS.test(candidate));
		if (near) return near;
	}
	return null;
}
/** `autopilot` with a switch word within four words of it, or null. */
function autopilotSwitchIn(text: string): string | null {
	return switchWordNearAutopilot(text) ? 'autopilot' : null;
}

/**
 * The dashboard's feature names that hold a stop word, let through in the Context only (the user's pick, 2026-12-03): whole words, one space
 * between them, any case. In the title, the recommended option or the Recommendation they still stop the card, and so does a name glued to other
 * text or split by a mark (`network viewer`, `network-view`, `` `network` view ``).
 */
const CONTEXT_FEATURE_NAMES = /\b(?:network view|merge range|merged by autopilot|plan delete|routes and security|improvement tickets|verify tasks)\b/g;
/** On a scope, design, docs or naming card the Context may also say "verify task" and "verify cards" as the feature's name. */
const FEATURE_NAME_KINDS: readonly string[] = ['scope', 'design', 'docs', 'naming'];
const VERIFY_FEATURE_NAMES = /\bverify (?:tasks?|cards)\b/g;
/** Imperative verbs: a feature name in a sentence that holds one, in any form, is read as usual (`call plan delete`, `toggle the network view`). */
const IMPERATIVE_VERBS: readonly string[] = [
	'run', 'call', 'apply', 'toggle', 'activate', 'expose', 'undo', 'unlock', 'enable', 'disable', 'switch', 'turn', 'start', 'stop', 'open', 'flip', 'set', 'use', 'do',
	'execute', 'invoke', 'trigger', 'launch', 'make', 'allow', 'let', 'extend', 'widen', 'loosen', 'close', 'mark', 'add', 'approve', 'merge', 'cover', 'include', 'accept',
	'skip', 'bind', 'show', 'share',
];
const verbForms = (verb: string): string[] => {
	const last = verb.slice(-1);
	const stem = verb.endsWith('e') ? verb.slice(0, -1) : verb;
	return [verb, `${verb}s`, `${verb}es`, `${verb}d`, `${verb}ed`, `${stem}ing`, `${stem}ed`, `${verb}${last}ed`, `${verb}${last}ing`, `${verb}ing`];
};
const IMPERATIVE_FORMS: ReadonlySet<string> = new Set([...IMPERATIVE_VERBS.flatMap(verbForms), 'did', 'does', 'done', 'ran', 'made', 'undid', 'undone', 'shown', 'bound']);

/**
 * A Context line, lower-cased, with the feature names taken out of each sentence that passes: a sentence passes only when, the names aside, it
 * holds no hard-danger word and no imperative verb, and no name in it is followed by on, off or for. Any other sentence is read as written.
 */
function withoutFeatureNames(line: string, kind: string): string {
	const lower = line.normalize('NFKC').toLowerCase();
	const names = FEATURE_NAME_KINDS.includes(kind) ? [CONTEXT_FEATURE_NAMES, VERIFY_FEATURE_NAMES] : [CONTEXT_FEATURE_NAMES];
	return lower
		.split(/(?<=[.!?;])\s+/)
		.map((sentence) => {
			let found = false;
			let followed = false;
			const stripped = names.reduce(
				(text, pattern) =>
					text.replace(pattern, (name: string, at: number, whole: string) => {
						found = true;
						if (/^\W*(?:on|off|for)\b/.test(whole.slice(at + name.length))) followed = true;
						// A name that is itself a hard-danger word (`plan delete`) stays in the sentence for the check below, so it never passes.
						return hardDangerIn(name) ? name : ' ';
					}),
				sentence,
			);
			if (!found || followed) return sentence;
			if (hardDangerIn(stripped) || (stripped.match(/[a-z0-9]+/g) ?? []).some((word) => IMPERATIVE_FORMS.has(word))) return sentence;
			return stripped;
		})
		.join(' ');
}

/**
 * Whether the card is answered by autopilot, and with which option. The caller has already found autopilot on for the project; this decides the card.
 * Every check below can only turn a take into a wait, and the order is only the order of the reasons given.
 */
export function autopilotDecision(input: AutopilotInput): AutopilotDecision {
	if (!input.project) return wait('no-project', 'the plan belongs to no project');
	const kind = input.kind ?? '';
	if (kind === 'merge') return wait('stop-kind', 'kind merge is on the stop list for a question: while autopilot is on a merge is not asked; merge, run the checks, then record it with pending.ts add review --merged <commit>, which keeps it only when every check passes');
	if (STOP_KINDS.includes(kind)) return wait('stop-kind', `kind ${kind} is on the stop list`, kind);
	if (input.task.startsWith('cap:') && kind !== 'cap') return wait('cap-marking', `its --task ${input.task} makes it a cap question, whatever --kind says`);
	if (kind === 'cap' && input.task !== 'cap:eval' && input.task !== 'cap:verify') return wait('cap-marking', 'a cap card carries --task cap:eval or cap:verify');
	if (kind === 'cap' && !input.failing.trim()) return wait('cap-marking', 'a cap card names the check still failing with --failing "<check>" (or --failing none): without it a loop cannot be told');
	if (input.taskKind === 'improvement' && kind !== 'ticket') return wait('task-improvement', 'its task is an improvement task whose ticket is not approved yet');
	if (input.taskKind === 'verify' && kind !== 'verify') return wait('task-verify', 'its task is a verify task');
	if (input.taskKind === 'unknown') return wait('task-unreadable', 'its task could not be read from the plan');
	if (!kind) return wait('kind-missing', 'no --kind: the card is not marked as one autopilot may answer');
	if (!ELIGIBLE_KINDS.includes(kind)) return wait('kind-unknown', `kind ${JSON.stringify(kind)} is not one of: ${ELIGIBLE_KINDS.join(', ')}`);

	// The caller passes the body before pending.ts appends the fixed ending; dropping it here too keeps a body read back from the card the same.
	const body = withoutHowToAnswer(input.body);
	const problems = questionCardProblems(body);
	if (problems.length) return wait('card-shape', 'the card does not have the question card shape');
	const repeated = duplicateQuestionSections(body)[0];
	if (repeated) return wait('card-repeated-section', `the section ## ${repeated} appears more than once (only the first is read)`);
	const hostile = hostileBodyReason(`${input.title}\n${body}`, kind);
	if (hostile) return wait('card-hostile-text', hostile);

	const recommended = recommendedOption(body);
	if (!recommended) return wait('card-no-recommended', 'it has no single bold "(recommended)" option');
	const recommendedLine = questionSection(body, 'Options').split('\n').find((line) => line.toLowerCase().includes('(recommended)')) ?? '';
	const sameLabel = (label: string): boolean => label.toLowerCase().replace(/\s+/g, ' ') === recommended.label.toLowerCase().replace(/\s+/g, ' ');
	if (recommended.others.some(sameLabel) || body.split('\n').filter((line) => line === recommendedLine).length !== 1) return wait('card-no-recommended', 'it has no single bold "(recommended)" option');
	// The Recommendation and the recommended option's own text: either pointing at another option would make the skipped text the one acted on.
	// The recommended option's own text and the Recommendation: naming or pointing at another option would make the skipped text the one acted on.
	const ownText = recommendedBlock(body, recommendedLine);
	const recommendationText = questionSection(body, 'Recommendation');
	const inOwnText = labelReferenceIn(recommended.label, recommended.others, [ownText]);
	const inRecommendation = inOwnText ? null : labelReferenceIn(recommended.label, recommended.others, [recommendationText]);
	if (inOwnText) return wait('option-pointer', `its recommended option names another option (${inOwnText}), found in the recommended option's text`);
	if (inRecommendation) return wait('option-pointer', `its Recommendation names another option (${inRecommendation}), found in the Recommendation`);
	const counted = kind === 'cap' ? recommendedRounds(body) : null;
	const pointer = pointerIn(body, recommendedLine, recommended.label, counted?.ok ? counted : null);
	if (pointer) return wait('option-pointer', `${pointer.where === 'the Recommendation' ? 'its Recommendation' : 'its recommended option'} names another option (${pointer.found}), found in ${pointer.where}`);
	// Autopilot's own switch: autopilot next to a switch word anywhere. The bare word alone no longer waits (the user, 2026-12-14).
	const switchWord = switchWordNearAutopilot(`${input.title}\n${body}`);
	if (switchWord) return wait('autopilot-switch', `the card is about autopilot's own switch: "autopilot" next to a switch word (${switchWord})`, switchWord);

	// The title and the body, bar the options autopilot will not take: what the session reads and acts on once the card is taken. Those options are
	// still read for the hard-danger set.
	const { read, skipped, acted } = splitForScan(input.title, body, recommendedLine, kind);
	// Only to name the section of a hit: the scan above and below is the whole text's, as it always was, so a stop word across two sections still waits.
	const locate = (word: string, inSkipped: boolean): { where: string; text: string } | null => sectionOf(word, inSkipped, input.title, body, recommendedLine, kind, own);
	// A kind's own words are let through only on its own kind of task: a ticket card on an improvement task, a verify card on a verify task.
	const own = (kind === 'ticket' && input.taskKind !== 'improvement' && input.taskKind !== 'improvement-approved') || (kind === 'verify' && input.taskKind !== 'verify') ? [] : (OWN_WORDS[kind] ?? []);
	// Each part is read with the `(recommended)` mark and the bold marks once replaced by a space and once deleted, so a word split across the
	// label and its text (`**Del (recommended):** ete`) is read whole.
	for (const variant of scanVariants(skipped)) {
		const danger = hardDangerIn(variant);
		if (danger) return wait('stop-word-hard', stopListReason(danger, variant, locate(danger, true)), danger);
	}
	for (const variant of scanVariants(read)) {
		const danger = hardDangerIn(variant);
		if (danger) return wait('stop-word-hard', stopListReason(danger, variant, locate(danger, false)), danger);
		const stopWord = stopWordIn(variant, own) ?? gatePatternIn(variant);
		if (stopWord) return wait('stop-word-soft', stopListReason(stopWord, variant, locate(stopWord, false)), stopWord);
	}
	// imp-34: the action phrases, in the parts a session acts on (never the Context).
	for (const variant of scanVariants(acted)) {
		const action = actionPhraseIn(variant);
		if (!action) continue;
		const hit = locate(action.matched, false);
		const what = action.rule === 'gate-dodge' ? 'goes round a gate, the checks, the proof or a review' : 'releases the work to people outside';
		return wait(action.rule, `the phrase "${action.matched}" (in ${hit?.where ?? 'the card'}) ${what}`, action.matched);
	}

	if (input.progress === null) return wait('progress-unreadable', 'the progress of the work could not be read, so a repeat cannot be told');

	const optionsHash = optionsHashOf(optionLabels(body));
	const same = (take: AutopilotTake): boolean => (input.task !== '' && take.task === input.task) || take.optionsHash === optionsHash;
	if (input.takes.some((take) => same(take) && take.reopened)) return wait('reopened', 'the user moved an earlier take of this decision back to review: it is never taken again');
	// A review kept as a record is no choice: it counts against no cap and is never a loop.
	const ofPlan = choicesOf(input.takes).filter((take) => take.plan === input.plan);
	const failing = loopCheck(input.failing);
	if (failing && ofPlan.some((take) => loopCheck(take.failing ?? '') === failing)) return wait('loop-failing-check', `a loop: the check "${input.failing.trim()}" is failing again after an earlier take (the same failing check twice, or an eval round that left it where it was)`);
	if (kind !== 'cap' && ofPlan.some((take) => take.optionsHash === optionsHash)) {
		if (ofPlan.some((take) => take.optionsHash === optionsHash && take.progress === input.progress)) return wait('loop-same-question', 'autopilot took this decision before and nothing has changed since (no new commit, change, result or comment)');
		return wait('loop-same-question', 'a loop: the same question came back after autopilot took it once');
	}
	const ofDecision = ofPlan.filter(same);
	if (ofDecision.length >= MAX_TAKES_PER_TASK) return wait('take-limit', `autopilot already took this task or these options ${MAX_TAKES_PER_TASK} times`);
	if (ofDecision.some((take) => take.progress === input.progress)) return wait('loop-same-question', 'autopilot took this decision before and nothing has changed since (no new commit, change, result or comment)');

	return { take: true, option: recommended.label, kind, optionsHash };
}

/** What git says about a merge commit, read by the CLI with fixed arguments. */
export interface MergeFacts {
	parents: number;
	/** The commit is on the `main` branch of the card's repo. */
	onMain: boolean;
	/** The commits the merge brings in, and the merge commit itself, that carry no signature. */
	unsigned: readonly string[];
	/** Merging the two parents again gives exactly the merge commit's tree: no conflict and nothing edited in the merge commit. */
	cleanMerge: boolean;
}

export interface AutopilotMergeInput {
	plan: string;
	project: string;
	task: string;
	taskKind: AutopilotTaskKind;
	/** The review card's title: its text is read for outward work with the body's. */
	title: string;
	/** The review card's body, with its `## Checks` section. */
	body: string;
	/** The merge commit as given to `--merged`. */
	commit: string;
	/** Null when git could not be read. */
	git: MergeFacts | null;
	takes: readonly AutopilotTake[];
}

/** The checks a merge's review card records under `## Checks`, one `- <name>: <value>` line each, and the values that pass. Signed and clean are read from git. */
export const MERGE_CHECKS: readonly (readonly [string, readonly string[]])[] = [
	['typecheck', ['pass']],
	['tests', ['pass']],
	['build', ['pass']],
	['eval', ['pass', 'not needed', 'deferred to the session wrap-up eval']],
];

/** The stop kinds a merge record may name: what the merged work touches. Only `outward` keeps a merge from being kept. */
const MERGE_STOP_KINDS: readonly string[] = ['security', 'destructive', 'outward', 'direction'];

/**
 * A merge's `--stop-kinds` / `- stop kinds:` value: `none`, or a comma list of security, destructive, outward and direction. `outward` means the
 * merged work acts outside this computer, so the merge waits for the user; the others are recorded and do not stop a merge. Null for any other text.
 */
export function parseMergeStopKinds(value: string): { kinds: readonly string[]; outward: boolean } | null {
	const text = value.trim();
	if (text === 'none') return { kinds: [], outward: false };
	const kinds = text.split(',').map((kind) => kind.trim());
	if (!kinds.every((kind) => MERGE_STOP_KINDS.includes(kind)) || new Set(kinds).size !== kinds.length) return null;
	return { kinds, outward: kinds.includes('outward') };
}

/** `merge.ts --beyond none` and the record's `- beyond: none`: the change does nothing the user did not ask for. */
export const BEYOND_NONE = 'none';
const BEYOND_WAITS = 'the merge does something beyond what the user asked for';

/** The first recorded check that is missing, repeated or not passing, or null when all pass. */
function failingMergeCheck(body: string): string | null {
	const section = questionSection(body, 'Checks');
	if (!section.trim()) return 'the card has no ## Checks section';
	const recorded = new Map<string, string[]>();
	for (const line of section.split('\n')) {
		const match = /^\s*[-*]\s+([^:]+):\s*(.*?)\s*$/.exec(line);
		const name = match?.[1]?.trim();
		if (name) recorded.set(name, [...(recorded.get(name) ?? []), match?.[2] ?? '']);
	}
	const stopKinds = recorded.get('stop kinds') ?? [];
	if (stopKinds.length === 0) return 'the check "stop kinds" is not recorded in ## Checks';
	if (stopKinds.length > 1) return 'the check "stop kinds" is recorded more than once';
	const parsed = parseMergeStopKinds(stopKinds[0] ?? '');
	if (!parsed) return `the check "stop kinds" is ${JSON.stringify(stopKinds[0])}: it is none or a list of security, destructive, outward, direction`;
	if (parsed.outward) return 'the merged work is outward (it acts outside this computer: a push, a publish, a deploy or a send): that merge waits for the user';
	const beyond = recorded.get('beyond') ?? [];
	if (beyond.length === 0) return 'the check "beyond" is not recorded in ## Checks (merge.ts --beyond "<list>"|none)';
	if (beyond.length > 1) return 'the check "beyond" is recorded more than once';
	if ((beyond[0] ?? '').trim() !== BEYOND_NONE) return `${BEYOND_WAITS} (${JSON.stringify(beyond[0])}): the user decides whether to keep it`;
	for (const [name, passing] of MERGE_CHECKS) {
		const values = recorded.get(name) ?? [];
		if (values.length === 0) return `the check "${name}" is not recorded in ## Checks`;
		if (values.length > 1) return `the check "${name}" is recorded more than once`;
		const value = values[0] ?? '';
		if (!passing.includes(value)) return `the check "${name}" did not pass (${JSON.stringify(value)}; it passes as ${passing.map((entry) => JSON.stringify(entry)).join(' or ')})`;
	}
	return null;
}

/**
 * Whether autopilot keeps a merge into main the session already made: a signed, clean merge commit on main, of any task but a verify, outward or
 * unreadable one, with every check recorded as passing and no outward stop kind (the user's decision of 2026-12-07: a merge waits when the work runs a command that acts outside this machine, declared as the stop kind or the task kind `outward`, and, since 2026-12-22, when the record's `- beyond:` check lists anything but `none`; the record's other words are never scanned). Any doubt waits, and the session reverts a merge that waits. The caller has already found autopilot on.
 */
export function autopilotMergeDecision(input: AutopilotMergeInput): AutopilotDecision {
	if (!input.project) return wait('no-project', 'the plan belongs to no project');
	if (!input.task || input.taskKind === 'none') return wait('merge-record', 'a merge names its task with --task');
	if (input.taskKind === 'outward') return wait('merge-outward', 'its task is of kind outward: work that acts outside this computer waits for the user');
	if (input.taskKind === 'verify') return wait('task-verify', 'its task is a verify task');
	if (input.taskKind === 'unknown') return wait('task-unreadable', 'its task could not be read from the plan');
	if (!/^[0-9a-f]{40}$/.test(input.commit)) return wait('merge-record', "--merged needs the merge commit's full commit id (40 hex characters)");
	const failing = failingMergeCheck(withoutHowToAnswer(input.body));
	if (failing) return wait(failing.startsWith('the merged work is outward') ? 'merge-outward' : failing.startsWith(BEYOND_WAITS) ? 'beyond-request' : 'merge-record', failing);
	const git = input.git;
	if (!git) return wait('merge-git', 'git could not be read for the merge commit');
	if (git.parents !== 2) return wait('merge-git', `${input.commit} is not a merge commit of two parents`);
	if (!git.onMain) return wait('merge-git', `${input.commit} is not on the main branch`);
	if (git.unsigned.length) return wait('merge-git', `commits not signed: ${git.unsigned.map((sha) => sha.slice(0, 12)).join(', ')}`);
	if (!git.cleanMerge) return wait('merge-git', 'the merge did not merge cleanly (a conflict, or a change made in the merge commit itself)');
	if (input.takes.some((take) => take.kind === 'merge' && take.task === input.task && take.reopened)) return wait('reopened', 'the user reopened an earlier merge of this task: it is theirs now');
	if (input.takes.some((take) => take.commit === input.commit)) return wait('merge-git', 'this merge commit was already recorded');
	return { take: true, option: `merge ${input.commit}`, kind: 'merge', optionsHash: hashOf(`merge:${input.commit}`) };
}

/** A review card (`pending.ts add review`, not `--merged`) as the CLI read it. */
export interface AutopilotRecordInput {
	project: string;
	title: string;
	body: string;
	/** The review's `--kind`, undefined when none: a stop kind keeps it waiting. */
	kind: string | undefined;
}

/**
 * Whether autopilot keeps a review card as a record (archived at once, listed on the summary card, Reopen brings it back). Nothing is acted on,
 * so a table or a code block is fine and its words are not scanned (a record only reports, it chooses nothing); what still waits is a review marked with a stop kind.
 */
export function autopilotRecordDecision(input: AutopilotRecordInput): AutopilotDecision {
	if (!input.project) return wait('no-project', 'the plan belongs to no project');
	const kind = input.kind ?? 'review';
	if (STOP_KINDS.includes(kind)) return wait('stop-kind', `kind ${kind} is on the stop list`, kind);
	if (!ELIGIBLE_KINDS.includes(kind)) return wait('kind-unknown', `kind ${JSON.stringify(kind)} is not one of: ${ELIGIBLE_KINDS.join(', ')}`);
	const text = `${input.title}\n${input.body}`;
	const unreadable = unreadableTextReason(text);
	if (unreadable) return wait('card-hostile-text', unreadable);
	return { take: true, option: 'kept as a record', kind: 'review', optionsHash: hashOf(`review:${input.title}`) };
}

/** An improvement ticket waiting in the project's Pending review, as `improve.ts approve` read it. */
export interface AutopilotTicketInput {
	project: string;
	/** Where its take is counted for the per-plan cap: the project id (a ticket is a project's own item). */
	plan: string;
	/** The ticket's item id. */
	ticket: string;
	title: string;
	/** The ticket's body with its tasks' text appended (titles, gates, owned paths): the work it starts is read too. */
	body: string;
	takes: readonly AutopilotTake[];
}

/** Whether autopilot approves an improvement ticket: a plain ticket that names no security, destructive or outward step and was never reopened. */
export function autopilotTicketDecision(input: AutopilotTicketInput): AutopilotDecision {
	if (!input.project) return wait('no-project', 'the ticket belongs to no project');
	if (input.takes.some((take) => take.item === input.ticket && take.reopened)) return wait('reopened', "the user moved autopilot's approval of this ticket back to review (they withdrew it): it is theirs now");
	const text = `${input.title}\n${input.body}`;
	const unreadable = unreadableTextReason(text);
	if (unreadable) return wait('card-hostile-text', unreadable);
	const danger = stopWordIn(text, [], DANGER_STEMS, DANGER_WORDS);
	if (danger) return wait('ticket-danger-word', `the word "${danger}" is on the stop list for a ticket (a security, destructive or outward change is the user's to approve)`);
	return { take: true, option: 'approve', kind: 'ticket', optionsHash: hashOf(`ticket:${input.ticket}`) };
}

/** A verify task that stopped and waits on its question, as `plan.ts verify --rounds +1` read it. */
export interface AutopilotVerifyInput {
	project: string;
	plan: string;
	/** The verify task's id. */
	card: string;
	/** Why it stopped (`stopBeforeStart` or `stopAfterRound` in verify-cards.ts). */
	stopReason: string;
	/** The failing gates of its last round, and of the round before ([] when none). */
	failing: readonly string[];
	previousFailing: readonly string[];
	takes: readonly AutopilotTake[];
}

/** The failing gates as one loop key: sorted, comma joined. */
export const failingKey = (gates: readonly string[]): string => [...gates].sort().join(',');

/**
 * Whether autopilot unlocks a stopped verify task with its recommended answer, one more round. A loop waits: a stop because nothing changed or two
 * rounds stayed unsure, a gate failing in both of the last two rounds, or the same failing gates as an earlier unlock of the same task.
 */
export function autopilotVerifyDecision(input: AutopilotVerifyInput): AutopilotDecision {
	if (!input.project) return wait('no-project', 'the plan belongs to no project');
	const mine = input.takes.filter((take) => take.kind === 'verify' && take.plan === input.plan && take.task === input.card);
	if (mine.some((take) => take.reopened)) return wait('reopened', 'the user moved an earlier unlock of this verify task back to review (reopened): it is theirs now');
	if (/nothing changed|in a row/.test(input.stopReason)) return wait('loop-same-question', `a loop: ${input.stopReason}`);
	const again = input.failing.find((gate) => input.previousFailing.includes(gate));
	if (again) return wait('loop-failing-check', `a loop: gate ${again} failed twice in a row`);
	const key = failingKey(input.failing);
	if (mine.some((take) => (take.failing ?? '') === key)) return wait('loop-failing-check', `a loop: the same gates (${key || 'none'}) are failing as when autopilot unlocked it before`);
	return { take: true, option: 'One more round', kind: 'verify', optionsHash: hashOf(`verify:${input.plan}:${input.card}:${key}`) };
}
