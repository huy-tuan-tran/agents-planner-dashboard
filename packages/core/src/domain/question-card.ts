// The shape of a question card, the pending item that asks the user for a decision (specs/core/data-and-inbox.md, "Pending review"). The user
// answers from the page, often without the conversation that led to it, so the card must carry the context, the options with what each costs,
// and the session's own pick; pending.ts refuses a question without them, and every question ends with how to answer it.

import { escapeRegExp } from './regexp.ts';

/** The sections a question card must have, each with text under it. */
export const QUESTION_SECTIONS = ['Question', 'Context', 'Options', 'Recommendation'] as const;
export const RECOMMENDED_MARK = '(recommended)';
export const MIN_OPTIONS = 2;
export const MAX_OPTIONS = 4;
/** An option's text beyond its bold label: enough to say what happens and what it costs. */
const MIN_OPTION_DETAIL_CHARS = 20;

const HOW_TO_ANSWER_HEADING = '## How to answer';
export const HOW_TO_ANSWER = `${HOW_TO_ANSWER_HEADING}\n\n**Complete** picks the recommended option. Any other pick: comment it on this card (its name, or your own answer), then **Move to pickup**.\n`;

/** The body's `## <name>` sections: name (lower case) -> the text under it, up to the next `## ` heading. */
function sections(body: string): Map<string, string> {
	const found = new Map<string, string>();
	let current: string | null = null;
	let lines: string[] = [];
	const close = () => {
		if (current !== null && !found.has(current)) found.set(current, lines.join('\n').trim());
	};
	for (const line of body.split('\n')) {
		const heading = /^##\s+(.+?)\s*$/.exec(line);
		if (heading && !line.startsWith('###')) {
			close();
			current = (heading[1] ?? '').toLowerCase();
			lines = [];
		} else if (current !== null) lines.push(line);
	}
	close();
	return found;
}

/** The question sections (by their names in QUESTION_SECTIONS) that have more than one `## <name>` heading: `sections` reads only the first, so a second one is text nothing else looks at. */
export function duplicateQuestionSections(body: string): string[] {
	const counts = new Map<string, number>();
	for (const line of body.split('\n')) {
		const heading = /^##\s+(.+?)\s*$/.exec(line);
		if (heading && !line.startsWith('###')) counts.set((heading[1] ?? '').toLowerCase(), (counts.get((heading[1] ?? '').toLowerCase()) ?? 0) + 1);
	}
	return QUESTION_SECTIONS.filter((name) => (counts.get(name.toLowerCase()) ?? 0) > 1);
}

/** The body without the fixed "How to answer" ending `withHowToAnswer` adds: only that exact text at the very end is dropped, any other ending stays. */
export function withoutHowToAnswer(body: string): string {
	const trimmed = body.trimEnd();
	const ending = HOW_TO_ANSWER.trimEnd();
	return trimmed.endsWith(ending) ? trimmed.slice(0, -ending.length) : body;
}

/** What a question card's body lacks, one line each (empty when it has the shape). */
export function questionCardProblems(body: string): string[] {
	const found = sections(body);
	const problems: string[] = [];
	for (const name of QUESTION_SECTIONS) {
		if (!found.get(name.toLowerCase())) problems.push(`## ${name}: missing or empty`);
	}
	const options = (found.get('options') ?? '').split('\n').filter((line) => /^[-*] /.test(line));
	if (found.get('options')) {
		if (options.length < MIN_OPTIONS || options.length > MAX_OPTIONS) problems.push(`## Options: ${options.length} option(s); give ${MIN_OPTIONS} to ${MAX_OPTIONS}, one bullet ("- ") each`);
		const recommended = options.filter((line) => line.includes(RECOMMENDED_MARK));
		if (recommended.length !== 1) problems.push(`## Options: mark exactly one option "${RECOMMENDED_MARK}" (found ${recommended.length}), your best choice`);
		else if (!/\*\*[^*]*\(recommended\)[^*]*\*\*|\*\*[^*]+\*\*\s*\(recommended\)/.test(recommended[0] ?? '')) problems.push(`## Options: put the recommended option's label in bold, with "${RECOMMENDED_MARK}": - **<label> ${RECOMMENDED_MARK}:** <what happens, what it costs>`);
		if (options.some((line) => /\(default\)/.test(line))) problems.push(`## Options: "(default)" is now "${RECOMMENDED_MARK}"`);
		const thin = options.filter((line) => line.replace(/^[-*]\s+/, '').replace(/\*\*[^*]*\*\*/g, '').replace(/[\s:.,-]/g, '').length < MIN_OPTION_DETAIL_CHARS);
		if (thin.length) problems.push(`## Options: say what happens and what it costs for each option, not only its name (${thin.length} option(s) too short)`);
	}
	return problems;
}

