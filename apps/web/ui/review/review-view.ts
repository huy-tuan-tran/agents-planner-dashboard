// Review's decisions (the right sidebar), with no DOM: how many items wait in each of its four sections and which sections show.

import type { InboxItem, InboxSection, PlanSummary, ProjectSummary, Task } from '../lib/types.ts';
import { improvementLook } from '../task-board/task-board-view.ts';
import { taskHash } from '../tabs/tab-route.ts';
import { url } from '../lib/base.ts';
import { itemKind } from './item-kinds.ts';
import { CAP_QUESTION_TASKS } from '@agent-planner/core/domain/cap-markers.ts';
import { RECOMMENDED_MARK, recommendedRounds } from '@agent-planner/core/domain/question-card.ts';
import { ASK_CLOSED_OUTCOME, ASK_QUESTION_MAX, ASK_TRANSFORMED_OUTCOME, ASK_STATUS_LABEL, askEndLabel, askState, type AskState } from '@agent-planner/core/domain/ask.ts';
import { plural } from '@agent-planner/core/domain/plural.ts';

export interface InboxCounts {
	/** Pending review: a live ask is not in it, it has the Brainstorm section. */
	pending: number;
	/** Only items still waiting for the main session; the ones it is working on have their own section. */
	pickup: number;
	working: number;
	archived: number;
	/** Live asks (in pending/ or pickup/): the Brainstorm section. */
	brainstorm: number;
}

type CountedItem = Pick<InboxItem, 'status' | 'working'> & { kind?: string; askTransformRequested?: string | undefined };

// Brainstorm: cards of kind `ask`, read-only questions that get answers and start no work (specs/core/data-and-inbox.md, "Brainstorm").
// A live ask is listed in Brainstorm and nowhere else, until the user presses Turn into a task: then it is a pickup card (Ready for pickup, or Picked up once a
// session works on it) carrying its request, and leaves Brainstorm. Once archived it is listed in Archived like any card.
export const isAsk = (item: { kind?: string }): boolean => item.kind === 'ask';
export const inBrainstorm = (item: Pick<InboxItem, 'status'> & { kind?: string; askTransformRequested?: string | undefined }): boolean => isAsk(item) && item.status !== 'done' && !item.askTransformRequested;

/** The inbox with Turn into a task applied to ask `id` as the server answered it (`at`: the request's time): the card is in pickup with the stamp, as the next snapshot will show it. */
export function withTransformRequested<Item extends InboxItem>(items: readonly Item[], id: string, at: string): Item[] {
	return items.map((item) => (item.id === id && isAsk(item) && item.status !== 'done' ? { ...item, status: 'pickup' as const, askTransformRequested: at, movedAt: at } : item));
}

export function inboxCounts(items: readonly CountedItem[]): InboxCounts {
	const review = items.filter((item) => !inBrainstorm(item));
	return {
		pending: review.filter((item) => item.status === 'pending').length,
		pickup: review.filter((item) => item.status === 'pickup' && !item.working).length,
		working: review.filter((item) => item.status === 'pickup' && item.working).length,
		archived: items.filter((item) => item.status === 'done').length,
		brainstorm: items.filter(inBrainstorm).length,
	};
}

/** P12c: true while the open detail is a card Pending review lists (a question or review card still pending, not a Brainstorm ask, a doc or a task): the list shows that card as one line (`openInPanelText`) so it is not drawn twice, and the section and its count stay. */
export function detailCoversPending(detail: { type: string; id: string } | null, items: readonly (CountedItem & { id: string })[]): boolean {
	if (!detail || detail.type !== 'review') return false;
	const card = items.find((item) => item.id === detail.id);
	return card !== undefined && !inBrainstorm(card) && card.status === 'pending';
}

/** The one line an opened card is in the list. */
export const openInPanelText = (title: string): string => `Open in the panel: ${title}`;

/** Which list a card is in: `brainstorm` lists the live asks; the review sections never list a live ask. */
/** The Brainstorm panel lists this many asks until Show all. */
export const ASK_PREVIEW = 5;

export type ListLane = 'review' | 'brainstorm';
export function inList(item: CountedItem, status: InboxSection, lane: ListLane = 'review'): boolean {
	if (lane === 'brainstorm') return inBrainstorm(item);
	if (inBrainstorm(item)) return false;
	if (status === 'working') return item.status === 'pickup' && Boolean(item.working);
	if (status === 'pickup') return item.status === 'pickup' && !item.working;
	return item.status === status;
}

