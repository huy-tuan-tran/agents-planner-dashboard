<script lang="ts">
	// The Task board (left sidebar): the tasks by phase, open work first and the phases all done folded to one line (a phase with open work folds its done tasks to one "N done" line), a status pill per status still open to jump between them, each task's comment
	// button (its comments open in the task dialog) and the drafts above them. Drafts are made and changed by the main session, never here.
	// On a project page (`tab`) the same board is the Tasks tab, the project's own tasks, in a tab panel instead of the left sidebar.
	import { live } from '../lib/live.svelte.ts';
	import { PHASE_ORDER, S, STATUS_LABEL } from '../lib/state.svelte.ts';
	import CommentButton from '../comments/CommentButton.svelte';
	import OrphanComments from '../comments/OrphanComments.svelte';
	import { commentsFor, matchesFilter } from '../comments/comment-logic.ts';
	import { boardJumps, openTaskDetail, openTaskDialog } from './task-board-state.svelte.ts';
	import { commentsByTask, draftRow, nextJump, phaseGroups, splitTasks, taskPills } from './task-board-view.ts';
	import type { BoardLabels, TaskRowView } from './task-board-view.ts';
	import { peerOfTaskWorker, peerWindowHref } from '../lib/peer-refs.ts';

	let { tab = false }: { tab?: boolean } = $props();
	const labels: BoardLabels = { status: STATUS_LABEL, phaseOrder: PHASE_ORDER };
	const payload = $derived(live.payload);
	const tasks = $derived(splitTasks(payload?.tasks ?? []));
	const comments = $derived(payload ? commentsFor(payload, 'state:tasks:') : []);
	const placed = $derived(commentsByTask(comments, tasks.board));
	const pills = $derived(taskPills(tasks.board, labels, boardJumps.marks));
	const groups = $derived(phaseGroups(tasks.board, labels));
	let body = $state<HTMLElement | null>(null);

	// Click a status pill: scroll the board to the next task of that status (in board order, wrapping round) and flash it. The rows keep a
	// plain `class` attribute, so the flash class added here is not wiped when Svelte updates the row.
	function jumpToTask(status: string): void {
		const rows = [...(body?.querySelectorAll<HTMLElement>(`.task-item[data-status="${status}"]`) ?? [])];
		const cursor = nextJump(boardJumps.marks[status]?.cursor, rows.length);
		const row = cursor === null ? undefined : rows[cursor];
		if (cursor === null || !row) return;
		boardJumps.set(status, { cursor, total: rows.length });
		row.scrollIntoView({ block: 'center', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
		row.classList.remove('is-flash');
		void row.offsetWidth;
		row.classList.add('is-flash');
		setTimeout(() => row.classList.remove('is-flash'), 1800);
	}

	// A click on the row opens the task; the buttons and links inside it do their own thing.
	function onRowClick(event: MouseEvent, open: () => void): void {
		if (!(event.target instanceof Element && event.target.closest('button, a, .row-tools'))) open();
	}

	function onRowKeydown(event: KeyboardEvent, open: () => void, own: boolean): void {
		if ((event.key !== 'Enter' && event.key !== ' ') || (own && event.target !== event.currentTarget)) return;
		event.preventDefault();
		open();
	}
</script>

{#snippet taskRows(rows: TaskRowView[])}
	{#each rows as row (row.id)}
		<div class="task-item is-clickable" id="task-{row.id}" data-status={row.status} tabindex="0" role="button" aria-haspopup="dialog" aria-label={row.ariaLabel} onclick={(event) => onRowClick(event, () => openTaskDetail(row.task))} onkeydown={(event) => onRowKeydown(event, () => openTaskDetail(row.task), true)}>
			<div class="task-row">
				<span class="pill" data-status={row.status}>{row.pillText}</span>
				<div class="task-main">
					<span class="task-title">{row.title}</span>
					{#if row.note}<span class="task-note">{row.note}</span>{/if}
					{#if row.owner || row.worker || row.subplan || row.updated || row.verifyChip}
						<div class="task-meta">
							{#if row.owner}<span>{row.owner}</span>{/if}
							{#if row.worker}
								{@const peerWindow = peerOfTaskWorker(payload?.peers ?? [], row.task)}
								{#if peerWindow}<a class="mono" href={peerWindowHref(peerWindow.short)} title="Open this peer's window in the Sub chats tab" onclick={(event) => event.stopPropagation()}>{row.worker.text}</a>{:else}<span class="mono" title={row.worker.title}>{row.worker.text}</span>{/if}
							{/if}
							{#if row.verifyChip}<span class="verify-chip" data-state={row.task.verify?.state}>{row.verifyChip}</span>{/if}
							{#if row.subplan}<a class="subplan-chip" href={row.subplan.href} title={row.subplan.title}>{row.subplan.text}</a>{/if}
							{#if row.updated}<span class="mono">{row.updated}</span>{/if}
						</div>
					{/if}
				</div>
				<div class="row-tools">
					<CommentButton target={row.target} quote={row.quote} key={row.key} count={placed.byTask.get(row.id)?.length ?? 0} popup onopen={() => openTaskDialog({ target: row.target, quote: row.quote, key: row.key, taskId: row.id })} />
				</div>
			</div>
		</div>
	{/each}
{/snippet}

{#snippet board()}
	<section id="tasks-section">
		<div class="section-head">
			<h2>{tab ? 'Tasks' : 'Task board'}</h2>
		</div>
		<div class="task-pills" id="task-pills" role="group" aria-label="Tasks not done, by status: click to jump to one">
			{#each pills as pill (pill.status)}
				<button class="pill task-pill" type="button" data-status={pill.status} title={pill.title} onclick={() => jumpToTask(pill.status)}>{pill.text}</button>
			{/each}
		</div>
		<div id="drafts-body">
			{#if tasks.drafts.length}
				<div class="phase-group-title">Drafts ({tasks.drafts.length})</div>
				{#each tasks.drafts as draft (draft.id)}
					{@const row = draftRow(draft)}
					<div class="task-item draft-item is-clickable" tabindex="0" role="button" aria-haspopup="dialog" aria-label={row.ariaLabel} onclick={() => openTaskDetail(draft)} onkeydown={(event) => onRowKeydown(event, () => openTaskDetail(draft), false)}>
						<div class="task-row">
							<span class="pill" data-status="draft">Draft</span>
							<div class="task-main"><span class="task-title">{row.title}</span></div>
						</div>
					</div>
				{/each}
			{/if}
		</div>
		<div id="tasks-body" bind:this={body}>
			{#if payload && tasks.board.length === 0}
				<div class="empty-state">{tab ? 'No tasks on this project yet. The main session adds them with plan.ts --project <id> task add.' : 'Task board will appear here once the plan tasks are seeded into state.json.'}</div>
			{:else if payload}
				{#each groups as group (group.phase)}
					{#if group.folded}
						<details class="phase-group is-folded">
							<summary class="phase-group-title" title="Every task here is done: click to show them">{group.title}</summary>
							<div class="phase-group-rows">{@render taskRows(group.rows)}</div>
						</details>
					{:else}
						<div class="phase-group">
							<div class="phase-group-title">{group.title}</div>
							{@render taskRows(group.openRows)}
							{#if group.doneFold}
								<details class="done-fold">
									<summary title="The done tasks of this phase: click to show them">{group.doneFold}</summary>
									<div class="phase-group-rows">{@render taskRows(group.doneRows)}</div>
								</details>
							{/if}
						</div>
					{/if}
				{/each}
				{#if placed.orphans.some((comment) => matchesFilter(comment, S.commentFilter))}
					<OrphanComments title="Comments on tasks that were removed" orphans={placed.orphans} />
				{/if}
			{/if}
		</div>
	</section>
{/snippet}

{#if tab}
	<div class="tabpanel" role="tabpanel" id="panel-tasks" data-panel="tasks" aria-labelledby="tab-tasks" hidden>{@render board()}</div>
{:else}
	<aside class="sidebar sidebar-left" aria-label="Task board">{@render board()}</aside>
{/if}

<style>
	.phase-group.is-folded > summary { cursor: pointer; }
	.phase-group.is-folded[open] > summary { margin-bottom: 8px; }
	.done-fold { margin: 2px 0 10px; }
	.done-fold > summary { cursor: pointer; color: var(--muted, inherit); padding: 4px 0; font-size: 0.9em; }
	.done-fold[open] > summary { margin-bottom: 8px; }
	.phase-group-rows { display: flex; flex-direction: column; gap: 8px; }
</style>
