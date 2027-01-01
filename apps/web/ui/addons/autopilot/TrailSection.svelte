<script lang="ts">
	// A task's "Autopilot trail": everything that touched it, oldest first (trail-view.ts says what each row shows). Closed at first; opening it
	// asks the server for the trail (GET /api/task-trail, read only), and Refresh asks again. Every title and detail is untrusted: text only.
	import { formatClock } from '../../lib/format.ts';
	import { TRAIL_EMPTY_TEXT, taskTrailUrl, trailRows, type TaskTrail, type TrailRow } from './trail-view.ts';
	import { plural } from '@agent-planner/core/domain/plural.ts';

	let { page, task }: { page: string; task: string } = $props();
	let open = $state(false);
	let loading = $state(false);
	let error = $state('');
	let rows = $state<TrailRow[] | null>(null);
	let problems = $state<string[]>([]);
	let asked = 0;

	async function load(): Promise<void> {
		const ask = ++asked;
		loading = true;
		error = '';
		try {
			const res = await fetch(taskTrailUrl(page, task));
			if (ask !== asked) return;
			if (!res.ok) {
				error = res.status === 404 ? 'This task is not on the board any more.' : `The trail could not be read (${res.status}).`;
				rows = null;
				return;
			}
			const trail = (await res.json()) as TaskTrail;
			if (ask !== asked) return;
			rows = trailRows(trail.entries);
			problems = trail.problems;
		} catch {
			if (ask === asked) error = 'The trail could not be read: the server did not answer.';
		} finally {
			if (ask === asked) loading = false;
		}
	}

	// Another task (or page) in the same place starts closed and unread again. The effect reruns on every snapshot (the parent's task object is
	// new each time), so it resets only when the page or the task really changed.
	let shownFor = '';
	$effect(() => {
		const key = `${page}\n${task}`;
		if (key === shownFor) return;
		shownFor = key;
		asked += 1;
		open = false;
		rows = null;
		error = '';
		loading = false;
	});

	function toggled(event: Event): void {
		open = (event.currentTarget as HTMLDetailsElement).open;
		if (open && rows === null && !loading) void load();
	}
</script>

<details class="task-detail-block trail" {open} ontoggle={toggled}>
	<summary><h4>Autopilot trail</h4></summary>
	{#if open}
		<div class="trail-bar">
			<span class="doc-meta">{loading ? 'Reading…' : rows ? `${plural(rows.length, 'row')}, oldest first` : ''}</span>
			<button type="button" class="filter-btn" onclick={() => void load()} disabled={loading}>Refresh</button>
		</div>
		{#if error}<p class="doc-meta">{error}</p>{/if}
		{#each problems as problem, index (index)}<p class="doc-meta">{problem}</p>{/each}
		{#if rows && rows.length === 0}<p class="doc-meta">{TRAIL_EMPTY_TEXT}</p>{/if}
		{#if rows && rows.length}
			<ol class="trail-list">
				{#each rows as row, index (index)}
					<li class="trail-row" data-kind={row.kind} class:warn={row.warn}>
						<span class="trail-time mono">{formatClock(row.at)}</span>
						<span class="trail-main">
							<strong>{row.label}</strong>
							{#each row.marks as mark, markIndex (markIndex)}<span class="doc-tag mono">{mark}</span>{/each}
							{#if row.text}<span class="trail-text">{row.text}</span>{/if}
							{#if row.detail}<span class="doc-meta trail-detail">{row.detail}</span>{/if}
							{#if row.checks.length}<span class="doc-meta trail-checks">checks: {row.checks.join(' · ')}</span>{/if}
							{#each row.links as link, linkIndex (linkIndex)}<a class="task-link trail-link" href={link.href}>{link.text}</a>{/each}
						</span>
					</li>
				{/each}
			</ol>
		{/if}
	{/if}
</details>

<style>
	.trail summary { cursor: pointer; list-style-position: inside; }
	.trail summary h4 { display: inline; }
	.trail-bar { display: flex; gap: 0.5rem; align-items: center; justify-content: space-between; margin: 0.3rem 0; }
	.trail-list { list-style: none; margin: 0; padding: 0; display: grid; gap: 0.35rem; }
	.trail-row { display: grid; grid-template-columns: 7.5rem 1fr; gap: 0.5rem; border-left: 3px solid var(--border); padding-left: 0.5rem; }
	.trail-row.warn { border-left-color: var(--status-waiting-fg); }
	.trail-main { display: flex; flex-wrap: wrap; gap: 0.15rem 0.45rem; align-items: baseline; min-width: 0; }
	.trail-text, .trail-detail, .trail-checks { flex-basis: 100%; overflow-wrap: anywhere; }
	.trail-time { color: var(--fg-muted); font-size: 0.85em; }
	@media (max-width: 520px) {
		.trail-row { grid-template-columns: 1fr; gap: 0.1rem; }
	}
</style>
