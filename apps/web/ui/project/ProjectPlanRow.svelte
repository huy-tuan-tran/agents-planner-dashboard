<script lang="ts">
	// One plan of a project: its title (a link to its page), status, progress, its own plan session and what waits on it. The project's card on
	// the plans page and the project page's Plans tab both list these (another dashboard's plan: its href is already moved into that dashboard).
	import type { ProjectPlanRow } from './project-view.ts';

	let { row }: { row: ProjectPlanRow } = $props();
</script>

<li class="project-plan-row" data-plan={row.id}>
	<div class="plan-card-head">
		<a class="plan-card-title" href={row.href}>{row.title}</a>
		{#if row.statusChip}<span class="draft-chip" class:is-done={row.statusChip === 'Done'}>{row.statusChip}</span>{/if}
		{#if row.waiting}<span class="other-plan">{row.waiting}</span>{/if}
	</div>
	<div class="progress-row">
		<div class="progress-track"><div class="progress-fill" style:width="{row.percentDone}%"></div></div>
		<span class="progress-label">{row.progress}</span>
	</div>
	<div class="plan-card-meta">
		<span class="main-chip" data-state={row.session.state} data-chat={row.session.chat}>{row.session.text}</span>
		{#if row.subplans}<span>{row.subplans}</span>{/if}
	</div>
</li>
