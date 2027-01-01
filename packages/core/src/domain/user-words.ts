// The one gate for an action only the user may order (the user, 2026-12-09: "the current confirm by words is currently unreliable, record my words with an id").
// It replaces the separate word matchers (the transcript check, the Brainstorm chat's latest-message check and its title matching): a caller passes the ID of a message
// the dashboard recorded (storage/user-messages.ts: the chat route, a comment, the terminal hook), never text, and the gate reads that message back and decides:
//
//   - the id exists in the scope, its line verifies (hash and HMAC signature), and its channel is one of the user's (main chat, Brainstorm chat, terminal, comment);
//   - a terminal message also has Claude Code's own record that a person typed it (the hook sees the model's scheduled prompts and Claude Code's own too);
//   - it is not a deleted comment, and not older than 30 minutes (an edited comment counts from its edit), nor older than the card or add-on switch it is about (`after`);
//   - its text holds the exact phrase for the action and card, in a sentence that is no question and holds no negation: `delete <id>`, `ready <id>` or `mark <id> ready`,
//     `turn <id> into a task`. No title matching. A COMMENT on that very card may say the bare verb (`ready`, `delete`, `task`) because it is attached to the card;
//   - it names no other live card (outside an order of the same kind: `mark w1 w2 w3 idea` orders three);
//   - the card is named by its full id or its SHORT id (the id without `YYYYMMDD-ask-`; a prefix of it that ends at a `-` or at its end counts: `w1` names `w1-idea-...`), a short name
//     that fits more than one live card names none of them, and `delete` takes a full id or a short name of two or more characters that fits exactly one card;
//   - `idea` and `open` (reversible: each undoes the other) also take the user's PLAIN typed words (`plain: true`): a statement that asks to mark or move cards to idea (to open), no question,
//     no negation, no quote; the session picks the cards. delete, ready and transform keep the exact phrase;
//   - no later message of the user in the scope says `cancel <card id>` (it voids confirmations not yet used);
//   - it was not used before for this action on this card: a claim file made with 'wx' (so two runs at once cannot both pass).
// Every refusal names exactly what is missing. The residual risk: a session that can run shell commands as the user can write the ledger, as it could edit the data folder
// by hand; the signature stops the Brainstorm session (no access to `.runtime`), a stray write and a tampered line, not a main session that goes out of its way.

import { delegateRefusal } from './delegate-guard.ts';
import { readLinesBackward } from '../storage/fs-safe.ts';
import { GLOBAL_SCOPE, MESSAGE_TEXT_MAX, claimMessage, findUserMessage, isClaimed, isUserChannel, userMessagesSince, readUserMessage, type UserMessage } from '../storage/user-messages.ts';
import { isUnsafeShortName, negated } from '../storage/hedge-words.ts';

export { negated };
import { SAME_PROMPT_MS, normalizeWords, typedByPerson, userSaid, type UserSaidOptions } from './user-said.ts';
import { escapeRegExp } from './regexp.ts';

export const USER_WORDS_MAX_AGE_MS = 30 * 60 * 1000;

/** The actions the gate knows: five are card phrases (idea and open move an ask to or from the wishlist idea), the others take their own check. */
export type PhraseAction = 'delete' | 'ready' | 'transform' | 'idea' | 'open';
export const PHRASE_ACTIONS: readonly PhraseAction[] = ['delete', 'ready', 'transform', 'idea', 'open'];

/** The phrases that order `action` on card `id` (the user types one of them). */
export function phrasesFor(action: PhraseAction, id: string): string[] {
	if (action === 'delete') return [`delete ${id}`];
	if (action === 'ready') return [`ready ${id}`, `mark ${id} ready`];
	if (action === 'idea') return [`idea ${id}`, `mark ${id} idea`];
	if (action === 'open') return [`open ${id}`, `mark ${id} open`];
	return [`turn ${id} into a task`];
}

/** What the refusals tell the user to type. */
export const phraseHint = (action: PhraseAction, id: string): string => {
	const full = phrasesFor(action, id).map((phrase) => `\`${phrase}\``).join(' or ');
	const short = shortId(id);
	if (short === id.toLowerCase()) return full;
	return `${full}, or with the short id (\`${phrasesFor(action, short)[phrasesFor(action, short).length - 1]}\`; several cards in one line: \`${action === 'delete' ? 'delete' : action === 'transform' ? 'turn' : 'mark'} ${short} <another short id>${action === 'delete' || action === 'transform' ? '' : ` ${action}`}\`)`;
};