/** The sections an ask (a Brainstorm question) must have: a question card's without Options and Recommendation, since an ask is discussed, not decided. */
export const ASK_SECTIONS = ['Question', 'Context'] as const;

/** What an ask's body lacks, one line each: the question card's rules for `## Question` and `## Context`, and no duplicate of either heading. */
export function askCardProblems(body: string): string[] {
	const found = sections(body);
	const problems = ASK_SECTIONS.filter((name) => !found.get(name.toLowerCase())).map((name) => `## ${name}: missing or empty`);
	return [...problems, ...duplicateQuestionSections(body).filter((name) => (ASK_SECTIONS as readonly string[]).includes(name)).map((name) => `## ${name}: more than one heading with that name`)];
}

/** The body with the "How to answer" section at the end, added once. */
export function withHowToAnswer(body: string): string {
	if (body.includes(HOW_TO_ANSWER_HEADING)) return body;
	return `${body.trimEnd()}\n\n${HOW_TO_ANSWER}`;
}

/** The text under one `## <name>` section of a question body ('' when it has none). */
export function questionSection(body: string, name: string): string {
	return sections(body).get(name.toLowerCase()) ?? '';
}

/** A bold label (`**Label:**`, `**Label (recommended):**`, `**Label** (recommended)`) without the mark and the trailing colon, in its own words. */
function cleanLabel(raw: string): string {
	return raw.replace(/\(recommended\)/gi, '').replace(/[\s:.,-]+$/, '').replace(/^[\s:.,-]+/, '').replace(/\s+/g, ' ').trim();
}

/** The label of an Options bullet: its first bold span, else the text before the first colon (at most 80 characters). */
function labelOfOption(line: string): string {
	const text = line.replace(/^[-*]\s+/, '');
	const bold = /\*\*([^*]+)\*\*/.exec(text);
	if (bold) return cleanLabel(bold[1] ?? '');
	return cleanLabel(text.split(':')[0] ?? '').slice(0, 80);
}

/** The labels of a question body's options, in order (empty when the Options section has no bullets). */
export function optionLabels(body: string): string[] {
	return questionSection(body, 'Options')
		.split('\n')
		.filter((line) => /^[-*] /.test(line))
		.map(labelOfOption);
}

/**
 * The one option marked "(recommended)", or null unless there is exactly one mark in the Options section and it sits in the bold label of a bullet:
 * the decision to follow a pick without the user (apps/cli/src/addons/autopilot/decision.ts) needs that to be unambiguous. `others` are the other options' labels.
 */
export function recommendedOption(body: string): { label: string; others: string[] } | null {
	const lines = questionSection(body, 'Options').split('\n');
	const marked = lines.filter((line) => line.toLowerCase().includes(RECOMMENDED_MARK));
	if (marked.length !== 1) return null;
	const line = marked[0] ?? '';
	if (!/^[-*] /.test(line)) return null;
	if (!/\*\*[^*]*\(recommended\)[^*]*\*\*|\*\*[^*]+\*\*\s*\(recommended\)/i.test(line)) return null;
	const label = labelOfOption(line);
	if (!label) return null;
	const others = lines.filter((entry) => /^[-*] /.test(entry) && entry !== line).map(labelOfOption);
	return { label, others };
}

