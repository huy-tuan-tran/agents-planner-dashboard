// The rules every driver keeps before a conversation is ended (specs/core/terminal-and-chat.md, "Handoff"): a session is ended only when it
// was asked, has filed its text or stayed idle without filing, and has finished what it was doing; and a text older than the user's last
// message to it is not filed yet. In every doubt the card fails and nothing is cleared.

import { ledgerReadable, ledgerRuntimeFor, userMessagesSince } from '@agent-planner/core/storage/user-messages.ts';
import { handoffIdleMs } from './times.ts';
import type { HandoffOutcome, HandoffStepInput } from './types.ts';

/** What one look at the old session found while its text is awaited. */
export type OldSessionLook = 'idle' | 'busy' | { doubt: string };

const RECORD_UNREADABLE = 'the record of your messages cannot be read, so the text may be out of date';

/** Whether the user wrote to the project's sessions since then. Comments on cards are not messages to a session. */
function userWroteSince(input: HandoffStepInput, since: string): { recordUnreadable: boolean; wrote: boolean } {
	const runtime = ledgerRuntimeFor(input.ctx.dataDir);
	if (!ledgerReadable(runtime, input.card.project)) return { recordUnreadable: true, wrote: false };
	return { recordUnreadable: false, wrote: userMessagesSince(runtime, input.card.project, since).some((message) => message.channel !== 'comment') };
}

/**
 * The old session has not filed yet. `needle` is the message it was asked with, and what proves it got it: a queued one is waited for, and only a session that took it and
 * then stayed idle, with no newer message of the user's, has its text replaced by `fileFacts`, the dashboard's facts.
 */
export function awaitText(input: HandoffStepInput, needle: string, look: OldSessionLook, fileFacts: () => HandoffOutcome): HandoffOutcome {
	const arrival = input.arrival(needle);
	const taken = arrival === 'submitted';
	const quiet = input.idleFor(taken && look === 'idle');
	if (!input.overdue && !input.maxed) return null;
	if (!arrival) return { fail: `the dashboard cannot see that the old session got the message${typeof look === 'object' ? `: ${look.doubt}` : ''}` };
	if (typeof look === 'object') return { fail: `the old session wrote nothing: ${look.doubt}` };
	if (taken && look === 'idle' && quiet >= handoffIdleMs()) {
		const { recordUnreadable, wrote } = userWroteSince(input, input.card.handoff.stepAt);
		if (recordUnreadable) return { fail: RECORD_UNREADABLE };
		if (wrote) return { fail: 'you wrote to the old session after it was asked, and it has not filed its text: the facts alone would leave that out' };
		const doubt = input.unfinished(needle);
		return doubt ? { fail: `the old session wrote nothing: ${doubt.doubt}. ${doubt.next}` } : fileFacts();
	}
	return input.maxed ? { fail: 'the old session wrote nothing within the longest wait, and it did not stay idle' } : null;
}

type EndCheck = { go: boolean; outcome: HandoffOutcome };

/**
 * A message of the user's to the project after the text was filed sends the handoff back to ask the old session again, and so does not knowing
 * when it was filed.
 */
function newerWords(input: HandoffStepInput): EndCheck {
	const { textAt } = input.run;
	const { recordUnreadable, wrote } = userWroteSince(input, textAt ?? '');
	if (recordUnreadable) return { go: false, outcome: { fail: RECORD_UNREADABLE } };
	if (textAt && !wrote) return { go: true, outcome: null };
	input.advance({ type: 'reask' });
	return { go: false, outcome: null };
}

/**
 * Looked at right before the old conversation is ended, filed text or not: `go` when it may be. `needle` is the message the session was asked
 * with; a text filed without it (the command run before the dashboard asked) says nothing about where the session stands.
 */
export function readyToEnd(input: HandoffStepInput, needle: string): EndCheck {
	const words = newerWords(input);
	if (!words.go) return words;
	if (!input.asked(needle)) return { go: false, outcome: { fail: 'the dashboard cannot see that the old session was asked for this text. Press Complete on this card to ask it' } };
	const found = input.unfinished(needle, input.run.textAt);
	return found ? { go: false, outcome: { fail: `the old session is not cleared: ${found.doubt}. ${found.next}` } } : { go: true, outcome: null };
}
