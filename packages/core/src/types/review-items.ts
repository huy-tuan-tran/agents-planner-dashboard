// Review items (the inbox between the main session and the user): one markdown file per item in pending/, pickup/ or done/ of a plan's
// folder (or of the global folder), a small front matter block then the body. The format is in specs/core/data-and-inbox.md "Pending review".

import type { Handoff } from './handoff.ts';
import type { StatusResult } from './results.ts';

/**
 * `question` asks the user, `review` is finished work to look at (old files say `report`), `comments` is a batch of the user's comments,
 * `ticket` asks the user to approve or reject improvement tasks the workflow proposed (only `improve.ts propose` writes one),
 * `summary` is the session summary left when autopilot work stops: to read, never a question, and Complete archives it as read.
 * `ask` is a Brainstorm question: answered read only (`ask.ts answer`), and a task only through `ask.ts transform` (specs/core/data-and-inbox.md, "Brainstorm").
 * `handoff` hands a long-running session over to a fresh one: only its own writer moves it and archives it (specs/core/data-and-inbox.md, "Handoff cards").
 */
export type ItemKind = 'question' | 'review' | 'comments' | 'ticket' | 'summary' | 'ask' | 'handoff';

/**
 * How an item ended: by the user (user-complete, waiting to be archived; user-closed; user-read for a summary; discarded; session-completed), by
 * its creator (withdrawn), by a session (closed, resolved, rejected), by another card (superseded, merged), in chat (answered-in-chat, and for a
 * ticket approved-in-chat or rejected-in-chat), by autopilot, for an ask (transformed, answered-no-task), or for a handoff whose new session
 * picked everything up (handed-over).
 */
export type ItemOutcome =
	| 'user-complete'
	| 'user-closed'
	| 'user-read'
	| 'session-completed'
	| 'discarded'
	| 'withdrawn'
	| 'closed'
	| 'resolved'
	| 'rejected'
	| 'superseded'
	| 'merged'
	| 'answered-in-chat'
	| 'approved-in-chat'
	| 'rejected-in-chat'
	| 'autopilot'
	| 'transformed'
	| 'answered-no-task'
	| 'handed-over';

/** The folder an item is in: pending/ (Pending review), pickup/ (sent to the main session) or done/ (archived). */
export type ItemStatus = 'pending' | 'pickup' | 'done';

/**
 * An item as parseItem reads it. Every front matter field is a string ('' when absent) except `members`.
 * `outcome` is how an archived item ended (an ItemOutcome) or ''.
 */
