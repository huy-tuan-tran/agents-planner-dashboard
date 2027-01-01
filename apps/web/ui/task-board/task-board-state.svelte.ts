// What the Task board keeps between snapshots (the status pills' last jump), and the actions that open and close the task dialog. The dialog
// itself is `S.taskDialog` (ui/lib/state.svelte.ts): TaskDialog.svelte shows it while it is set.

import { S, currentPlan } from '../lib/state.svelte.ts';
import { errorMessage } from '../lib/format.ts';
import type { TaskDialogInfo } from '../lib/state.svelte.ts';
import type { Task } from '../lib/types.ts';
import { openComposer } from '../comments/comment-state.svelte.ts';
import { live } from '../lib/live.svelte.ts';
import type { JumpMark } from './task-board-view.ts';
import { taskKey, taskTarget } from './task-board-view.ts';
import { url } from '../lib/base.ts';
import { JSON_HEADERS } from '../lib/post.ts';

/** The pills' last jump by status: a pill's title says which task it showed while the count stays the same. */
class BoardJumps {
	marks = $state.raw<Readonly<Record<string, JumpMark | undefined>>>({});

	set(status: string, mark: JumpMark): void {
		this.marks = { ...this.marks, [status]: mark };
	}
}

export const boardJumps = new BoardJumps();

/** Clicking a task opens its detail in the dialog (no composer until you choose to comment). */
export function openTaskDetail(task: Task): void {
	openTaskDialog({ target: taskTarget(task.id), quote: task.title || String(task.id), key: taskKey(task.id), taskId: task.id, mode: 'detail' });
}

/** Opens the dialog on a task. A task's comment button on a task with no comments yet opens straight into the composer. */
export function openTaskDialog(info: TaskDialogInfo): void {
	S.taskDialog = info;
	if (info.mode !== 'detail' && !(live.payload?.comments ?? []).some((comment) => comment.doc === info.target)) openComposer(info.key);
}

/** The dialog closed (Escape, Close, the backdrop): its composer closes with it. */
export function taskDialogClosed(): void {
	if (S.taskDialog && S.composerKey === S.taskDialog.key) S.composerKey = null;
	S.taskDialog = null;
}

// --- the Verify the result button -----------------------------------------------------------------

class VerifyChoiceRequest {
	busy = $state(false);
	error = $state('');
}

export const verifyChoiceRequest = new VerifyChoiceRequest();

/** Verify the result (a click), or Undo (null). The server records it; the next snapshot redraws the button. */
export async function chooseVerify(choice: 'add' | null): Promise<void> {
	verifyChoiceRequest.busy = true;
	verifyChoiceRequest.error = '';
	try {
		const res = await fetch(url('/api/plans/verify-choice'), { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ plan: currentPlan, choice }) });
		if (!res.ok) verifyChoiceRequest.error = ((await res.json().catch(() => ({}))) as { error?: string }).error ?? `request failed (${res.status})`;
	} catch (err) {
		verifyChoiceRequest.error = errorMessage(err);
	} finally {
		verifyChoiceRequest.busy = false;
	}
}
