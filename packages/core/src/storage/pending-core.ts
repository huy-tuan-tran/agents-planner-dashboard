// Pure helpers for the pending-review item format (see specs/core/data-and-inbox.md "Pending review").
// An item is one markdown file: a tiny front matter block, then a markdown body.

import { isUnsafeShortName } from './hedge-words.ts';
import type { ItemFields, ItemKind, ReviewItem } from '../types/review-items.ts';
import { splitFrontMatter } from './front-matter.ts';
import { handoffLines, parseHandoff } from './handoff-fields.ts';

export const ITEM_ID_RE = /^[a-z0-9][a-z0-9-]{2,79}$/;
// `comments` = a batch of the user's comments on one document, filed by the dashboard itself.
// `review` = a finished piece of work for the user to look at (it was called `report` before the Reports
// tab existed; old files with `kind: report` still load as `review`).
// `ticket` = the user's approval asked for improvement tasks; only `improve.ts propose` creates one (pending.ts add refuses the kind).
// `ask` = a Brainstorm question: answered read only, a task only through `ask.ts transform` (specs/core/data-and-inbox.md, "Brainstorm").
// `handoff` = a session handing over to a fresh one; only integrations/handoff-write.ts creates, moves and archives it.
// `summary` = the session summary (specs/addons/autopilot.md): autopilot never takes it, and the user's Complete archives it as read.
export const ITEM_KINDS: readonly ItemKind[] = ['question', 'review', 'comments', 'ticket', 'summary', 'ask', 'handoff'];
const LEGACY_KIND: Partial<Record<string, ItemKind>> = { report: 'review' };

export const isItemKind = (value: unknown): value is ItemKind => ITEM_KINDS.some((kind) => kind === value);
export const ITEM_MAX_BYTES = 128 * 1024;

export function slugify(text: unknown): string {
	return String(text)
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '')
		.slice(0, 48);
}

// Id = <yyyymmdd>-<kind>-<slug>: sortable, self-describing, and a valid file stem.
export function makeItemId({ kind, title, now = new Date() }: { kind: string | undefined; title: string | undefined; now?: Date }): string {
	const day = now.toISOString().slice(0, 10).replaceAll('-', '');
	const slug = slugify(title) || 'item';
	// An ask's short id (the slug) is what the user types to name it: never a bare negation, hedge or common word (`not`, `later`, `the`), which would hide a negation or name nothing.
	return `${day}-${kind}-${kind === 'ask' && isUnsafeShortName(slug) ? `${slug}-card` : slug}`;
}