export interface ReviewItem {
	id: string;
	kind: ItemKind;
	title: string;
	created: string;
	trace: string;
	session: string;
	/** The trace of the work that led to this item (`--from`). */
	from: string;
	/** The id of the earlier item this one follows up. */
	follows: string;
	/** `<plan>:<task>` the item is about. */
	task: string;
	/** The comment group key of a comment batch (see groupOf). */
	group: string;
	/** Comment ids filed into a comment batch. */
	members: string[];
	outcome: string;
	reason: string;
	edited: string;
	/** The commits the item is about: `<sha>..<sha>` or `<sha>,<sha>,...` (`pending.ts --commits`), '' when none. */
	commits: string;
	/** When the uncommitted diff was saved into the item's attachments folder (`pending.ts --worktree`), '' when never. */
	worktree: string;
	/** A ticket only: the ids of the improvement tasks it asks about, on the project that holds it. */
	improves: string[];
	/** The project repo the item's code is in (`pending.ts --repo`): the commits and the uncommitted diff are read there. absent when it names none. */
	repo?: string;
	/** A `summary` only: where the card's window starts (an ISO time), kept so a re-render does not derive it again. absent on a card written before it. */
	windowFrom?: string;
	/** A `summary` only: where its window ends (an ISO time), the time of the trigger that last wrote or updated it. absent on a card written before it. */
	windowTo?: string;
	/** A question only: the `--kind` it was asked with (`pending.ts add question --kind`), kept so the session summary can say a stop kind. absent when none was given or the card is older. */
	questionKind?: string;
	/** A question only: why the autopilot gate left it for the user (the reason `pending.ts add` printed), recorded by the store's `recordWaited`. absent when never recorded. */
	autopilotWaited?: string;
	/** When `autopilotWaited` was recorded (an ISO time). */
	autopilotWaitedAt?: string;
	/** The id of the rule that handed the card to the user (the table in specs/addons/autopilot.md), and the text that matched (a stop word). */
	autopilotWaitedRule?: string;
	autopilotWaitedMatched?: string;
	/** `necessary` (a harness rule requires the user), `needs-check` (the session settles it) or `harness-fail` (a false stop: it needs an improvement ticket). */
	autopilotWaitedVerdict?: string;
	/** Set by `pending.ts verdict`: the session's one line, when it settled, and the improvement ticket a harness-fail was proposed as. */
	autopilotVerdictWhy?: string;
	autopilotVerdictAt?: string;
	autopilotVerdictTicket?: string;
	/** An `ask` only: how many answers `ask.ts answer` appended to the body (only the store's appendAskAnswer changes it). absent when none. */
	answers?: number;
	/** An `ask` only: `<HEAD sha> <digest of the working tree>` recorded when the ask is added (`missing-repo` when its repo is not on disk); `ask.ts answer` and `pending.ts pickup` refuse once the repo differs. */
	askBaseline?: string;
	/** An `ask` only: the task `ask.ts transform` is creating from it (set before the task is written, so the read-only rule is lifted for the task's own writes). */
	askTransform?: string;
	/** An `ask` only: when the card became an ask (its creation, or the user's Move to Brainstorm); `ask.ts answer` counts plan writes under its trace only from then on. */
	becameAskAt?: string;
	/** An `ask` only: when the user pressed Turn into a task on the page (an ISO time), written by the server's `requestAskTransform` only; `ask.ts transform` accepts it, with the matching user trace event, in place of typed words. */
	askTransformRequested?: string;
	/** A `summary` only: when the user pressed Complete session on the page (an ISO time), written by the store's `requestCompleteSession` only; the card stays in Pending review as "Completing session" until `remind.ts --complete-summary` closes it with the result. */
	completeSessionRequested?: string;
	/** An `ask` only: the Brainstorm session asked for this card to be deleted (an ISO time) and the user has not answered: the page shows Confirm delete and Keep. Written by `ask-card.ts delete` without the user's words; the user's click deletes it or clears this. */
	askDeleteRequested?: string;
	/** The Brainstorm session's reason for that delete request, one line. */
	askDeleteReason?: string;
	/** The card's `edited` (else `created`) time when the delete was requested: Confirm delete refuses once the card changed since (the user's click was about the old content). */
	askDeleteStamp?: string;
	/** An `ask` only: `ready` when the discussion is settled and the card can become a task; absent means `open` (still discussed), the default of every ask. Set and cleared by the store's `setAskStatus` only. */
	askStatus?: 'ready' | 'idea' | 'delete-requested';
	/** The status a `delete-requested` card had before the request (`ready` or `idea`; absent means it was open): Keep returns it there. */
	askDeletePrev?: 'ready' | 'idea';
	/** Who set the status (`user`, `main`, `ask-session`: for `delete-requested`, who asked for the delete) and when (an ISO time). absent while open. */
	askStatusBy?: string;
	askStatusAt?: string;
	/** A `handoff` only: the session handed over and the step it is at. absent on a card whose lines were edited into something unreadable. */
	handoff?: Handoff;
	body: string;
}

/** One line of done/index.jsonl: what the Archived list and its search need without opening the card. */
export interface ArchiveEntry {
	id: string;
	title: string;
	kind: string;
	/** An ISO time. */
	archivedAt: string;
	trace: string;
	/** `<plan>:<task>` the card was about, or ''. */
	task: string;
	outcome: string;
	/** The plan or project folder the card belongs to. */
	scope: string;
	/** YYYY-MM: the folder under done/ that holds the card. */
	month: string;
}

/** An item with the folder it was found in (readItem). */
export interface LocatedItem extends ReviewItem {
	status: ItemStatus;
}