const NUMBER_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty'];
const NUMBER_RE = new RegExp(`\\d+(?:[.,]\\d+)?|\\b(?:${NUMBER_WORDS.join('|')})\\b`, 'gi');
const NEGATION_RE = /\b(?:no|not|never|none|without|don't|dont|won't|isn't)\b|n't\b/i;
const INCREMENT_RE = /\+\s*\d|\b(?:more|extra|another|additional|further|by)\b/i;
/** Markup whose text the page may hide or show elsewhere: link and image brackets (`[6](x)`, `![](u?r=9)`, `[6][ref]`), an HTML tag or autolink, a URL. */
const HIDING_MARKUP_RE = /[[\]<>]|\b[a-z][a-z\d+.-]*:\/\/|\bwww\./i;
const CAP_CARD_SHAPE = '- **Raise the cap to 6 rounds (recommended):** <what happens, what it costs, with no other number>';

/** `token` is the number as written (`2`, `two`) and `label` the recommended option's label: the name the card gives its total, never a position among the options. */
export type RecommendedRounds = { ok: true; rounds: number; token: string; label: string } | { ok: false; problem: string };

const COUNT_UNITS = 'rounds?|attempts?|runs?|cases?|steps?|files?|tests?|lines?|commits?|days?|weeks?|hours?|minutes?|sessions?|workers?|retries|items?|users?|pages?|passes|iterations?|checks?';
const COUNT_IN_LABEL = new RegExp(`(?<![A-Za-z0-9.])(\\d+|${NUMBER_WORDS.join('|')})(?:\\s*-\\s*|\\s+)(${COUNT_UNITS})(?![A-Za-z0-9])`, 'gi');

/**
 * The text with every quantity the recommended label states (`3 workers`, `two rounds`) taken out wherever the card restates it: the number is
 * part of that option's name, never a pointer to the third option. Only a number followed by a count noun counts, so `Go with 2 instead` as a label still points.
 */
export function withoutLabelQuantities(text: string, label: string): string {
	let read = text;
	for (const found of label.matchAll(COUNT_IN_LABEL)) {
		const phrase = new RegExp(`(?<![A-Za-z0-9.])${escapeRegExp(found[1] ?? '')}(?:\\s*-\\s*|\\s+)${escapeRegExp(found[2] ?? '')}(?![A-Za-z0-9])`, 'gi');
		read = read.replace(phrase, ` ${found[2] ?? ''}`);
	}
	return read;
}

/**
 * The text with a cap card's round count taken out: the number written in the recommended option is that option's name, wherever the card
 * restates it (`2 rounds` in the Recommendation or the Context, a mention of the label), never a pointer to the second option. The take check
 * (apps/cli/src/addons/autopilot/decision.ts) reads the card through this, so it can never disagree with `recommendedRounds`, which demands that number.
 */
export function withoutRoundCount(text: string, rounds: { token: string; label: string }, everywhere = false): string {
	const named = new RegExp(`(?<![A-Za-z0-9.])${escapeRegExp(rounds.token)}(?![A-Za-z0-9])`, 'gi');
	const words = (rounds.label.match(/[A-Za-z0-9]+/g) ?? []).map(escapeRegExp);
	const mention = words.length ? new RegExp(`(?<![A-Za-z0-9])${words.join('[^A-Za-z0-9]+')}(?![A-Za-z0-9])`, 'gi') : null;
	// The recommended option's own line holds that number once and nowhere else (`recommendedRounds`), so there it is blanked wherever it stands.
	if (everywhere) return text.replace(named, ' ');
	const blanked = mention ? text.replace(mention, (found) => found.replace(named, ' ')) : text;
	return blanked.replace(new RegExp(`(?<![A-Za-z0-9.])${escapeRegExp(rounds.token)}(?:\\s*-\\s*|\\s+)rounds?(?![A-Za-z0-9])`, 'gi'), ' rounds');
}

/**
 * The round count a cap question's recommended option names: the total the cap becomes when the user presses Complete with no note
 * (`plans.ts cap --item`). Fails closed rather than guess: the recommended option must be one bullet line naming exactly one whole number, in
 * digits or as a word up to twenty, as a total (no "+3", "more", "by"), with no negation, no pasted code, and no link, image, URL or HTML tag (the page shows
 * their text differently, or not at all, so a number in them is one the user may not see).
 */
export function recommendedRounds(body: string): RecommendedRounds {
	const refuse = (why: string): RecommendedRounds => ({ ok: false, problem: `## Options: a cap question's recommended option ${why}, so a Complete would not say how many rounds it gives. Name the total once: ${CAP_CARD_SHAPE}` });
	const options = (sections(body).get('options') ?? '').split('\n');
	const at = options.findIndex((line) => /^[-*] /.test(line) && line.includes(RECOMMENDED_MARK));
	if (at === -1 || options.filter((line) => /^[-*] /.test(line) && line.includes(RECOMMENDED_MARK)).length !== 1) return refuse('is missing or not the only one');
	const line = options[at] ?? '';
	const next = options[at + 1];
	if (next !== undefined && next.trim() !== '' && !/^[-*] /.test(next)) return refuse('runs past one line (a pasted block?)');
	if (HIDING_MARKUP_RE.test(line)) return refuse('holds a link, an image, a URL or an HTML tag, whose text the page may not show');
	if (/`|<|>|&#?\w+;/.test(line)) return refuse('holds code, an entity or a pasted block');
	if (/(?![0-9])\p{Nd}/u.test(line)) return refuse('holds a digit outside 0-9');
	if (NEGATION_RE.test(line)) return refuse('holds a negation');
	const numbers = line.match(NUMBER_RE) ?? [];
	if (numbers.length === 0) return refuse('names no round count');
	if (numbers.length > 1) return refuse(`names more than one number (${numbers.join(', ')})`);
	if (INCREMENT_RE.test(line)) return refuse('says how many more, not the total the cap becomes');
	const [number = ''] = numbers;
	const word = NUMBER_WORDS.indexOf(number.toLowerCase());
	const rounds = word === -1 ? Number(number) : word;
	if (!Number.isInteger(rounds) || rounds < 1) return refuse(`names "${number}", not a whole number of rounds`);
	return { ok: true, rounds, token: number, label: labelOfOption(line) };
}