export function buildItem({ kind: rawKind, title, body, created = new Date().toISOString(), trace = '', session = '', from = '', group = '', members = [], outcome = '', reason = '', edited = '', follows = '', task = '', commits = '', worktree = '', improves = [], repo = '', windowFrom = '', windowTo = '', autopilotWaited = '', autopilotWaitedAt = '', autopilotWaitedRule = '', autopilotWaitedMatched = '', autopilotWaitedVerdict = '', autopilotVerdictWhy = '', autopilotVerdictAt = '', autopilotVerdictTicket = '', questionKind = '', answers = 0, askBaseline = '', askTransform = '', becameAskAt = '', askTransformRequested = '', askDeleteRequested = '', askDeleteReason = '', askDeleteStamp = '', askDeletePrev = '', askStatus = '', askStatusBy = '', askStatusAt = '', completeSessionRequested = '', handoff }: ItemFields): string {
	const kind = (rawKind === undefined ? undefined : LEGACY_KIND[rawKind]) ?? rawKind;
	if (!isItemKind(kind)) throw new Error(`kind must be one of ${ITEM_KINDS.join(', ')}`);
	const cleanTitle = String(title ?? '').replace(/\s+/g, ' ').trim();
	if (!cleanTitle) throw new Error('title is required');
	return `---\nkind: ${kind}\ntitle: ${cleanTitle}\ncreated: ${created}\n${trace ? `trace: ${trace}\n` : ''}${session ? `session: ${session}\n` : ''}${from ? `from: ${from}\n` : ''}${follows ? `follows: ${follows}\n` : ''}${task ? `task: ${task}\n` : ''}${commits ? `commits: ${commits}\n` : ''}${worktree ? `worktree: ${worktree}\n` : ''}${repo ? `repo: ${repo}\n` : ''}${windowFrom ? `windowFrom: ${windowFrom}\n` : ''}${windowTo ? `windowTo: ${windowTo}\n` : ''}${questionKind ? `questionKind: ${String(questionKind).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40)}\n` : ''}${autopilotWaited ? `autopilotWaited: ${String(autopilotWaited).replace(/\s+/g, ' ').trim()}\n` : ''}${autopilotWaited && autopilotWaitedAt ? `autopilotWaitedAt: ${autopilotWaitedAt}\n` : ''}${autopilotWaited && autopilotWaitedRule ? `autopilotWaitedRule: ${String(autopilotWaitedRule).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 60)}\n` : ''}${autopilotWaited && autopilotWaitedVerdict ? `autopilotWaitedVerdict: ${String(autopilotWaitedVerdict).replace(/[^a-z-]/g, '').slice(0, 20)}\n` : ''}${autopilotWaited && autopilotWaitedMatched ? `autopilotWaitedMatched: ${String(autopilotWaitedMatched).replace(/\s+/g, ' ').trim().slice(0, 200)}\n` : ''}${autopilotWaited && autopilotVerdictWhy ? `autopilotVerdictWhy: ${String(autopilotVerdictWhy).replace(/\s+/g, ' ').trim().slice(0, 200)}\n` : ''}${autopilotWaited && autopilotVerdictAt ? `autopilotVerdictAt: ${String(autopilotVerdictAt).replace(/[^0-9TZ:.-]/g, '').slice(0, 40)}\n` : ''}${autopilotWaited && autopilotVerdictTicket ? `autopilotVerdictTicket: ${String(autopilotVerdictTicket).replace(/[^A-Za-z0-9._-]/g, '').slice(0, 40)}\n` : ''}${answers > 0 ? `answers: ${Math.floor(answers)}\n` : ''}${askBaseline ? `askBaseline: ${String(askBaseline).replace(/[^A-Za-z0-9 -]/g, '').slice(0, 120)}\n` : ''}${askTransformRequested ? `askTransformRequested: ${String(askTransformRequested).replace(/[^0-9TZ:.-]/g, '').slice(0, 40)}\n` : ''}${askDeleteRequested ? `askDeleteRequested: ${String(askDeleteRequested).replace(/[^0-9TZ:.-]/g, '').slice(0, 40)}\n` : ''}${askDeleteRequested && askDeleteStamp ? `askDeleteStamp: ${String(askDeleteStamp).replace(/[^0-9TZ:.-]/g, '').slice(0, 40)}\n` : ''}${askDeleteRequested && askDeleteReason ? `askDeleteReason: ${String(askDeleteReason).replace(/\s+/g, ' ').trim().slice(0, 200)}\n` : ''}${askDeleteRequested && (askDeletePrev === 'ready' || askDeletePrev === 'idea') ? `askDeletePrev: ${askDeletePrev}\n` : ''}${askStatus === 'ready' || askStatus === 'idea' || askStatus === 'delete-requested' ? `askStatus: ${askStatus}\n${askStatusBy ? `askStatusBy: ${String(askStatusBy).replace(/[^A-Za-z0-9._-]/g, '').slice(0, 40)}\n` : ''}${askStatusAt ? `askStatusAt: ${String(askStatusAt).replace(/[^0-9TZ:.-]/g, '').slice(0, 40)}\n` : ''}` : ''}${completeSessionRequested ? `completeSessionRequested: ${String(completeSessionRequested).replace(/[^0-9TZ:.-]/g, '').slice(0, 40)}\n` : ''}${becameAskAt ? `becameAskAt: ${String(becameAskAt).replace(/[^0-9TZ:.-]/g, '').slice(0, 40)}\n` : ''}${askTransform ? `askTransform: ${String(askTransform).replace(/[^A-Za-z0-9._:-]/g, '').slice(0, 80)}\n` : ''}${improves.length ? `improves: ${improves.join(',')}\n` : ''}${handoff ? handoffLines(handoff) : ''}${group ? `group: ${group}\n` : ''}${members.length ? `members: ${members.join(',')}\n` : ''}${outcome ? `outcome: ${outcome}\n` : ''}${reason ? `reason: ${String(reason).replace(/\s+/g, ' ').trim()}\n` : ''}${edited ? `edited: ${edited}\n` : ''}---\n\n${String(body ?? '').trim()}\n`;
}

