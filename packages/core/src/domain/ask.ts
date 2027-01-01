// A Brainstorm ask (item kind `ask`): the state it is in, how it ends and what an answer looks like. The behaviour is in
// specs/core/data-and-inbox.md, "Brainstorm". Pure: the page, the CLI and the server all read an ask's state from here.

export { BASELINE_STATUS_UNKNOWN, askTransformMarker, isPartialBaseline, isUnreadBaseline } from '../storage/ask-marks.ts';
import type { ReviewItem } from '../types/review-items.ts';

/**
 * The states of an ask: `open` (still being discussed, the default), `ready` (the discussion is settled, the card can become a task) or `idea` (a wishlist idea, parked: not discussed and never a task until the user moves it to open) while live, then
 * `transformed` | `closed`. Whether it has answers is content (`answers`), not a state.
 */
export type AskState = 'open' | 'ready' | 'idea' | 'delete-requested' | 'transformed' | 'closed';

/** The statuses a live ask has, and the words the page shows for them. `delete-requested`: the Brainstorm session asked for a delete the user has not answered (Confirm delete or Keep). */
export const ASK_STATUS_LABEL = { open: 'Open', ready: 'Ready to task', idea: 'Idea', 'delete-requested': 'Delete requested' } as const;
/** The refusal of a ready attempt without the user's click or words. */
/** The Brainstorm session's own tool (`ask-card.ts ready`) keeps the exact phrase: its words gate is strict, the user's plain typed words are for `ask.ts`. */
export const askReadyRefusalStrict = (id: string): string => `only the user's click or words mark a card ready: ask the user to type \`ready ${id}\` (or \`mark ${id} ready\`, or the short id) or press Mark ready, then pass the id of their message with --user-msg <id>`;
export const askReadyRefusal = (id: string): string => `only the user's click or typed words mark a card ready: they press Mark ready, or type words that ask for it (the exact phrase \`ready ${id}\`, \`mark ${id} ready\` or the short id always works; if you are not sure which cards they meant, ask them in chat first), then pass the id of their message with --user-msg <id>`;
/** The refusal of an idea attempt without the user's words. */
export const askIdeaRefusal = (id: string, to: 'idea' | 'open' = 'idea'): string => `only the user's typed words move a card ${to === 'idea' ? 'to' : 'from'} idea: they type words that ask for it (the exact phrase \`mark ${id} ${to}\`, \`${to} ${id}\` or the short id always works; if you are not sure which cards they meant, ask them in chat first), then pass the id of their message with --user-msg <id>`;
/** The refusal of a ready or transform attempt on an idea card. */
export const askIsIdeaRefusal = (id: string): string => `ask ${id} is an idea (parked, not discussed): move it to open first with ask.ts open ${id}, on the user's words`;
/** The trace actions the status changes record. */
export const ASK_READY_ACTION = 'ask.ready';
export const ASK_REOPEN_ACTION = 'ask.reopen';
export const ASK_IDEA_ACTION = 'ask.idea';
export const ASK_OPEN_ACTION = 'ask.open';

/** How an ask ends: made a task by `ask.ts transform` (reason: the task id), or closed with no task (`ask.ts close`, the user's Complete). */
export const ASK_TRANSFORMED_OUTCOME = 'transformed';
export const ASK_CLOSED_OUTCOME = 'answered-no-task';
export const ASK_CLOSED_REASON = 'answered, no task';

/** How many asks a page may hold live (pending or picked up): the page's add route refuses past it. */
export const ASK_LIVE_MAX = 100;
/** The longest question the page adds, in characters. */
export const ASK_QUESTION_MAX = 4000;
/** The longest answer `ask.ts answer` appends, in characters. */
export const ASK_ANSWER_MAX = 20000;

type AskFields = Pick<ReviewItem, 'outcome'> & { status?: string; askStatus?: string | undefined };

/** The state of an ask, from where it is, how it ended and whether it was marked ready to task. */
export function askState(item: AskFields): AskState {
	if (item.status === 'done') return item.outcome === ASK_TRANSFORMED_OUTCOME ? 'transformed' : 'closed';
	return item.askStatus === 'delete-requested' ? 'delete-requested' : item.askStatus === 'ready' ? 'ready' : item.askStatus === 'idea' ? 'idea' : 'open';
}

