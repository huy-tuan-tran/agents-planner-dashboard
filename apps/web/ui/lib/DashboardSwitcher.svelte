<script lang="ts">
	// On the machine server (one port for every dashboard), which dashboard this page belongs to, and a pick that opens another one's plans page
	// or the home with all of them. Nothing on a server of one data folder. The names come from GET /api/dashboards (this one and the others).
	import { onMount } from 'svelte';
	import { MACHINE_HOME, dashboardHome, dashboardName, url } from './base.ts';
	import type { DashboardsResponse } from './types.ts';

	let names = $state<string[]>([]);
	onMount(() => {
		if (!dashboardName) return;
		void fetch(url('/api/dashboards'))
			.then((res) => (res.ok ? (res.json() as Promise<DashboardsResponse>) : null))
			.then((data) => {
				if (data) names = [dashboardName, ...data.others.filter((other) => other.state === 'ok').map((other) => other.name)].sort();
			})
			.catch(() => undefined);
	});
	const go = (event: Event) => {
		const value = (event.currentTarget as HTMLSelectElement).value;
		if (value !== dashboardName) location.assign(value === '' ? MACHINE_HOME : dashboardHome(value));
	};
</script>

{#if dashboardName}
	<label class="dashboard-switcher">
		<span>Dashboard</span>
		<select aria-label="Switch dashboard" onchange={go}>
			<option value="">All dashboards</option>
			{#each names.length ? names : [dashboardName] as name (name)}
				<option value={name} selected={name === dashboardName}>{name}</option>
			{/each}
		</select>
	</label>
{/if}
