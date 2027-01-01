<script lang="ts">
	// Another dashboard of the machine server on the plans page: its name, whether it is in use, then its projects as cards linking to its pages
	// on this server (/d/<name>/), and its plans in no project as one line linking to its plans page.
	import ProjectCard from './ProjectCard.svelte';
	import type { RepoSection } from './repo-view.ts';

	let { section }: { section: RepoSection } = $props();
</script>

<section class="other-repo" data-repo={section.name}>
	<div class="section-head">
		<h2>{section.name}</h2>
		<span class="main-chip" data-state={section.chip.state}>{section.chip.text}</span>
		{#if section.base}<a class="other-repo-link" href="{section.base}/">Open its dashboard</a>{/if}
	</div>
	{#if section.notice}<p class="empty-state">{section.notice}</p>{/if}
	{#if section.projects.length}
		<div class="plan-list">
			{#each section.projects as project (project.id)}
				<ProjectCard {project} base={section.base} stats={project.stats} />
			{/each}
		</div>
	{/if}
	{#if section.loosePlans && section.base}
		<p class="other-repo-loose"><a href="{section.base}/">{section.loosePlans}</a></p>
	{/if}
</section>