/** The label the page shows for an archived ask: "transformed -> <task>" or "answered, no task". */
export function askEndLabel(item: Pick<ReviewItem, 'outcome' | 'reason'>): string {
	if (item.outcome === ASK_TRANSFORMED_OUTCOME) return `transformed -> ${item.reason}`;
	if (item.outcome === ASK_CLOSED_OUTCOME) return ASK_CLOSED_REASON;
	return item.outcome || 'closed';
}

/**
 * A reply (the Brainstorm session's, or `ask.ts answer`'s) made safe to sit in the body: a line that looks like an answer heading (`## Answer 2 (`, any heading
 * level) or a `---` rule is indented four spaces, so it is code in the Markdown reader and can neither forge an answer block nor end the question
 * early (`questionOf`). Nothing else is changed.
 */
export const frameReply = (text: string): string => text.replace(/^(?=(?:#{1,6}[ \t]*Answer \d+ \(|---[ \t]*$))/gm, '    ');

/** `text` cut to at most `maxBytes` UTF-8 bytes, never through a character. */
export function clipToBytes(text: string, maxBytes: number): string {
	if (maxBytes <= 0) return '';
	const bytes = new TextEncoder().encode(text);
	if (bytes.length <= maxBytes) return text;
	return new TextDecoder().decode(bytes.subarray(0, maxBytes)).replace(/\uFFFD+$/, '');
}

/** The block `ask.ts answer` appends: its number, when and which session answered, then the text, framed (`frameReply`). */
export function answerBlock({ number, at, session, text }: { number: number; at: string; session: string; text: string }): string {
	return `## Answer ${number} (${at}, session ${session.slice(0, 8)})\n\n${frameReply(text.trim())}`;
}

/** The question of an ask: its body before the first appended answer. */
export function questionOf(body: string): string {
	const at = body.search(/^## Answer 1 \(/m);
	return (at === -1 ? body : body.slice(0, at)).trim();
}

/** The title of an ask added from a question's text: its first line, one line, at most 100 characters. */
export function askTitle(question: string): string {
	const first = question.split('\n').map((line) => line.replace(/^#+\s*/, '').replace(/\s+/g, ' ').trim()).find(Boolean) ?? '';
	return first.length > 100 ? `${first.slice(0, 97)}...` : first;
}

/** The phrase the page shows and the user says, in the session, to turn an ask into a task: it holds the ask's own id. */
export const askTransformPhrase = (id: string): string => `turn ${id} into a task`;

/** How long a transform marker lifts the read-only rule: `ask.ts transform` creates its task within seconds. */
export const ASK_TRANSFORM_MARKER_MS = 2 * 60 * 1000;

/** The task a marker names while it is fresh (under 2 minutes old), or null: a stale or unreadable marker lifts nothing. */
export function askTransformTask(marker: string | undefined, now: Date = new Date()): string | null {
	const at = (marker ?? '').indexOf(':');
	if (at <= 0) return null;
	const age = now.getTime() - Date.parse(marker?.slice(at + 1) ?? '');
	return Number.isFinite(age) && age >= 0 && age < ASK_TRANSFORM_MARKER_MS ? (marker ?? '').slice(0, at) : null;
}

/** The trace action the server records, actor `user`, when the user presses Turn into a task: its detail starts with the time stamped on the card. */
export const ASK_TRANSFORM_REQUEST_ACTION = 'ask.transform.request';

/**
 * True when the card's `askTransformRequested` stamp is backed by the server's user trace line for this ask: the same time at the start of the detail.
 * Cooperative: an agent can write both in its own data folder, the class of `pending.ts answered`.
 */
export function transformRequestBacked(item: Pick<ReviewItem, 'id' | 'askTransformRequested'>, events: readonly { actor: string; action: string; target: string; detail?: string | undefined }[]): boolean {
	const at = item.askTransformRequested;
	if (!at) return false;
	return events.some((event) => event.actor === 'user' && event.action === ASK_TRANSFORM_REQUEST_ACTION && event.target === `pending:${item.id}` && (event.detail ?? '').startsWith(`${at} `));
}

/** The trace actions that are plan.ts or merge.ts writes (anything but `plan.log`, `plan.note`, `plan.rework`): none may run under a live ask's trace. */
export function isPlanWriteAction(action: string): boolean {
	return (action.startsWith('plan.') && !['plan.log', 'plan.note', 'plan.rework'].includes(action)) || action.startsWith('merge.') || action === 'item.merged';
}
