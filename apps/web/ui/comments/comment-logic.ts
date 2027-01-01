// The comment kit's decisions, with no DOM and no page state: which comments a filter shows, how a comment button is labelled, when Send
// to agent now is offered, what a comment request carries, and the rules for screenshots.

import { pageRefOf } from '../lib/page-ref.ts';
import type { Comment } from '@agent-planner/core/types/comments.ts';
import type { CommentFilter, InboxItem, StatePayload } from '../lib/types.ts';
import { url } from '../lib/base.ts';

export const FILTERS: readonly CommentFilter[] = ['open', 'resolved', 'all'];
export const isCommentFilter = (value: unknown): value is CommentFilter => FILTERS.some((filter) => filter === value);

export function matchesFilter(comment: Pick<Comment, 'status'>, filter: CommentFilter): boolean {
	return filter === 'all' || comment.status === filter;
}

/** The comments whose target starts with `prefix` (`state:tasks:`, `plan:`...). */
export function commentsFor(payload: StatePayload, prefix: string): Comment[] {
	return (payload.comments ?? []).filter((comment) => comment.doc.startsWith(prefix));
}

/** "Comment", "Comment (2)", or the caller's own label with the count. */
export function commentButtonLabel(count: number, labelOverride = ''): string {
	if (labelOverride) return count ? `${labelOverride} (${count})` : labelOverride;
	return count ? `Comment (${count})` : 'Comment';
}

export const commentButtonAriaLabel = (label: string, quote: string, target: string): string => `${label} on ${quote || target}`;

/**
 * Send to agent now types the note into one main session. Not on a global doc, nor on the review item a global doc's comments became
 * (several plans share them, so no one main session is the one to tell), and on a review item only while it is in Pending review.
 */
export function directNoteAllowed(target: string, pending: readonly InboxItem[], brainstormOn = true): boolean {
	const reviewItem = target.startsWith('pending:') ? pending.find((item) => item.id === target.slice('pending:'.length)) : null;
	// On an ask card the note goes to the Brainstorm session, never the main session: with that session's add-on off there is nowhere to send it.
	if (reviewItem?.kind === 'ask' && !brainstormOn) return false;
	return !target.startsWith('global:') && !reviewItem?.shared && (!target.startsWith('pending:') || reviewItem?.status === 'pending');
}

/** The button's label and hover text: on an ask card it says the note goes to the Brainstorm session (and is saved as a comment on the card), elsewhere to the main session. */
export function directNoteButton(target: string, pending: readonly InboxItem[]): { label: string; title: string } {
	const isAskCard = target.startsWith('pending:') && pending.find((item) => item.id === target.slice('pending:'.length))?.kind === 'ask';
	return isAskCard
		? { label: 'Send to Brainstorm', title: "Saves this note as a comment on the card and asks the Brainstorm session about it now (the session starts if it is not running); its reply becomes the card's next answer. It never goes to the main session." }
		: { label: 'Send to agent now', title: 'Types this note into the main session now and saves it as a comment: the answer comes back as a reply under it.' };
}

/** Where a comment points: its target, the block and the quote of it, and (for a comment on one table row or list item) the row. */
export interface CommentPlace {
	target: string;
	block: number;
	quote: string;
	/** A comment on the whole doc or item. */
	whole?: boolean;
	row?: number | null;
}

/** The body of POST /api/comments (with `images`) or /api/comments/direct (without): optional fields only when they apply. */
export function commentRequestBody(plan: string, { target, block, quote, whole = false, row = null }: CommentPlace, text: string, images: readonly string[] = []): Record<string, unknown> {
	return { ...pageRefOf(plan), doc: target, block, quote, text, ...(whole ? { whole: true } : {}), ...(row !== null ? { row } : {}), ...(images.length ? { images } : {}) };
}

export const commentShotUrl = (plan: string, commentId: string, name: string): string => url(`/api/comment-images/${encodeURIComponent(plan)}/${encodeURIComponent(commentId)}/${encodeURIComponent(name)}`);

// --- screenshots -------------------------------------------------------------------

export const IMAGE_TOO_LARGE = 'larger than 5 MB';
export const SHOT_FAILED_MESSAGE = 'a screenshot failed to upload: remove it (x) or try again';
export const IMAGE_TYPES: readonly string[] = ['image/png', 'image/jpeg', 'image/webp'];
export const IMAGE_MAX_BYTES = 5 * 1024 * 1024;
/** The most screenshots one comment takes. */
export const IMAGE_LIMIT = 4;

export const acceptsImage = (type: string): boolean => IMAGE_TYPES.includes(type);

