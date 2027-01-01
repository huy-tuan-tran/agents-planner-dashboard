<script lang="ts">
	// The plan list (a dashboard's index page): a filter bar (all, this one, needs me); this dashboard's projects first, each with its plans and
	// their plan sessions; then its plans in no project, with their progress and what needs you; then the global docs; then, on the machine
	// server, one section per other dashboard it serves, linking to that dashboard's pages (/d/<name>/); last, on a dashboard's own page, the
	// sections the add-ons that are on draw here (the library's, apps/web/ui/addons/). Each links into its own page
	// (/project/<id>, /plan/<id>). The machine server's home (/) shows only the dashboards' sections.
	// Plans and projects are created by an agent session (plans.ts create, projects.ts create), never from this page.
	import { onMount } from 'svelte';
	import GlobalDocCard from '../plans/GlobalDocCard.svelte';
	import PlanCard from '../plans/PlanCard.svelte';
	import ProjectCard from '../plans/ProjectCard.svelte';
	import NewProjectForm from '../plans/NewProjectForm.svelte';
	import OtherRepoSection from '../plans/OtherRepoSection.svelte';
	import { groupPlans, liveIndicator, type PlanEntry } from '../plans/plan-list.ts';
	import { planList, startPlansPolling } from '../plans/plans-state.svelte.ts';
	import { REPO_FILTERS, type RepoFilter, isRepoFilter, planNeedsMe, projectNeedsMe, repoSections } from '../plans/repo-view.ts';
	import { readStored, writeStored } from '../lib/storage.ts';
	import DashboardSwitcher from '../lib/DashboardSwitcher.svelte';
	import { addonSections } from '../addons/installed.ts';

	const FILTER_KEY = 'plans-repo-filter';
	const stored = readStored(FILTER_KEY);
	let filter = $state<RepoFilter>(isRepoFilter(stored) ? stored : 'all');
	const chooseFilter = (value: RepoFilter) => {
		filter = value;
		writeStored(FILTER_KEY, value);
	};
	const needsMeOnly = $derived(filter === 'needs-me');
	// A plan in a project is on its project's card (a sub plan too: it follows its root plan); the lists below hold the others.
	const groups = $derived(groupPlans(planList.plans.filter((plan) => !plan.project && (!needsMeOnly || planNeedsMe(plan)))));
	const projects = $derived(needsMeOnly ? planList.projects.filter(projectNeedsMe) : planList.projects);
	const hasProjects = $derived(projects.length > 0);
	// The home has no dashboard of its own: "This dashboard" is not offered there.
	const filters = $derived(planList.machineHome ? REPO_FILTERS.filter((option) => option.value !== 'this') : REPO_FILTERS);
	const shownFilter = $derived<RepoFilter>(planList.machineHome && filter === 'this' ? 'all' : filter);
	const sections = $derived(repoSections(planList.others, shownFilter));
	const indicator = $derived(liveIndicator(planList.reachable));
	// Until the first poll answers, the lists say nothing: no empty-list notice, and Drafts and Done do not fold away yet.
	const loaded = $derived(planList.reachable !== null);

	onMount(startPlansPolling);
</script>

{#snippet planEntries(entries: PlanEntry[])}
	{#each entries as { plan, subPlans } (plan.id)}
		<PlanCard {plan} />
		{#if subPlans.length}
			<div class="plan-subplans">
				{#each subPlans as subPlan (subPlan.id)}
					<PlanCard plan={subPlan} />
				{/each}
			</div>
		{/if}
	{/each}
{/snippet}

<main class="plans-page">
	<header class="header">
		<div class="header-top">
			<div class="header-titles">
				<h1>{planList.machineHome ? 'All dashboards' : 'Plans'}</h1>
				<DashboardSwitcher />
			</div>
			<div class="live-indicator">
				<span class="live-dot" id="live-dot" data-state={indicator.state}></span>
				<span id="live-text">{indicator.text}</span>
			</div>
		</div>
	</header>

	{#if planList.others.length}
		<div class="filter-group repo-filter" role="group" aria-label="Which dashboards">
			{#each filters as option (option.value)}
				<button type="button" class="filter-btn" aria-pressed={shownFilter === option.value} onclick={() => chooseFilter(option.value)}>{option.label}</button>
			{/each}
		</div>
	{/if}

	{#if planList.others.length && !planList.machineHome}
		<h2 class="this-repo-name">{planList.selfName || 'This dashboard'}</h2>
	{/if}
	{#if !planList.machineHome}
	<section id="projects-section" hidden={!hasProjects}>
		<div class="section-head">
			<h2>Projects</h2>
			<span class="count-chip" id="projects-count">{projects.length}</span>
		</div>
		<div class="plan-list" id="projects-list">
			{#each projects as project (project.id)}
				<ProjectCard {project} />
			{/each}
		</div>
	</section>
	<NewProjectForm />

	<section>
		<div class="section-head">
			<h2>{hasProjects ? 'Plans without a project' : 'Active'}</h2>
			<span class="count-chip" id="active-count">{groups.active.count}</span>
		</div>
		<div class="plan-list" id="active-list">
			<!-- Only the Active list says so when it is empty (and how a plan is made); empty Drafts and Done fold away. -->
			{#if loaded && groups.active.count === 0}
				<div class="empty-state">{needsMeOnly ? 'No plan in no project needs you here.' : hasProjects ? 'Every active plan is in a project.' : 'No active plans yet. An agent session creates one with plans.ts create <id> "<title>" --trace new.'}</div>
			{/if}
			{@render planEntries(groups.active.entries)}
		</div>
	</section>
	<section id="drafts-section" hidden={loaded && groups.drafts.count === 0}>
		<div class="section-head">
			<h2>Drafts</h2>
			<span class="count-chip" id="draft-count">{groups.drafts.count}</span>
		</div>
		<div class="plan-list" id="draft-list">
			{@render planEntries(groups.drafts.entries)}
		</div>
	</section>
	<details class="done-plans" id="done-plans" hidden={loaded && groups.done.count === 0}>
		<summary>Done <span class="count-chip" id="done-count">{groups.done.count}</span></summary>
		<div class="plan-list" id="done-list">
			{@render planEntries(groups.done.entries)}
		</div>
	</details>
	<section id="global-docs-section" hidden={needsMeOnly || planList.globalDocs.length === 0}>
		<div class="section-head">
			<h2>Global docs</h2>
			<span class="count-chip" id="global-docs-count">{planList.globalDocs.length}</span>
		</div>
		<p class="empty-state" id="global-docs-note">Docs that belong to no single plan: a one-time report or explainer, or a doc about several plans. Each opens inside a plan it relates to; comments on one become one review item shared by those plans.</p>
		<div class="plan-list" id="global-docs-list">
			{#each planList.globalDocs as doc (doc.name)}
				<GlobalDocCard {doc} plans={planList.plans} />
			{/each}
		</div>
	</section>
	{/if}
	{#if planList.machineHome && loaded && sections.length === 0}
		<div class="empty-state">{shownFilter === 'needs-me' ? 'Nothing needs you in any dashboard.' : 'No dashboard on the machine list yet: init.ts sets up a repo.'}</div>
	{/if}
	{#each sections as section (section.name)}
		<OtherRepoSection {section} />
	{/each}
	{#if !planList.machineHome}
		{#each addonSections('plans') as AddonSection, index (index)}<AddonSection />{/each}
	{/if}
	<footer id="footer-note">Served locally on 127.0.0.1.</footer>
</main>