const listField = (value: string | undefined): string[] => (value || '').split(',').map((entry) => entry.trim()).filter(Boolean);

export function parseItem(id: string, raw: string): ReviewItem | null {
	const parts = splitFrontMatter(raw);
	if (!parts) return null;
	const { fields, body } = parts;
	const kind = (fields.kind === undefined ? undefined : LEGACY_KIND[fields.kind]) ?? fields.kind;
	if (!isItemKind(kind) || !fields.title) return null;
	const handoff = kind === 'handoff' ? parseHandoff(fields) : null;
	return { id, kind, title: fields.title, created: fields.created || '', trace: fields.trace || '', session: fields.session || '', from: fields.from || '', follows: fields.follows || '', task: fields.task || '', group: fields.group || '', members: listField(fields.members), outcome: fields.outcome || '', reason: fields.reason || '', edited: fields.edited || '', commits: fields.commits || '', worktree: fields.worktree || '', improves: listField(fields.improves), ...(fields.repo ? { repo: fields.repo } : {}), ...(fields.windowFrom ? { windowFrom: fields.windowFrom } : {}), ...(fields.windowTo ? { windowTo: fields.windowTo } : {}), ...(fields.questionKind ? { questionKind: fields.questionKind } : {}), ...(Number(fields.answers) > 0 ? { answers: Number(fields.answers) } : {}), ...(fields.askBaseline ? { askBaseline: fields.askBaseline } : {}), ...(fields.askTransform ? { askTransform: fields.askTransform } : {}), ...(fields.askDeletePrev === 'ready' || fields.askDeletePrev === 'idea' ? { askDeletePrev: fields.askDeletePrev } : {}), ...(fields.askStatus === 'ready' || fields.askStatus === 'idea' || fields.askStatus === 'delete-requested' ? { askStatus: fields.askStatus, ...(fields.askStatusBy ? { askStatusBy: fields.askStatusBy } : {}), ...(fields.askStatusAt ? { askStatusAt: fields.askStatusAt } : {}) } : kind === 'ask' && fields.askDeleteRequested ? { askStatus: 'delete-requested' as const, askStatusAt: fields.askDeleteRequested } : {}), ...(fields.becameAskAt ? { becameAskAt: fields.becameAskAt } : {}), ...(fields.completeSessionRequested ? { completeSessionRequested: fields.completeSessionRequested } : {}), ...(fields.askTransformRequested ? { askTransformRequested: fields.askTransformRequested } : {}), ...(fields.askDeleteRequested ? { askDeleteRequested: fields.askDeleteRequested, ...(fields.askDeleteReason ? { askDeleteReason: fields.askDeleteReason } : {}), ...(fields.askDeleteStamp ? { askDeleteStamp: fields.askDeleteStamp } : {}) } : {}), ...(fields.autopilotWaited ? { autopilotWaited: fields.autopilotWaited, ...(fields.autopilotWaitedAt ? { autopilotWaitedAt: fields.autopilotWaitedAt } : {}), ...(fields.autopilotWaitedRule ? { autopilotWaitedRule: fields.autopilotWaitedRule } : {}), ...(fields.autopilotWaitedVerdict ? { autopilotWaitedVerdict: fields.autopilotWaitedVerdict } : {}), ...(fields.autopilotWaitedMatched ? { autopilotWaitedMatched: fields.autopilotWaitedMatched } : {}), ...(fields.autopilotVerdictWhy ? { autopilotVerdictWhy: fields.autopilotVerdictWhy } : {}), ...(fields.autopilotVerdictAt ? { autopilotVerdictAt: fields.autopilotVerdictAt } : {}), ...(fields.autopilotVerdictTicket ? { autopilotVerdictTicket: fields.autopilotVerdictTicket } : {}) } : {}), ...(handoff ? { handoff } : {}), body };
}