/** An item as scan() lists it: done/ items carry when they were archived, and the index adds when it last moved (null without one). */
export interface ScannedItem extends LocatedItem {
	archivedAt?: string;
	movedAt: string | null;
}

/**
 * What buildItem writes. `kind` and `title` are validated there (a legacy `report` kind is written as `review`; an unknown kind or an empty
 * title throws), so they may come straight from a command line.
 */
export interface ItemFields {
	kind: string | undefined;
	title: string | undefined;
	body?: string;
	created?: string;
	trace?: string;
	session?: string;
	from?: string;
	group?: string;
	members?: readonly string[];
	outcome?: string;
	reason?: string;
	edited?: string;
	follows?: string;
	task?: string;
	commits?: string;
	worktree?: string;
	improves?: readonly string[];
	repo?: string;
	windowFrom?: string;
	windowTo?: string;
	autopilotWaited?: string;
	autopilotWaitedAt?: string;
	autopilotWaitedRule?: string;
	autopilotWaitedMatched?: string;
	autopilotWaitedVerdict?: string;
	autopilotVerdictWhy?: string;
	autopilotVerdictAt?: string;
	autopilotVerdictTicket?: string;
	questionKind?: string;
	answers?: number;
	askBaseline?: string;
	askTransform?: string;
	/** An `ask` only: when the card became an ask (its creation, or the user's Move to Brainstorm); `ask.ts answer` counts plan writes under its trace only from then on. */
	becameAskAt?: string;
	askTransformRequested?: string;
	completeSessionRequested?: string;
	askDeleteRequested?: string;
	askDeleteReason?: string;
	/** The card's `edited` (else `created`) time when the delete was requested: Confirm delete refuses once the card changed since (the user's click was about the old content). */
	askDeleteStamp?: string;
	askDeletePrev?: string;
	askStatus?: string;
	askStatusBy?: string;
	askStatusAt?: string;
	handoff?: Handoff;
}

/** What addItem takes: the new item's front matter and body (it is created now, in pending/). */
export type NewItem = Pick<ItemFields, 'kind' | 'title' | 'body' | 'trace' | 'session' | 'from' | 'follows' | 'group' | 'members' | 'task' | 'commits' | 'worktree' | 'improves' | 'repo' | 'windowFrom' | 'windowTo' | 'questionKind' | 'handoff'>;

// --- the pending store (packages/core/src/storage/pending-store.ts) --------------------------------------------------------

/** A value a SQLite statement takes as a parameter. */
export type SqlValue = string | number | bigint | boolean | null;

/** The SQLite surface the store uses (statements take their parameters as one array); tests inject a stand-in. Rows come back unchecked. */
export interface SqliteIndex {
	exec(sql: string): unknown;
	get(sql: string, params?: SqlValue[]): unknown;
	all(sql: string, params?: SqlValue[]): unknown[];
	run(sql: string, params?: SqlValue[]): unknown;
	close(): void;
}

export interface PendingStoreOptions {
	/** The folder that holds pending/, pickup/ and done/ (created when missing). */
	root: string;
	/** The SQLite index file. Not opened when `useDb` is false or `database` is given. */
	dbPath?: string;
	/** false (the CLIs): no SQLite at all, so only the long-running server ever writes the database. */
	useDb?: boolean;
	database?: SqliteIndex;
	/** true (the server's start): flat done/<id>.md cards are moved into done/YYYY-MM/ and indexed first; idempotent and logged. */
	migrateArchive?: boolean;
}

/** The fields the store's archive and discard moves report back (for the trace event and the comment cleanup). */
export interface ArchivedItemInfo {
	id: string;
	kind: ItemKind;
	title: string;
	trace: string;
	members: string[];
	group: string;
}

