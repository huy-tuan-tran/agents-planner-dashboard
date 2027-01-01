<script lang="ts">
	// A task's dialog: its detail (clicking a task) and its comments with the composer (its comment button). The task board is too narrow for
	// comment threads, so they open here. It shows while `S.taskDialog` is set; closing it (Escape, Close, the backdrop) clears that.
	import { tick } from 'svelte';
	import { live } from '../lib/live.svelte.ts';
	import { PHASE_ORDER, S, STATUS_LABEL, docKey, pageId } from '../lib/state.svelte.ts';
	import { AutopilotTrailSection, autopilotOn } from '../addons/installed.ts';
	import CommentButton from '../comments/CommentButton.svelte';
	import CommentThread from '../comments/CommentThread.svelte';
	import { matchesFilter } from '../comments/comment-logic.ts';
	import { openTaskDetail, taskDialogClosed } from './task-board-state.svelte.ts';
	import { dialogTitle, taskDetail } from './task-board-view.ts';
	import type { BoardLabels } from './task-board-view.ts';

	const labels: BoardLabels = { status: STATUS_LABEL, phaseOrder: PHASE_ORDER };
	const info = $derived(S.taskDialog);
	const payload = $derived(live.payload);
	const task = $derived(info ? (payload?.tasks ?? []).find((entry) => String(entry.id) === String(info.taskId)) : undefined);
	const detail = $derived(task ? taskDetail(task, payload?.tasks ?? [], labels, { planId: S.planId, docs: payload?.docs ?? [], docKey }) : null);
	const comments = $derived(info ? (payload?.comments ?? []).filter((comment) => comment.doc === info.target) : []);
	const shown = $derived(comments.filter((comment) => matchesFilter(comment, S.commentFilter)).length);
	let dialog = $state<HTMLDialogElement | null>(null);

	// Opens the dialog when a task is set. A comment button on a task with no comments opens straight into the composer: its box was drawn
	// while the dialog was still closed (a closed dialog takes no focus), so the focus goes to it now.
	$effect(() => {
		if (!info || !dialog) return;
		if (!dialog.open) dialog.showModal();
		if (S.focusAfterRender?.type !== 'composer') return;
		dialog.querySelector('textarea')?.focus();
		if (dialog.contains(document.activeElement) && document.activeElement instanceof HTMLTextAreaElement) S.focusAfterRender = null;
	});

	// The composer closing hands the focus back to this dialog's "Add a comment" button. The task's row on the board has a comment button with
	// the same key, and it answers the focus request first (behind the modal dialog, where it cannot take the focus), so the dialog asks itself.
	let composing = false;
	$effect(() => {
		const now = info !== null && S.composerKey === info.key;
		if (composing && !now && dialog?.open) void tick().then(() => dialog?.querySelector<HTMLElement>('#task-comment-body > .comment-open')?.focus());
		composing = now;
	});

	function closeDialog(): void {
		dialog?.close();
	}
</script>