const BARE: Record<PhraseAction, RegExp> = {
	delete: /^(?:please )?(?:delete|remove)(?: it| this| this card)?$/,
	ready: /^(?:please )?(?:mark )?(?:it )?(?:as )?ready(?: to task)?$/,
	transform: /^(?:please )?(?:task|turn (?:it )?into a task|make (?:it )?a task)$/,
	idea: /^(?:please )?(?:mark )?(?:it )?(?:as )?(?:an )?idea$/,
	open: /^(?:please )?(?:mark )?(?:it )?(?:as )?open$/,
};

const squash = (text: string): string => normalizeWords(text).replace(/\s+/g, ' ').trim();
/** `id` as one hyphenated unit: "ask-1" is not in "ask-10" or "my-ask-1". */
const namesId = (lower: string, id: string): boolean => new RegExp(`(?<![a-z0-9-])${escapeRegExp(id.toLowerCase())}(?![a-z0-9-])`).test(lower);

interface Sentence {
	text: string;
	question: boolean;
}

/** The sentences of a message that a reader could take as said by the user: lines in a `>` quote or a code fence are left out. */
function sentences(text: string): Sentence[] {
	const out: Sentence[] = [];
	let fenced = false;
	for (const rawLine of text.split(/\r?\n/u)) {
		const line = rawLine.trim();
		if (line.startsWith('```') || line.startsWith('~~~')) {
			fenced = !fenced;
			continue;
		}
		if (fenced || line.startsWith('>')) continue;
		const parts = line.split(/([.!?？;]+)/u);
		for (let at = 0; at < parts.length; at += 2) {
			const body = (parts[at] ?? '').trim();
			if (body) out.push({ text: body, question: /[?？]/u.test(parts[at + 1] ?? '') });
		}
	}
	return out;
}

const TOKEN = '[a-z0-9][a-z0-9-]*';
const LIST = `${TOKEN}(?: ${TOKEN})*`;

/** The names of a card that may be made plain words before a negation check: only a name with a hyphen or a digit, never a bare negation, hedge or common word (it would hide a `not`). */
const strippable = (names: readonly string[]): string[] => names.filter((name) => /[-0-9]/.test(name) && !isUnsafeShortName(name));

/** A card id without its leading `YYYYMMDD-ask-` part: what the user types to name it. */
export const shortId = (id: string): string => id.toLowerCase().replace(/^\d{8}-ask-/, '');


/**
 * The live cards a typed name stands for: the full id (exact), else the whole short id, else (not for `delete`) a prefix of the short id that ends at a `-` and either holds a digit or a hyphen
 * or is six characters or more (`w1` for `w1-idea-x`; never `w`, never a common word such as `the` or an action word). `delete` takes only the full id or the whole short id.
 * More than one match: the name is ambiguous and orders none of them.
 */
export function refMatches(ref: string, action: PhraseAction, live: readonly string[]): string[] {
	const token = ref.toLowerCase();
	const exact = live.find((id) => id.toLowerCase() === token);
	if (exact) return [exact];
	// A negation, a hedge or a common word names nothing, before any other match (a card whose whole short id is `not` is never ordered by typing "not").
	if (isUnsafeShortName(token)) return [];
	const whole = live.filter((id) => shortId(id) === token);
	if (whole.length > 0) return whole;
	if (action === 'delete' || token.length < 2) return [];
	if (!/[0-9-]/.test(token) && token.length < 6) return [];
	return live.filter((id) => shortId(id).startsWith(`${token}-`));
}

interface Order {
	start: number;
	end: number;
	/** The names the order holds, as typed. */
	refs: string[];
	/** A `mark ... idea` list with a word that names no card: the whole order orders nothing. */
	voided: boolean;
	ambiguous: { ref: string; ids: string[] }[];
	unknown: string[];
}

