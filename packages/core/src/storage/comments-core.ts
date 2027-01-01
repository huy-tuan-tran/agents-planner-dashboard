// Pure helpers shared by apps/server/server.ts and comments.ts: no I/O, no globals.
// comments.jsonl is append-only; a comment's status is derived by folding
// later {type:'resolve'} records onto earlier {type:'comment'} records.

import type { Comment, CommentOutcome, CommentRecord, KnownTargets, ReplyRecord } from '../types/comments.ts';
import type { Finding, StateTask } from '../types/plans.ts';
import { objectFields } from './json-fields.ts';

const TASK_TARGET_RE = /^state:tasks:([A-Za-z0-9._-]{1,64})$/;
const FINDING_TARGET_RE = /^state:findings:(\d{1,4})$/;
// `plan:file` = the whole plan document, `plan:L12` / `plan:L12-18` = source lines of it.
export const PLAN_TARGET_RE = /^plan:(?:(file)|L(\d{1,5})(?:-(\d{1,5}))?)$/;
const PENDING_TARGET_RE = /^pending:([a-z0-9][a-z0-9-]{2,79})$/;
// The old name of a report (reports are docs now): a comment made on one before still names it this way.
const REPORT_TARGET_RE = /^report:([0-9]{8}-[0-9]{4}-[a-z0-9][a-z0-9-]{0,63})$/;
const GLOBAL_TARGET_RE = /^global:([A-Za-z0-9][A-Za-z0-9._-]{0,99}\.(?:md|html))$/;

export const EVIDENCE_MAX_LINES = 5;
export const EVIDENCE_LINE_MAX = 300;
/** How a comment was closed: resolved (default), rejected or followup; 'open' for an open one. */
export const outcomeOf = (comment: Pick<Comment, 'status' | 'outcome'>): CommentOutcome => (comment.status === 'open' ? 'open' : comment.outcome ?? 'resolved');
export const NOTE_TEXT_MAX = 2000;

export function foldComments(raw: string): Comment[] {
	const byId = new Map<string, Comment>();
	for (const line of String(raw).split('\n')) {
		if (!line.trim()) continue;
		let parsed: unknown;
		try {
			parsed = JSON.parse(line);
		} catch {
			continue;
		}
		const record = objectFields(parsed);
		if (!record || typeof record.id !== 'string') continue;
		if (record.type === 'resolve' || record.type === 'reject' || record.type === 'followup') {
			// Three ways to close a comment; `status` stays open|resolved (closed) so filters and counts are unchanged, and
			// `outcome` tells which way (absent = a plain resolve). A resolve may carry `evidence` lines.
			const target = byId.get(record.id);
			if (target) {
				target.status = 'resolved';
				target.resolution = String(record.type === 'reject' ? record.reason || '' : record.note || '');
				target.resolvedBy = typeof record.session === 'string' ? record.session : '';
				delete target.outcome;
				delete target.evidence;
				delete target.followItem;
				if (record.type === 'reject') target.outcome = 'rejected';
				if (record.type === 'followup') {
					target.outcome = 'followup';
					target.followItem = typeof record.item === 'string' ? record.item : '';
				}
				if (record.type === 'resolve' && Array.isArray(record.evidence) && record.evidence.length) target.evidence = record.evidence.filter((line): line is string => typeof line === 'string').slice(0, EVIDENCE_MAX_LINES);
			}
		} else if (record.type === 'edit') {
			// The user changed their comment (text and screenshots); the original line stays in the log.
			const target = byId.get(record.id);
			if (target) {
				if (typeof record.text === 'string') target.text = record.text;
				// Edit lines are written only by the server (POST /api/comments/edit), whose `images` are the comment's screenshot file names.
				if (Array.isArray(record.images)) target.images = record.images as string[];
				target.edited = typeof record.at === 'string' ? record.at : '';
			}
		} else if (record.type === 'reply') {
			// A reply is threaded under its comment and changes nothing else; one whose comment is not in the log is dropped.
			const target = byId.get(record.id);
			if (target && typeof record.text === 'string' && record.text) {
				const replyId = typeof record.replyId === 'string' && record.replyId ? record.replyId : `r_${(target.replies?.length ?? 0) + 1}`;
				(target.replies ??= []).push({ replyId, text: record.text, by: typeof record.by === 'string' ? record.by : '', at: typeof record.at === 'string' ? record.at : '', ...(typeof record.trace === 'string' && record.trace && { trace: record.trace }) });
			}
		} else if (record.type === 'comment') {
			// Comment lines are written only by the server (POST /api/comments), which checks every field before it appends one.
			// A changelog comment and a direct note are records, born closed: nothing waits on them.
			byId.set(record.id, { ...(parsed as CommentRecord), status: record.kind === 'changelog' || record.kind === 'direct' ? 'resolved' : 'open', resolution: '', resolvedBy: '' });
		}
	}
	return [...byId.values()];
}

