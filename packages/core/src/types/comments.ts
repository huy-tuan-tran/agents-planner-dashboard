// comments.jsonl: an append-only log of the user's comments and the answers to them. A comment's current state is the fold of every later
// record about it (foldComments). The format is in specs/core/data-and-inbox.md "Comments".

/**
 * A new comment, written by the server (POST /api/comments). `doc` is its target: a doc file name, `global:<file name>`, `report:<id>`,
 * `state:tasks:<task id>`, `state:findings:<index>`, `plan:file` / `plan:L<n>[-<m>]`, or `pending:<item id>`.
 */
export interface CommentRecord {
	type: 'comment';
	id: string;
	/** Absent on comments made before traces existed. */
	trace?: string;
	doc: string;
	/** Which block of the doc (0-based). */
	block?: number;
	/** The text of the block (or the finding's title, the plan line) when the comment was made. */
	quote?: string;
	/** A comment on the whole doc, not one block of it. */
	whole?: true;
	/** Which table row or list item of the block (0-based). */
	row?: number;
	text: string;
	at: string;
	/** Screenshot file names. */
	images?: string[];
	/**
	 * `changelog`: a record `pending.ts edit` writes when an ask is edited. It is never open: no hook, close or count waits on it (foldComments).
	 * `direct`: the user's "Send to agent now" note, saved so the agent's answer can be a reply under it; born closed like a changelog, nothing waits on it.
	 */
	kind?: 'changelog' | 'direct';
	/** A changelog comment: the session that made the change. */
	by?: string;
}

/** The fields every closing record carries (close.ts adds who answered and under which trace). */
interface CloseRecordBase {
	id: string;
	at?: string;
	session?: string;
	trace?: string;
}

/** Resolved, with what was done and up to EVIDENCE_MAX_LINES lines of proof. */
export interface ResolveRecord extends CloseRecordBase {
	type: 'resolve';
	note?: string;
	evidence?: string[];
}

/** Rejected, with why not. */
export interface RejectRecord extends CloseRecordBase {
	type: 'reject';
	reason?: string;
}

/** Answered by another review item that continues the work. */
export interface FollowupRecord extends CloseRecordBase {
	type: 'followup';
	/** The review item id. */
	item?: string;
	note?: string;
}

/** The user changed their comment: the new text and the full list of its screenshots. */
export interface EditRecord {
	type: 'edit';
	id: string;
	text?: string;
	images?: string[];
	at?: string;
}

/** An answer threaded under a comment (the comment's id is `id`): the main session's (`comments.ts reply`) or the Brainstorm session's. It never changes the comment's status. */
export interface ReplyRecord {
	type: 'reply';
	/** The comment it answers. */
	id: string;
	/** This reply's own id. */
	replyId: string;
	text: string;
	/** Who wrote it: `brainstorm`, or the session id of the main session. */
	by: string;
	at: string;
	trace?: string;
}

/** A reply as folded onto its comment (the order of the log). */
export type CommentReply = Omit<ReplyRecord, 'type' | 'id'>;

export type CloseRecord = ResolveRecord | RejectRecord | FollowupRecord;

/** One line of comments.jsonl. */
export type CommentLogRecord = CommentRecord | CloseRecord | EditRecord | ReplyRecord;

/** How a comment was closed: plainly resolved, rejected or answered by a follow-up item; 'open' while it is not. */
export type CommentOutcome = 'open' | 'resolved' | 'rejected' | 'followup';

/**
 * A comment folded with every later record about it (foldComments). `status` stays open | resolved so filters and counts need not know
 * the three ways of closing; `outcome` says which way (absent for a plain resolve).
 */
export interface Comment extends CommentRecord {
	status: 'open' | 'resolved';
	/** The note of a resolve or follow-up, the reason of a reject; '' while open. */
	resolution: string;
	/** The session that closed it, or ''. */
	resolvedBy: string;
	outcome?: 'rejected' | 'followup';
	evidence?: string[];
	/** The review item a follow-up points at. */
	followItem?: string;
	/** When the user last edited it ('' when an edit record had no time). */
	edited?: string;
	/** The replies under it, oldest first (absent when none). */
	replies?: CommentReply[];
}

/** The review item a comment on a document is filed into: its group key (the item's `group` field) and how its title names the document. */
export interface CommentGroup {
	key: string;
	label: string;
}

/** What a comment target is checked against (isKnownTarget): the targets the page can currently show. */
export interface KnownTargets {
	/** Targets of the docs the page shows: file names, or `global:<file name>`. */
	docNames: readonly string[];
	/** Doc ids a `report:<id>` target may name. */
	docIds?: readonly string[];
	taskIds: readonly string[];
	findingCount: number;
	pendingIds?: readonly string[];
	/** Lines of the plan document; 0 when the plan has none. */
	planLineCount?: number;
}