/** The order patterns of an action, each with its list of names. `mark <names> idea` (every word a name) or `idea <names>` (the names, up to the first word that is none). */
function orderPatterns(action: PhraseAction): { re: RegExp; closed: boolean }[] {
	const b = '(?<![a-z0-9-])';
	if (action === 'delete') return [{ re: new RegExp(`${b}delete (${LIST})`, 'g'), closed: false }];
	if (action === 'transform') return [{ re: new RegExp(`${b}turn (${TOKEN}) into a task(?![a-z0-9-])`, 'g'), closed: true }];
	const word = `(?!(?:mark|${action})(?![a-z0-9-]))${TOKEN}`;
	return [{ re: new RegExp(`${b}mark (${word}(?: ${word})*) ${action}(?![a-z0-9-])`, 'g'), closed: true }, { re: new RegExp(`${b}${action} (${LIST})`, 'g'), closed: false }];
}

/** The orders of `action` in a squashed sentence, each card named by a full or short id of `live`. */
function ordersIn(lower: string, action: PhraseAction, live: readonly string[]): Order[] {
	const flat = lower.replace(/\s*,\s*/g, ' ');
	const found: Order[] = [];
	for (const { re, closed } of orderPatterns(action)) {
		re.lastIndex = 0;
		for (let match = re.exec(flat); match !== null; match = re.exec(flat)) {
			const list = match[1] ?? '';
			const from = match.index ?? 0;
			const at = from + match[0].indexOf(list);
			const order: Order = { start: from, end: from + match[0].length, refs: [], voided: false, ambiguous: [], unknown: [] };
			let used = 0;
			for (const token of list.split(' ')) {
				if (token === 'and') {
					used += token.length + 1;
					continue;
				}
				const hit = refMatches(token, action, live);
				if (hit.length === 0) {
					if (closed) order.voided = true;
					if (closed || (order.refs.length === 0 && /[0-9-]/.test(token))) order.unknown.push(token);
					if (!closed) break;
					continue;
				}
				if (hit.length > 1) order.ambiguous.push({ ref: token, ids: hit });
				order.refs.push(token);
				used += token.length + 1;
			}
			if (!closed) {
				if (order.refs.length === 0) {
					if (order.unknown.length > 0) found.push({ ...order, voided: true });
					re.lastIndex = from + 1;
					continue;
				}
				order.end = at + Math.max(0, used - 1);
				re.lastIndex = order.end;
			}
			found.push(order);
		}
	}
	return found;
}

/** `lower` with every order of `action` taken out (a paste of several orders on one line is one order each) and the cards' ids made plain words: an id like `keep-alive` or `no-op` is no hedge. */
function neutral(lower: string, action: PhraseAction, live: readonly string[]): string {
	let rest = lower.replace(/\s*,\s*/g, ' ');
	for (const order of ordersIn(rest, action, live).filter((one) => !one.voided).sort((a, b) => b.start - a.start)) rest = `${rest.slice(0, order.start)} ${rest.slice(order.end)}`;
	for (const card of live) for (const name of strippable([card.toLowerCase()])) rest = rest.replace(new RegExp(`(?<![a-z0-9-])${escapeRegExp(name)}(?![a-z0-9-])`, 'g'), 'card');
	return rest;
}

/** The names in `text` that fit more than one live card, or none, for the refusal. */
function refNotes(text: string, action: PhraseAction, live: readonly string[]): string {
	const ambiguous = new Map<string, string[]>();
	const unknown = new Set<string>();
	for (const sentence of sentences(text)) {
		for (const order of ordersIn(squash(sentence.text), action, live)) {
			for (const one of order.ambiguous) ambiguous.set(one.ref, one.ids);
			for (const ref of order.unknown) unknown.add(ref);
		}
	}
	const parts = [...ambiguous].map(([ref, ids]) => `"${ref}" fits more than one card (${ids.join(', ')}): say more of the id`);
	if (unknown.size > 0) parts.push(`no live card is named by ${[...unknown].map((ref) => `"${ref}"`).join(', ')}`);
	return parts.length > 0 ? ` (${parts.join('; ')})` : '';
}

