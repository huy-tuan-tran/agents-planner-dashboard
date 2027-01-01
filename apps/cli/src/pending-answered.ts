// `pending.ts answered <id> --user-msg <id>`: the user answered a question or review card in chat, or in a comment on the card, instead of on the page's Complete. The message
// (a chat message m_..., a terminal prompt, or a comment c_... of the user's ON THIS CARD, recorded by the dashboard and cited by its id) is read back from the ledger
// (packages/core/src/domain/user-words.ts, the same check as `improve.ts approve --user-msg`), then the card is archived with outcome answered-in-chat and the words as its
// reason; a cited comment that is still open ends resolved. The rules: specs/core/data-and-inbox.md, "A card answered in chat".

import { commentsOfItem } from '@agent-planner/core/domain/comment-groups.ts';
import { cliCommand } from '@agent-planner/core/domain/commands.ts';
import { appendTraceEvent } from '@agent-planner/core/domain/trace.ts';
import { ANSWERED_IN_CHAT_OUTCOME } from '@agent-planner/core/domain/user-said.ts';
import { recordedWordsProblem, userWordsAllow } from '@agent-planner/core/domain/user-words.ts';
import { dataDir, projectOfScope } from '@agent-planner/core/storage/locations.ts';
import { projectOf } from '@agent-planner/core/storage/membership.ts';
import { ITEM_ID_RE } from '@agent-planner/core/storage/pending-core.ts';
import { createPendingStore } from '@agent-planner/core/storage/pending-store.ts';
import type { LocatedItem } from '@agent-planner/core/types/review-items.ts';
import { CliError, appendCloses, closeEntry, loadComments } from './comment-close.ts';
import type { CallerFlags, CallerIds, requireCaller } from './cli-caller.ts';
import { ASK_FOR_MESSAGE, citedMessageIds, ledgerRuntime } from './user-msg.ts';

export const ANSWERED_USAGE = 'usage: pending.ts answered <id> --user-msg <id of the user\'s recorded message m_..., or of their comment c_... on this card> [--session <id>]   (inherits the trace of the item: no --trace)';
const askOnPage = (planId: string, id: string): string => `ask the user to answer on the page (Complete, or a comment on the card: cite its id, c_..., with --user-msg), or to type their answer in the chat or this session and pass the id of their message with --user-msg <id>; withdraw only a card that a decision made elsewhere settled, not one the user answered: ${cliCommand('pending', planId)} withdraw ${id} --reason "<what settled it>"`;
const COMMENT_ID_RE = /^c_/;

export interface AnsweredInput {
	itemId: string | undefined;
	/** `--user-msg`: the id of the user's recorded message. */
	msg: string | undefined;
	/** `--user-said`, deprecated: words resolved to a recorded message. */
	said: string | undefined;
	commentsPath: string;
	planDir: string;
	planId: string;
	caller: CallerFlags;
	requireCaller: typeof requireCaller;
}

export interface AnsweredItem extends CallerIds {
	item: LocatedItem;
	words: string;
	/** The id of the user's comment on the card that was cited, when one was. */
	comment?: string;
}

/** Why a c_ id the ledger does not know cannot be the user's answer, when the comments file does know it (an agent's or a CLI's comment, or one the dashboard never recorded); undefined when it is no comment of this plan. */
function commentNotRecorded(commentId: string, comments: readonly { id: string; doc: string }[], cardId: string): string | undefined {
	const known = comments.find((comment) => comment.id === commentId);
	if (!known) return undefined;
	return `${commentId} is a comment in the file but the dashboard recorded no words of the user's under that id (an agent's or a CLI's comment never counts, and neither does a comment saved before the dashboard recorded them)${known.doc === `pending:${cardId}` ? '' : `; it is also on ${known.doc}, not on ${cardId}`}`;
}

