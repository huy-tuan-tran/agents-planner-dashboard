// What the chat says about the harness blocks of a prompt (notice-parse.ts), with no DOM: which segments a row draws, whether it keeps the
// "You" header, and each notice's icon, title, meta line and fold.

import type { ChatTextRow } from '../lib/types.ts';
import { durationLabel, mayHoldNotice, parseNotices, shortId, type NoticeSegment, type TaskNotice } from './notice-parse.ts';

/** A body of more lines than this is drawn folded. */
export const FOLD_LINES = 8;

/** The segments a text row draws: only a user row can hold harness blocks (an assistant reply is its own words); a row with none is one text segment. */
export function rowSegments(row: ChatTextRow): NoticeSegment[] {
	if (row.role !== 'user' || !mayHoldNotice(row.text)) return [{ kind: 'text', text: row.text }];
	const segments = parseNotices(row.text);
	return segments.length ? segments : [{ kind: 'text', text: row.text }];
}

/** The "You" bubble and its header belong to real user words: a row of wrappers only is drawn as notices. */
export const hasUserWords = (segments: readonly NoticeSegment[]): boolean => segments.some((segment) => segment.kind === 'text');

/** The user's own words of a row: its text segments joined, or the whole text when nothing was cut out. */
export const userWords = (segments: readonly NoticeSegment[], whole: string): string => (segments.some((segment) => segment.kind !== 'text') ? segments.flatMap((segment) => (segment.kind === 'text' ? [segment.text.trim()] : [])).join('\n\n') : whole);

export const lineCount = (text: string): number => (text === '' ? 0 : text.split('\n').length);

/** Whether a body is long enough to be drawn folded. */
export const isLong = (text: string, lines = FOLD_LINES): boolean => lineCount(text) > lines;

const TASK_ICON: Record<TaskNotice['status'], string> = { completed: '✓', failed: '✗', running: '…', other: '•' };
export const taskIcon = (task: TaskNotice): string => (task.security && task.status !== 'failed' ? '⚠' : TASK_ICON[task.status]);

/** The title of a task notice: its summary, or what it is when the summary is empty. */
export const taskTitle = (task: TaskNotice): string => task.summary.split('\n')[0]?.trim() || (task.security ? 'Security review' : 'Background task');

/** The small meta line: the short task id and the duration. */
export function taskMeta(task: TaskNotice): string {
	const parts: string[] = [];
	if (task.taskId) parts.push(`task ${shortId(task.taskId)}`);
	if (task.statusText) parts.push(task.statusText);
	if (task.durationMs !== null) parts.push(durationLabel(task.durationMs));
	return parts.join(' · ');
}

/** What a task notice folds away, as labelled sections (empty ones left out); the summary's lines past the first join them. */
export function taskDetails(task: TaskNotice): { label: string; text: string }[] {
	const more = task.summary.split('\n').slice(1).join('\n').trim();
	return [
		{ label: task.security ? 'Findings' : 'Summary', text: more },
		{ label: 'Result', text: task.result },
		{ label: 'Usage', text: task.usage },
		{ label: 'Worktree', text: task.worktree },
	].filter((section) => section.text !== '');
}

export const reminderLabel = 'Harness reminder';
export const hookLabel = (name: string): string => (name === 'Autopilot' || name === 'Dashboard sync' ? name : name ? `Hook: ${name}` : 'Hook output');
export const handbackTitle = (from: string): string => `Report from subagent ${shortId(from) || 'unknown'}`;
export const systemNotificationLabel = 'System notification';
export const commandChip = (name: string, args: string): string => `${name || '/command'}${args ? ` ${args}` : ''}`.trim();

/** The first line of a folded text, cut, so the closed notice still says what it is about. */
export function firstLine(text: string, max = 100): string {
	const line = text.split('\n').find((candidate) => candidate.trim() !== '')?.trim() ?? '';
	return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}