/** Whether `text` orders `action` on card `id`: a phrase in a sentence of its own that is no question and holds no negation; or, `bare`, the bare verb alone. -> null when it does, else why not (`missing...` when no order names it). */
export function phraseProblem(text: string, action: PhraseAction, id: string, bare: boolean, others: readonly string[] = []): string | null {
	const known = [id, ...others.filter((other) => other !== id)];
	let sawQuestion = false;
	let sawNegated = false;
	for (const sentence of sentences(text)) {
		const lower = squash(sentence.text);
		const holds = ordersIn(lower, action, known).some((order) => !order.voided && order.refs.some((ref) => refMatches(ref, action, known).length === 1 && refMatches(ref, action, known)[0] === id));
		const alone = bare && BARE[action].test(lower);
		if (!holds && !alone) continue;
		// A phrase inside quotation marks or backticks is mentioned, not said.
		if (/["“”`]/u.test(sentence.text)) continue;
		if (sentence.question) sawQuestion = true;
		// The cards' own ids are taken out first: an id like `keep-alive` or `no-op` is no hedge.
		else if (negated(neutral(lower, action, known))) sawNegated = true;
		else return null;
	}
	if (sawQuestion) return `the sentence with it is a question, not an order: ask the user to type ${phraseHint(action, id)} as a plain sentence`;
	if (sawNegated) return `the sentence with it holds a negation ("not", "don't", "cancel"...): ask the user to type ${phraseHint(action, id)} plainly`;
	return `missing${refNotes(text, action, known)}`;
}

export interface UserWordsRequest {
	/** The dashboard's `.runtime/` folder. */
	runtime: string;
	/** The ledger scope the action is in (the project id, or the plan id of a plan with no project); null for a dashboard-wide action (an add-on switch): any scope's message. */
	scope: string | null;
	action: string;
	/** What the action is on: a card id, an add-on id, a ticket id. It is part of the claim. */
	cardId: string;
	msgId: string;
	now?: Date;
	/** Only a message made after this time counts (the card's creation, the add-on's last switch). */
	after?: string;
	/** Do not claim the message (a pre-check): the default claims it when it passes. */
	dryRun?: boolean;
	/** The live cards other than this one: the message may name none. */
	otherIds?: readonly string[];
	/** For delete, ready and transform: the phrase check. For anything else: the action's own check of the verified message, null accepting it. */
	accept?: (message: UserMessage) => string | null;
	/** transform only, while autopilot is on: any plain words that say `task` order it (the user's decision of 2026-12-09), not only the phrase. */
	looseTransform?: boolean;
	/** The comment target a bare verb is allowed on (`pending:<card id>`): only a comment attached to that doc may say the bare verb. */
	commentDoc?: string;
	/** The user's PLAIN typed words may order the action (the user, 2026-12-09: "take my idea and convert to cli command yourself, can confirm if you not confidence"): see `plainOrderProblem`. */
	plain?: boolean;
	/** The card's title: a delete or transform in plain words may name the card by it. */
	title?: string;
}

/** How the words allowed it: the exact phrase (a full or short id), or plain typed words. */
export type UserWordsVia = 'phrase' | 'plain';
export type UserWordsResult = { ok: true; message: UserMessage; via?: UserWordsVia } | { ok: false; reason: string };

const KEYWORD: Record<PhraseAction, RegExp> = { delete: /\b(?:delete|remove|get rid of|trash)\b/, transform: /\btasks?\b/, ready: /\bready\b/, idea: /\bideas?\b/, open: /\b(?:open|reopen)\b/ };

/** The sentences of a typed message that a plain order may rest on: none a question, none negated, none in quotation marks. -> null when it is a plain statement, else why not. */
function plainStatementProblem(text: string, live: readonly string[]): string | null {
	const found = sentences(text);
	if (found.length === 0) return 'it holds no typed sentence of its own (a quote or a code block does not count)';
	for (const sentence of found) {
		if (/["\u201c\u201d`]/u.test(sentence.text)) return 'a sentence in it is inside quotation marks or backticks (mentioned, not said)';
		if (sentence.question) return 'a sentence in it is a question, not an order';
		// The cards' ids are made plain words first: an id such as `...-in-the-...` is no hedge.
		let words = squash(sentence.text);
		for (const card of [...live].sort((a, b) => b.length - a.length)) for (const name of strippable([card.toLowerCase(), shortId(card)])) words = words.replace(new RegExp(`(?<![a-z0-9-])${escapeRegExp(name)}(?![a-z0-9-])`, 'g'), 'card');
		if (negated(words)) return 'a sentence in it holds a negation ("not", "don\'t", "cancel"...)';
	}
	return null;
}

/**
 * Whether a message names card `id` in plain words. `delete` and `transform` (they cannot be undone, they start work) need the full id or the WHOLE short id as a word, never a prefix and
 * never a title. `ready` also takes a name `refMatches` accepts (a short prefix) and the title as a whole phrase of eight characters or more.
 */
function namesCard(text: string, id: string, title: string | undefined, live: readonly string[], action: PhraseAction): boolean {
	const lower = squash(text);
	const tokens = lower.match(new RegExp(TOKEN, 'g')) ?? [];
	if (tokens.some((token) => token === id.toLowerCase() || token === shortId(id))) return true;
	if (action !== 'ready') return false;
	if (title && squash(title).length >= 8 && lower.includes(squash(title))) return true;
	return tokens.some((token) => {
		const hit = refMatches(token, 'ready', live);
		return hit.length === 1 && hit[0] === id;
	});
}

/** The plain-words check: every action needs a plain typed statement that says its word. Only idea and open (reversible: each undoes the other) let the session pick the cards; ready, transform and delete need the card named. -> null when it passes, else why not. */
function plainOrderProblem(message: UserMessage, action: PhraseAction, id: string, title: string | undefined, live: readonly string[], onCard: boolean): string | null {
	if (message.channel === 'comment' && !onCard) return 'it is a comment on another card';
	const statement = plainStatementProblem(message.text, live);
	if (statement !== null) return statement;
	const keyword = KEYWORD[action];
	// Only what the user typed as a sentence counts: a quote or a code block they pasted in does not say the word or name the card.
	const typed = sentences(message.text).map((one) => one.text).join('. ');
	if (!keyword.test(squash(typed))) return `it does not say ${action === 'delete' ? 'delete or remove' : action === 'transform' ? 'task' : action}`;
	if (action !== 'idea' && action !== 'open' && !namesCard(typed, id, title, live, action)) return `it does not name ${id} (${action === 'ready' ? 'its full id, a short id of it, or its title' : 'its full id or its whole short id'}, as a word of its own)`;
	return null;
}

// A transcript is read back from its end until it is older than the message: a busy session writes tens of megabytes in the 30 minutes one counts.
const TRANSCRIPT_CHUNK_BYTES = 8 * 1024 * 1024;
const TRANSCRIPT_MAX_BYTES = 256 * 1024 * 1024;

interface PromptCandidate {
	type?: unknown;
	timestamp?: unknown;
	toolUseResult?: unknown;
	attachment?: { timestamp?: unknown };
}

/** Whether the transcript the hook named for a terminal message shows a person typing it. The hook sees every prompt, the model's own too. */
function typedInTerminal(message: UserMessage): boolean {
	if (!message.transcript?.endsWith('.jsonl')) return false;
	const at = Date.parse(message.at);
	const chunks: unknown[][] = [];
	const read = readLinesBackward(message.transcript, { chunkBytes: TRANSCRIPT_CHUNK_BYTES, maxBytes: TRANSCRIPT_MAX_BYTES }, (lines) => {
		const kept: unknown[] = [];
		let newest = -Infinity;
		for (const line of lines) {
			let record: PromptCandidate | null;
			try {
				record = JSON.parse(line) as PromptCandidate | null;
			} catch {
				continue;
			}
			const written = Date.parse(String(record?.timestamp ?? record?.attachment?.timestamp));
			if (!record || !Number.isFinite(written)) continue;
			newest = Math.max(newest, written);
			if (Math.abs(written - at) <= SAME_PROMPT_MS && (record.type === 'user' || record.type === 'attachment') && record.toolUseResult === undefined) kept.push(record);
		}
		chunks.push(kept);
		// A whole chunk older than the window ends the search; one old record among newer ones does not.
		return newest === -Infinity || newest >= at - SAME_PROMPT_MS;
	});
	return read && typedByPerson(chunks.reverse().flat(), message.text, at, MESSAGE_TEXT_MAX);
}

/** The gate. See the head of this file; the message is claimed for `action` on `cardId` when it passes (not on a dry run). */
export function userWordsAllow(request: UserWordsRequest): UserWordsResult {
	const { runtime, scope, action, cardId, msgId } = request;
	// Every claim of the user's words goes through here, whichever command asks.
	const delegated = delegateRefusal("uses the user's approvals", { runtime });
	if (delegated) return { ok: false, reason: delegated };
	const now = (request.now ?? new Date()).getTime();
	const found = scope === null ? findUserMessage(runtime, msgId) : readUserMessage(runtime, scope, msgId);
	if (!found.ok) return found;
	const { message } = found;
	// Defence in depth: nothing typed (chat or terminal) is ever recorded in the global scope, and a line found there is refused.
	if (message.project === GLOBAL_SCOPE && message.channel !== 'comment') return { ok: false, reason: `message ${msgId} is in the global scope, where no typed message counts` };
	// Text the dashboard or a CLI typed into a session is never the user's words, even when a click of theirs caused it (a click is its own consent path).
	if (message.channel === 'injected') return { ok: false, reason: `message ${msgId} was typed into the session by the dashboard (${message.kind ?? 'injected'}), not by the user: it is never their words` };
	if (!isUserChannel(message.channel)) return { ok: false, reason: `message ${msgId} is not one of the user's own (channel ${String(message.channel)})` };
	const at = Date.parse(message.at);
	if (!Number.isFinite(at) || at > now + 60_000) return { ok: false, reason: `message ${msgId} has no valid time` };
	if (now - at > USER_WORDS_MAX_AGE_MS) return { ok: false, reason: `message ${msgId} is older than 30 minutes (stale): ask the user to say it again now` };
	if (request.after !== undefined) {
		const after = Date.parse(request.after);
		if (!Number.isFinite(after) || at <= after) return { ok: false, reason: `message ${msgId} was written before the last change it could be about (${request.after}): ask the user to say it again now` };
	}
	if (message.channel === 'terminal' && !typedInTerminal(message)) return { ok: false, reason: `message ${msgId} cannot be shown to be typed by a person (the session's Claude Code transcript holds no such typed prompt): ask the user to type it again in the terminal, or to say it in the dashboard's chat box or in a comment on the card` };
	const claimScope = message.project;
	let viaOut: UserWordsVia | undefined;
	if (isClaimed(runtime, claimScope, message, action, cardId)) return { ok: false, reason: `message ${msgId} was already used for ${action} on ${cardId}: ask the user to say it again` };
	if (PHRASE_ACTIONS.includes(action as PhraseAction) && !request.accept) {
		const verb = action as PhraseAction;
		const onCard = message.channel === 'comment' && request.commentDoc !== undefined && message.doc === request.commentDoc;
		const problem = phraseProblem(message.text, verb, cardId, onCard, request.otherIds);
		const known = [cardId, ...(request.otherIds ?? []).filter((id) => id !== cardId)];
		let via: UserWordsVia = 'phrase';
		const loose = verb === 'transform' && request.looseTransform && (message.channel === 'comment' ? onCard : namesId(squash(message.text), cardId)) && /\btasks?\b/i.test(message.text) && !negated(message.text) && !/[?？]/u.test(message.text);
		if (problem !== null && !loose) {
			const bareNote = message.channel === 'comment' && !onCard ? ' (a comment on another card does not count)' : '';
			if (request.plain) {
				const plainWhy = plainOrderProblem(message, verb, cardId, request.title, known, onCard);
				if (plainWhy !== null) {
					const fallback = verb === 'delete' ? 'the Delete requested on the card waits for the user\'s Confirm delete click (name the card in the words, or leave the request)' : verb === 'transform' ? 'the user\'s Turn into a task button on the card is the other way' : verb === 'ready' ? 'the user\'s Mark ready button is the other way' : 'if you are not sure which cards they meant, ask the user in chat first';
					return { ok: false, reason: `message ${msgId} does not order ${verb} on ${cardId} in the user's typed words (${plainWhy})${bareNote}: ${fallback}` };
				}
				via = 'plain';
				// Naming actions: the message names no other live card outside an order (one named card per message; a list line takes the phrase form).
				if (verb !== 'idea' && verb !== 'open') {
					const restPlain = withoutOrders(squash(message.text), verb, known);
					const otherNamed = (request.otherIds ?? []).find((id) => id !== cardId && namesId(restPlain, id));
					if (otherNamed) return { ok: false, reason: `message ${msgId} also names ${otherNamed}: one card per plain message, or say the exact phrase list (${phraseHint(verb, cardId)})` };
				}
			} else {
				const note = problem.startsWith('missing') ? problem.slice('missing'.length) : '';
				return { ok: false, reason: problem.startsWith('missing') ? `message ${msgId} does not contain \`${phrasesFor(verb, cardId)[0]}\`${phrasesFor(verb, cardId)[1] ? ` or \`${phrasesFor(verb, cardId)[1]}\`` : ''}${bareNote}${note}: ask the user to type ${phraseHint(verb, cardId)}` : `message ${msgId}: ${problem}` };
			}
		}
		if (via === 'phrase') {
			// Several orders in one message are fine (each card has its own phrase and its own claim); a card named outside an order of this kind is not.
			const rest = withoutOrders(squash(message.text), verb, known);
			const other = (request.otherIds ?? []).find((id) => id !== cardId && namesId(rest, id));
			if (other) return { ok: false, reason: `message ${msgId} also names ${other}: an order names one card, ask the user to say ${phraseHint(verb, cardId)} on its own` };
		}
		viaOut = via;
	} else if (request.accept) {
		const problem = request.accept(message);
		if (problem !== null) return { ok: false, reason: problem };
	}
	if (action !== 'addons') {
		if (isCancel(message.text, cardId)) return { ok: false, reason: `message ${msgId} also says cancel ${cardId}: ask the user to say it again` };
		const cancel = userMessagesSince(runtime, claimScope, message.at).find((later) => later.id !== message.id && Date.parse(later.at) > at && isCancel(later.text, cardId));
		if (cancel) return { ok: false, reason: `message ${cancel.id} (later) says cancel ${cardId}: ask the user to say it again` };
	}
	if (!request.dryRun && !claimMessage(runtime, claimScope, message, action, cardId)) return { ok: false, reason: `message ${msgId} was already used for ${action} on ${cardId} (or its claim could not be made): ask the user to say it again` };
	return { ok: true, message, ...(viaOut ? { via: viaOut } : {}) };
}

/** `lower` with the phrases of `action` for each known card taken out: what is left names a card only when it names it outside an order. */
function withoutOrders(lower: string, action: PhraseAction, known: readonly string[]): string {
	let rest = lower;
	// A cancel of another card is no mention of it that matters here (the card's own cancel is read apart).
	for (const card of known) rest = rest.replace(new RegExp(`(?<![a-z0-9-])cancel ${escapeRegExp(card.toLowerCase())}(?![a-z0-9-])`, 'g'), ' ');
	for (const card of known) for (const phrase of phrasesFor(action, card)) rest = rest.replace(new RegExp(`(?<![a-z0-9-])${escapeRegExp(squash(phrase))}(?![a-z0-9-])`, 'g'), ' ');
	return rest;
}

/** Whether a later message cancels confirmations for the card: `cancel <id>` in a sentence of its own. */
export function isCancel(text: string, cardId: string): boolean {
	const phrase = squash(`cancel ${cardId}`);
	return sentences(text).some((sentence) => !sentence.question && new RegExp(`(?<![a-z0-9-])${escapeRegExp(phrase)}(?![a-z0-9-])`).test(squash(sentence.text)));
}

/**
 * The deprecated `--user-said "<words>"`: finds the user's recorded message that holds those words (whole, squashed, case-insensitive), the latest of the last 30 minutes
 * in the scope. -> its id, or why none. Only the ledger is read: text a caller quotes proves nothing by itself.
 */
export function resolveUserSaid(runtime: string, scope: string | null, words: string, now: Date = new Date()): { ok: true; id: string } | { ok: false; reason: string } {
	const needle = squash(words);
	if (!needle) return { ok: false, reason: '--user-said is empty' };
	const since = new Date(now.getTime() - USER_WORDS_MAX_AGE_MS).toISOString();
	const match = userMessagesSince(runtime, scope, since).reverse().find((one) => squash(one.text).includes(needle));
	if (!match) return { ok: false, reason: `no message of the user in the last 30 minutes holds those words (only what the dashboard recorded counts, never text a caller quotes): ask the user to type them, then pass the message id with --user-msg <id>` };
	return { ok: true, id: match.id };
}

/**
 * The older word checks (a ticket decided in chat, a card answered in chat, an add-on switch) on a recorded message: the same `userSaid` rules (a negation, an injected block,
 * a missing id, words too short) applied to the message's text as if it were the only typed prompt, with `words` the part of it the caller quotes (the whole text when omitted).
 */
export function recordedWordsProblem(message: UserMessage, words: string | undefined, after: string, options: UserSaidOptions = {}): string | null {
	const record = { type: 'user', origin: { kind: 'human' }, promptSource: 'typed', timestamp: message.at, message: { role: 'user', content: message.text } };
	const result = userSaid([record], words ?? message.text, after, options);
	return result.ok ? null : result.reason;
}