<!-- Escape closes a modal dialog by itself; a click on the backdrop (the dialog element itself) is the mouse way to close it. -->
<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
<dialog class="task-dialog" id="task-comment-dialog" aria-labelledby="task-comment-title" bind:this={dialog} onclose={taskDialogClosed} onclick={(event) => event.target === dialog && closeDialog()}>
	<div class="task-dialog-head">
		<h3 id="task-comment-title">{info ? dialogTitle(task, info) : ''}</h3>
		<button type="button" class="comment-cancel" id="task-comment-close" onclick={closeDialog}>Close</button>
	</div>
	<div id="task-comment-body">
		{#if info}
			{#if detail}
				<div class="task-detail">
					<div class="task-detail-head">
						<span class="pill" data-status={detail.status}>{detail.statusText}</span>
						<span class="mono task-detail-id">{detail.id}</span>
						<span class="doc-meta">{detail.facts}</span>
					</div>
					{#if detail.subplan}
						<section class="task-detail-block">
							<h4>Sub plan</h4>
							<p class="task-detail-text"><a class="task-link" href={detail.subplan.href}>{detail.subplan.title}</a>{detail.subplan.after}</p>
						</section>
					{/if}
					<!-- The board card truncates the note; the dialog shows it whole, with no label of its own. -->
					{#if detail.note}<p class="task-detail-text">{detail.note}</p>{/if}
					{#if detail.outcome}
						<section class="task-detail-block"><h4>Outcome</h4><p class="task-detail-text">{detail.outcome}</p></section>
					{/if}
					{#if detail.evidence}
						<section class="task-detail-block"><h4>Evidence</h4><p class="task-detail-text">{detail.evidence}</p></section>
					{/if}
					{#if detail.gatePills.length}
						<section class="task-detail-block">
							<h4>Last round</h4>
							<p class="task-detail-text gate-pills">
								{#each detail.gatePills as pill, index (index)}<span class="pill" data-status={pill.look} title={pill.title}>{pill.text}</span>{/each}
							</p>
						</section>
					{/if}
					{#if detail.gates.length}
						<section class="task-detail-block">
							<h4>Acceptance gates</h4>
							<ul>
								{#each detail.gates as gate, index (index)}<li>{gate}</li>{/each}
							</ul>
						</section>
					{/if}
					{#if detail.dependsOn.length}
						<section class="task-detail-block">
							<h4>Depends on</h4>
							<ul>
								{#each detail.dependsOn as dependency, index (index)}
									<li>
										{#if dependency.label}
											{@const target = (payload?.tasks ?? []).find((entry) => String(entry.id) === dependency.id)}
											<button type="button" class="task-link" onclick={() => target && openTaskDetail(target)}>{dependency.label}</button>
										{:else}
											<span class="mono">{dependency.id}</span>
										{/if}
									</li>
								{/each}
							</ul>
						</section>
					{/if}
					{#if detail.requiredBy.length}
						<section class="task-detail-block">
							<h4>Required by</h4>
							<ul>
								{#each detail.requiredBy as dependent (dependent.id)}
									{@const target = (payload?.tasks ?? []).find((entry) => String(entry.id) === dependent.id)}
									<li><button type="button" class="task-link" onclick={() => target && openTaskDetail(target)}>{dependent.label}</button></li>
								{/each}
							</ul>
						</section>
					{/if}
					{#if detail.docs.length}
						<section class="task-detail-block">
							<h4>Docs</h4>
							<ul>
								{#each detail.docs as doc, index (index)}
									<li><a class="task-link" href={doc.href} onclick={closeDialog}>{doc.text}</a></li>
								{/each}
							</ul>
						</section>
					{/if}
					{#if detail.paths.length}
						<section class="task-detail-block">
							<h4>Owned paths</h4>
							<ul>
								{#each detail.paths as path, index (index)}<li class="mono">{path}</li>{/each}
							</ul>
						</section>
					{/if}
					{#if detail.spec}
						<section class="task-detail-block"><h4>Spec file</h4><p class="mono task-detail-text">{detail.spec}</p></section>
					{/if}
					<!-- Everything that touched the task, oldest first (addons/autopilot/trail-view.ts): read from the server when opened. -->
					{#if autopilotOn()}<AutopilotTrailSection page={pageId} task={detail.id} />{/if}
				</div>
			{/if}
			<!-- Nothing to say about an empty thread: the comments heading and list only appear once a comment shows. -->
			{#if shown}<h4 class="task-detail-comments-title">Comments ({shown})</h4>{/if}
			<CommentThread place={{ target: info.target, block: 0, quote: info.quote }} key={info.key} {comments} />
			{#if S.composerKey !== info.key}
				<CommentButton target={info.target} quote={info.quote} key={info.key} count={0} label="Add a comment" />
			{/if}
		{/if}
	</div>
</dialog>