/** The name an attached image shows: its file name, or `screenshot-<n>.<ext>` for a pasted one (browsers name those image.png). */
export function imageName(fileName: string, type: string, position: number): string {
	if (fileName && fileName !== 'image.png') return fileName;
	const subtype = type.split('/')[1] ?? '';
	return `screenshot-${position}.${subtype.replace('jpeg', 'jpg')}`;
}

export function imagesHint(attached: number): string {
	return IMAGE_LIMIT - attached > 0 ? `Paste (Cmd/Ctrl+V) or drop an image here (up to ${IMAGE_LIMIT}, 5 MB each)` : `${IMAGE_LIMIT} screenshots attached (the most one comment takes)`;
}

/** Why a new comment cannot be saved yet, or null when it can. */
export function newCommentProblem(text: string, images: number): string | null {
	return !text && images === 0 ? 'write a comment or attach a screenshot first' : null;
}

/** Why an edited comment cannot be saved, or null when it can. */
export function editProblem(text: string, kept: number, added: number): string | null {
	if (kept + added > IMAGE_LIMIT) return `at most ${IMAGE_LIMIT} screenshots per comment`;
	if (!text && kept + added === 0) return 'a comment needs text or a screenshot';
	return null;
}

/** What happens to a file that was chosen, pasted or dropped as a screenshot: ignored, turned away (the comment is full), or taken. */
export type ImageAdmission = { kind: 'skip' } | { kind: 'full' } | { kind: 'take'; name: string; problem: string | null };

/** `attached` is how many screenshots the comment holds already; a `problem` means the file is kept in the list but marked failed. */
export function admitImage(file: { name: string; type: string; size: number }, attached: number): ImageAdmission {
	if (!acceptsImage(file.type)) return { kind: 'skip' };
	if (attached >= IMAGE_LIMIT) return { kind: 'full' };
	return { kind: 'take', name: imageName(file.name, file.type, attached + 1), problem: file.size > IMAGE_MAX_BYTES ? IMAGE_TOO_LARGE : null };
}

export type ImageState = 'uploading' | 'ready' | 'failed';

/** The line under an attached image's thumbnail. */
export function imageCaption(entry: { name: string; state: ImageState; error: string }): string {
	if (entry.state === 'uploading') return 'uploading...';
	return entry.state === 'failed' ? `failed: ${entry.error}` : entry.name;
}

// --- markup ------------------------------------------------------------------------------

/** The classes of a comment's list item: an editing one looks the same whatever its status. */
export const commentItemClass = (status: Comment['status'], editing: boolean): string => `comment ${editing ? 'is-editing' : `is-${status}`}`;

export const statusPillClass = (status: Comment['status']): string => `pill status-${status === 'open' ? 'waiting' : 'done'}`;

/** An id for one part of a comment form (`textarea`, `note`, `files`...), unique per composer key; keys hold `:` and `.`. */
export const fieldId = (key: string, part: string): string => `comment-${part}-${key.replace(/[^A-Za-z0-9_-]+/g, '-')}`;

export const COMPOSER_NOTE =
	"Add comment: saved to this plan's comments.jsonl and filed for review, the coordinator handles it after Move to pickup. Send to agent now (not on a review item once it left Pending review): types this note into the main session right away and saves it as a comment; the session's answer is a reply under it. On an ask card it is Send to Brainstorm: the note is saved as a comment and the Brainstorm session's answer is a reply under it.";

/** POST /api/comments/direct's reply: how the note reached the main session (routes/terminal.ts, deliveryBody). */
export interface DirectNoteReply {
	state?: string;
	via?: string | null;
}

/**
 * What the page says once Send to agent now returns, from how the note reached the session: taken (in its transcript, or by its chat session),
 * queued (the session is busy and takes it after its current step), or typed but not confirmed. The note is saved as a comment either way (a failed send saves nothing).
 */
export function directNoteText(reply: DirectNoteReply): string {
	const saved = ' (saved as a comment: the reply comes under it)';
	if (reply.state === 'submitted' || reply.state === 'delivered') return `Sent: the main session has it${saved}.`;
	if (reply.state === 'queued') return `Sent: the main session is busy and takes it after its current step${saved}.`;
	if (reply.state === 'stuck-in-input') return `Typed, but it looks stuck in the input box: press Enter in that terminal${saved}.`;
	if (reply.state === 'waiting-on-prompt') return `Typed, but the main session is waiting on a prompt: answer it in its terminal${saved}.`;
	return `Typed into the main session, not confirmed yet: check its terminal${saved}.`;
}

/** Who a reply under a comment is from: the Brainstorm session, or else the main session (its `by` is a session id). */
export function replyAuthorLabel(by: string): string {
	return by === 'brainstorm' ? 'Brainstorm' : 'Main session';
}