/** Sections with nothing in them are not shown (Pending review and Ready for pickup stay: they are where things arrive). */
export const showWorking = (counts: InboxCounts): boolean => counts.working > 0;
export const showArchived = (counts: InboxCounts): boolean => counts.archived > 0;

type AskLike = Pick<InboxItem, 'status' | 'outcome' | 'reason'> & { askStatus?: string | undefined };
export interface AskBadge {
	tag: string;
	/** The ask's state, for `data-ask-state`: open, ready, idea, transformed, closed. */
	state: AskState;
	/** Green for ready to task or a task, amber while it is open, grey when it was dropped. */
	tone: 'answered' | 'unanswered' | 'discarded';
	title: string;
}

/** The badge on an ask card: Open or Ready to task while live; once archived, why (transformed to a task id, answered with no task). */
export function askBadge(item: AskLike): AskBadge {
	const state = askState(item);
	if (state === 'open') return { tag: ASK_STATUS_LABEL.open, state, tone: 'unanswered', title: 'Still being discussed: not finalized.' };
	if (state === 'delete-requested') return { tag: ASK_STATUS_LABEL['delete-requested'], state, tone: 'discarded', title: 'A delete is requested: Confirm delete removes the card for good, Keep returns it to its earlier status. It cannot be marked ready or turned into a task meanwhile.' };
	if (state === 'idea') return { tag: ASK_STATUS_LABEL.idea, state, tone: 'discarded', title: 'A wishlist idea, parked: not being discussed and never a task. The user moves it to open by the CLI when it is time.' };
	if (state === 'ready') return { tag: ASK_STATUS_LABEL.ready, state, tone: 'answered', title: 'The discussion is settled: the card can become a task. Turn into a task is still your click.' };
	if (state === 'transformed') return { tag: askEndLabel(item), state, tone: 'answered', title: `Turned into the task ${item.reason}, on the same trace.` };
	if (item.outcome === ASK_CLOSED_OUTCOME) return { tag: askEndLabel(item), state, tone: 'answered', title: 'Closed without a task.' };
	return { tag: item.outcome || 'closed', state, tone: 'discarded', title: item.reason ? `Closed: ${item.reason}` : 'Closed' };
}

/** An ask whose delete the Brainstorm session requested: it waits for the user's Keep or Confirm delete, so its buttons stay under the row, not in the menu. */
export const askNeedsAnswer = (item: AskLike & { askDeleteRequested?: string | undefined }): boolean => Boolean(item.askDeleteRequested) || askState(item) === 'delete-requested';

/** The live asks with the delete-requested ones first (they wait for the user), then the ready ones, the parked ideas last (each group keeps its order). */
export function readyFirst<T extends AskLike>(items: readonly T[]): T[] {
	return [...items.filter((item) => askState(item) === 'delete-requested'), ...items.filter((item) => askState(item) === 'ready'), ...items.filter((item) => !['ready', 'idea', 'delete-requested'].includes(askState(item))), ...items.filter((item) => askState(item) === 'idea')];
}

export type AskTagState = keyof typeof ASK_STATUS_LABEL;
export const ASK_TAG_ORDER: readonly AskTagState[] = ['open', 'ready', 'idea', 'delete-requested'];

/** The tag pills of the Brainstorm list: one per live status that has cards (a status with none is left out), in a fixed order, each with its card count. */
export function askTagPills(items: readonly AskLike[], keep: readonly string[] = []): { state: AskTagState; label: string; count: number }[] {
	return ASK_TAG_ORDER.map((state) => ({ state, label: ASK_STATUS_LABEL[state], count: items.filter((item) => askState(item) === state).length })).filter((pill) => pill.count > 0 || keep.includes(pill.state));
}

/** The tags that filter now. No saved choice (`null`) means Open only, even with no Open card; a saved choice wins (an explicit empty one shows all), and a saved tag with no cards is ignored. */
export const resolveAskTags = (items: readonly AskLike[], saved: readonly string[] | null): string[] => (saved === null ? ['open'] : effectiveAskTags(items, saved));

/** What the Brainstorm list says when the tags hide every card: the default Open view of a list with no Open card, or a saved selection that matches nothing. */
export const askNoMatchText = (saved: readonly string[] | null, pressed: readonly string[]): string => (saved === null && pressed.length === 1 && pressed[0] === 'open' ? ASK_NO_OPEN_TEXT : ASK_TAGS_NO_MATCH_TEXT);

