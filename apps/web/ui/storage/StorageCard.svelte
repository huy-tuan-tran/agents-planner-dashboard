<script lang="ts">
	// The Projects & storage card, in the left column of the plan and project pages: every project attached to this dashboard with its size and its
	// share of the data folder (compact view), and a Details dialog with the parts of the dashboard and of each project, each project's repos and
	// the growth of its archive and attachments (detail view). Read only: GET /api/storage answers from the server's cache and measures in the
	// background (storage-state.svelte.ts); no button here deletes or changes anything. storage-view.ts decides every row. Beside the page from
	// 1360px; narrower it is a fold above the main column, closed until opened, like the Sessions sidebar.
	import { onMount } from 'svelte';
	import { dashboardName } from '../lib/base.ts';
	import { refreshStorage, startStorage, storage } from './storage-state.svelte.ts';
	import { compactView, detailScopes, detailView } from './storage-view.ts';

	const CLOCK_EVERY_MS = 30_000;
	let now = $state(Date.now());
	let open = $state(false);
	let scope = $state('dashboard');
	let dialog = $state<HTMLDialogElement | null>(null);

	onMount(() => {
		const stop = startStorage();
		const clock = setInterval(() => (now = Date.now()), CLOCK_EVERY_MS);
		return () => {
			stop();
			clearInterval(clock);
		};
	});
	$effect(() => {
		if (storage.reply) now = Date.now();
	});

	const compact = $derived(compactView(storage.reply, now));
	const detail = $derived(detailView(storage.reply, scope, now));
	const scopes = $derived(detailScopes(storage.reply));
	// A project that left the data folder while the dialog showed it falls back to the dashboard.
	$effect(() => {
		if (storage.reply && scope !== 'dashboard' && !storage.reply.projects.some((project) => project.id === scope)) scope = 'dashboard';
	});

	function openDetails(next: string): void {
		scope = next;
		if (dialog && !dialog.open) dialog.showModal();
	}
</script>