// A target is a doc file name (`global:<file name>` for a global doc, `report:<id>` the old name of a report), a `state:` key for a task / finding,
// or `pending:<item id>`. `docNames` holds the targets of the docs the page can show, `docIds` the ids `report:<id>` may name.
// Findings carry no ids in state.json, so they are addressed by list index.
export function isKnownTarget(target: unknown, { docNames, docIds = [], taskIds, findingCount, pendingIds = [], planLineCount = 0 }: KnownTargets): boolean {
	if (typeof target !== 'string') return false;
	const planTarget = PLAN_TARGET_RE.exec(target);
	if (planTarget) {
		if (planLineCount <= 0) return false;
		if (planTarget[1]) return true;
		const start = Number(planTarget[2]);
		const end = planTarget[3] ? Number(planTarget[3]) : start;
		return start >= 1 && start <= end && end <= planLineCount;
	}
	const pending = PENDING_TARGET_RE.exec(target);
	if (pending) return pendingIds.includes(pending[1] ?? '');
	const report = REPORT_TARGET_RE.exec(target);
	if (report) return docIds.includes(report[1] ?? '');
	const task = TASK_TARGET_RE.exec(target);
	if (task) return taskIds.includes(task[1] ?? '');
	const finding = FINDING_TARGET_RE.exec(target);
	if (finding) return Number(finding[1]) < findingCount;
	return docNames.includes(target);
}

/** The parts of state.json a target description reads. */
interface TargetState {
	tasks?: readonly Pick<StateTask, 'id' | 'title'>[];
	findings?: readonly Pick<Finding, 'title'>[];
}

export function describeTarget(target: string, state: TargetState, planLines: readonly string[] | null = null): string {
	const planTarget = PLAN_TARGET_RE.exec(target);
	if (planTarget) {
		if (planTarget[1]) return 'the whole plan document';
		const start = Number(planTarget[2]);
		const end = planTarget[3] ? Number(planTarget[3]) : start;
		const text = planLines?.[start - 1]?.trim().slice(0, 100);
		return `plan line${end > start ? `s ${start}-${end}` : ` ${start}`}${text ? `: ${text}` : ''}`;
	}
	if (REPORT_TARGET_RE.test(target)) return `report ${target.slice('report:'.length)}`;
	if (GLOBAL_TARGET_RE.test(target)) return `global doc ${target.slice('global:'.length)}`;
	if (PENDING_TARGET_RE.test(target)) return `pending item ${target.slice('pending:'.length)}`;
	const task = TASK_TARGET_RE.exec(target);
	if (task) {
		const found = (state.tasks ?? []).find((entry) => entry.id === task[1]);
		return found ? `task ${task[1]}: ${found.title}` : `task ${task[1]} (no longer in state.json)`;
	}
	const finding = FINDING_TARGET_RE.exec(target);
	if (finding) {
		const found = (state.findings ?? [])[Number(finding[1])];
		return found ? `finding #${finding[1]}: ${found.title}` : `finding #${finding[1]} (no longer in state.json)`;
	}
	return target;
}

export const REPLY_TEXT_MAX = 4000;

/** A reply under comment `comment`, by `by`; the text is cut to REPLY_TEXT_MAX characters. */
export function replyRecord({ comment, text, by, at, trace }: { comment: string; text: string; by: string; at: string; trace?: string }): ReplyRecord {
	return { type: 'reply', id: comment, replyId: `r_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, text: text.slice(0, REPLY_TEXT_MAX), by, at, ...(trace && { trace }) };
}

/** The "direct" comment the server saves when the user presses Send to agent now: closed at birth, so only the reply thread under it matters. */
export function directNoteComment({ trace, doc, block, quote, whole, row, text, at }: { trace: string; doc: string; block: number; quote: string; whole: boolean; row: number | null; text: string; at: string }): CommentRecord {
	return { type: 'comment', kind: 'direct', id: `c_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, trace, doc, block: whole ? 0 : block, quote: whole ? '' : quote, ...(whole ? { whole: true as const } : {}), ...(row !== null && !whole ? { row } : {}), text, at };
}

/** The changelog comment `pending.ts edit` appends to an edited ask: what changed, by whom, and the note that says why (under the ask's trace). */
export function changelogRecord({ item, trace, session, at, parts, note }: { item: string; trace: string; session: string; at: string; parts: readonly string[]; note: string }): CommentRecord {
	return {
		type: 'comment',
		kind: 'changelog',
		id: `c_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
		trace,
		doc: `pending:${item}`,
		block: 0,
		quote: '',
		whole: true,
		text: `${parts.join(', ')}. ${note}`.slice(0, NOTE_TEXT_MAX),
		at,
		by: session,
	};
}

/**
 * The comments log without the comments on `doc` (an ask card that is deleted for good) and every line that names one of them (an edit, a resolve);
 * `ids` are the removed comments, whose screenshot folders go too. Lines that are not JSON stay as they are.
 */
export function withoutDocComments(raw: string, doc: string): { text: string; ids: string[] } {
	const lines = String(raw).split('\n');
	const ids = new Set<string>();
	for (const line of lines) {
		try {
			const record = objectFields(JSON.parse(line));
			if (record?.type === 'comment' && record.doc === doc && typeof record.id === 'string') ids.add(record.id);
		} catch {
			// not a record
		}
	}
	const kept = lines.filter((line) => {
		try {
			const record = objectFields(JSON.parse(line));
			return !(record && typeof record.id === 'string' && ids.has(record.id));
		} catch {
			return true;
		}
	});
	return { text: kept.join('\n'), ids: [...ids] };
}