/** The cards the selected tags keep: none selected keeps every card, otherwise only cards whose status is selected. */
export function filterAsksByTags<T extends AskLike>(items: readonly T[], selected: readonly string[]): T[] {
	return selected.length === 0 ? [...items] : items.filter((item) => selected.includes(askState(item)));
}

/** The saved selection that counts now: a saved tag with no cards has no pill to unpress, so it is ignored (it stays saved and applies again when such a card comes back). */
export const effectiveAskTags = (items: readonly AskLike[], selected: readonly string[]): string[] => selected.filter((tag) => items.some((item) => askState(item) === tag));

/** Toggle one tag in the selection (a new array). */
export const toggleAskTag = (selected: readonly string[], tag: string): string[] => (selected.includes(tag) ? selected.filter((entry) => entry !== tag) : [...selected, tag]);

/** A stored selection read back: only known tags survive, whatever was saved. */
export function parseAskTags(raw: string | null): AskTagState[] {
	return ASK_TAG_ORDER.filter((tag) => (raw ?? '').split(',').includes(tag));
}

/** How many live asks the page lists under the pressed tags: the number "Show all N" counts. Each group is one inbox (the page's own, then each plan's) with its saved selection (`null`: none saved). */
export const askShownCount = (groups: readonly { items: readonly (AskLike & { kind?: string })[]; selected: readonly string[] | null }[]): number =>
	groups.reduce((sum, group) => sum + (({ asks }) => filterAsksByTags(asks, resolveAskTags(asks, group.selected)).length)({ asks: group.items.filter(inBrainstorm) }), 0);

export const ASK_TAGS_NO_MATCH_TEXT = 'No cards match these tags';
export const ASK_NO_OPEN_TEXT = 'No open cards';

/** An ask's own badge replaces the outcome tag (completed by you, archived without an answer) while it is live without an outcome and once it is transformed or closed with no task. */
export const askOwnsTag = (item: Pick<InboxItem, 'status' | 'outcome'> & { kind?: string }): boolean =>
	isAsk(item) && (item.outcome === ASK_TRANSFORMED_OUTCOME || item.outcome === ASK_CLOSED_OUTCOME || (item.status === 'pickup' && !item.outcome));

/** The note on an archived ask. */
export function askArchiveNote(item: AskLike): string {
	if (askState(item) === 'transformed') return `Turned into the task ${item.reason}: the thread went on there, on the same trace.`;
	if (item.outcome === ASK_CLOSED_OUTCOME) {
		const note = /^answered, no task(?:: (.*))?$/s.exec(item.reason ?? '')?.[1];
		return `Answered, no task${note ? `: ${note}` : ''}.`;
	}
	return `Closed${item.outcome ? ` (${item.outcome})` : ''}${item.reason ? `: ${item.reason}` : ''}.`;
}

/** An ask that became a task is not moved back to review: its thread went on as the task. An archived handoff is only a record. */
export const canMoveBackToReview = (item: AskLike & { kind?: string }): boolean => !(isAsk(item) && askState(item) === 'transformed') && item.kind !== 'handoff';

/** Move to Brainstorm: only a question or a review still waiting in Pending review (never a ticket, a summary, a comment batch or an ask). */
export const canMoveToBrainstorm = (item: Pick<InboxItem, 'status'> & { kind?: string }): boolean => item.status === 'pending' && (item.kind === 'question' || item.kind === 'review');

export const MOVE_TO_BRAINSTORM_TEXT = 'Move to Brainstorm? It keeps its comments and trace and becomes an ask: sessions only read and answer it. No session is told.';
export const ASK_READ_ONLY_HINT = 'Read only: answers only. It becomes a task only when you press Turn into a task.';
export const TRANSFORM_ASK_TEXT = 'Turn this ask into a task? It moves to Ready for pickup with your request recorded, the main session is told, and it turns the ask into a task when it picks it up.';
/** What the page says once Turn into a task was pressed (the card is in pickup with the server's stamp). */
export const transformRequestedText = (at: string, sent = false): string => `Turn into a task requested${at ? ` at ${new Date(at).toLocaleString()}` : ''}: ${sent ? 'sent to the main session' : 'waits for the main session, which sees it at its next message'}.`;
export const ASK_EMPTY_TEXT = 'No questions yet. What you ask here is answered read only and starts no work.';
export const ASK_MAX_CHARS = ASK_QUESTION_MAX;

/** The confirm step of Delete on an ask card: it removes the ask and its comments for good (only Turn into a task archives an ask). */
export const ASK_DELETE_CONFIRM = 'Delete this ask for good? Its comments go with it and nothing is archived. (Turn into a task is the one way an ask is kept.)';