<section class="storage-card" id="storage-card" aria-label="Projects and storage" class:is-open={open}>
	<button type="button" class="storage-fold" aria-expanded={open} aria-controls="storage-body" onclick={() => (open = !open)}>
		<span class="storage-title">Projects &amp; storage</span>
		<span class="storage-fold-total">{compact.totalLine}</span>
	</button>
	<div class="storage-head">
		<h2 class="storage-title">Projects &amp; storage</h2>
		<button type="button" class="storage-link" id="storage-details" onclick={() => openDetails('dashboard')}>Details</button>
	</div>
	<div class="storage-body" id="storage-body">
		<p class="storage-total" id="storage-total">{compact.totalLine}</p>
		<ul class="storage-rows">
			{#each compact.rows as row (row.id)}
				<li class="storage-row" data-project={row.id}>
					<a class="storage-link-row" href={row.href} title={`${row.title}: ${row.statusText}, ${row.sizeText}`}>
						<span class="storage-dot" data-status={row.status} aria-hidden="true"></span>
						<span class="storage-name">{row.title}</span>
						<span class="storage-size">{row.sizeText}</span>
					</a>
					<div class="storage-bar" role="img" aria-label={`${Math.round(row.share * 100)}% of the dashboard's data folder`}><span style:width={`${Math.max(row.share > 0 ? 2 : 0, row.share * 100)}%`}></span></div>
				</li>
			{:else}
				<li class="storage-empty">{compact.measuring ? 'Measuring…' : 'No project attached.'}</li>
			{/each}
		</ul>
		{#if compact.others.length}
			<details class="storage-others">
				<summary>{compact.othersTitle}</summary>
				<ul>
					{#each compact.others as other (other.name)}
						<li><span class="storage-name">{other.name}</span><span class="storage-size">{other.sizeText}</span></li>
					{/each}
				</ul>
			</details>
		{/if}
		<div class="storage-foot">
			<span class="storage-status" data-measuring={compact.measuring ? 'true' : undefined}>{storage.failed ? 'Cannot reach the server' : compact.statusLine}</span>
			<button type="button" class="storage-link" id="storage-refresh" disabled={compact.measuring} onclick={() => void refreshStorage()}>Refresh</button>
		</div>
	</div>
</section>

<!-- Escape closes a modal dialog by itself; a click on the backdrop (the dialog element itself) is the mouse way to close it. -->
<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
<dialog class="task-dialog storage-dialog" id="storage-dialog" aria-labelledby="storage-dialog-title" bind:this={dialog} onclick={(event) => event.target === dialog && dialog?.close()}>
	<div class="task-dialog-head">
		<h3 id="storage-dialog-title">Storage{dashboardName ? ` of ${dashboardName}` : ''}</h3>
		<button type="button" class="comment-cancel" onclick={() => dialog?.close()}>Close</button>
	</div>
	{#if detail}
		<label class="storage-pick">
			<span>Show</span>
			<select value={scope} onchange={(event) => (scope = event.currentTarget.value)}>
				{#each scopes as option (option.scope)}<option value={option.scope}>{option.label}</option>{/each}
			</select>
		</label>
		<p class="storage-detail-total"><strong>{detail.title}</strong>: {detail.totalText} in {detail.filesText}</p>
		<h4 class="storage-sub">By part, biggest first</h4>
		<ul class="storage-parts">
			{#each detail.parts as part (part.key)}
				<li data-part={part.key}>
					<span class="storage-part-label">{part.label}</span>
					<span class="storage-part-size">{part.sizeText}</span>
					<span class="storage-part-files">{part.filesText}</span>
					<div class="storage-bar"><span style:width={`${Math.max(part.share > 0 ? 2 : 0, part.share * 100)}%`}></span></div>
				</li>
			{:else}
				<li class="storage-empty">Nothing stored.</li>
			{/each}
		</ul>
		{#if detail.repos.length}
			<h4 class="storage-sub">Repos</h4>
			<table class="storage-repos">
				<thead><tr><th>Repo</th><th>Checkout</th><th>.git</th></tr></thead>
				<tbody>
					{#each detail.repos as repo (repo.name)}
						<tr data-state={repo.state}><td>{repo.name}{repo.home ? ' (home)' : ''}</td><td>{repo.checkoutText}</td><td>{repo.gitText}</td></tr>
					{/each}
				</tbody>
			</table>
		{/if}
		{#if detail.growth.length}
			<h4 class="storage-sub">Growth by month (attachments and archive)</h4>
			<ul class="storage-parts storage-growth">
				{#each detail.growth as month (month.month)}
					<li>
						<span class="storage-part-label">{month.month}</span>
						<span class="storage-part-size">{month.attachmentsText} + {month.archiveText}</span>
						<div class="storage-bar"><span style:width={`${Math.max(month.share > 0 ? 2 : 0, month.share * 100)}%`}></span></div>
					</li>
				{/each}
			</ul>
		{/if}
		<div class="storage-foot">
			<span class="storage-status">{detail.measuredLine}</span>
			{#if detail.canPrune}<span class="storage-link-placeholder" id="storage-prune">Prune old data&hellip;</span>{/if}
			<button type="button" class="storage-link" disabled={detail.measuring} onclick={() => void refreshStorage()}>Refresh</button>
		</div>
	{:else}
		<p class="storage-empty">Measuring&hellip;</p>
	{/if}
</dialog>

<style>
	.storage-card { order: 0; min-width: 0; background: var(--bg-raised); border: 1px solid var(--border); border-radius: 10px; padding: 10px 12px; display: flex; flex-direction: column; gap: 8px; }
	.storage-fold { display: flex; align-items: center; justify-content: space-between; gap: 8px; width: 100%; font: inherit; background: none; border: 0; padding: 0; color: var(--fg); cursor: pointer; text-align: left; }
	.storage-fold::before { content: '\25B8'; color: var(--fg-muted); }
	.storage-card.is-open .storage-fold::before { content: '\25BE'; }
	.storage-fold-total { font-size: 0.75rem; color: var(--fg-muted); margin-left: auto; text-align: right; }
	.storage-card.is-open .storage-fold-total { display: none; }
	.storage-title { font-size: 14px; font-weight: 600; text-transform: none; letter-spacing: 0; white-space: nowrap; color: var(--fg); margin-right: auto; }
	.storage-head { display: none; align-items: center; gap: 8px; }
	.storage-body { display: none; flex-direction: column; gap: 6px; min-width: 0; }
	.storage-card.is-open .storage-body { display: flex; }
	.storage-total { font-size: 0.85rem; font-weight: 600; }
	.storage-rows, .storage-others ul, .storage-parts { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
	.storage-rows { max-height: 16rem; overflow-y: auto; }
	.storage-row { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
	.storage-link-row { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; column-gap: 8px; align-items: baseline; padding: 2px 4px; border-radius: 6px; color: var(--fg); text-decoration: none; font-size: 0.82rem; }
	.storage-link-row:hover { background: var(--bg-sunken); }
	.storage-link-row:focus-visible, .storage-fold:focus-visible, .storage-link:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
	.storage-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--fg-faint); align-self: center; }
	.storage-dot[data-status='active'] { background: var(--status-done-fg); }
	.storage-name { font-weight: 500; overflow-wrap: anywhere; min-width: 0; }
	.storage-size { font-size: 0.78rem; color: var(--fg-muted); font-variant-numeric: tabular-nums; white-space: nowrap; }
	.storage-bar { height: 4px; border-radius: 2px; background: var(--bg-sunken); overflow: hidden; }
	.storage-bar > span { display: block; height: 100%; background: var(--accent); border-radius: 2px; }
	.storage-others { font-size: 0.78rem; color: var(--fg-muted); }
	.storage-others summary { cursor: pointer; }
	.storage-others li { display: flex; justify-content: space-between; gap: 8px; padding: 2px 0 0 12px; }
	.storage-foot { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 0.72rem; color: var(--fg-faint); }
	.storage-status[data-measuring] { color: var(--status-running-fg); }
	.storage-link { font: inherit; font-size: 0.75rem; background: none; border: 0; padding: 0; color: var(--accent); cursor: pointer; text-decoration: underline; }
	.storage-link:disabled { color: var(--fg-faint); cursor: default; text-decoration: none; }
	.storage-link-placeholder { color: var(--accent); font-size: 0.75rem; }
	.storage-empty { font-size: 0.8rem; color: var(--fg-faint); }

	.storage-dialog { width: min(40rem, calc(100vw - 32px)); }
	.storage-pick { display: flex; align-items: center; gap: 8px; font-size: 0.8rem; color: var(--fg-muted); margin-bottom: 8px; }
	.storage-pick select { font: inherit; max-width: 100%; min-width: 0; background: var(--bg-sunken); color: var(--fg); border: 1px solid var(--border); border-radius: 6px; padding: 2px 6px; }
	.storage-detail-total { font-size: 0.9rem; margin-bottom: 8px; overflow-wrap: anywhere; }
	.storage-sub { font-size: 0.8rem; color: var(--fg-muted); margin: 12px 0 6px; }
	.storage-parts li { display: grid; grid-template-columns: minmax(0, 1fr) auto auto; column-gap: 12px; row-gap: 3px; font-size: 0.82rem; }
	.storage-parts li .storage-bar { grid-column: 1 / -1; }
	.storage-part-size { font-variant-numeric: tabular-nums; font-weight: 600; text-align: right; }
	.storage-part-files { color: var(--fg-faint); font-size: 0.75rem; text-align: right; min-width: 5rem; }
	.storage-growth li { grid-template-columns: minmax(0, 1fr) auto; }
	.storage-repos { width: 100%; border-collapse: collapse; font-size: 0.82rem; }
	.storage-repos th, .storage-repos td { text-align: left; padding: 3px 8px 3px 0; border-bottom: 1px solid var(--border); overflow-wrap: anywhere; }
	.storage-repos th { color: var(--fg-muted); font-weight: 600; font-size: 0.75rem; }
	.storage-repos tr[data-state='measuring'] td { color: var(--status-running-fg); }
	.storage-dialog .storage-foot { margin-top: 12px; }

	@media (min-width: 1360px) {
		.storage-card { order: 2; flex: 0 1 auto; min-height: 0; max-height: 40vh; overflow-y: auto; }
		.storage-fold { display: none; }
		.storage-head { display: flex; }
		.storage-body, .storage-card.is-open .storage-body { display: flex; }
	}
</style>
