<script lang="ts">
	// A project on the plans page: its title (a link to its page), its main session and how many plan sessions are alive, its peer sessions,
	// what waits across it, and each of its unfinished plans with its own plan session (a done plan is only on the project page). Another dashboard's project passes `base`
	// (`/d/<name>`), so every link goes to that dashboard's pages on this server, and `stats`, the numbers joined from its folder.
	import type { DashboardProjectStats, ProjectSummary } from '../lib/types.ts';
	import ProjectPlanRow from '../project/ProjectPlanRow.svelte';
	import { projectCardView } from '../project/project-view.ts';
	import { peerCountText } from '../lib/peer-refs.ts';
	import { statsParts } from './repo-view.ts';

	let { project, base = '', stats }: { project: ProjectSummary; base?: string; stats?: DashboardProjectStats } = $props();
	const card = $derived(projectCardView(project, base));
	// The project's unfinished peer sessions, marked when one waits on a prompt.
	const peers = $derived(peerCountText(project.peers));
	const statsLine = $derived(stats ? statsParts(stats).join(' · ') : '');
</script>

<article class="project-card" data-project={project.id} data-dashboard={base || undefined}>
	<div class="plan-card-head">
		<a class="plan-card-title project-card-title" href={card.href}>{card.title}</a>
		{#if card.statusChip}<span class="draft-chip is-done">{card.statusChip}</span>{/if}
		{#if card.waiting}<span class="other-plan">{card.waiting}</span>{/if}
	</div>
	<div class="plan-card-meta">
		<span class="main-chip" data-state={card.main.state} data-chat={card.main.chat}>{card.main.text}</span>
		{#if card.planSessions}<span>{card.planSessions}</span>{/if}
		{#if card.tasks}<a class:waiting-mark={Boolean(project.tasks?.waitingUser)} href={card.tasksHref} title="Open the project's Tasks tab">{card.tasks}</a>{/if}
		{#if peers}<span class:waiting-mark={Boolean(project.peers?.waiting)}>{peers}</span>{/if}
	</div>
	{#if statsLine}<p class="project-card-stats">{statsLine}</p>{/if}
	{#if card.plans.length}
		<ul class="project-plan-list">
			{#each card.plans as row (row.id)}
				<ProjectPlanRow {row} />
			{/each}
		</ul>
	{:else if card.emptyText}
		<p class="empty-state">{card.emptyText}</p>
	{/if}
</article>