/** What an ask card says when the Brainstorm session asked for its deletion (its reason is untrusted text, drawn as text): only the user's click deletes it. */
export const askDeleteRequestText = (reason: string | undefined): string => `Delete requested by the Brainstorm session${reason ? `: ${reason}` : ''}`;

/** Enter in the Ask box submits; Shift+Enter is a newline, an IME composition (isComposing / keyCode 229) keeps its Enter, and blank text never submits. */
export function askEnterSubmits(event: { key: string; shiftKey: boolean; isComposing?: boolean; keyCode?: number }, draft: string, busy: boolean): boolean {
	if (event.key !== 'Enter' || event.shiftKey || event.isComposing || event.keyCode === 229) return false;
	return !busy && draft.trim() !== '';
}

/** What the Ask button sends: the trimmed question, or why not (empty; over the route's 4000 characters). */
export function askQuestionOf(text: string): { question: string } | { error: string } {
	const question = text.trim();
	if (!question) return { error: 'write a question first' };
	if (question.length > ASK_MAX_CHARS) return { error: `a question is at most ${ASK_MAX_CHARS} characters (this one has ${question.length})` };
	return { question };
}

// Improvement tickets (kind `ticket`): the user's Approve is the move to pickup and Reject is Discard, so a ticket has no Complete.
type TicketLike = Pick<InboxItem, 'kind'> & { improves?: readonly string[] };

export const isTicket = (item: Pick<InboxItem, 'kind'>): boolean => item.kind === 'ticket';
export const isSummary = (item: Pick<InboxItem, 'kind'>): boolean => item.kind === 'summary';
export const kindLabel = (item: Pick<InboxItem, 'kind'>): string => itemKind(item).label;
/** The pill's colour key. */
export const kindStatus = (item: Pick<InboxItem, 'kind'>): string => itemKind(item).status;

/** The inbox's kind filter: every item, or only the session summaries. */
export type KindFilter = 'all' | 'summary';
export const KIND_FILTERS: readonly { id: KindFilter; label: string }[] = [{ id: 'all', label: 'All' }, { id: 'summary', label: 'Summaries' }];
export const matchesKindFilter = (item: Pick<InboxItem, 'kind'>, filter: KindFilter): boolean => filter === 'all' || item.kind === filter;
/** The filter bar shows only while the section holds a summary: with none there is nothing to filter. */
export const showKindFilter = (items: readonly Pick<InboxItem, 'kind'>[]): boolean => items.some(isSummary);

export const SUMMARY_COMPLETE_TEXT = 'Mark this summary read? It moves to Archived as read; no session is told.';
export const SUMMARY_READ_NOTICE = 'Marked read. It moved to Archived.';
export const ticketTaskIds = (item: TicketLike): string[] => (isTicket(item) ? [...(item.improves ?? [])] : []);

/**
 * Where a ticket's task ids and its project are: tasks of a ticket are tasks on its project, so their page is the project's Tasks tab.
 * `base` is '' on the project page itself (a hash is enough), the project's path on one of its plans' pages, and null on a plan in no
 * project (nothing to link to).
 */
export function ticketPageBase(onProjectPage: boolean, plans: readonly Pick<PlanSummary, 'id' | 'project'>[], planId: string): string | null {
	if (onProjectPage) return '';
	const project = plans.find((plan) => plan.id === planId)?.project;
	return project ? url(`/project/${encodeURIComponent(project)}`) : null;
}

export interface TicketTaskLink {
	id: string;
	/** null when there is no project page to open it on. */
	href: string | null;
}

export const ticketTaskLinks = (taskIds: readonly string[], base: string | null): TicketTaskLink[] => taskIds.map((id) => ({ id, href: base === null ? null : `${base}${taskHash(id)}` }));

/** A ticket shown on a plan page links to its project's page; null on the project page itself and on a plan in no project. */
export function ticketProjectLink(base: string | null, projects: readonly Pick<ProjectSummary, 'id' | 'title'>[]): { href: string; text: string } | null {
	if (!base) return null;
	const id = decodeURIComponent(base.slice(url('/project/').length));
	return { href: base, text: `Project: ${projects.find((project) => project.id === id)?.title ?? id}` };
}

export const canComplete = (item: Pick<InboxItem, 'kind'> & { outcome?: InboxItem['outcome'] }): boolean => itemKind(item).closable && item.outcome !== 'user-complete';

