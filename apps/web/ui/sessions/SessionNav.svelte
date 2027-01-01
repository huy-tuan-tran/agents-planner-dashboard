<script lang="ts">
	// The Sessions sidebar: every active session the dashboard knows, each a link that opens it (session-nav-view.ts decides which and where).
	// It only navigates: no button here reaches a session. Beside the page from 1360px; narrower it is a fold above the main column, closed until
	// opened. Other dashboards come from GET /api/dashboards (read only), asked again every 15 s while the page is on the machine server.
	import { onMount } from 'svelte';
	import { live } from '../lib/live.svelte.ts';
	import { pageId } from '../lib/state.svelte.ts';
	import { dashboardName, url } from '../lib/base.ts';
	import type { DashboardsResponse, OtherDashboard } from '../lib/types.ts';
	import { askNav, startAskNav, stopAskNav } from './ask-nav-state.svelte.ts';
	import { navSummary } from './nav-count.svelte.ts';
	import { NAV_STATE_TEXT, navCount, sessionNav } from './session-nav-view.ts';

	const OTHERS_EVERY_MS = 15_000;
	const CLOCK_EVERY_MS = 30_000;

	let others = $state.raw<OtherDashboard[]>([]);
	let now = $state(Date.now());
	let open = $state(false);

	onMount(() => {
		const readOthers = () => {
			void fetch(url('/api/dashboards'))
				.then((res) => (res.ok ? (res.json() as Promise<DashboardsResponse>) : null))
				.then((data) => {
					if (data) others = data.others;
				})
				.catch(() => undefined);
		};
		if (dashboardName) readOthers();
		const othersTimer = dashboardName ? setInterval(readOthers, OTHERS_EVERY_MS) : null;
		startAskNav();
		const clock = setInterval(() => (now = Date.now()), CLOCK_EVERY_MS);
		return () => {
			if (othersTimer) clearInterval(othersTimer);
			clearInterval(clock);
			stopAskNav();
		};
	});

	// A new snapshot moves the clock too, so a session that just started working shows it at once.
	$effect(() => {
		if (live.payload) now = Date.now();
	});

	const groups = $derived(sessionNav({ page: pageId, projects: live.payload?.projects ?? [], plans: live.payload?.plans ?? [], peers: live.payload?.peers ?? [], others, ask: askNav.state, now }));
	const count = $derived(navCount(groups));
	$effect(() => {
		navSummary.listed = count.listed;
		navSummary.waiting = count.waiting;
	});
	const countText = $derived(`${count.listed} active${count.waiting ? `, ${count.waiting} waiting on you` : ''}`);
</script>

<nav class="session-nav" aria-label="Active sessions" class:is-open={open}>
	<button type="button" class="session-nav-fold" aria-expanded={open} aria-controls="session-nav-list" onclick={() => (open = !open)}>
		<span class="session-nav-title">Sessions</span>
		<span class="count-chip" data-waiting={count.waiting > 0 ? 'true' : undefined}>{countText}</span>
	</button>
	<div class="session-nav-head">
		<h2 class="session-nav-title">Sessions</h2>
		<span class="count-chip" data-waiting={count.waiting > 0 ? 'true' : undefined}>{countText}</span>
	</div>
	<div class="session-nav-list" id="session-nav-list">
		{#each groups as group (group.key)}
			<h3 class="session-nav-group">{group.title}</h3>
			<ul>
				{#each group.sessions as session (session.key)}
					<li>
						<a class="session-link" href={session.href} data-state={session.state} data-kind={session.kind} aria-current={session.current ? 'page' : undefined} title={`${session.name}: ${NAV_STATE_TEXT[session.state]}`}>
							<span class="session-dot" aria-hidden="true"></span>
							<span class="session-name">{session.name}</span>
							<span class="session-state">{NAV_STATE_TEXT[session.state]}</span>
						</a>
					</li>
				{/each}
			</ul>
		{:else}
			<p class="session-nav-empty">No active session.</p>
		{/each}
	</div>
</nav>
