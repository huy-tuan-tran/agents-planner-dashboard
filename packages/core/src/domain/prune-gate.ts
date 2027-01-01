// The gate on `data.ts prune` (the user, 2026-12-09: "deleting history is always the user's click or words"). A prune that is not a dry run runs only when
// the USER said so: their click on the page's Prune control (the server's guarded, loopback-only POST /api/data/prune, which never reaches this file), or
// their words, cited by the id of a message the dashboard recorded (`--user-msg <id>`, domain/user-words.ts: the one gate), never text a model or a card wrote.
//
// The words rule (exact, fail closed): the cited message is the user's own (chat, terminal or comment, signed in the ledger), at most 30 minutes old and not used
// before for this prune (the gate's claim), at most 600 characters, with no question mark, no negation or hedge, that is exactly `prune <project> older than <N> months`
// (or `month`; "please" before or after, a closing full stop or exclamation mark allowed), with the project's own id and the same N the command was given.

import { negated, userWordsAllow, type UserWordsResult } from './user-words.ts';

const USER_WORDS_MAX_CHARS = 600;

const squash = (text: string): string => text.toLowerCase().replace(/\s+/g, ' ').trim();

/** The sentence a prune is asked with, for the refusal message. */
export const pruneSentence = (project: string, months: number): string => `prune ${project} older than ${months} month${months === 1 ? '' : 's'}`;

/** Whether `message` is exactly the prune sentence for this project and this many months. */
export function pruneWordsAllow(message: string, project: string, months: number): boolean {
	const text = String(message);
	if (text.length === 0 || text.length > USER_WORDS_MAX_CHARS || /[?？]/.test(text) || negated(text)) return false;
	const said = squash(text).replace(/[.!]+$/, '').replace(/^please /, '').replace(/ please$/, '');
	return said === pruneSentence(project.toLowerCase(), months);
}

/**
 * Whether the user's recorded message `msgId` (in the project's ledger scope) allows this prune, and if so claims it for this one prune (action `prune`, card = the
 * project). The refusal names what is missing. `dryRun` checks without claiming.
 */
export function claimPruneWords({ runtime, project, months, msgId, now = new Date(), dryRun = false }: { runtime: string; project: string; months: number; msgId: string; now?: Date; dryRun?: boolean }): UserWordsResult {
	return userWordsAllow({
		runtime,
		scope: project,
		action: 'prune',
		cardId: project,
		msgId,
		now,
		dryRun,
		accept: (message) => (pruneWordsAllow(message.text, project, months) ? null : `message ${msgId} is not exactly \`${pruneSentence(project, months)}\`: ask the user to type that sentence`),
	});
}