export type MoveResult = StatusResult<{ id: string; at: string }>;
export type ReviewMoveResult = StatusResult<{ id: string; at: string; from: 'pickup' | 'done' }>;
export type CompleteResult = StatusResult<{ id: string; kind: ItemKind; title: string; trace: string }>;
export type DiscardResult = StatusResult<ArchivedItemInfo & { at: string }>;
export type ArchiveResult = StatusResult<ArchivedItemInfo>;
/** deleteAsk: the ask that was removed for good. */
export type DeleteAskResult = StatusResult<{ id: string; title: string; trace: string }>;
export type MarkDoneResult = StatusResult<{ id: string }>;
export type EditPendingResult = StatusResult<{ id: string; edited: string; item: ReviewItem }>;

/**
 * The inbox of one plan (createPendingStore). Each move takes an id as given by a request or a command line: anything that is not an item id is
 * refused with status 400, a missing item with 404, and a move that would replace a file with 409.
 */
export interface PendingStore {
	/** Every item of the three folders, with its folder as `status`. */
	/** The live items (pending/ and pickup/) only: a refresh never reads the archive. */
	scan(): ScannedItem[];
	/** The live items plus the archived cards `keep` accepts, chosen by their index entry (all of them without `keep`: reads every card, so only for a one-off need). */
	scanWithArchive(keep?: (entry: ArchiveEntry) => boolean): ScannedItem[];
	/** A page of the archive, newest first, narrowed by a text over the index. */
	/** The index entries matching a text, newest first; no card is read. */
	archiveMatches(query?: string): ArchiveEntry[];
	/** The cards of index entries, parsed from their files. */
	archiveCards(entries: readonly ArchiveEntry[]): ScannedItem[];
	archivePage(options?: { offset?: number; limit?: number; query?: string }): { total: number; items: ScannedItem[] };
	/** How many cards are archived, from the index. */
	archivedCount(): number;
	/** One item wherever it is now, or null. */
	readItem(id: unknown): LocatedItem | null;
	/** Rewrites title, body or members of an item still in pending/ (a comment batch gaining comments). false when it is not there or too big. */
	updatePendingItem(id: unknown, change: { title?: string; body?: string; members?: readonly string[] }): boolean;
	/** The creator edits an item still in pending/; `requireSession` refuses another session's item with 403, too big is 413. */
	editPending(id: unknown, change?: { title?: string; body?: string; commits?: string; worktree?: string; repo?: string; windowFrom?: string; windowTo?: string; requireSession?: string; now?: Date }): EditPendingResult;
	/** Writes the reason the autopilot gate left a question card for the user into its front matter (`autopilotWaited`, `autopilotWaitedAt`), in place and without an `edited` stamp; false when it is not in pending/. */
	recordWaited(id: unknown, reason: string, at?: Date, facts?: { rule?: string; verdict?: string; matched?: string }): boolean;
	/** Settles a `needs-check` wait: the verdict (`necessary` or `harness-fail`), the session's one line and, for a harness-fail, the ticket once proposed. */
	recordVerdict(id: unknown, verdict: 'necessary' | 'harness-fail', why: string, options?: { ticket?: string; at?: Date }): boolean;
	/** pending/ -> done/ with outcome `discarded` (the user's Discard), or `withdrawn` with a reason (the creator's withdraw). */
	discard(id: unknown, options?: { outcome?: string; reason?: string; requireSession?: string }): DiscardResult;
	moveToPickup(id: unknown): MoveResult;
	/** The user's Complete: to pickup/ (when still pending) and marked `outcome: user-complete` with the note as reason. */
	completeByUser(id: unknown, options?: { note?: string }): CompleteResult;
	/** The user's Complete on a `summary`: pending/ or pickup/ -> done/ at once with outcome `user-read` and the note as reason; any other kind is refused with 400. */
	markRead(id: unknown, options?: { note?: string }): ArchiveResult;
	/** The user's Complete session on a summary card: stamps `completeSessionRequested` (the card stays where it is). 404 no such item, 400 not a summary, 409 already requested or archived. */
	requestCompleteSession(id: unknown): StatusResult<{ id: string; title: string; trace: string; at: string }>;
	/** `remind.ts --complete-summary`: archives a summary card whose Complete session was pressed as `session-completed`, with `result` appended to its body as a Results section. 400 not a summary, 409 no click recorded. */
	completeSummary(id: unknown, options: { result: string }): ArchiveResult;
	/** Undo: pickup/ or done/ -> pending/; `from` says which folder it came back from. */
	moveToReview(id: unknown): ReviewMoveResult;
	/** A `handoff` card in pending/: writes its new fields and, when given, its body. false when it is not there, is no handoff or would be too big. */
	updateHandoff(id: unknown, change: { handoff: Handoff; body?: string }): boolean;
	/** pending/ -> done/ with outcome `handed-over` and the finished `handoff` fields: the one way a handoff card is archived by the dashboard. */
	archiveHandoff(id: unknown, change: { handoff: Handoff; reason: string }): ArchiveResult;
	/** pickup/ -> done/ unchanged. */
	markDone(id: unknown): MarkDoneResult;
	/** pickup/ -> done/ recording how it ended and why. */
	archiveAs(id: unknown, options: { outcome: string; reason?: string }): ArchiveResult;
	/**
	 * pending/ -> done/ for a ticket only, with outcome `approved-in-chat` or `rejected-in-chat` and the user's words as the reason: the one way an
	 * agent archives a ticket that is still waiting (`improve.ts approve|reject --user-msg`, which checked the words first). Any other kind or
	 * outcome is refused with 400.
	 */
	archiveTicketInChat(id: unknown, options: { outcome: string; reason: string }): ArchiveResult;
	/** An ask still in pending/ or pickup/: appends one answer block to its body (never edits earlier text) and counts it. Refused with 404 (not live), 400 (not an ask) or 413 (too big). */
	appendAskAnswer(id: unknown, block: string): StatusResult<{ id: string; answers: number }>;
	/**
	 * Removes an ask for good (no archive entry, no done file): only a kind `ask` waiting in Pending review or in pickup after the user's Complete. An ask in pickup
	 * for a Turn into a task request and an archived one are refused, so only `ask.ts transform` ever archives an ask. Its comments go with `deleteAskCard`.
	 */
	deleteAsk(id: unknown): DeleteAskResult;
	/** The Brainstorm session's delete request on a live ask waiting in Pending review (`reason` empty clears it): the card is not deleted, the page asks the user. */
	requestAskDelete(id: unknown, reason: string, by?: string): StatusResult<{ id: string; title: string; trace: string }>;
	restampAskDelete(id: unknown): StatusResult<{ id: string; title: string; trace: string }>;
	/** An ask still in pending/ or pickup/: records `askBaseline` once (the first call wins) or `askTransform`. false when it is not a live ask. */
	recordAsk(id: unknown, change: { baseline?: string; transform?: string | null }): boolean;
	/** The user's Turn into a task on a live ask: stamps `askTransformRequested` and moves it from pending/ to pickup/ (already in pickup: only stamps). Refused with 404 (not live), 400 (not an ask) or 409 (a request is already recorded). */
	requestAskTransform(id: unknown): StatusResult<{ id: string; title: string; trace: string; at: string }>;
	/** A live ask (pending/ or pickup/) -> done/ with the outcome and reason (`transformed`, `answered-no-task`). Refused with 400 for any other kind. */
	archiveAsk(id: unknown, options: { outcome: string; reason: string }): ArchiveResult;
	/** A live ask in pending/ (an ask in pickup waits for a Turn into a task and is refused with 409): `ready` marks the discussion settled (who, when), `open` clears it. Refused with 404 (not live) or 400 (not an ask). `changed` is false when the ask already had that status. */
	setAskStatus(id: unknown, change: { status: 'open' | 'ready' | 'idea'; by: string; userWords?: boolean }): StatusResult<{ id: string; title: string; trace: string; changed: boolean }>;
	/** A question or review waiting in pending/ becomes an `ask`: same file, id, trace and comments. Refused with 404, 409 (not in pending/) or 400 (another kind). */
	convertToAsk(id: unknown): StatusResult<{ id: string; title: string; trace: string }>;
	/** Writes a new item into pending/ and returns its id. Throws when the kind, title or size is refused or no free id is left. */
	addItem(item: NewItem): string;
	close(): void;
	pendingDir: string;
	pickupDir: string;
	doneDir: string;
}