/** Archives a card the user answered in chat, after checking their recorded message in the ledger. Throws CliError (2 usage, 1 refused). */
export function answerInChat({ itemId, msg, said, commentsPath, planDir, planId, caller, requireCaller }: AnsweredInput): AnsweredItem {
	if (typeof itemId !== 'string' || !ITEM_ID_RE.test(itemId) || (msg === undefined && said === undefined)) throw new CliError(`${ANSWERED_USAGE}\n${ASK_FOR_MESSAGE}`, 2);
	const store = createPendingStore({ root: planDir, useDb: false });
	try {
		const item = store.readItem(itemId);
		if (!item) throw new CliError(`no item "${itemId}" (pending.ts list)`);
		if (item.kind === 'ticket') throw new CliError(`a ticket is decided only by ${cliCommand('improve')} approve|reject <task id | ticket id> --user-msg <id> [--project <id>] --trace <id|new>: ${item.id} stays waiting`);
		if (item.status === 'done') throw new CliError(`${item.id} is already archived${item.outcome ? ` (${item.outcome})` : ''}`);
		if (item.outcome === 'user-complete') throw new CliError(`the user already answered it on the page (Complete${item.reason ? `: ${item.reason}` : ''}): close it with ${cliCommand('pending', planId)} done ${item.id}`);
		const ids = requireCaller(caller, item.trace || undefined, item.id);
		const scope = projectOfScope(planId) || projectOf(dataDir(), planId) || planId;
		const cited = citedMessageIds({ msg, said }, scope);
		if ('error' in cited) throw new CliError(`${cited.error}\n${askOnPage(planId, item.id)}`, 2);
		if (cited.ids.length > 1 && cited.ids.some((one) => COMMENT_ID_RE.test(one))) throw new CliError(`cite one id when it is a comment (${cited.ids.join(', ')}): pass the user's comment c_... alone, or their message m_... alone\n${askOnPage(planId, item.id)}`, 2);
		let words = '';
		let citedComment = '';
		let problem = '';
		const comments = loadComments(commentsPath);
		let acceptedId = '';
		const check = (msgId: string, dryRun: boolean) =>
			userWordsAllow({
				dryRun,
				runtime: ledgerRuntime(planDir),
				scope,
				action: 'answered',
				cardId: item.id,
				msgId,
				after: item.created,
				accept: (message) => (message.channel === 'comment' && message.doc !== `pending:${item.id}`
					? `${msgId} is a comment of the user's on another ${message.doc?.startsWith('pending:') ? 'card' : 'place'} (${message.doc ?? 'unknown'}), not on ${item.id}: only their words on this card, or in the chat, answer it`
					: recordedWordsProblem(message, undefined, item.created, { subject: 'card' })),
			});
		for (const msgId of cited.ids) {
			const allowed = check(msgId, true);
			if (allowed.ok) {
				acceptedId = msgId;
				words = allowed.message.text.replace(/\s+/g, ' ').trim().slice(0, 300);
				if (allowed.message.channel === 'comment') citedComment = msgId;
				break;
			}
			problem = COMMENT_ID_RE.test(msgId) && /^no message c_/.test(allowed.reason) ? commentNotRecorded(msgId, comments, item.id) ?? allowed.reason : allowed.reason;
		}
		if (!words) throw new CliError(`${problem}\n${askOnPage(planId, item.id)}`);
		// Only after the citation is accepted: the one comment it names (the user's, on this card) is closed by this command, so it is not one of the comments to answer first.
		if (item.status === 'pickup') {
			const open = commentsOfItem(comments, item).filter((comment) => comment.status === 'open' && comment.id !== citedComment);
			if (open.length) throw new CliError(`${open.length} comment${open.length === 1 ? ' is' : 's are'} still open on ${item.id}: ${open.map((comment) => comment.id).join(', ')}\nAnswer each first: close.ts resolve|reject|followup <comment id> ...`);
		}
		// The citation is claimed (used once) only now that nothing else blocks the card.
		const claimed = check(acceptedId, false);
		if (!claimed.ok) throw new CliError(`${claimed.reason}\n${askOnPage(planId, item.id)}`);
		const archived = item.status === 'pending' ? store.discard(item.id, { outcome: ANSWERED_IN_CHAT_OUTCOME, reason: words }) : store.archiveAs(item.id, { outcome: ANSWERED_IN_CHAT_OUTCOME, reason: words });
		if (!archived.ok) throw new CliError(archived.error);
		appendTraceEvent(planDir, { trace: ids.trace, plan: planId, actor: 'agent', session: ids.session, action: 'item.answered', target: `pending:${item.id}`, detail: `${citedComment ? `comment ${citedComment}: ` : ''}${words}`.slice(0, 190) });
		// The user's own comment that answered the card ends resolved (a direct note is born resolved already), so no comment is left open on an archived card.
		const open = comments.find((comment) => comment.id === citedComment && comment.status === 'open');
		if (open) appendCloses({ commentsPath, traceRoot: planDir, planId, entries: [{ ...closeEntry('resolve', { comment: open, note: 'the card is answered by this comment (pending.ts answered)' }), ...ids }] });
		return { item, words, ...(citedComment && { comment: citedComment }), ...ids };
	} finally {
		store.close();
	}
}
