<script lang="ts">
	// The project page's Plans tab: each plan of the project with its progress, its own plan session (or the project's main session handling it
	// meanwhile) and what waits on it; the project form (rename, detach a repo, remove) at its foot.
	import { live } from '../lib/live.svelte.ts';
	import ProjectManage from './ProjectManage.svelte';
	import ProjectPrune from './ProjectPrune.svelte';
	import ProjectPlanRow from './ProjectPlanRow.svelte';
	import { projectPlanRow } from './project-view.ts';

	const project = $derived(live.project?.project ?? null);
	const rows = $derived((project?.plans ?? []).map(projectPlanRow));
</script>

<div class="tabpanel" role="tabpanel" id="panel-plans" data-panel="plans" aria-labelledby="tab-plans" hidden>
	<section id="project-plans-section">
		<div class="section-head">
			<h2>Plans</h2>
			<span class="count-chip" id="project-plans-count">{rows.length}</span>
		</div>
		{#if project && rows.length === 0}
			<div class="empty-state">No plans in this project yet. The main session adds them with projects.ts add {project.id} &lt;plan&gt;... --trace new.</div>
		{/if}
		<ul class="project-plan-list" id="project-plans-list">
			{#each rows as row (row.id)}
				<ProjectPlanRow {row} />
			{/each}
		</ul>
	</section>
	<ProjectManage />
	<ProjectPrune />
</div>