export const approveConfirmText = (taskIds: readonly string[]): string => `Approve? The project's main session is told to execute ${taskIds.length ? taskIds.join(', ') : 'the improvement tasks'}.`;
/** Approve and Reject (on the sidebar and on the detail page) are for a ticket still in Pending review only. */
export const canDecideTicket = (item: Pick<InboxItem, 'kind' | 'status'>): boolean => isTicket(item) && item.status === 'pending';

/** One improvement task a ticket names, as the detail page shows it. */
export interface TicketTaskContext {
	id: string;
	href: string | null;
	/** False when the page has no row for the id (a plan page does not carry the project's tasks), so only the link shows. */
	known: boolean;
	title: string;
	status: string;
	cause: string;
	source: string;
	rule: string;
	/** Rejected or Approved when the ticket decides how the task shows; '' to use the status's own label. */
	statusText: string;
}

interface ContextTask {
	id: string;
	title?: string;
	status: string;
	improvementState?: string;
	improvement?: { cause: string; source: string; rule: string };
}

/** The ticket's tasks with what the project's task rows say; `tasks` is empty on a plan page, where each id stays a link. */
export function ticketTaskContext(taskIds: readonly string[], tasks: readonly ContextTask[], base: string | null): TicketTaskContext[] {
	return ticketTaskLinks(taskIds, base).map(({ id, href }) => {
		const task = tasks.find((entry) => String(entry.id) === id);
		const look = task ? improvementLook({ status: task.status as Task['status'], improvementState: task.improvementState as Task['improvementState'] }) : null;
		return { id, href, known: Boolean(task), title: task?.title ?? '', status: look?.status ?? task?.status ?? '', statusText: look?.text ?? '', cause: task?.improvement?.cause ?? '', source: task?.improvement?.source ?? '', rule: task?.improvement?.rule ?? '' };
	});
}

export const REJECT_CONFIRM_TEXT ='Reject? The improvement tasks are dropped.';
export const approveNotice = (notified: boolean, notifyError?: string): string => (notified ? 'Approved. The main session was messaged to start the tasks.' : `Approved, but the main session could not be messaged (${notifyError}). It will see the ticket at its next prompt.`);

/**
 * What a Complete gives on a cap question (`--task cap:eval|cap:verify`), shown next to its recommended option: the round count
 * recommendedRounds reads, the same one `plans.ts cap --item` takes, or that it gives none. null for every other card.
 */
export function capCompleteGives(item: Pick<InboxItem, 'kind' | 'task' | 'body'>): string | null {
	if (item.kind !== 'question' || !CAP_QUESTION_TASKS.includes(item.task)) return null;
	const found = recommendedRounds(item.body);
	return found.ok ? `Complete gives ${plural(found.rounds, 'round')}` : 'Complete gives no round count';
}

/** A list item of a card's body that carries the "(recommended)" mark: where capCompleteGives shows. */
export const isRecommendedOption = (parts: readonly { value: string }[]): boolean => parts.map((part) => part.value).join('').includes(RECOMMENDED_MARK);

/** The tooltip of "Send to agent now": for an ask the agent discusses it and answers with ask.ts answer, and the earlier text stays read only. */
export const sendNowTitle = (item: { kind?: string }): string =>
	isAsk(item)
		? "Saves this note as a comment on the ask and asks the Brainstorm session about it now (the session starts if it is not running); its reply becomes the card's next answer. It never goes to the main session."
		: 'Types this note into the main session now (it can then edit this item in place). It is saved as a comment, and the answer comes back as a reply under it.';

interface TransformSnapshots<Payload extends { pending?: readonly InboxItem[] | undefined }, Project extends { planInboxes: readonly { pending: readonly InboxItem[] }[] }> {
	payload: Payload | null;
	project: Project | null;
}

/** The page's two snapshots (the plan's own inbox, and each plan's inbox on a project page) with Turn into a task applied to ask `id`: what the page shows right after the route answers. */
export function afterTransformRequest<Payload extends { pending?: InboxItem[] | undefined }, Project extends { planInboxes: { pending: InboxItem[] }[] }>(snapshots: TransformSnapshots<Payload, Project>, id: string, at: string): TransformSnapshots<Payload, Project> {
	return {
		payload: snapshots.payload ? { ...snapshots.payload, pending: withTransformRequested(snapshots.payload.pending ?? [], id, at) } : null,
		project: snapshots.project ? { ...snapshots.project, planInboxes: snapshots.project.planInboxes.map((inbox) => ({ ...inbox, pending: withTransformRequested(inbox.pending, id, at) })) } : null,
	};
}
